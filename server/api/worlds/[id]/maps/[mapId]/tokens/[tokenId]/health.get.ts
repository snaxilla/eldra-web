// One enemy placement's own health. Owner/GM only; never part of a token view.
import { getEnemyTokenHealth } from '../../../../../../../utils/map-tokens'

export default defineEventHandler(async (event) => {
  const health = await getEnemyTokenHealth(
    event.context.principal ?? null,
    String(getRouterParam(event, 'id') || ''),
    String(getRouterParam(event, 'mapId') || ''),
    String(getRouterParam(event, 'tokenId') || '')
  )
  setHeader(event, 'Cache-Control', 'private, no-store')
  return { health }
})
