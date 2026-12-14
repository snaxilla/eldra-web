// GET /api/auth/reset-password/:token -- PUBLIC preview. Never mutates,
// never consumes the link -- opening the emailed link only ever previews
// the form; submitting it (the POST route alongside this one) is what
// actually resets the password. Mirrors
// server/api/invitations/[token].get.ts's own "always 200-shaped, never a
// 404" convention exactly.
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { getResetPreview, isPasswordRecoveryEnabled } from '../../../utils/password-reset'

export default defineEventHandler(async (event) => {
  if (!isPasswordRecoveryEnabled()) {
    throw createError({ statusCode: 503, statusMessage: 'Password recovery is not yet enabled on this server' })
  }

  const token = getRouterParam(event, 'token') || ''
  if (!token) {
    return { valid: false, reason: 'not-found' }
  }

  return await getResetPreview(token)
})
