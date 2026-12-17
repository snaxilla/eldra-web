// POST .../parties/:partyId/archive -- Owner/GM only.
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { requireCampaignManager } from '../../../../../../../utils/campaign-authorization'
import { archiveParty } from '../../../../../../../utils/parties'

export default defineEventHandler(async (event) => {
  const worldId = getRouterParam(event, 'id') || ''
  const campaignId = getRouterParam(event, 'campaignId') || ''
  const partyId = getRouterParam(event, 'partyId') || ''
  if (!worldId || !campaignId || !partyId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id, campaign id, or party id' })
  }

  const principal = event.context.principal ?? null
  requireCampaignManager(principal, worldId)

  const party = await archiveParty(worldId, campaignId, partyId, principal!.accountId)
  return { party }
})
