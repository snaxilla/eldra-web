// GET /api/auth/forgot-password/config -- PUBLIC. Lets the login page
// (app/pages/login.vue) decide whether to show a "Forgot password?" link
// at all, WITHOUT that decision ever doubling as a security gate.
//
// `enabled` here combines isPasswordRecoveryEnabled() (the real feature
// flag) AND isMailerConfigured() (no point showing a link that would send
// mail nothing can deliver) -- but this combination is used ONLY for link
// visibility. Every actual mutating/reading route under
// server/api/auth/forgot-password.post.ts and
// server/api/auth/reset-password/[token]/** checks
// isPasswordRecoveryEnabled() alone as its own security gate, never this
// endpoint's result and never isMailerConfigured() on its own -- see
// server/utils/password-reset.ts's own header for why the two flags must
// never be conflated.
import { defineEventHandler } from 'h3'
import { isMailerConfigured } from '../../../utils/mailer'
import { isPasswordRecoveryEnabled } from '../../../utils/password-reset'

export default defineEventHandler(() => {
  return { enabled: isPasswordRecoveryEnabled() && isMailerConfigured() }
})
