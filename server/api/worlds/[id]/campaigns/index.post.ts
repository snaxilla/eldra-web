// POST /api/worlds/:id/campaigns -- create a Campaign. Owner/GM only.
import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { requireCampaignManager } from '../../../../utils/campaign-authorization'
import { createCampaign } from '../../../../utils/campaigns'

export default defineEventHandler(async (event) => {
  const worldId = getRouterParam(event, 'id') || ''
  if (!worldId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id' })
  }

  const principal = event.context.principal ?? null
  requireCampaignManager(principal, worldId)

  const body = await readBody(event).catch(() => ({}))
  const campaign = await createCampaign(worldId, { name: body?.name, description: body?.description }, principal!.accountId)

  return { campaign }
})
