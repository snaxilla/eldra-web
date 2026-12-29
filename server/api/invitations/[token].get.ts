// GET /api/invitations/:token -- PUBLIC preview. Never mutates, never
// requires authentication. Opening the emailed link only ever previews --
// it never consumes the invite or grants membership by itself. Always
// 200-shaped (`{valid, reason?}` or `{valid:true, worldName, email,
// role}`), never a 404 -- an unknown/retired/expired/revoked/needs_review
// token and an already-accepted token are all ordinary, distinguishable
// outcomes, not errors. Player Onboarding Pass 2 (Email Invite Flow).
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { resolveAuthenticatedAccount } from '../../utils/authorization'
import { getInviteLinkPreview } from '../../utils/world-invite-links'
import { getInvitationPreview, isInvitationsEnabled } from '../../utils/world-invitations'

export default defineEventHandler(async (event) => {
  if (!isInvitationsEnabled()) {
    throw createError({ statusCode: 503, statusMessage: 'Player invitations are not yet enabled on this server' })
  }

  const token = getRouterParam(event, 'token') || ''
  if (!token) {
    return { valid: false, reason: 'not-found' }
  }

  const emailPreview = await getInvitationPreview(token)
  if (emailPreview.valid || emailPreview.reason !== 'not-found') {
    return emailPreview
  }

  // Not an email invitation: it may be a shareable invite link (link / QR
  // joining). Read-only, like everything on this route. The viewer's session
  // (if any) is only used to tell them "you already joined".
  const viewer = await resolveAuthenticatedAccount(event).catch(() => null)
  return (await getInviteLinkPreview(token, viewer?.id ?? null)) ?? emailPreview
})
