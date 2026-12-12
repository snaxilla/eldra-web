// POST /api/worlds/:id/invitations/:invitationId/revoke -- revokes an
// `issued` or `needs_review` invitation. Never `claimed`/`accepted` -- a
// claim in flight runs to completion (see revokeInvitationAtomic's own
// gating). IMPORTANT: revoking a `needs_review` row never undoes a write
// that already landed (a Directus user and/or world_memberships row may
// already exist independent of what this invitation record says) -- the
// GM admin procedure (check both tables before reissuing) is documented
// in the approved plan, not re-derived here. Player Onboarding Pass 2
// (Email Invite Flow).
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { requireCapability } from '../../../../../utils/authorization'
import { isInvitationsEnabled, revokeInvitation } from '../../../../../utils/world-invitations'

export default defineEventHandler(async (event) => {
  if (!isInvitationsEnabled()) {
    throw createError({ statusCode: 503, statusMessage: 'Player invitations are not yet enabled on this server' })
  }

  const worldId = getRouterParam(event, 'id') || ''
  const invitationId = getRouterParam(event, 'invitationId') || ''
  if (!worldId || !invitationId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id or invitation id' })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.member.invite', { kind: 'world', worldId })

  const invitation = await revokeInvitation(invitationId, worldId)
  return { invitation }
})
