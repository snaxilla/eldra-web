// Quick Overlays / Area Templates -- application service: who may see, create,
// change and remove one, and what each viewer is told about it.
// See .github/docs/architecture/area-templates.md and app/lib/eldra/area-template.ts.
//
// STORAGE. Templates are ordinary canonical Scene Layer Objects
// (`scene_layer_objects`, objectType 'area-template'); nothing new is persisted.
// Their placement in the map's layer stack uses the content type `effects`.
// This service is the only writer of that object type: the generic layer-object
// routes refuse it, because those routes need a scene-edit capability a Player
// does not hold, and do no ownership or per-template visibility checks.
//
// WHO MAY DO WHAT (checked on every request, never cached)
//   read    world.read + a readable map + a readable layer, and either a
//           world-visible template or the creator / Owner / GM
//   create  anyone who can read the map; destination = the topmost readable,
//           unlocked Area Effects layer (Owner/GM may name one)
//   change  the creator, or the Owner/GM
//   remove  the creator, or the Owner/GM
// A viewer who may not read a template gets exactly the answer a missing one
// gets: no label, geometry, creator or existence is disclosed.
import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import type { Principal } from './authorization'
import type { LayerObject } from '../../app/lib/eldra/scene'
import { isWorldOwnerOrGM } from './record-visibility'
import { isLayerReadable, requireMapReadAccess, type MapVisibilityInfo } from './map-visibility'
import { appendObjectToLayer, assertCreatableIn, loadMapLayerStack, type LoadedStack } from './map-layer-stack'
import { buildStackViewer } from './map-layer-stack-access'
import { createLayerObject, deleteLayerObject, getLayerObject, listLayerObjects, updateLayerObject } from './scene-layer-objects'
import { loadRecord } from './map-scale'
import { isDefaultLayerId, resolvePlacements } from '../../app/lib/eldra/map-layer-stack'
import { resolveScaleStatus, type MapScale, type MapExtent } from '../../app/lib/eldra/map-scale'
import {
  AREA_TEMPLATE_OBJECT_TYPE, AREA_TEMPLATE_SCHEMA_VERSION, mayManageAreaTemplate, mayReadAreaTemplate,
  validateAreaGeometry, validateAreaStyle,
  type AreaTemplateView, type AreaTemplateVisibility
} from '../../app/lib/eldra/area-template'

// Abuse bounds, not a gameplay rule.
export const MAX_AREA_TEMPLATES_PER_MAP = 200
export const MAX_AREA_TEMPLATES_PER_PLAYER_PER_MAP = 40

type Context = {
  principal: Principal
  worldId: string
  mapId: string
  manager: boolean
  mapInfo: MapVisibilityInfo
  stack: LoadedStack
}

const notFound = () => createError({ statusCode: 404, statusMessage: 'Overlay not found' })
const forbidden = (message: string) => createError({ statusCode: 403, statusMessage: message })

async function openContext(principal: Principal | null, worldId: string, mapId: string): Promise<Context> {
  const mapInfo = await requireMapReadAccess(principal, mapId, worldId)
  return {
    principal: principal!,
    worldId,
    mapId,
    manager: isWorldOwnerOrGM(principal, worldId),
    mapInfo,
    stack: await loadMapLayerStack(mapId)
  }
}

// The map's scale and canonical extent as the SERVER resolves them (never a
// client-supplied extent). A template can only be sized against a usable scale.
async function requireUsableScale(mapId: string): Promise<{ scale: MapScale, extent: MapExtent | null }> {
  const record = await loadRecord(mapId)
  const status = resolveScaleStatus(record.scale, record.authoritativeExtent)
  if (status.state === 'none') {
    throw createError({ statusCode: 409, statusMessage: 'Set this map\'s scale first.', data: { reason: 'scale-required' } })
  }
  if (status.state === 'stale') {
    throw createError({ statusCode: 409, statusMessage: status.reason, data: { reason: 'scale-stale' } })
  }
  return { scale: status.scale, extent: record.authoritativeExtent }
}

