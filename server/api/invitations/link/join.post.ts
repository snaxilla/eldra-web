// POST /api/invitations/link/join -- the EXPLICIT acceptance of a World
// invite link (link / QR joining). Body `{ token }` (kept out of the URL so
// it never lands in a request path log). Requires a signed-in Account: this
// path prefix is public only so a signed-out visitor can preview, so
// authentication is resolved here rather than by the authorize middleware.
// Opening or previewing a link never reaches this route.
import { createError, defineEventHandler, readBody } from 'h3'
import { resolveAuthenticatedAccount } from '../../../utils/authorization'
import { isInvitationsEnabled } from '../../../utils/world-invitations'
import { joinInviteLink } from '../../../utils/world-invite-links'

const STATUS_BY_REASON: Record<string, number> = {
  'not-found': 404,
  revoked: 410,
  expired: 410,
  exhausted: 410,
  'destination-unavailable': 409,
  'issuer-unavailable': 410,
  'account-inactive': 403
}

export default defineEventHandler(async (event) => {
  if (!isInvitationsEnabled()) {
    throw createError({ statusCode: 503, statusMessage: 'Player invitations are not yet enabled on this server' })
  }

  const account = await resolveAuthenticatedAccount(event)
  if (!account) {
    throw createError({ statusCode: 401, statusMessage: 'Sign in to join.' })
  }

  const body = await readBody(event).catch(() => ({}))
  const token = typeof body?.token === 'string' ? body.token : ''
  if (!token) {
    throw createError({ statusCode: 404, statusMessage: 'This invite link is not valid.' })
  }

  const result = await joinInviteLink(token, account.id)
  if (!result.ok) {
    throw createError({ statusCode: STATUS_BY_REASON[result.reason] ?? 400, statusMessage: result.message, data: { reason: result.reason } })
  }

  return {
    ok: true,
    alreadyAccepted: result.alreadyAccepted,
    worldId: result.worldId,
    campaignId: result.campaignId,
    partyId: result.partyId,
    // Live state: a resumed Account whose access was later removed sees
    // worldRole/campaignMember false here and is NOT re-granted anything.
    worldRole: result.worldRole,
    campaignMember: result.campaignMember
  }
})
