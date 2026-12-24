// Saves a map's scale from a calibration: two canonical map points, the real
// distance between them, and its unit. The server recomputes the scale itself
// (never trusts a client-computed ratio), validates it, and writes only the four
// scale fields. Gated like every other Map write (`world.map.edit`: Owner/GM and
// Worldbuilder; Players can use a saved scale but never change it), with the
// World/map consistency check. `expected` is the scale the editor saw (see
// server/utils/map-scale.ts); a different current scale is a 409, not an overwrite.
import { requireMapEditWriteAccess } from '../../../../../utils/map-visibility'
import { parseExpected, saveMapScale } from '../../../../../utils/map-scale'
import { broadcastMapVisibilityChanged } from '../../../../../utils/map-realtime-bridge'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const mapId = String(getRouterParam(event, 'mapId') || '')
  if (!worldId || !mapId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id or map id' })
  }

  const principal = event.context.principal ?? null
  await requireMapEditWriteAccess(principal, worldId, mapId)

  const body = await readBody(event).catch(() => null)
  if (!body || typeof body !== 'object') {
    throw createError({ statusCode: 400, statusMessage: 'Missing calibration' })
  }

  const scale = await saveMapScale({
    mapId,
    expected: parseExpected((body as Record<string, unknown>).expected),
    calibration: {
      pointA: (body as Record<string, unknown>).pointA,
      pointB: (body as Record<string, unknown>).pointB,
      distance: (body as Record<string, unknown>).distance,
      unit: (body as Record<string, unknown>).unit,
      extent: (body as Record<string, unknown>).extent
    }
  })

  // Shared map configuration: tell every connected viewer to re-read the map.
  broadcastMapVisibilityChanged(worldId, 'map')

  return { success: true, mapId, scale }
})
