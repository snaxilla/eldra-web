// PATCH /api/worlds/:id/campaigns/:campaignId -- edit name/description.
// Owner/GM only.
import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { requireCampaignManager } from '../../../../utils/campaign-authorization'
import { updateCampaign } from '../../../../utils/campaigns'

export default defineEventHandler(async (event) => {
  const worldId = getRouterParam(event, 'id') || ''
  const campaignId = getRouterParam(event, 'campaignId') || ''
  if (!worldId || !campaignId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id or campaign id' })
  }

  const principal = event.context.principal ?? null
  requireCampaignManager(principal, worldId)

  const body = await readBody(event).catch(() => ({}))
  const campaign = await updateCampaign(worldId, campaignId, { name: body?.name, description: body?.description })

  return { campaign }
})
