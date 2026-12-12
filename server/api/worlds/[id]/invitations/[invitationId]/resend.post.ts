// POST /api/worlds/:id/invitations/:invitationId/resend -- rotates the
// invite's token and re-sends the email. Only resendable while `issued`
// (see resendInvitationAtomic's own gating) -- a `claimed` invite is
// mid-accept and cannot be invalidated out from under it; a `needs_review`
// row must be resolved via the admin procedure (check both tables) rather
// than resent, since a revoke/reissue here would not undo a write that
// already landed. Player Onboarding Pass 2 (Email Invite Flow).
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { requireCapability } from '../../../../../utils/authorization'
import { isInvitationsEnabled, resendInvitation } from '../../../../../utils/world-invitations'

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

  const { invitation } = await resendInvitation(invitationId, worldId)
  return { invitation }
})
