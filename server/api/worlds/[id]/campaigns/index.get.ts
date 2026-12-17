// GET /api/worlds/:id/campaigns -- list Campaigns in this World.
//
// Owner/GM (world.campaign.manage) see every Campaign, active or archived.
// Everyone else holding world.read sees only the Campaigns where they hold
// a CURRENT (active) campaign_memberships row -- "Other members see their
// own Campaigns with read-only controls."
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { requireWorldReadAccess, isCampaignManager } from '../../../../utils/campaign-authorization'
import { listActiveCampaignMembershipsForAccount, listCampaignsForWorld } from '../../../../utils/campaigns'

export default defineEventHandler(async (event) => {
  const worldId = getRouterParam(event, 'id') || ''
  if (!worldId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id' })
  }

  const principal = event.context.principal ?? null
  requireWorldReadAccess(principal, worldId)

  const allCampaigns = await listCampaignsForWorld(worldId)

  if (isCampaignManager(principal, worldId)) {
    return { campaigns: allCampaigns, isManager: true }
  }

  const memberships = await listActiveCampaignMembershipsForAccount(worldId, principal!.accountId)
  const myCampaignIds = new Set(memberships.map((m) => m.campaignId))

  return {
    campaigns: allCampaigns.filter((campaign) => myCampaignIds.has(campaign.id)),
    isManager: false
  }
})
