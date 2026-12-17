// Pure helper behind Campaign/Party management UI gating -- mirrors
// world-timeline-eligibility.ts's own shape. One capability covers every
// Campaign/Party write (create/edit/archive/roster/placement) --
// server/utils/campaign-authorization.ts's requireCampaignManager, used
// by every server/api/worlds/[id]/campaigns/** route.
export function canManageWorldCampaigns(capabilities: unknown): boolean {
  return Array.isArray(capabilities) && capabilities.includes('world.campaign.manage')
}
