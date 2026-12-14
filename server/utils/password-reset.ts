// Password Recovery for Invited Players -- orchestration. See the approved
// plan for the full design; this module is the "everything except the
// atomic fence transitions" layer (request/preview/confirm), mirroring
// server/utils/world-invitations.ts's own split against
// world-invitation-atomic.ts exactly.
//
// PRODUCTION KILL SWITCH. `isPasswordRecoveryEnabled()` gates every route
// under server/api/auth/forgot-password** and server/api/auth/reset-password/**.
// Default off, independent of `isMailerConfigured()` -- SMTP being
// configured controls only the login page's link visibility, never this
// flag. See CLAUDE.md-equivalent reasoning in world-invitations.ts's own
// header for why both this flag and INVITATIONS_ENABLED must stay off
// until the Directus-role rollout gate (see the plan's "Rollout gate"
// section) is verified.
//
// "VERIFIED EMAIL" IS NOT "HAS AN EMAIL". Eligibility requires
// `eldra_accounts.email_verified_at` to be set (the one event this
// codebase treats as proof of inbox control -- completing invitation
// acceptance, see eldra-accounts.ts's own header) AND the CURRENTLY
// requested address to still match `verified_email` -- not merely that the
// flag was once set. This is re-checked a second time at confirm, against
// the Directus user's own CURRENT email, since the gap between request and
// confirm is exactly where an address change could otherwise slip through.
//
// ANTI-ENUMERATION. requestPasswordReset returns void and NEVER throws for
// an ordinary ineligible outcome (unknown email, no account, not verified,
// address mismatch, blocked, rate-limited) -- every one of those produces
// the identical generic response at the route layer. A persistence failure
// is logged and swallowed for the same reason: even an infrastructure
// outage must not produce an observably different response shape.
import { createError } from 'h3'
import { createHash, randomBytes } from 'node:crypto'
import { directusServiceRequest } from './directus'
import { getAccountById, lookupActiveAccountsForIdentities } from './eldra-accounts'
import { revokeAllLocalSessionsForAccount } from './local-sessions'
import { sendPasswordResetEmail } from './mailer'
import { acquireFenceAndConsumeTokenAtomic, blockAccountReset, invalidateSiblingTokensAtomic, releaseAccountResetFence } from './password-reset-atomic'

const TOKENS_COLLECTION = 'eldra_password_reset_tokens'
const TOKEN_FIELDS = 'id,account_id,directus_user_id,email,token_hash,created_at,expires_at,used_at,requested_ip'

const RESET_TOKEN_TTL_MS = 30 * 60 * 1000 // 30 minutes
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000 // 15 minutes
const RATE_LIMIT_MAX_REQUESTS = 3
const MIN_PASSWORD_LENGTH = 8

export function isPasswordRecoveryEnabled(): boolean {
  return process.env.PASSWORD_RECOVERY_ENABLED === 'true'
}

function hashToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex')
}

function generateRawToken(): string {
  return randomBytes(32).toString('base64url')
}

export function normalizeResetEmail(raw: string): string {
  return String(raw ?? '').trim().toLowerCase()
}

function isValidEmailShape(email: string): boolean {
  // Same deliberately-permissive courtesy check world-invitations.ts's own
  // isValidEmail uses -- Directus's own /users validator is the real
  // authority.
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
}

// ---------------------------------------------------------------------------
// THE ERROR BOUNDARY for eldra_password_reset_tokens -- mirrors
// world-invitations.ts's own invitationStoreRequest/invitationStoreError.
// ---------------------------------------------------------------------------
const TOKEN_STORE_UNAVAILABLE = 'Password reset store unavailable'

function passwordResetStoreError(operation: string, error: any): never {
  const status = error?.response?.status ?? error?.statusCode ?? error?.status ?? 'unknown'
  const directusMessage =
    error?.data?.errors?.[0]?.message ??
    error?.response?._data?.errors?.[0]?.message ??
    error?.message ??
    String(error)

  console.error(
    `[password-reset] password reset store request failed (operation=${operation}, status=${status}): ${directusMessage}`,
    error
  )

  throw createError({ statusCode: 503, statusMessage: TOKEN_STORE_UNAVAILABLE })
}

async function passwordResetStoreRequest(operation: string, path: string, options: any): Promise<any> {
  try {
    return await directusServiceRequest(path, options)
  } catch (error: any) {
    passwordResetStoreError(operation, error)
  }
}

