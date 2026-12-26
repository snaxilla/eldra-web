// Map Layer Stack -- pure, storage-agnostic model shared by the server
// (server/utils/map-layer-stack*.ts) and the World Map page/renderer.
//
// MODEL
//   A map's authored content is an ordered stack of named layers. Order is
//   stored BOTTOM -> TOP (index 0 draws first / lowest); the panel shows it
//   reversed so the topmost row draws on top. Each layer has a stable id
//   (never a content-type identifier) and holds objects of exactly ONE
//   content type in this first version; several layers may share a type.
//
//   The base map is NOT a stored layer. It is a virtual, locked, always-
//   bottom row that defines the coordinate background (BASE_MAP_LAYER_ID).
//
//   Membership/order of objects inside a layer is the layer's `members`
//   list. Objects themselves (map_pins rows, scene_layer_objects rows) are
//   never copied; `members` only names them. An object not named by any
//   layer's `members` is still placed deterministically (see
//   resolvePlacements): this is how a map that has never used the stack
//   editor keeps rendering exactly as before.
//
//   Legacy buckets are just the default layers: their ids ARE the old
//   bucket ids ('pins', 'image-overlays', 'roads', 'labels'), so existing
//   scene_layer_objects.layer_id values and maps.layer_visibility keys keep
//   their meaning with no data rewrite.

export const LAYER_CONTENT_TYPES = ['pins', 'image-overlays', 'roads', 'labels', 'tokens', 'effects'] as const
export type LayerContentType = typeof LAYER_CONTENT_TYPES[number]

export const BASE_MAP_LAYER_ID = 'base-map'
export const MAX_LAYER_NAME_LENGTH = 60
export const MAX_LAYERS_PER_MAP = 60

export type StackLayer = {
  layerId: string
  name: string
  contentType: LayerContentType
  locked: boolean
  // Shared, authored layer opacity in [0, 1]; composes with object opacity.
  opacity: number
  // Ordered object ids (bottom -> top within the layer).
  members: string[]
}

export const CONTENT_TYPE_LABELS: Record<LayerContentType, string> = {
  'pins': 'Pins',
  'image-overlays': 'Image Overlays',
  'roads': 'Roads',
  'labels': 'Text / Labels',
  'tokens': 'Tokens',
  'effects': 'Area Effects'
}

export const CONTENT_TYPE_OBJECT_NOUN: Record<LayerContentType, string> = {
  'pins': 'pin',
  'image-overlays': 'overlay',
  'roads': 'road',
  'labels': 'label',
  'tokens': 'token',
  'effects': 'area effect'
}

export function isLayerContentType(value: unknown): value is LayerContentType {
  return typeof value === 'string' && (LAYER_CONTENT_TYPES as readonly string[]).includes(value)
}

// Bottom -> top. Mirrors what an unmodified map has always looked like:
// artwork under roads, roads under markers, text on top.
const DEFAULT_LAYER_SPECS: Array<{ layerId: string; name: string; contentType: LayerContentType }> = [
  { layerId: 'image-overlays', name: 'Image Overlays', contentType: 'image-overlays' },
  { layerId: 'roads', name: 'Roads', contentType: 'roads' },
  { layerId: 'pins', name: 'Pins', contentType: 'pins' },
  { layerId: 'effects', name: 'Area Effects', contentType: 'effects' },
  { layerId: 'tokens', name: 'Tokens', contentType: 'tokens' },
  { layerId: 'labels', name: 'Text / Labels', contentType: 'labels' }
]

export function buildDefaultStack(): StackLayer[] {
  return DEFAULT_LAYER_SPECS.map((spec) => ({
    ...spec,
    locked: false,
    opacity: 1,
    members: []
  }))
}

// A stack saved before tokens existed has no layer to hold them. It gains the
// default one on top (where a token cannot end up hidden under artwork); the
// next structural write stores it. No data migration.
export function withTokenLayer(layers: StackLayer[]): StackLayer[] {
  if (layers.some((layer) => layer.contentType === 'tokens')) return layers
  return [...layers, { layerId: 'tokens', name: 'Tokens', contentType: 'tokens', locked: false, opacity: 1, members: [] }]
}

