// POST /api/worlds/:id/campaigns/:campaignId/members -- add an existing,
// current World member to this Campaign's roster. Owner/GM only.
import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { requireCampaignManager } from '../../../../../utils/campaign-authorization'
import { addCampaignMember } from '../../../../../utils/campaigns'

export default defineEventHandler(async (event) => {
  const worldId = getRouterParam(event, 'id') || ''
  const campaignId = getRouterParam(event, 'campaignId') || ''
  if (!worldId || !campaignId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id or campaign id' })
  }

  const principal = event.context.principal ?? null
  requireCampaignManager(principal, worldId)

  const body = await readBody(event).catch(() => ({}))
  const accountId = typeof body?.accountId === 'string' ? body.accountId.trim() : ''
  if (!accountId) {
    throw createError({ statusCode: 400, statusMessage: 'accountId is required' })
  }

  const membership = await addCampaignMember(worldId, campaignId, accountId)
  return { membership }
})