async function findDirectusUserByEmail(email: string): Promise<{ id: string; email: string } | null> {
  const res: any = await directusServiceRequest('/users', {
    method: 'GET',
    query: { filter: { email: { _eq: email } }, limit: 1, fields: 'id,email' }
  })
  const row = Array.isArray(res?.data) ? res.data[0] : null
  return row ? { id: String(row.id), email: String(row.email ?? '') } : null
}

async function getDirectusUserEmail(directusUserId: string): Promise<string | null> {
  const res: any = await directusServiceRequest(`/users/${directusUserId}`, {
    method: 'GET',
    query: { fields: 'id,email' }
  })
  const row = res?.data ?? res
  return row?.email ? String(row.email) : null
}

async function setDirectusUserPassword(directusUserId: string, password: string): Promise<void> {
  await directusServiceRequest(`/users/${directusUserId}`, {
    method: 'PATCH',
    body: { password }
  })
}

async function findTokenRowByHash(tokenHash: string): Promise<any | null> {
  const res: any = await passwordResetStoreRequest('findTokenRowByHash', `/items/${TOKENS_COLLECTION}`, {
    method: 'GET',
    query: { filter: { token_hash: { _eq: tokenHash } }, limit: 1, fields: TOKEN_FIELDS }
  })
  return Array.isArray(res?.data) ? (res.data[0] ?? null) : null
}

async function createTokenRow(input: {
  accountId: string
  directusUserId: string
  email: string
  tokenHash: string
  createdAt: Date
  expiresAt: Date
  requestedIp: string | null
}): Promise<void> {
  await passwordResetStoreRequest('createTokenRow', `/items/${TOKENS_COLLECTION}`, {
    method: 'POST',
    body: {
      account_id: input.accountId,
      directus_user_id: input.directusUserId,
      email: input.email,
      token_hash: input.tokenHash,
      created_at: input.createdAt.toISOString(),
      expires_at: input.expiresAt.toISOString(),
      requested_ip: input.requestedIp
    }
  })
}

async function countRecentTokensForAccount(accountId: string, windowMs: number): Promise<number> {
  const since = new Date(Date.now() - windowMs).toISOString()
  const res: any = await passwordResetStoreRequest('countRecentTokensForAccount', `/items/${TOKENS_COLLECTION}`, {
    method: 'GET',
    query: { filter: { account_id: { _eq: accountId }, created_at: { _gte: since } }, limit: -1, fields: 'id' }
  })
  return Array.isArray(res?.data) ? res.data.length : 0
}

// `useRuntimeConfig` as a bare Nitro auto-import global, matching
// world-invitations.ts's own buildAcceptUrl exactly.
function buildResetUrl(rawToken: string): string {
  const config: any = useRuntimeConfig()
  const base = String(process.env.APP_BASE_URL || config?.public?.appBaseUrl || '').replace(/\/$/, '')
  return `${base}/reset-password/${rawToken}`
}

// ---------------------------------------------------------------------------
// requestPasswordReset -- always resolves, never throws for an ordinary
// ineligible outcome. The caller (the route handler) always sends the
// identical generic message regardless of what happened here.
// ---------------------------------------------------------------------------
export async function requestPasswordReset(rawEmail: string, requestIp: string | null): Promise<void> {
  const email = normalizeResetEmail(rawEmail)
  if (!email || !isValidEmailShape(email)) return

  try {
    const user = await findDirectusUserByEmail(email)
    if (!user) return

    const accounts = await lookupActiveAccountsForIdentities('directus', [user.id])
    const account = accounts.get(user.id)
    if (!account) return

    // A stored email address alone does not qualify an account for
    // recovery -- both of these must be true, and the CURRENT requested
    // address must still match what was verified, not merely that the
    // flag was once set.
    if (!account.emailVerifiedAt || !account.verifiedEmail) return
    if (normalizeResetEmail(account.verifiedEmail) !== email) return
    if (account.resetBlockedReason) return

    const recentCount = await countRecentTokensForAccount(account.id, RATE_LIMIT_WINDOW_MS)
    if (recentCount >= RATE_LIMIT_MAX_REQUESTS) return

    const rawToken = generateRawToken()
    const now = new Date()
    const expiresAt = new Date(now.getTime() + RESET_TOKEN_TTL_MS)

    await createTokenRow({
      accountId: account.id,
      directusUserId: user.id,
      email,
      tokenHash: hashToken(rawToken),
      createdAt: now,
      expiresAt,
      requestedIp: requestIp
    })

    const resetUrl = buildResetUrl(rawToken)
    try {
      await sendPasswordResetEmail({ to: email, resetUrl })
    } catch (error) {
      // Never surfaced -- a send failure must not change the generic
      // response, and the token row still exists if the user requests
      // again (a fresh token, not a resend of this one).
      console.error('[password-reset] failed to send password reset email:', error)
    }
  } catch (error) {
    // Any store failure must not change the generic response visible to
    // the caller either -- same anti-enumeration discipline, applied to
    // infrastructure outages too.
    console.error('[password-reset] requestPasswordReset encountered an error:', error)
  }
}