// Same idea for Quick Overlays / Area Templates: a stack saved before they
// existed gains the default Area Effects layer in memory, directly BELOW the
// topmost Tokens layer (so a token is never covered by an effect), and the next
// structural write stores it. No data migration.
export function withEffectsLayer(layers: StackLayer[]): StackLayer[] {
  if (layers.some((layer) => layer.contentType === 'effects')) return layers
  const effects: StackLayer = { layerId: 'effects', name: 'Area Effects', contentType: 'effects', locked: false, opacity: 1, members: [] }
  let tokensIndex = -1
  layers.forEach((layer, index) => { if (layer.contentType === 'tokens') tokensIndex = index })
  if (tokensIndex < 0) return [...layers, effects]
  return [...layers.slice(0, tokensIndex), effects, ...layers.slice(tokensIndex)]
}

// Every default layer a stored stack may predate.
export function withRequiredLayers(layers: StackLayer[]): StackLayer[] {
  return withEffectsLayer(withTokenLayer(layers))
}

export function isDefaultLayerId(layerId: string): boolean {
  return DEFAULT_LAYER_SPECS.some((spec) => spec.layerId === layerId)
}

export function clampOpacity(value: unknown, fallback = 1): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(1, Math.max(0, n))
}

// Layer names are user text rendered in the panel. Strip control characters
// and collapse whitespace; reject empty. Rendering escapes (Vue text
// interpolation) -- this only keeps stored values sane.
export function normalizeLayerName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleaned) return null
  return cleaned.slice(0, MAX_LAYER_NAME_LENGTH)
}

export function newLayerId(): string {
  return `layer-${globalThis.crypto.randomUUID()}`
}

// ---------------------------------------------------------------------------
// Placement resolution
// ---------------------------------------------------------------------------

export type PlacementObject = {
  id: string
  contentType: LayerContentType
  // The layer id recorded on the object row at creation (scene_layer_objects
  // .layer_id). A HINT only: the stack's `members` win whenever they name the
  // object. Pins have no such column (undefined).
  hintLayerId?: string | null
  createdAt?: string | null
}

export type ResolvedPlacements = {
  // objectId -> where it resolves to
  byObject: Map<string, { layerId: string; index: number }>
  // layerId -> ordered object ids (bottom -> top), only objects that exist
  byLayer: Map<string, string[]>
}

function createdAtOf(object: PlacementObject): number {
  const t = object.createdAt ? Date.parse(object.createdAt) : NaN
  return Number.isFinite(t) ? t : 0
}

// Where an object that NO layer names ends up: the layer its creation hint
// names (if it still exists and holds that type), else the TOPMOST layer of
// its type. There is always at least one layer per type (the last one of a
// type cannot be deleted), so a placement always exists for a stack that has
// any layer of the type; a type with no layer at all yields null.
export function fallbackLayerFor(
  layers: StackLayer[],
  contentType: LayerContentType,
  hintLayerId?: string | null
): StackLayer | null {
  if (hintLayerId) {
    const hinted = layers.find((layer) => layer.layerId === hintLayerId && layer.contentType === contentType)
    if (hinted) return hinted
  }
  for (let i = layers.length - 1; i >= 0; i--) {
    if (layers[i]!.contentType === contentType) return layers[i]!
  }
  return null
}

// Pure, deterministic, total. Properties relied on by the server, the client
// and the tests:
//   * an object appears in exactly ONE layer (no duplicates even if `members`
//     lists name it twice or in two layers -- the lowest layer in stack order
//     wins, then first occurrence);
//   * members naming objects that no longer exist, or whose content type does
//     not match the layer, are ignored (self-healing after deletes);
//   * unlisted objects are appended after listed ones in createdAt/id order.
export function resolvePlacements(layers: StackLayer[], objects: PlacementObject[]): ResolvedPlacements {
  const objectById = new Map(objects.map((object) => [object.id, object]))
  const byLayer = new Map<string, string[]>()
  const byObject = new Map<string, { layerId: string; index: number }>()
  const placed = new Set<string>()

  for (const layer of layers) {
    const ordered: string[] = []
    for (const memberId of layer.members) {
      const object = objectById.get(memberId)
      if (!object || placed.has(memberId) || object.contentType !== layer.contentType) continue
      placed.add(memberId)
      ordered.push(memberId)
    }
    byLayer.set(layer.layerId, ordered)
  }

  const unplaced = objects
    .filter((object) => !placed.has(object.id))
    .sort((a, b) => createdAtOf(a) - createdAtOf(b) || a.id.localeCompare(b.id))

  for (const object of unplaced) {
    const target = fallbackLayerFor(layers, object.contentType, object.hintLayerId)
    if (!target) continue
    byLayer.get(target.layerId)!.push(object.id)
  }

  for (const [layerId, ids] of byLayer) {
    ids.forEach((id, index) => byObject.set(id, { layerId, index }))
  }

  return { byObject, byLayer }
}

