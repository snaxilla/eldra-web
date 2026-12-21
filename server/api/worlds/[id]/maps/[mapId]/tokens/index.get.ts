// Map tokens this viewer may see, with what they may do to each.
import { listMapTokens } from '../../../../../../utils/map-tokens'

export default defineEventHandler(async (event) => {
  const principal = event.context.principal ?? null
  const worldId = String(getRouterParam(event, 'id') || '')
  const mapId = String(getRouterParam(event, 'mapId') || '')
  return { tokens: await listMapTokens(principal, worldId, mapId) }
})
