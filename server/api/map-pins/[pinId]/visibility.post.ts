// POST /api/map-pins/:pinId/visibility -- Player World Map pass. GM pin
// visibility control -- "Visible to Players" vs. "GM Only" for an
// individual pin, the pin-editor twin of
// server/api/worlds/[id]/maps/[mapId]/layer-visibility.post.ts.
//
// Gated at Owner/GM (`requireMapVisibilityWriteAccess`), NOT
// `world.map.edit` -- the ordinary PATCH route for a pin's other fields
// (index.patch.ts) uses `world.map.edit`, which Worldbuilder also holds,
// but visibility writes follow the SAME write-authority rule every other
// visibility control in this pass uses: letting Worldbuilder reveal a
// GM-only pin (or a pin on a GM-only map) would reopen the read policy's
// own "Worldbuilder is not a visibility bypass" rule through the back
// door. See server/utils/map-visibility.ts's header for the fuller
// rationale, shared verbatim by every visibility write route in this
// system.
import { directusServiceRequest } from '../../../utils/directus'
import { requireMapVisibilityWriteAccess } from '../../../utils/map-visibility'
import { setPinVisibility } from '../../../utils/map-pins'
import { broadcastMapVisibilityChanged } from '../../../utils/map-realtime-bridge'

const WRITABLE_VISIBILITY_VALUES = ['world', 'private'] as const

export default defineEventHandler(async (event) => {
  const pinId = String(getRouterParam(event, 'pinId') || '')
  if (!pinId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing pinId' })
  }

  const principal = event.context.principal ?? null

  const pinRes = await directusServiceRequest(`/items/map_pins/${pinId}`, {
    method: 'GET',
    query: { fields: 'id,map_id' }
  }) as any
  const mapId = String(pinRes?.data?.map_id || '')
  if (!mapId) {
    throw createError({ statusCode: 404, statusMessage: 'Pin not found' })
  }

  const mapRes = await directusServiceRequest(`/items/maps/${mapId}`, {
    method: 'GET',
    query: { fields: 'id,world' }
  }) as any
  const worldId = String(mapRes?.data?.world || '')
  if (!worldId) {
    throw createError({ statusCode: 404, statusMessage: 'Map not found' })
  }

  await requireMapVisibilityWriteAccess(principal, worldId, mapId)

  const body = await readBody(event).catch(() => ({}))
  const visibility = String(body?.visibility || '')

  if (!WRITABLE_VISIBILITY_VALUES.includes(visibility as 'world' | 'private')) {
    throw createError({ statusCode: 400, statusMessage: "visibility must be 'world' or 'private'" })
  }

  const result = await setPinVisibility(pinId, visibility as 'world' | 'private')

  broadcastMapVisibilityChanged(worldId, 'pins')

  return { success: true, pinId, visibility: result.visibility }
})
