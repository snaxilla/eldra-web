// Change one enemy placement's health. Owner/GM only. Carries a requestId so a
// retry is never applied twice. Thin: parse -> service -> return.
import { applyEnemyTokenHealth } from '../../../../../../../utils/map-tokens'

export default defineEventHandler(async (event) => {
  const body = (await readBody(event).catch(() => ({}))) || {}
  const result = await applyEnemyTokenHealth(
    event.context.principal ?? null,
    String(getRouterParam(event, 'id') || ''),
    String(getRouterParam(event, 'mapId') || ''),
    String(getRouterParam(event, 'tokenId') || ''),
    body
  )
  setHeader(event, 'Cache-Control', 'private, no-store')
  return result
})