// ---------------------------------------------------------------------------
// Ordering
// ---------------------------------------------------------------------------

// A viewer may only see a subset of layers (hidden layers are never
// disclosed). When such a viewer reorders their visible layers, hidden layers
// must not move relative to each other, and visible layers take the SLOTS
// that visible layers previously held, in the viewer's new order.
//
// Returns null when `desiredVisibleOrder` is not exactly a permutation of the
// currently visible ids (the viewer's picture is stale -> caller answers 409).
export function applyVisibleReorder(
  fullOrder: string[],
  visibleIds: string[],
  desiredVisibleOrder: string[]
): string[] | null {
  const visibleSet = new Set(visibleIds)
  const desiredSet = new Set(desiredVisibleOrder)
  if (desiredVisibleOrder.length !== desiredSet.size) return null
  if (desiredSet.size !== visibleSet.size) return null
  for (const id of desiredSet) if (!visibleSet.has(id)) return null

  let cursor = 0
  return fullOrder.map((id) => (visibleSet.has(id) ? desiredVisibleOrder[cursor++]! : id))
}

export type MoveObjectResult =
  | { ok: true; layers: StackLayer[]; fromLayerId: string }
  | { ok: false; reason: 'object-not-found' | 'layer-not-found' | 'incompatible-type' | 'locked' }

// Moves `objectId` to `toLayerId` at `index` (clamped). `layers` MUST carry
// RESOLVED members (see materializeMembers) so the object is found in its
// current layer. Works for reparenting and for reordering inside one layer.
export function moveObjectInStack(
  layers: StackLayer[],
  objectId: string,
  contentType: LayerContentType,
  toLayerId: string,
  index: number
): MoveObjectResult {
  const from = layers.find((layer) => layer.members.includes(objectId))
  if (!from) return { ok: false, reason: 'object-not-found' }

  const to = layers.find((layer) => layer.layerId === toLayerId)
  if (!to) return { ok: false, reason: 'layer-not-found' }
  if (to.contentType !== contentType) return { ok: false, reason: 'incompatible-type' }
  if (from.layerId !== to.layerId && (from.locked || to.locked)) return { ok: false, reason: 'locked' }

  const next = layers.map((layer) => ({ ...layer, members: layer.members.filter((id) => id !== objectId) }))
  const target = next.find((layer) => layer.layerId === toLayerId)!
  const clamped = Math.max(0, Math.min(target.members.length, Math.trunc(Number.isFinite(index) ? index : target.members.length)))
  target.members.splice(clamped, 0, objectId)

  return { ok: true, layers: next, fromLayerId: from.layerId }
}

// Writes resolved placements back into `members` (idempotent: resolved
// membership is unchanged by it). Used by the server before structural writes
// so the transaction only ever has to reason about explicit membership.
export function materializeMembers(layers: StackLayer[], placements: ResolvedPlacements): StackLayer[] {
  return layers.map((layer) => ({ ...layer, members: [...(placements.byLayer.get(layer.layerId) ?? [])] }))
}

export type DeleteLayerCheck =
  | { ok: true }
  | { ok: false; reason: 'not-found' | 'last-of-type' }

// The last layer of a content type cannot be deleted: every supported
// authoring tool must keep a usable destination.
export function checkLayerDeletable(layers: StackLayer[], layerId: string): DeleteLayerCheck {
  const layer = layers.find((entry) => entry.layerId === layerId)
  if (!layer) return { ok: false, reason: 'not-found' }
  const sameType = layers.filter((entry) => entry.contentType === layer.contentType)
  if (sameType.length <= 1) return { ok: false, reason: 'last-of-type' }
  return { ok: true }
}

