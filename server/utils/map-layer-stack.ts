// Map Layer Stack -- application service.
//
// Backend-independent business behavior (what a layer operation means, which
// ones are allowed, how they interact with locks, content types and the
// reveal rule). Persistence is the MapLayerStackStore seam
// (map-layer-stack-atomic.ts: Postgres, atomic + revision-checked) and the
// ObjectCatalog seam below (how existing Pins / Scene Layer Objects are
// listed and deleted -- they stay in map_pins / scene_layer_objects; this
// module never copies them).
//
// Authorization is the CALLER's job (routes use requireMapSceneWriteAccess
// etc.). What lives here are the data-dependent rules a route cannot express
// alone: audience-broadening moves, locked layers, type compatibility, "no
// silent deletes", and "never disclose a layer the viewer cannot see".

import { createError } from 'h3'
import {
  MAX_LAYERS_PER_MAP,
  applyVisibleReorder,
  buildDefaultStack,
  checkLayerDeletable,
  classifyAudienceChange,
  clampOpacity,
  isLayerContentType,
  moveObjectInStack,
  newLayerId,
  normalizeLayerName,
  resolvePlacements,
  withRequiredLayers,
  type LayerContentType,
  type PlacementObject,
  type StackLayer
} from '../../app/lib/eldra/map-layer-stack'
import {
  getMapLayerStackStore,
  type StackMutationOutcome,
  type StackMutationPlan,
  type StackRow
} from './map-layer-stack-atomic'

export type LoadedStack = {
  revision: number
  // false = the map has never had a structural edit; layers are the
  // virtual default stack (nothing is stored for it).
  persisted: boolean
  layers: StackLayer[]
}

// How the service reaches the objects a stack names. Production wiring is in
// map-layer-stack-objects.ts.
export type ObjectCatalog = {
  list(mapId: string, contentType: LayerContentType): Promise<PlacementObject[]>
  remove(mapId: string, contentType: LayerContentType, objectId: string): Promise<void>
}

// Viewer/audience facts the rules need, supplied by the route (which owns
// map-visibility + principal handling).
export type StackViewer = {
  // Owner/GM: may see every layer and may broaden audiences.
  canRevealContent: boolean
  // Can this viewer see (and therefore name) this layer at all?
  canSeeLayer(layerId: string): boolean
  // Would an ordinary Player receive content placed in this layer?
  isLayerReadableByPlayers(layerId: string): boolean
}

export function stackError(statusCode: number, message: string, data?: Record<string, unknown>) {
  return createError({ statusCode, statusMessage: message, data })
}

function persistenceError(outcome: { reason: string; message: string }) {
  if (outcome.reason === 'persistence-unconfigured') {
    return stackError(
      503,
      'Map layer stack storage is not configured on this server (ELDRA_MAP_STACK_DB_URL / provisioned tables). Map content is withheld until it is.',
      { code: 'stack-storage-unconfigured' }
    )
  }
  return stackError(
    503,
    'Map layer stack storage is temporarily unavailable. Map content is withheld until it recovers.',
    { code: 'stack-storage-unavailable' }
  )
}

// FAIL CLOSED. Only a successful read that finds NO stack row for the map
// ("this map has never had a persisted stack") may use the legacy default
// stack. Missing configuration, missing tables, a connection failure or a
// failed query say nothing about whether a stack exists, and a persisted
// stack carries restrictions (private layers) and ordering the defaults
// would silently discard -- so every one of those throws a 503 and the
// affected routes (stack, objects, pins, asset authorization) return no
// content at all.
export async function loadMapLayerStack(mapId: string): Promise<LoadedStack> {
  const result = await getMapLayerStackStore().read(mapId)

  if (!result.ok) throw persistenceError(result)

  if (!result.row) return { revision: 0, persisted: false, layers: buildDefaultStack() }
  return { revision: result.row.revision, persisted: true, layers: withRequiredLayers(result.row.layers) }
}

