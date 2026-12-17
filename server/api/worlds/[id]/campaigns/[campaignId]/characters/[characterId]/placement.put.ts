// PUT .../campaigns/:campaignId/characters/:characterId/placement --
// assign or move a character into this Campaign, optionally into a Party
// (`body.partyId`, or null/omitted for unpartied). Owner/GM only -- this is
// the one explicit entry point for every placement change; nothing places
// a character implicitly.
import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { requireCampaignManager } from '../../../../../../../utils/campaign-authorization'
import { assignCharacterPlacement } from '../../../../../../../utils/character-campaign-placements'

export default defineEventHandler(async (event) => {
  const worldId = getRouterParam(event, 'id') || ''
  const campaignId = getRouterParam(event, 'campaignId') || ''
  const characterId = getRouterParam(event, 'characterId') || ''
  if (!worldId || !campaignId || !characterId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id, campaign id, or character id' })
  }

  const principal = event.context.principal ?? null
  requireCampaignManager(principal, worldId)

  const body = await readBody(event).catch(() => ({}))
  const partyId = typeof body?.partyId === 'string' && body.partyId.trim() ? body.partyId.trim() : null

  const result = await assignCharacterPlacement(worldId, characterId, campaignId, partyId, principal!.accountId)
  return result
})
