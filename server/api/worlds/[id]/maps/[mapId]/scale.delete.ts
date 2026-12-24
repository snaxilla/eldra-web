// Clears a map's saved scale (back to "Map scale not set"). Same gate and the
// same `expected` check as scale.put.ts.
import { requireMapEditWriteAccess } from '../../../../../utils/map-visibility'
import { clearMapScale, parseExpected } from '../../../../../utils/map-scale'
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
  await clearMapScale({ mapId, expected: parseExpected((body as Record<string, unknown> | null)?.expected) })

  broadcastMapVisibilityChanged(worldId, 'map')

  return { success: true, mapId, scale: null }
})