export function visibleLayersFor(layers: StackLayer[], viewer: Pick<StackViewer, 'canSeeLayer'>): StackLayer[] {
  return layers.filter((layer) => viewer.canSeeLayer(layer.layerId))
}

// ---------------------------------------------------------------------------
// Preparing a stack for a structural write
// ---------------------------------------------------------------------------

async function ensurePersisted(mapId: string): Promise<StackRow> {
  const ensured = await getMapLayerStackStore().ensure(mapId, buildDefaultStack())
  if (!ensured.ok) throw persistenceError(ensured)
  return { ...ensured.row, layers: withRequiredLayers(ensured.row.layers) }
}

// Writes the placement of objects no layer names yet into `members`
// (additions only, no revision bump -- resolved membership is unchanged by
// this, it only makes it explicit so the transaction can reason about it).
// Additions only, never pruning: an object created a moment ago by a request
// that has not appended itself yet must not be dropped as a "ghost".
async function reconcileMembers(mapId: string, catalog: ObjectCatalog, contentTypes: LayerContentType[]) {
  const store = getMapLayerStackStore()
  const row = await ensurePersisted(mapId)

  for (const contentType of new Set(contentTypes)) {
    const objects = await catalog.list(mapId, contentType)
    const placements = resolvePlacements(row.layers, objects)
    const additions = new Map<string, string[]>()

    for (const layer of row.layers) {
      if (layer.contentType !== contentType) continue
      const resolved = placements.byLayer.get(layer.layerId) ?? []
      const missing = resolved.filter((id) => !layer.members.includes(id))
      if (missing.length) additions.set(layer.layerId, missing)
    }
    if (!additions.size) continue

    const outcome = await store.mutate<undefined>(mapId, {}, (stored) => {
      const current = { ...stored, layers: withRequiredLayers(stored.layers) }
      const named = new Set(current.layers.flatMap((layer) => layer.members))
      return {
        ok: true,
        bumpRevision: false,
        layers: current.layers.map((layer) => {
          const toAdd = (additions.get(layer.layerId) ?? []).filter((id) => !named.has(id))
          return toAdd.length ? { ...layer, members: [...layer.members, ...toAdd] } : layer
        })
      }
    })
    if (!outcome.ok && outcome.reason !== 'rejected') throwForOutcome(outcome)
  }
}

function throwForOutcome(outcome: Exclude<StackMutationOutcome<unknown>, { ok: true }>): never {
  switch (outcome.reason) {
    case 'stale':
      throw stackError(409, 'The layer stack changed since you loaded it. It has been refreshed; try again.', {
        code: 'stack-stale',
        currentRevision: outcome.currentRevision
      })
    case 'not-found':
      throw stackError(404, 'Layer stack not found')
    case 'rejected':
      throw rejectionError(outcome.rejection, outcome.detail)
    default:
      throw persistenceError(outcome as { reason: string; message: string })
  }
}

const REJECTIONS: Record<string, { status: number; message: string }> = {
  'layer-not-found': { status: 404, message: 'Layer not found' },
  'object-not-found': { status: 404, message: 'Object not found' },
  'incompatible-type': { status: 400, message: 'That layer holds a different type of content.' },
  'locked': { status: 409, message: 'A locked layer cannot receive or lose objects. Unlock it first.' },
  'reveal-forbidden': { status: 403, message: 'Only an Owner or GM may move content into a layer that Players can see.' },
  'last-of-type': { status: 409, message: 'Every content type needs at least one layer. Create another layer of this type first.' },
  'needs-disposition': { status: 409, message: 'This layer still contains objects. Choose to move them to another layer or delete them.' },
  'contents-changed': { status: 409, message: 'The layer contents changed while you were deciding. Review and try again.' },
  'stale-picture': { status: 409, message: 'The layer list changed since you loaded it. It has been refreshed; try again.' },
  'too-many-layers': { status: 409, message: `A map can have at most ${MAX_LAYERS_PER_MAP} layers.` },
  'invalid': { status: 400, message: 'Invalid layer request' }
}

