// POST /api/auth/forgot-password -- PUBLIC. Password Recovery for Invited
// Players. ALWAYS returns the identical generic response, whether or not
// the submitted address belongs to an eligible account -- see
// server/utils/password-reset.ts's own header for the full
// anti-enumeration rationale. The ONLY thing this route itself decides is
// whether the feature is enabled at all (the real security gate) and
// whether the request body is even shaped like an email.
import { createError, defineEventHandler, getRequestIP, readBody } from 'h3'
import { isPasswordRecoveryEnabled, requestPasswordReset } from '../../utils/password-reset'

const GENERIC_MESSAGE = 'If that email address belongs to an account eligible for password recovery, a reset link has been sent.'

export default defineEventHandler(async (event) => {
  if (!isPasswordRecoveryEnabled()) {
    throw createError({ statusCode: 503, statusMessage: 'Password recovery is not yet enabled on this server' })
  }

  const body = await readBody(event).catch(() => ({}))
  const email = typeof body?.email === 'string' ? body.email : ''

  // getRequestIP is audit-only (eldra_password_reset_tokens.requested_ip) --
  // never part of any decision this route or requestPasswordReset makes.
  const ip = getRequestIP(event, { xForwardedFor: true }) ?? null

  await requestPasswordReset(email, ip)

  return { ok: true, message: GENERIC_MESSAGE }
})
