// GET /api/worlds/:id/campaigns/:campaignId -- Campaign detail: the
// Campaign itself, its Account roster, its Parties, and every active
// character placement (grouped client-side into Party sections + an
// Unpartied section).
//
// Readable by the Campaign's manager (world.campaign.manage) OR any
// CURRENT active member of this specific Campaign -- "may view Campaigns
// whose current roster includes their Account."
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { isCampaignManager, requireWorldReadAccess } from '../../../../utils/campaign-authorization'
import { getCampaignById, isActiveCampaignMember, listCampaignMembers } from '../../../../utils/campaigns'
import { listPartiesForCampaign } from '../../../../utils/parties'
import { listActivePlacementsForCampaign } from '../../../../utils/character-campaign-placements'
import { fetchCharacterVisibilityRecord } from '../../../../utils/character-assembly'
import { mayReadRecord } from '../../../../utils/record-visibility'

export default defineEventHandler(async (event) => {
  const worldId = getRouterParam(event, 'id') || ''
  const campaignId = getRouterParam(event, 'campaignId') || ''
  if (!worldId || !campaignId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id or campaign id' })
  }

  const principal = event.context.principal ?? null
  requireWorldReadAccess(principal, worldId)

  const campaign = await getCampaignById(worldId, campaignId)
  const manager = isCampaignManager(principal, worldId)

  if (!manager && !(await isActiveCampaignMember(campaign.id, principal!.accountId))) {
    // 404, not 403 -- never reveal that a Campaign exists in this World to
    // someone with no access to it, matching record-visibility.ts's own
    // "not found" convention for a private record an ordinary reader may
    // not see.
    throw createError({ statusCode: 404, statusMessage: 'Campaign not found in this world' })
  }

  const [members, parties, allCharacters] = await Promise.all([
    listCampaignMembers(campaign.id, worldId),
    listPartiesForCampaign(worldId, campaign.id),
    listActivePlacementsForCampaign(campaign.id)
  ])

  // "Do not leak a hidden character's name, portrait, ID, or other
  // identifying details through roster responses." A manager already
  // reads every character in the World regardless of visibility
  // (isCampaignManager and record-visibility.ts's own Owner/GM bypass
  // resolve to the identical {owner, gm} set here -- both derive from
  // ALL_WORLD_CAPABILITIES/GM_CAPABILITIES), so only an ordinary
  // (non-manager) active Campaign member's own view needs filtering: a
  // teammate's PRIVATE PC, owned by someone else, is excluded from the
  // roster they see exactly as it would be from any other read surface.
  const characters = manager
    ? allCharacters
    : (
        await Promise.all(
          allCharacters.map(async (character) => {
            const visibility = await fetchCharacterVisibilityRecord(worldId, character.entityId)
            return visibility && mayReadRecord(principal, visibility) ? character : null
          })
        )
      ).filter((character): character is NonNullable<typeof character> => character !== null)

  return { campaign, members, parties, characters, isManager: manager }
})
