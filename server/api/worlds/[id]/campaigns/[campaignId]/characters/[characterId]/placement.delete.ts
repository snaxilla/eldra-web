// DELETE .../campaigns/:campaignId/characters/:characterId/placement --
// unassign a character from this Campaign (ends its active placement
// span). Owner/GM only.
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { requireCampaignManager } from '../../../../../../../utils/campaign-authorization'
import { unassignCharacterPlacement } from '../../../../../../../utils/character-campaign-placements'

export default defineEventHandler(async (event) => {
  const worldId = getRouterParam(event, 'id') || ''
  const campaignId = getRouterParam(event, 'campaignId') || ''
  const characterId = getRouterParam(event, 'characterId') || ''
  if (!worldId || !campaignId || !characterId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id, campaign id, or character id' })
  }

  const principal = event.context.principal ?? null
  requireCampaignManager(principal, worldId)

  await unassignCharacterPlacement(worldId, characterId, principal!.accountId, {
    reason: 'unassigned',
    expectedCampaignId: campaignId
  })

  return { unassigned: true }
})
