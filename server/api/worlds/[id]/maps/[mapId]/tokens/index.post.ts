// Place a character or enemy. Body: { sourceType, sourceRef, x, y, size?,
// layerId?, visible? }. Placing a character already on this map moves it.
import { placeMapToken } from '../../../../../../utils/map-tokens'
import { broadcastMapVisibilityChanged } from '../../../../../../utils/map-realtime-bridge'

export default defineEventHandler(async (event) => {
  const principal = event.context.principal ?? null
  const worldId = String(getRouterParam(event, 'id') || '')
  const mapId = String(getRouterParam(event, 'mapId') || '')
  const body = (await readBody(event).catch(() => ({}))) || {}
  const result = await placeMapToken(principal, worldId, mapId, body)
  broadcastMapVisibilityChanged(worldId, 'tokens')
  return result
})
