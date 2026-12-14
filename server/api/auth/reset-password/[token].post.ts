// POST /api/auth/reset-password/:token -- PUBLIC. The one mutating step:
// consumes the reset link and sets a new password, via
// server/utils/password-reset.ts's confirmPasswordReset (the full 8-step
// sequence -- fence acquire, session revoke, address re-verification,
// provider write, conditional fence release, sibling invalidation).
import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { confirmPasswordReset, isPasswordRecoveryEnabled } from '../../../utils/password-reset'

const STATUS_BY_REASON: Record<string, number> = {
  'invalid-input': 400,
  'not-found': 404,
  'already-used': 410,
  expired: 410,
  'account-blocked': 409,
  'reset-in-progress': 409,
  'email-changed': 409,
  error: 500
}

export default defineEventHandler(async (event) => {
  if (!isPasswordRecoveryEnabled()) {
    throw createError({ statusCode: 503, statusMessage: 'Password recovery is not yet enabled on this server' })
  }

  const token = getRouterParam(event, 'token') || ''
  if (!token) {
    throw createError({ statusCode: 404, statusMessage: 'This reset link is not valid.', data: { reason: 'not-found' } })
  }

  const body = await readBody(event).catch(() => ({}))
  const password = typeof body?.password === 'string' ? body.password : ''
  const passwordConfirmation = typeof body?.passwordConfirmation === 'string' ? body.passwordConfirmation : ''

  const result = await confirmPasswordReset(token, password, passwordConfirmation)
  if (!result.ok) {
    throw createError({ statusCode: STATUS_BY_REASON[result.reason] ?? 400, statusMessage: result.message, data: { reason: result.reason } })
  }

  return { ok: true }
})