// ---------------------------------------------------------------------------
// resolveRecoveryEligibilityByEmail -- the one email-based lookup
// login.post.ts must perform BEFORE calling Directus's own /auth/login, so
// a recovery-eligible account's reset_generation is captured before any
// network call that could pause long enough for a concurrent reset to
// complete underneath it. See local-sessions.ts's own header for why this
// ordering is the entire point.
//
// Returns null for anything that is not a currently-eligible account
// (unknown email, no account, never verified, or verified under a
// DIFFERENT address than the one being signed in with) -- identical to
// "this account is unaffected by password recovery," which is exactly how
// the caller must treat it: fall through to the unchanged legacy
// Directus-cookie login path.
// ---------------------------------------------------------------------------
export type RecoveryEligibility = {
  accountId: string
  directusUserId: string
  resetGeneration: number
}

export async function resolveRecoveryEligibilityByEmail(rawEmail: string): Promise<RecoveryEligibility | null> {
  const email = normalizeResetEmail(rawEmail)
  if (!email) return null

  const user = await findDirectusUserByEmail(email)
  if (!user) return null

  const accounts = await lookupActiveAccountsForIdentities('directus', [user.id])
  const account = accounts.get(user.id)
  if (!account || !account.emailVerifiedAt || !account.verifiedEmail) return null
  if (normalizeResetEmail(account.verifiedEmail) !== email) return null

  return { accountId: account.id, directusUserId: user.id, resetGeneration: account.resetGeneration }
}

// ---------------------------------------------------------------------------
// getResetPreview -- NEVER mutates. Unlike requestPasswordReset, the caller
// here already possesses a token from a real email, so an honest reason is
// not an enumeration leak -- it is the token holder learning the state of
// the link they already have.
// ---------------------------------------------------------------------------
export type ResetPreviewReason = 'not-found' | 'already-used' | 'expired' | 'account-blocked'

export type ResetPreview = { valid: true } | { valid: false; reason: ResetPreviewReason }

export async function getResetPreview(rawToken: string): Promise<ResetPreview> {
  const tokenHash = hashToken(String(rawToken ?? '').trim())
  if (!tokenHash) return { valid: false, reason: 'not-found' }

  const row = await findTokenRowByHash(tokenHash)
  if (!row) return { valid: false, reason: 'not-found' }

  if (row.used_at) return { valid: false, reason: 'already-used' }
  if (new Date(row.expires_at).getTime() <= Date.now()) return { valid: false, reason: 'expired' }

  const account = await getAccountById(String(row.account_id))
  if (account?.resetBlockedReason) return { valid: false, reason: 'account-blocked' }

  return { valid: true }
}

// ---------------------------------------------------------------------------
// confirmPasswordReset -- the full 8-step sequence from the approved plan.
// ---------------------------------------------------------------------------
export type ConfirmResetFailureReason =
  | 'invalid-input'
  | 'not-found'
  | 'already-used'
  | 'expired'
  | 'account-blocked'
  | 'reset-in-progress'
  | 'email-changed'
  | 'error'

export type ConfirmResetResult = { ok: true } | { ok: false; reason: ConfirmResetFailureReason; message: string }

function fail(reason: ConfirmResetFailureReason, message: string): ConfirmResetResult {
  return { ok: false, reason, message }
}

