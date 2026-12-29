// POST /api/invitations/link/register -- invite-gated Account creation for
// the holder of an open invite link. Body `{ token, displayName, email,
// password, passwordConfirmation }`. NOT open registration: a missing,
// revoked, expired or full link refuses. It creates the Account only -- no
// membership, no join use consumed, no session; the client signs in with the
// normal login and then presses Join.
import { createError, defineEventHandler, getRequestIP, readBody, setResponseHeader } from 'h3'
import { resolveAuthenticatedAccount } from '../../../utils/authorization'
import { takeInviteRegistrationAttempt } from '../../../utils/invite-rate-limit'
import { isInvitationsEnabled } from '../../../utils/world-invitations'
import { registerViaInviteLink } from '../../../utils/world-invite-links'

const STATUS_BY_REASON: Record<string, number> = {
  'not-found': 404,
  expired: 410,
  revoked: 410,
  exhausted: 410,
  unavailable: 410,
  'invalid-input': 400,
  'allowance-used': 429
}

export default defineEventHandler(async (event) => {
  if (!isInvitationsEnabled()) {
    throw createError({ statusCode: 503, statusMessage: 'Player invitations are not yet enabled on this server' })
  }

  // Per-client speed bump (in-memory, per process -- see invite-rate-limit.ts).
  // The durable bound is the per-link provisioning allowance in the use case.
  const attempt = takeInviteRegistrationAttempt(getRequestIP(event) || 'unknown')
  if (!attempt.allowed) {
    setResponseHeader(event, 'Retry-After', attempt.retryAfterSeconds)
    throw createError({ statusCode: 429, statusMessage: 'Too many sign-up attempts. Please wait a few minutes and try again.', data: { reason: 'rate-limited' } })
  }

  if (await resolveAuthenticatedAccount(event)) {
    throw createError({ statusCode: 409, statusMessage: "You're signed in already -- join with your current account.", data: { reason: 'already-signed-in' } })
  }

  const body = await readBody(event).catch(() => ({}))
  if (typeof body?.password !== 'string' || body.password !== body?.passwordConfirmation) {
    throw createError({ statusCode: 400, statusMessage: 'Password and confirmation do not match.', data: { reason: 'invalid-input' } })
  }

  const result = await registerViaInviteLink(typeof body?.token === 'string' ? body.token : '', body)
  if (!result.ok) {
    throw createError({ statusCode: STATUS_BY_REASON[result.reason] ?? 400, statusMessage: result.message, data: { reason: result.reason } })
  }

  return { ok: true, email: result.email }
})
