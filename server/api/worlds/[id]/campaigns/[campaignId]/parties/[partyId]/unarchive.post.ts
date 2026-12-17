// POST .../parties/:partyId/unarchive -- Owner/GM only.
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { requireCampaignManager } from '../../../../../../../utils/campaign-authorization'
import { unarchiveParty } from '../../../../../../../utils/parties'

export default defineEventHandler(async (event) => {
  const worldId = getRouterParam(event, 'id') || ''
  const campaignId = getRouterParam(event, 'campaignId') || ''
  const partyId = getRouterParam(event, 'partyId') || ''
  if (!worldId || !campaignId || !partyId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id, campaign id, or party id' })
  }

  const principal = event.context.principal ?? null
  requireCampaignManager(principal, worldId)

  const party = await unarchiveParty(worldId, campaignId, partyId)
  return { party }
})
