// GET /api/invitations/:token -- PUBLIC preview. Never mutates, never
// requires authentication. Opening the emailed link only ever previews --
// it never consumes the invite or grants membership by itself. Always
// 200-shaped (`{valid, reason?}` or `{valid:true, worldName, email,
// role}`), never a 404 -- an unknown/retired/expired/revoked/needs_review
// token and an already-accepted token are all ordinary, distinguishable
// outcomes, not errors. Player Onboarding Pass 2 (Email Invite Flow).
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { getInvitationPreview, isInvitationsEnabled } from '../../utils/world-invitations'

export default defineEventHandler(async (event) => {
  if (!isInvitationsEnabled()) {
    throw createError({ statusCode: 503, statusMessage: 'Player invitations are not yet enabled on this server' })
  }

  const token = getRouterParam(event, 'token') || ''
  if (!token) {
    return { valid: false, reason: 'not-found' }
  }

  return await getInvitationPreview(token)
})