function rejectionError(reason: string, detail?: unknown) {
  const known = REJECTIONS[reason] ?? { status: 400, message: 'Layer request rejected' }
  return stackError(known.status, known.message, { code: reason, detail })
}

async function runStructural<T>(
  mapId: string,
  expectedRevision: number | null | undefined,
  plan: (current: StackRow) => StackMutationPlan<T>
): Promise<{ stack: LoadedStack; result: T | undefined }> {
  const outcome = await getMapLayerStackStore().mutate<T>(
    mapId,
    { expectedRevision: expectedRevision ?? null },
    (current) => plan({ ...current, layers: withRequiredLayers(current.layers) })
  )
  if (!outcome.ok) throwForOutcome(outcome)
  return {
    stack: { revision: outcome.row.revision, persisted: true, layers: outcome.row.layers },
    result: outcome.result
  }
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

export async function createLayer(
  mapId: string,
  input: { name: unknown; contentType: unknown; aboveLayerId?: string | null; expectedRevision?: number | null },
  catalog: ObjectCatalog
) {
  const name = normalizeLayerName(input.name)
  if (!name) throw stackError(400, 'A layer name is required')
  if (!isLayerContentType(input.contentType)) throw stackError(400, 'Unsupported layer content type')
  const contentType = input.contentType

  await ensurePersisted(mapId)
  void catalog

  return runStructural(mapId, input.expectedRevision, (current): StackMutationPlan<string> => {
    if (current.layers.length >= MAX_LAYERS_PER_MAP) return { ok: false, reason: 'too-many-layers' }
    const layer: StackLayer = { layerId: newLayerId(), name, contentType, locked: false, opacity: 1, members: [] }
    const layers = [...current.layers]
    const anchor = input.aboveLayerId ? layers.findIndex((l) => l.layerId === input.aboveLayerId) : -1
    layers.splice(anchor >= 0 ? anchor + 1 : layers.length, 0, layer)
    return { ok: true, layers, bumpRevision: true, result: layer.layerId }
  })
}

// name / locked / opacity only. Never touches order, membership or audience,
// and never bumps the structural revision: two people changing different
// fields (or different layers) cannot conflict.
export async function updateLayerProperties(
  mapId: string,
  layerId: string,
  patch: { name?: unknown; locked?: unknown; opacity?: unknown }
) {
  const next: { name?: string; locked?: boolean; opacity?: number } = {}

  if (patch.name !== undefined) {
    const name = normalizeLayerName(patch.name)
    if (!name) throw stackError(400, 'A layer name is required')
    next.name = name
  }
  if (patch.locked !== undefined) {
    if (typeof patch.locked !== 'boolean') throw stackError(400, 'locked must be true or false')
    next.locked = patch.locked
  }
  if (patch.opacity !== undefined) {
    const n = Number(patch.opacity)
    if (!Number.isFinite(n)) throw stackError(400, 'opacity must be a number between 0 and 1')
    next.opacity = clampOpacity(n)
  }
  if (!Object.keys(next).length) throw stackError(400, 'Nothing to update')

  await ensurePersisted(mapId)

  return runStructural(mapId, null, (current): StackMutationPlan<void> => {
    if (!current.layers.some((layer) => layer.layerId === layerId)) return { ok: false, reason: 'layer-not-found' }
    return {
      ok: true,
      bumpRevision: false,
      layers: current.layers.map((layer) => (layer.layerId === layerId ? { ...layer, ...next } : layer))
    }
  })
}

// `order` is the viewer's visible layers, bottom -> top. Hidden layers keep
// their relative positions (see applyVisibleReorder). Requires the revision
// the client rendered.
export async function reorderLayers(
  mapId: string,
  input: { order: string[]; expectedRevision: number },
  viewer: Pick<StackViewer, 'canSeeLayer'>
) {
  await ensurePersisted(mapId)

  return runStructural(mapId, input.expectedRevision, (current): StackMutationPlan<void> => {
    const visibleIds = current.layers.filter((layer) => viewer.canSeeLayer(layer.layerId)).map((layer) => layer.layerId)
    const merged = applyVisibleReorder(current.layers.map((layer) => layer.layerId), visibleIds, input.order)
    if (!merged) return { ok: false, reason: 'stale-picture' }
    const byId = new Map(current.layers.map((layer) => [layer.layerId, layer]))
    return { ok: true, bumpRevision: true, layers: merged.map((id) => byId.get(id)!) }
  })
}

// Reparent and/or reorder ONE object. The object row itself is untouched:
// its own restriction (visibility/audience, link, artwork) is preserved
// exactly, so only the LAYER gate of its effective access can change --
// broadening it is a reveal and needs Owner/GM.
export async function moveObject(
  mapId: string,
  input: { objectId: string; contentType: LayerContentType; toLayerId: string; index: number; expectedRevision: number },
  viewer: StackViewer,
  catalog: ObjectCatalog
) {
  await reconcileMembers(mapId, catalog, [input.contentType])

  return runStructural(mapId, input.expectedRevision, (current): StackMutationPlan<{ fromLayerId: string }> => {
    const from = current.layers.find((layer) => layer.members.includes(input.objectId))
    const to = current.layers.find((layer) => layer.layerId === input.toLayerId)
    // A layer the viewer cannot see is reported as missing, never as hidden.
    if (!from || !viewer.canSeeLayer(from.layerId)) return { ok: false, reason: 'object-not-found' }
    if (!to || !viewer.canSeeLayer(to.layerId)) return { ok: false, reason: 'layer-not-found' }

    if (from.layerId !== to.layerId) {
      const change = classifyAudienceChange(
        viewer.isLayerReadableByPlayers(from.layerId),
        viewer.isLayerReadableByPlayers(to.layerId)
      )
      if (change === 'broadens' && !viewer.canRevealContent) return { ok: false, reason: 'reveal-forbidden' }
    }

    const moved = moveObjectInStack(current.layers, input.objectId, input.contentType, input.toLayerId, input.index)
    if (!moved.ok) return { ok: false, reason: moved.reason }
    return { ok: true, bumpRevision: true, layers: moved.layers, result: { fromLayerId: moved.fromLayerId } }
  })
}

export type LayerContentDisposition =
  | { kind: 'move'; toLayerId: string }
  | { kind: 'delete'; confirmObjectIds: string[] }

// Deleting a layer never silently destroys anything:
//   * an EMPTY custom layer is just removed;
//   * a layer that still has objects requires an explicit choice -- move them
//     into another compatible layer (audience-checked like moveObject) or
//     delete them, naming the exact objects being confirmed (if the contents
//     changed meanwhile the request is rejected, not widened);
//   * the last layer of a content type can never be deleted.
// Object rows are deleted only AFTER the stack transaction commits and only
// the confirmed ids; a failure there leaves them to fall back (never
// orphaned or invisible). Media files and linked World entities are never
// touched -- only the object rows named.
export async function deleteLayer(
  mapId: string,
  input: { layerId: string; expectedRevision: number; disposition?: LayerContentDisposition | null },
  viewer: StackViewer,
  catalog: ObjectCatalog
) {
  const snapshot = await loadMapLayerStack(mapId)
  const target = snapshot.layers.find((layer) => layer.layerId === input.layerId)
  if (!target || !viewer.canSeeLayer(target.layerId)) throw rejectionError('layer-not-found')

  await reconcileMembers(mapId, catalog, [target.contentType])

  const { stack, result } = await runStructural(
    mapId,
    input.expectedRevision,
    (current): StackMutationPlan<{ deletedObjectIds: string[]; movedObjectIds: string[]; contentType: LayerContentType }> => {
      const layer = current.layers.find((entry) => entry.layerId === input.layerId)
      if (!layer || !viewer.canSeeLayer(layer.layerId)) return { ok: false, reason: 'layer-not-found' }

      const deletable = checkLayerDeletable(current.layers, layer.layerId)
      if (!deletable.ok) return { ok: false, reason: deletable.reason === 'not-found' ? 'layer-not-found' : 'last-of-type' }

      const rest = current.layers.filter((entry) => entry.layerId !== layer.layerId)
      const base = { contentType: layer.contentType }

      if (!layer.members.length) {
        return { ok: true, bumpRevision: true, layers: rest, result: { ...base, deletedObjectIds: [], movedObjectIds: [] } }
      }

      const disposition = input.disposition
      if (!disposition) return { ok: false, reason: 'needs-disposition', detail: { count: layer.members.length } }

      if (disposition.kind === 'delete') {
        const confirmed = new Set(disposition.confirmObjectIds)
        const matches = confirmed.size === layer.members.length && layer.members.every((id) => confirmed.has(id))
        if (!matches) return { ok: false, reason: 'contents-changed' }
        return { ok: true, bumpRevision: true, layers: rest, result: { ...base, deletedObjectIds: [...layer.members], movedObjectIds: [] } }
      }

      const destination = rest.find((entry) => entry.layerId === disposition.toLayerId)
      if (!destination || !viewer.canSeeLayer(destination.layerId)) return { ok: false, reason: 'layer-not-found' }
      if (destination.contentType !== layer.contentType) return { ok: false, reason: 'incompatible-type' }
      if (destination.locked) return { ok: false, reason: 'locked' }

      const change = classifyAudienceChange(
        viewer.isLayerReadableByPlayers(layer.layerId),
        viewer.isLayerReadableByPlayers(destination.layerId)
      )
      if (change === 'broadens' && !viewer.canRevealContent) return { ok: false, reason: 'reveal-forbidden' }

      return {
        ok: true,
        bumpRevision: true,
        layers: rest.map((entry) => (entry.layerId === destination.layerId
          ? { ...entry, members: [...entry.members, ...layer.members] }
          : entry)),
        result: { ...base, deletedObjectIds: [], movedObjectIds: [...layer.members] }
      }
    }
  )

  const deletedObjectIds = result?.deletedObjectIds ?? []
  const failedObjectIds: string[] = []
  if (result && deletedObjectIds.length) {
    for (const objectId of deletedObjectIds) {
      try {
        await catalog.remove(mapId, result.contentType, objectId)
      } catch {
        failedObjectIds.push(objectId)
      }
    }
  }

  return { stack, deletedObjectIds, failedObjectIds, movedObjectIds: result?.movedObjectIds ?? [] }
}

// Called when an object is created into a layer. Additive and commutative,
// so no expected revision; it does not bump the structural revision.
export async function appendObjectToLayer(
  mapId: string,
  input: { layerId: string; objectId: string; contentType: LayerContentType }
) {
  await ensurePersisted(mapId)

  return runStructural(mapId, null, (current): StackMutationPlan<void> => {
    const layer = current.layers.find((entry) => entry.layerId === input.layerId)
    if (!layer) return { ok: false, reason: 'layer-not-found' }
    if (layer.contentType !== input.contentType) return { ok: false, reason: 'incompatible-type' }
    if (current.layers.some((entry) => entry.members.includes(input.objectId))) {
      return { ok: true, bumpRevision: false, layers: current.layers }
    }
    return {
      ok: true,
      bumpRevision: false,
      layers: current.layers.map((entry) => (entry.layerId === layer.layerId
        ? { ...entry, members: [...entry.members, input.objectId] }
        : entry))
    }
  })
}

// Pre-flight for creating an object into a layer: the destination must exist,
// be visible to the creator, hold that type, and not be locked. Returns the
// layer so the caller can persist the creation hint. An absent/virtual
// default layer id is always acceptable for its own type.
export function assertCreatableIn(
  stack: LoadedStack,
  layerId: string,
  contentType: LayerContentType,
  viewer: Pick<StackViewer, 'canSeeLayer'>
): StackLayer {
  const layer = stack.layers.find((entry) => entry.layerId === layerId)
  if (!layer || !viewer.canSeeLayer(layer.layerId)) throw rejectionError('layer-not-found')
  if (layer.contentType !== contentType) throw rejectionError('incompatible-type')
  if (layer.locked) throw rejectionError('locked')
  return layer
}
