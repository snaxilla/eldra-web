import { createPin, deletePin } from '../../utils/map-pins'
import { appendObjectToLayer, assertCreatableIn, loadMapLayerStack } from '../../utils/map-layer-stack'
import { buildStackViewer, requireStackWriteAccess } from '../../utils/map-layer-stack-access'
import { broadcastMapVisibilityChanged } from '../../utils/map-realtime-bridge'
import { isDefaultLayerId } from '../../../app/lib/eldra/map-layer-stack'
import { directusServiceRequest } from '../../utils/directus'
import { requireCapability } from '../../utils/authorization'
import { isWorldOwnerOrGM } from '../../utils/record-visibility'
import type { MapPinArtworkAdjustment } from '../../../app/lib/eldra/map-pin-styles'

function normalizeEntityId(value: any): number | null {
  if (value === undefined || value === null || value === '' || value === 'null') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function normalizeString(value: any): string | null {
  if (value === undefined || value === null || value === '') return null
  return String(value)
}

// Shape-only here -- finite/bounded validation (zoom/offset ranges,
// coercing a non-finite value to the default) happens inside
// createPin/updatePin's own normalizeArtworkAdjustment call, the one
// place that logic lives (shared with the Marker Style write path).
function normalizeArtworkAdjustmentInput(value: unknown): MapPinArtworkAdjustment | null {
  if (!value || typeof value !== 'object') return null
  return value as MapPinArtworkAdjustment
}

export default defineEventHandler(async (event) => {
  const body = await readBody(event)

  if (!body?.mapId || body.x == null || body.y == null) {
    throw createError({ statusCode: 400, statusMessage: 'Missing required fields: mapId, x, y' })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }

  // map-pins routes are not nested under worlds/[id] -- resolve worldId via
  // the pin's map, same lookup server/utils/map-data.ts's
  // setDefaultWorldMapByMapId already does.
  const mapRes = await directusServiceRequest(`/items/maps/${body.mapId}`, {
    method: 'GET',
    query: { fields: 'id,world' }
  })
  const worldId = String(mapRes?.data?.world || '')
  if (!worldId) {
    throw createError({ statusCode: 404, statusMessage: 'Map not found' })
  }
  requireCapability(principal, 'world.map.edit', { kind: 'world', worldId })

  // READ-VISIBILITY POLICY pass, Round F follow-up correction --
  // `principal` is forwarded so a newly-linked entity this caller cannot
  // read is rejected before persistence, and so the response never
  // previews a linked entity's title/summary/image this caller may not
  // see -- `world.map.edit` authorizes editing THIS pin, never reading a
  // DIFFERENT record. See map-pins.ts's own `assertEntityLinkReadable`
  // and `resolvePin`.
  const layerId = typeof body.layerId === 'string' && body.layerId.trim() ? body.layerId.trim() : null

  // Optional destination layer: must be a real, visible, unlocked layer of
  // type 'pins' -- never silently placed somewhere else.
  let stack: Awaited<ReturnType<typeof loadMapLayerStack>> | null = null
  if (layerId) {
    const mapInfo = await requireStackWriteAccess(principal, worldId, String(body.mapId), 'pins')
    stack = await loadMapLayerStack(String(body.mapId))
    assertCreatableIn(stack, layerId, 'pins', buildStackViewer(principal, mapInfo))
  }

  const created = await createPin({
    mapId: String(body.mapId),
    title: String(body.title || 'Untitled Pin'),
    x: Number(body.x),
    y: Number(body.y),
    color: normalizeString(body.color),
    pinType: normalizeString(body.pinType),
    icon: normalizeString(body.icon) || 'marker',
    entityId: normalizeEntityId(body.entityId),
    linkedMapId: normalizeString(body.linkedMapId),
    summary: normalizeString(body.summary),
    image: normalizeString(body.image),
    inheritFromEntity: body.inheritFromEntity !== false,
    artworkAdjustment: normalizeArtworkAdjustmentInput(body.artworkAdjustment),
    // Default ON for new pins; only an Owner/GM may start a pin with it off.
    revealLinkedContent: isWorldOwnerOrGM(principal, worldId) && body.revealLinkedContent === false ? false : true,
  }, principal, worldId)

  // Name the pin in its layer's ordered members. All-or-nothing: if the layer
  // vanished or changed meanwhile, the pin row THIS request just created is
  // removed again (never a linked entity -- createPin does not create one)
  // rather than landing in a surprising layer.
  if (layerId && stack && (stack.persisted || !isDefaultLayerId(layerId))) {
    try {
      await appendObjectToLayer(String(body.mapId), { layerId, objectId: String(created.id), contentType: 'pins' })
    } catch (error) {
      await deletePin(String(created.id)).catch(() => {})
      throw error
    }
    broadcastMapVisibilityChanged(worldId, 'layer-stack')
  }

  broadcastMapVisibilityChanged(worldId, 'pins')

  return layerId ? { ...created, layerId } : created
})