type Stored = { layerId: string, object: LayerObject }

const props = (object: LayerObject) => (object.properties ?? {}) as Record<string, unknown>
const styleOf = (object: LayerObject) => (object.style ?? {}) as Record<string, unknown>

function creatorOf(object: LayerObject): string {
  return String(props(object).createdByAccountId ?? '')
}

function visibilityOf(object: LayerObject): AreaTemplateVisibility {
  // Anything unrecognized is withheld from Players.
  return props(object).visibility === 'world' ? 'world' : 'private'
}

function placements(context: Context, entries: Stored[]) {
  return resolvePlacements(context.stack.layers, entries.map(entry => ({
    id: entry.object.objectId,
    contentType: 'effects' as const,
    hintLayerId: entry.layerId,
    createdAt: entry.object.createdAt || null
  }))).byObject
}

function factsFor(context: Context, object: LayerObject, layerId: string) {
  return {
    manager: context.manager,
    mine: creatorOf(object) === context.principal.accountId,
    visibility: visibilityOf(object),
    layerReadable: isLayerReadable(context.principal, context.mapInfo, layerId)
  }
}

function viewOf(context: Context, entry: Stored, layerId: string, order: number): AreaTemplateView | null {
  const object = entry.object
  const facts = factsFor(context, object, layerId)
  if (!mayReadAreaTemplate(facts)) return null
  const p = props(object)
  const s = styleOf(object)
  const centre = (object.geometry?.coordinates ?? {}) as { x?: unknown, y?: unknown }
  const shape = p.shape === 'rectangle' ? 'rectangle' : 'circle'
  const layer = context.stack.layers.find(item => item.layerId === layerId)
  return {
    id: object.objectId,
    layerId,
    order,
    shape,
    label: String(object.name ?? ''),
    x: Number(centre.x),
    y: Number(centre.y),
    ...(shape === 'circle'
      ? { radiusMeters: Number(p.radiusMeters) }
      : { widthMeters: Number(p.widthMeters), heightMeters: Number(p.heightMeters) }),
    displayUnit: (['ft', 'm', 'km', 'mi'].includes(String(p.displayUnit)) ? String(p.displayUnit) : 'ft') as AreaTemplateView['displayUnit'],
    color: String(s.color ?? '#ff7a3d'),
    fillOpacity: Number(s.fillOpacity ?? 0.3),
    visibility: facts.visibility,
    mine: facts.mine,
    canManage: mayManageAreaTemplate(facts),
    locked: layer?.locked === true
  }
}

async function readAll(context: Context): Promise<Stored[]> {
  return (await listLayerObjects(context.mapId, undefined, { fresh: true }))
    .filter(entry => String(entry.object.objectType).toLowerCase() === AREA_TEMPLATE_OBJECT_TYPE)
}

function viewsFor(context: Context, entries: Stored[]): AreaTemplateView[] {
  const placed = placements(context, entries)
  const views: AreaTemplateView[] = []
  for (const entry of entries) {
    const place = placed.get(entry.object.objectId)
    if (!place) continue
    const view = viewOf(context, entry, place.layerId, place.index)
    if (view) views.push(view)
  }
  return views
}

export async function listAreaTemplates(principal: Principal | null, worldId: string, mapId: string): Promise<AreaTemplateView[]> {
  const context = await openContext(principal, worldId, mapId)
  return viewsFor(context, await readAll(context))
}

// The template as this viewer may see it, or 404 -- existence is not disclosed.
async function readableTemplate(context: Context, objectId: string) {
  const entry = await getLayerObject(context.mapId, objectId, { fresh: true })
  if (!entry || String(entry.object.objectType).toLowerCase() !== AREA_TEMPLATE_OBJECT_TYPE) throw notFound()
  const place = placements(context, [entry]).get(objectId)
  if (!place || !mayReadAreaTemplate(factsFor(context, entry.object, place.layerId))) throw notFound()
  return { entry, layerId: place.layerId, order: place.index }
}

