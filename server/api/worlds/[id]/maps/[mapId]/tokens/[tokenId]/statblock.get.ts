// An enemy token's full stat block. Owner/GM only: a visible token never grants
// it (see map-tokens.md, "Catalogue access versus encounter-private information").
import { getEnemyTokenStatBlock } from '../../../../../../../utils/map-tokens'

export default defineEventHandler(async (event) => {
  const statBlock = await getEnemyTokenStatBlock(
    event.context.principal ?? null,
    String(getRouterParam(event, 'id') || ''),
    String(getRouterParam(event, 'mapId') || ''),
    String(getRouterParam(event, 'tokenId') || '')
  )
  setHeader(event, 'Cache-Control', 'private, no-store')
  return { statBlock }
})
