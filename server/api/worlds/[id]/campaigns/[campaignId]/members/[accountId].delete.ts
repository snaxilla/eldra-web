// DELETE /api/worlds/:id/campaigns/:campaignId/members/:accountId -- soft-
// removes a Campaign member and ends their owned characters' active
// placements in this Campaign. Owner/GM only.
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { requireCampaignManager } from '../../../../../../utils/campaign-authorization'
import { removeCampaignMember } from '../../../../../../utils/campaigns'

export default defineEventHandler(async (event) => {
  const worldId = getRouterParam(event, 'id') || ''
  const campaignId = getRouterParam(event, 'campaignId') || ''
  const accountId = getRouterParam(event, 'accountId') || ''
  if (!worldId || !campaignId || !accountId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id, campaign id, or account id' })
  }

  const principal = event.context.principal ?? null
  requireCampaignManager(principal, worldId)

  await removeCampaignMember(worldId, campaignId, accountId, principal!.accountId)
  return { removed: true }
})
