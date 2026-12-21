// Campaign/Party contexts and the chosen one's characters, for the map rail.
import { getPartyRail } from '../../../utils/map-tokens'
import { requireWorldReadAccess } from '../../../utils/campaign-authorization'

export default defineEventHandler(async (event) => {
  const principal = event.context.principal ?? null
  const worldId = String(getRouterParam(event, 'id') || '')
  requireWorldReadAccess(principal, worldId)
  return getPartyRail(principal, worldId, String(getQuery(event).context || ''))
})
