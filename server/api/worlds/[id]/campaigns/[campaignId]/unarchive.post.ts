// POST /api/worlds/:id/campaigns/:campaignId/unarchive -- Owner/GM only.
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { requireCampaignManager } from '../../../../../utils/campaign-authorization'
import { unarchiveCampaign } from '../../../../../utils/campaigns'

export default defineEventHandler(async (event) => {
  const worldId = getRouterParam(event, 'id') || ''
  const campaignId = getRouterParam(event, 'campaignId') || ''
  if (!worldId || !campaignId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id or campaign id' })
  }

  const principal = event.context.principal ?? null
  requireCampaignManager(principal, worldId)

  const campaign = await unarchiveCampaign(worldId, campaignId)
  return { campaign }
})
