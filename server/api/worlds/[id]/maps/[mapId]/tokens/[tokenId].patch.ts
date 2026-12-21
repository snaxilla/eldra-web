// Move, resize, rename or reveal one token. Never creates one.
import { updateMapToken } from '../../../../../../utils/map-tokens'
import { broadcastMapVisibilityChanged } from '../../../../../../utils/map-realtime-bridge'

export default defineEventHandler(async (event) => {
  const principal = event.context.principal ?? null
  const worldId = String(getRouterParam(event, 'id') || '')
  const mapId = String(getRouterParam(event, 'mapId') || '')
  const body = (await readBody(event).catch(() => ({}))) || {}
  const token = await updateMapToken(principal, worldId, mapId, String(getRouterParam(event, 'tokenId') || ''), body)
  broadcastMapVisibilityChanged(worldId, 'tokens')
  return { token }
})
