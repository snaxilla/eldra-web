// Shared Campaign/Party authorization policy -- Campaigns & Parties
// foundation. Mirrors character-authorization.ts's own `isCharacterManager`
// shape: Owner/GM manage everything in their World; everyone else's access
// is a membership-row question, never a capability.
//
// THE POLICY:
//   - World Owner/GM (`world.campaign.manage`) -- create/edit/archive any
//     Campaign or Party in their World, manage any roster, place any
//     character. Read access to every Campaign in the World, active or
//     archived.
//   - Anyone else holding `world.read` in the World -- read-only access to
//     a Campaign ONLY if they hold a CURRENT (`status: 'active'`)
//     campaign_memberships row for it. No capability grants this; it is a
//     membership fact, checked live against the real row, never cached on
//     the Principal.
//   - No one may write (create/edit/archive/roster/placement) without
//     `world.campaign.manage` -- there is no "Campaign GM" sub-role in this
//     slice (brief: "do not add Campaign-specific GM permissions").
import { createError } from 'h3'
import type { Principal } from './authorization'
import { can, requireCapability } from './authorization'

export function isCampaignManager(principal: Principal | null, worldId: string | number): boolean {
  return can(principal, 'world.campaign.manage', { kind: 'world', worldId: String(worldId) })
}

export function requireCampaignManager(principal: Principal | null, worldId: string | number): void {
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.campaign.manage', { kind: 'world', worldId: String(worldId) })
}

// Base World-level gate every Campaign/Party route needs before it even
// looks at a specific Campaign: the Principal must exist and hold
// `world.read` in this World. Does NOT decide whether they may read this
// particular Campaign -- see isCampaignManager / the caller's own
// membership check for that.
export function requireWorldReadAccess(principal: Principal | null, worldId: string | number): void {
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.read', { kind: 'world', worldId: String(worldId) })
}
