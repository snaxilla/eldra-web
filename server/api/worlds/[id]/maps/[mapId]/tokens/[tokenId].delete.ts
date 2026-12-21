// Remove a placement. The source record is never touched.
import { removeMapToken } from '../../../../../../utils/map-tokens'
import { broadcastMapVisibilityChanged } from '../../../../../../utils/map-realtime-bridge'

export default defineEventHandler(async (event) => {
  const principal = event.context.principal ?? null
  const worldId = String(getRouterParam(event, 'id') || '')
  const mapId = String(getRouterParam(event, 'mapId') || '')
  await removeMapToken(principal, worldId, mapId, String(getRouterParam(event, 'tokenId') || ''))
  broadcastMapVisibilityChanged(worldId, 'tokens')
  return { ok: true }
})
