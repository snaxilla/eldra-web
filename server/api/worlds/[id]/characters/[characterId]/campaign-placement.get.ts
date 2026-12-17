// GET /api/worlds/:id/characters/:characterId/campaign-placement --
// the character's current (live-revalidated) Campaign/Party placement, for
// the character sheet's own small "Campaign: X / Party: Y" display.
//
// TWO SEPARATE AUTHORIZATION QUESTIONS, deliberately not collapsed:
//   1. May the viewer read this CHARACTER at all? (requireCharacterReadById
//      -- the existing character read-visibility policy, unchanged.)
//   2. May the viewer see WHICH Campaign it is placed in? (Campaign-level
//      authorization: manager, or an active member of THAT Campaign.)
// "Do not expose Campaign information to an otherwise-authorized sheet
// viewer who cannot access that Campaign" -- an otherwise-authorized
// reader who fails check 2 gets `{ placement: null }`, the same shape as
// "this character has no active placement at all," never a 403 that would
// itself leak "a Campaign exists here you can't see."
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { requireCharacterReadById } from '../../../../../utils/character-authorization'
import { isCampaignManager } from '../../../../../utils/campaign-authorization'
import { getCampaignById, isActiveCampaignMember } from '../../../../../utils/campaigns'
import { getPartyById } from '../../../../../utils/parties'
import { getEffectiveCharacterPlacement } from '../../../../../utils/character-campaign-placements'

export default defineEventHandler(async (event) => {
  const worldId = getRouterParam(event, 'id') || ''
  const characterId = getRouterParam(event, 'characterId') || ''
  if (!worldId || !characterId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id or character id' })
  }

  const principal = event.context.principal ?? null
  await requireCharacterReadById(principal, worldId, characterId)

  const placement = await getEffectiveCharacterPlacement(worldId, characterId)
  if (!placement) {
    return { placement: null }
  }

  const manager = isCampaignManager(principal, worldId)
  const viewerIsCampaignMember = manager || (await isActiveCampaignMember(placement.campaignId, principal!.accountId))

  if (!viewerIsCampaignMember) {
    return { placement: null }
  }

  const campaign = await getCampaignById(worldId, placement.campaignId)
  const party = placement.partyId ? await getPartyById(worldId, placement.campaignId, placement.partyId).catch(() => null) : null

  return {
    placement: {
      ...placement,
      campaignName: campaign.name,
      partyName: party?.name ?? null
    }
  }
})