export async function confirmPasswordReset(rawToken: string, password: string, passwordConfirmation: string): Promise<ConfirmResetResult> {
  if (!password || password.length < MIN_PASSWORD_LENGTH) {
    return fail('invalid-input', `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
  }
  if (password !== passwordConfirmation) {
    return fail('invalid-input', 'Passwords do not match.')
  }

  const tokenHash = hashToken(String(rawToken ?? '').trim())
  if (!tokenHash) {
    return fail('not-found', 'This reset link is not valid.')
  }

  // Step 2: acquire the account-wide fence while consuming this token, in
  // one atomic transaction.
  const acquired = await acquireFenceAndConsumeTokenAtomic(tokenHash)
  if (!acquired.ok) {
    if (acquired.reason === 'persistence-unconfigured' || acquired.reason === 'persistence-failure') {
      passwordResetStoreError('confirmPasswordReset.acquireFence', new Error(acquired.message))
    }
    if (acquired.reason === 'not-found' || acquired.reason === 'already-used' || acquired.reason === 'expired' || acquired.reason === 'account-blocked' || acquired.reason === 'reset-in-progress') {
      return fail(acquired.reason, acquired.message)
    }
    return fail('error', acquired.message)
  }

  const { accountId, directusUserId, tokenId } = acquired
  void tokenId

  // Step 3: revoke every existing local session for this account BEFORE
  // any provider write -- old sessions are blocked first, regardless of
  // what happens next.
  try {
    await revokeAllLocalSessionsForAccount(accountId)
  } catch (error) {
    // A read-only step hasn't happened yet and no password write has
    // occurred -- safe to release the fence and ask for a retry rather
    // than blocking the account over a revoke-failure alone.
    await releaseAccountResetFence(accountId, tokenHash).catch(() => {})
    console.error('[password-reset] failed to revoke local sessions during confirm:', error)
    return fail('error', 'Something went wrong. Please request a new reset link.')
  }

  // Step 4: re-verify the address. Nothing uncertain has happened to the
  // password yet, so a failure or mismatch here safely releases the fence
  // rather than blocking the account.
  try {
    const account = await getAccountById(accountId)
    const currentDirectusEmail = await getDirectusUserEmail(directusUserId)

    const verifiedEmail = account?.verifiedEmail ? normalizeResetEmail(account.verifiedEmail) : null
    const directusEmail = currentDirectusEmail ? normalizeResetEmail(currentDirectusEmail) : null
    const tokenEmail = normalizeResetEmail(acquired.email)

    if (!verifiedEmail || !directusEmail || verifiedEmail !== directusEmail || verifiedEmail !== tokenEmail) {
      await releaseAccountResetFence(accountId, tokenHash)
      return fail('email-changed', 'The email on this account has changed since this link was issued. Request a new reset link once your email is verified again.')
    }
  } catch (error) {
    await releaseAccountResetFence(accountId, tokenHash).catch(() => {})
    console.error('[password-reset] failed to re-verify address during confirm:', error)
    return fail('error', 'Something went wrong. Please request a new reset link.')
  }

  // Step 5: the provider password write. Any thrown error here is an
  // UNCERTAIN outcome -- the write may or may not have landed on
  // Directus's side -- so this blocks the account rather than releasing
  // the fence. See password-reset-atomic.ts's own header for why.
  try {
    await setDirectusUserPassword(directusUserId, password)
  } catch (error: any) {
    const directusMessage = String(error?.data?.errors?.[0]?.message ?? error?.message ?? 'unknown error')
    await blockAccountReset(accountId, tokenHash, `Password write failed with an uncertain outcome (${directusMessage}) -- the write may or may not have landed.`).catch((blockError) => {
      console.error('[password-reset] failed to flag account blocked after an uncertain password write:', blockError)
    })
    return fail('error', 'This needs administrator review before you can reset your password.')
  }

  // Step 6: release the fence, conditionally. A 0-row result means an
  // observer blocked this account while the write above was in flight --
  // this attempt must not report success or clear that block, even though
  // its own write may have actually landed.
  const released = await releaseAccountResetFence(accountId, tokenHash)
  if (!released.ok) {
    return fail('error', 'This needs administrator review before your new password can be confirmed as applied.')
  }

  await invalidateSiblingTokensAtomic(accountId, tokenHash).catch((error) => {
    console.error('[password-reset] failed to invalidate sibling tokens after a successful reset:', error)
  })

  return { ok: true }
}