function requireUnlocked(context: Context, layerId: string) {
  if (context.stack.layers.find(layer => layer.layerId === layerId)?.locked) {
    throw createError({ statusCode: 409, statusMessage: 'That overlay is on a locked layer.' })
  }
}

function destinationLayer(context: Context, requested: unknown) {
  const viewer = buildStackViewer(context.principal, context.mapInfo)
  if (context.manager && typeof requested === 'string' && requested) {
    return assertCreatableIn(context.stack, requested, 'effects', viewer)
  }
  // Everyone else gets the topmost Area Effects layer they can see.
  const layer = [...context.stack.layers].reverse().find(item => item.contentType === 'effects' && viewer.canSeeLayer(item.layerId))
  if (!layer) throw forbidden('Overlays cannot be placed on this map right now.')
  return assertCreatableIn(context.stack, layer.layerId, 'effects', viewer)
}

function parseVisibility(value: unknown, fallback: AreaTemplateVisibility): AreaTemplateVisibility {
  if (value === undefined) return fallback
  if (value === 'world' || value === 'private') return value
  throw createError({ statusCode: 400, statusMessage: 'visibility must be world or private' })
}

function badRequest(message: string) {
  return createError({ statusCode: 400, statusMessage: message })
}

function storedObject(input: {
  objectId: string
  geometry: ReturnType<typeof validateAreaGeometry> & { ok: true }
  style: ReturnType<typeof validateAreaStyle> & { ok: true }
  visibility: AreaTemplateVisibility
  createdByAccountId: string
  createdAt: string
}): LayerObject {
  const g = input.geometry.geometry
  const style = input.style.style
  return {
    objectId: input.objectId,
    objectType: AREA_TEMPLATE_OBJECT_TYPE,
    objectSchemaVersion: AREA_TEMPLATE_SCHEMA_VERSION,
    visible: true,
    name: style.labelText || undefined,
    geometry: { type: 'point', coordinates: { x: g.x, y: g.y } },
    properties: {
      shape: g.shape,
      ...(g.shape === 'circle' ? { radiusMeters: g.radiusMeters } : { widthMeters: g.widthMeters, heightMeters: g.heightMeters }),
      displayUnit: style.displayUnit,
      visibility: input.visibility,
      createdByAccountId: input.createdByAccountId
    },
    style: { color: style.color, fillOpacity: style.fillOpacity },
    createdAt: input.createdAt,
    updatedAt: input.createdAt
  }
}

export async function createAreaTemplate(
  principal: Principal | null,
  worldId: string,
  mapId: string,
  input: Record<string, unknown>
): Promise<{ template: AreaTemplateView, created: true }> {
  const context = await openContext(principal, worldId, mapId)
  const { scale, extent } = await requireUsableScale(mapId)
  const geometry = validateAreaGeometry(input, scale, extent)
  if (!geometry.ok) throw badRequest(geometry.message)
  const style = validateAreaStyle(input, scale)
  if (!style.ok) throw badRequest(style.message)
  const visibility = parseVisibility(input.visibility, 'world')

  const existing = await readAll(context)
  if (existing.length >= MAX_AREA_TEMPLATES_PER_MAP) {
    throw createError({ statusCode: 409, statusMessage: 'This map has too many overlays. Remove some first.' })
  }
  if (!context.manager && existing.filter(entry => creatorOf(entry.object) === context.principal.accountId).length >= MAX_AREA_TEMPLATES_PER_PLAYER_PER_MAP) {
    throw createError({ statusCode: 409, statusMessage: 'You have too many overlays on this map. Remove some first.' })
  }

  const layer = destinationLayer(context, input.layerId)
  const now = new Date().toISOString()
  const object = storedObject({ objectId: randomUUID(), geometry, style, visibility, createdByAccountId: context.principal.accountId, createdAt: now })
  const created = await createLayerObject(mapId, layer.layerId, object)

  // Name it in its layer's ordered members. All-or-nothing: if the layer
  // vanished meanwhile the object just created is removed again rather than
  // landing somewhere else.
  if (context.stack.persisted || !isDefaultLayerId(layer.layerId)) {
    try {
      await appendObjectToLayer(mapId, { layerId: layer.layerId, objectId: created.objectId, contentType: 'effects' })
    } catch (error) {
      await deleteLayerObject(mapId, created.objectId).catch(() => {})
      throw error
    }
  }

  const fresh = await openContext(principal, worldId, mapId)
  const entry: Stored = { layerId: layer.layerId, object: created }
  const place = placements(fresh, [entry]).get(created.objectId)
  const view = viewOf(fresh, entry, place?.layerId ?? layer.layerId, place?.index ?? 0)
  if (!view) throw notFound()
  return { template: view, created: true }
}

