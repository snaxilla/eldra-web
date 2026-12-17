// PATCH /api/worlds/:id/campaigns/:campaignId/parties/:partyId -- edit
// name/description. Owner/GM only.
import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { requireCampaignManager } from '../../../../../../utils/campaign-authorization'
import { updateParty } from '../../../../../../utils/parties'

export default defineEventHandler(async (event) => {
  const worldId = getRouterParam(event, 'id') || ''
  const campaignId = getRouterParam(event, 'campaignId') || ''
  const partyId = getRouterParam(event, 'partyId') || ''
  if (!worldId || !campaignId || !partyId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id, campaign id, or party id' })
  }

  const principal = event.context.principal ?? null
  requireCampaignManager(principal, worldId)

  const body = await readBody(event).catch(() => ({}))
  const party = await updateParty(worldId, campaignId, partyId, { name: body?.name, description: body?.description })

  return { party }
})