// ---------------------------------------------------------------------------
// Reveal rule
// ---------------------------------------------------------------------------

export type AudienceChange = 'same' | 'narrows' | 'broadens'

// Moving an object between layers changes which Players may receive it
// whenever the two layers differ in Player-readability, because an object's
// effective access is map -> LAYER -> object (all must pass). The object's
// own restriction is never touched by a move, so only the layer gate can
// change. Only a principal who may reveal content (Owner/GM) may perform a
// 'broadens' move; 'narrows' and 'same' need only ordinary edit rights.
export function classifyAudienceChange(
  sourceReadableByPlayers: boolean,
  destinationReadableByPlayers: boolean
): AudienceChange {
  if (sourceReadableByPlayers === destinationReadableByPlayers) return 'same'
  return destinationReadableByPlayers ? 'broadens' : 'narrows'
}

// ---------------------------------------------------------------------------
// Rendering helpers
// ---------------------------------------------------------------------------

// Layer id -> draw rank (0 = lowest authored layer). The base map is below
// rank 0 and is not part of this map.
export function layerRanks(layers: Array<{ layerId?: string; id?: string }>): Map<string, number> {
  const ranks = new Map<string, number>()
  layers.forEach((layer, index) => ranks.set(String(layer.layerId ?? layer.id), index))
  return ranks
}

// ---- Client-side destination resolution -----------------------------------

export type DestinationLayer = Pick<StackLayer, 'layerId' | 'name' | 'contentType' | 'locked'>

export type DestinationResolution =
  | { ok: true; layer: DestinationLayer }
  | { ok: false; reason: 'no-layer' | 'locked'; layer: DestinationLayer | null; message: string }

// Where a NEW object of `contentType` will go. `layers` is bottom -> top.
// The remembered per-type choice wins when it still exists and still has the
// right type; otherwise the TOPMOST layer of that type is the default. A
// locked destination is reported, never bypassed: the caller must refuse the
// create and tell the user which layer to unlock/choose, instead of quietly
// placing the object somewhere else.
export function resolveDestinationLayer(
  layers: DestinationLayer[],
  contentType: LayerContentType,
  preferredLayerId?: string | null
): DestinationResolution {
  const ofType = layers.filter((layer) => layer.contentType === contentType)
  const chosen = (preferredLayerId && ofType.find((layer) => layer.layerId === preferredLayerId))
    || ofType[ofType.length - 1]
    || null

  if (!chosen) {
    return {
      ok: false,
      reason: 'no-layer',
      layer: null,
      message: `There is no ${CONTENT_TYPE_LABELS[contentType]} layer on this map. Add one in the Layers panel.`
    }
  }

  if (chosen.locked) {
    return {
      ok: false,
      reason: 'locked',
      layer: chosen,
      message: `"${chosen.name}" is locked. Unlock it, or choose another ${CONTENT_TYPE_LABELS[contentType]} layer, to add ${CONTENT_TYPE_OBJECT_NOUN[contentType]}s.`
    }
  }

  return { ok: true, layer: chosen }
}

// ---- Panel helpers (pure) --------------------------------------------------

// Moves `id` one step within an ordered id list. `direction` is in the
// DISPLAY sense of the panel (-1 = up the list). The panel shows the stack
// reversed (top row = last element), so callers translate; this function only
// swaps neighbours and returns the same array when nothing can move.
export function shiftInOrder(ids: string[], id: string, delta: -1 | 1): string[] {
  const from = ids.indexOf(id)
  const to = from + delta
  if (from === -1 || to < 0 || to >= ids.length) return ids
  const next = [...ids]
  next.splice(from, 1)
  next.splice(to, 0, id)
  return next
}

// Drag-and-drop: places `id` where `targetId` currently is.
export function moveToTarget(ids: string[], id: string, targetId: string): string[] {
  const from = ids.indexOf(id)
  const to = ids.indexOf(targetId)
  if (from === -1 || to === -1 || from === to) return ids
  const next = [...ids]
  next.splice(from, 1)
  next.splice(to, 0, id)
  return next
}