export async function updateAreaTemplate(
  principal: Principal | null,
  worldId: string,
  mapId: string,
  objectId: string,
  input: Record<string, unknown>
): Promise<{ template: AreaTemplateView }> {
  const context = await openContext(principal, worldId, mapId)
  const { entry, layerId } = await readableTemplate(context, objectId)
  if (!mayManageAreaTemplate(factsFor(context, entry.object, layerId))) throw forbidden('You can only change your own overlays.')
  requireUnlocked(context, layerId)

  const { scale, extent } = await requireUsableScale(mapId)
  const p = props(entry.object)
  const s = styleOf(entry.object)
  const centre = (entry.object.geometry?.coordinates ?? {}) as { x?: unknown, y?: unknown }
  const shape = p.shape === 'rectangle' ? 'rectangle' : 'circle'
  // A template's shape never changes; the rest merges over what is stored and
  // the whole result is validated again.
  const merged = {
    shape,
    x: input.x !== undefined ? input.x : centre.x,
    y: input.y !== undefined ? input.y : centre.y,
    radiusMeters: input.radiusMeters !== undefined ? input.radiusMeters : p.radiusMeters,
    widthMeters: input.widthMeters !== undefined ? input.widthMeters : p.widthMeters,
    heightMeters: input.heightMeters !== undefined ? input.heightMeters : p.heightMeters
  }
  const geometry = validateAreaGeometry(merged, scale, extent)
  if (!geometry.ok) throw badRequest(geometry.message)
  const style = validateAreaStyle({
    labelText: input.labelText !== undefined ? input.labelText : entry.object.name ?? '',
    displayUnit: input.displayUnit !== undefined ? input.displayUnit : p.displayUnit,
    color: input.color !== undefined ? input.color : s.color,
    fillOpacity: input.fillOpacity !== undefined ? input.fillOpacity : s.fillOpacity
  }, scale)
  if (!style.ok) throw badRequest(style.message)
  const visibility = parseVisibility(input.visibility, visibilityOf(entry.object))

  const next = storedObject({
    objectId,
    geometry,
    style,
    visibility,
    // Ownership never changes, whoever edits it.
    createdByAccountId: creatorOf(entry.object),
    createdAt: entry.object.createdAt
  })
  const updated = await updateLayerObject(mapId, objectId, {
    name: next.name,
    geometry: next.geometry,
    properties: next.properties,
    style: next.style
  }, { fresh: true })

  const fresh = await openContext(principal, worldId, mapId)
  const place = placements(fresh, [{ layerId, object: updated }]).get(objectId)
  const view = viewOf(fresh, { layerId, object: updated }, place?.layerId ?? layerId, place?.index ?? 0)
  if (!view) throw notFound()
  return { template: view }
}

export async function removeAreaTemplate(principal: Principal | null, worldId: string, mapId: string, objectId: string): Promise<void> {
  const context = await openContext(principal, worldId, mapId)
  const { entry, layerId } = await readableTemplate(context, objectId)
  if (!mayManageAreaTemplate(factsFor(context, entry.object, layerId))) throw forbidden('You can only remove your own overlays.')
  requireUnlocked(context, layerId)
  await deleteLayerObject(mapId, objectId)
}
