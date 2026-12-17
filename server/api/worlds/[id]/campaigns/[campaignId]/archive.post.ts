// POST /api/worlds/:id/campaigns/:campaignId/archive -- Owner/GM only.
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { requireCampaignManager } from '../../../../../utils/campaign-authorization'
import { archiveCampaign } from '../../../../../utils/campaigns'

export default defineEventHandler(async (event) => {
  const worldId = getRouterParam(event, 'id') || ''
  const campaignId = getRouterParam(event, 'campaignId') || ''
  if (!worldId || !campaignId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id or campaign id' })
  }

  const principal = event.context.principal ?? null
  requireCampaignManager(principal, worldId)

  const campaign = await archiveCampaign(worldId, campaignId, principal!.accountId)
  return { campaign }
})
