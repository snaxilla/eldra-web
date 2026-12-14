// POST /api/invitations/:token/accept -- PUBLIC. Player Onboarding Pass 2
// (Email Invite Flow). New-account-only (see world-invitations.ts's own
// "Scope narrowing" note) -- body is always `{displayName, password,
// passwordConfirmation}`.
//
// STEP 1 (this route's own job, not world-invitations.ts's): reject
// immediately if the caller already has an active session -- before any
// claim is even attempted. Never offers to create a second account for an
// already-signed-in visitor.
//
// STEPS 2-6 (redeemInvitation, world-invitations.ts): claim, acquire the
// provisioning lease, resolve/create the account, grant membership,
// finalize. See that module's own header for the full "needs_review on
// any uncertain write" design.
//
// STEP 7 (this route's own job): ONLY after redeemInvitation returns
// ok:true -- i.e. finalize has durably committed IN THIS SAME REQUEST --
// call Directus's own /auth/login with the email and the password from
// THIS request's body, then setSessionCookies. Mirrors
// server/api/auth/login.post.ts's own "cookies are set last" sequence
// exactly (that file is not modified -- this is a deliberate, small
// duplication of its login step, not a refactor into a shared helper,
// matching this codebase's own "small duplication over premature
// abstraction" convention). INVARIANT: no session is ever issued for an
// invite that is not, at this exact moment, freshly finalized by this
// request -- a needs_review outcome from redeemInvitation NEVER reaches
// this step.
//
// createError/defineEventHandler/getRouterParam/readBody are imported
// explicitly (the same reason server/middleware/authorize.ts does) so
// this route is directly unit-testable under plain Vitest.
import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { formatAccountDisplayName } from '../../../utils/accounts'
import { resolveAuthenticatedAccount } from '../../../utils/authorization'
import { DIRECTUS_ME_FIELDS, directusRequest } from '../../../utils/directus'
import { listPlatformGrants, resolveAccountForIdentity } from '../../../utils/eldra-accounts'
import { issueLocalSessionAtomic, setLocalSessionCookie } from '../../../utils/local-sessions'
import { isInvitationsEnabled, redeemInvitation } from '../../../utils/world-invitations'

// directusRequest (server/utils/directus.ts) has no generic/return type --
// every caller sees `{}` from the type checker (confirmed: login.post.ts's
// own identical `/auth/login` + `/users/me` calls hit this same gap, a
// PRE-EXISTING, unrelated repo-wide issue left untouched here). Rather than
// let this route inherit the same `Property 'data' does not exist` errors,
// this file validates its own two Directus response shapes locally -- a
// runtime-checked narrowing, not a blind `as` cast, so a response that
// doesn't actually look like the expected shape is treated as absent
// rather than silently assumed present.
function readStringField(source: unknown, field: string): string | undefined {
  if (!source || typeof source !== 'object') return undefined
  const value = (source as Record<string, unknown>)[field]
  return typeof value === 'string' ? value : undefined
}

// Directus wraps single-item responses in a `{ data: {...} }` envelope --
// unwrap it if present, otherwise use the value as-is (DIRECTUS_ME_FIELDS's
// own comment documents both callers needing this same tolerance).
function unwrapDirectusEnvelope(value: unknown): unknown {
  if (value && typeof value === 'object' && 'data' in (value as Record<string, unknown>)) {
    return (value as Record<string, unknown>).data
  }
  return value
}

const STATUS_BY_REASON: Record<string, number> = {
  'not-found': 404,
  expired: 410,
  revoked: 410,
  'already-accepted': 409,
  'needs-review': 409,
  'lease-held': 409,
  'invalid-input': 400,
  'persistence-unavailable': 503
}

export default defineEventHandler(async (event) => {
  if (!isInvitationsEnabled()) {
    throw createError({ statusCode: 503, statusMessage: 'Player invitations are not yet enabled on this server' })
  }

  const token = getRouterParam(event, 'token') || ''
  if (!token) {
    throw createError({ statusCode: 404, statusMessage: 'This invitation link is not valid.' })
  }

  // STEP 1 -- a precondition check, not a state transition; needs no
  // atomicity of its own. See world-invitations.ts's "Scope narrowing"
  // note for why this is a hard block, never an offer to create a second
  // account.
  const existingAccount = await resolveAuthenticatedAccount(event)
  if (existingAccount) {
    throw createError({
      statusCode: 409,
      statusMessage: "You're currently signed in. Sign out to accept this invitation.",
      data: { reason: 'already-signed-in' }
    })
  }

  const body = await readBody(event).catch(() => ({}))
  const displayName = typeof body?.displayName === 'string' ? body.displayName : ''
  const password = typeof body?.password === 'string' ? body.password : ''
  const passwordConfirmation = typeof body?.passwordConfirmation === 'string' ? body.passwordConfirmation : ''

  if (password !== passwordConfirmation) {
    throw createError({ statusCode: 400, statusMessage: 'Password and confirmation do not match.', data: { reason: 'invalid-input' } })
  }

  // STEPS 2-6.
  const result = await redeemInvitation(token, { displayName, password })
  if (!result.ok) {
    // `data.reason` lets the frontend (app/pages/invitations/[token].vue)
    // tell "needs administrator review -- no retry" apart from the one
    // benign "try again shortly" case (a fresh lease held by another
    // in-flight request) without parsing statusMessage text.
    throw createError({ statusCode: STATUS_BY_REASON[result.reason] ?? 400, statusMessage: result.message, data: { reason: result.reason } })
  }

  // STEP 7 -- only now, after finalize has durably committed in this same
  // request. Mirrors login.post.ts's own sequence; see this file's own
  // header for why it is duplicated here rather than shared.
  const loginResponse = await directusRequest('/auth/login', {
    method: 'POST',
    unauthenticated: true,
    body: { email: result.email, password }
  })

  const loginData = unwrapDirectusEnvelope(loginResponse)
  const accessToken = readStringField(loginData, 'access_token')
  const refreshToken = readStringField(loginData, 'refresh_token')

  if (!accessToken) {
    // Should be unreachable -- the account was just created with this
    // exact password in this same request -- but fail loudly rather than
    // silently completing acceptance with no session if it ever happens.
    throw createError({ statusCode: 500, statusMessage: 'Your invitation was accepted, but signing you in failed. Please sign in normally.' })
  }

  const me = await directusRequest(`/users/me?fields=${DIRECTUS_ME_FIELDS}`, {
    headers: { Authorization: `Bearer ${accessToken}` }
  })
  const row = unwrapDirectusEnvelope(me)
  const account = await resolveAccountForIdentity({
    provider: 'directus',
    providerSubject: readStringField(row, 'id') ?? '',
    displayName: formatAccountDisplayName(row)
  })
  const platformCapabilities = await listPlatformGrants(account.id)

  // Password Recovery for Invited Players: redeemInvitation's own
  // fresh-account-creation branch already called markAccountEmailVerified
  // for this exact account (world-invitations.ts), so this account is
  // recovery-eligible from the moment it exists. It therefore never
  // receives the legacy eldra_session/eldra_refresh cookies -- only the
  // local-session cookie, same as an ordinary recovery-eligible login
  // (server/api/auth/login.post.ts). No fence/generation race to close
  // here, unlike that route: this account is brand new in this same
  // request, so its reset_generation is exactly what was just resolved,
  // not a value that could have gone stale during this handler's own run.
  const issued = await issueLocalSessionAtomic(account.id, account.resetGeneration, accessToken, refreshToken ?? null)
  if (!issued.ok) {
    // Should be unreachable -- a brand-new account, resolved moments ago
    // in this same request, cannot already be mid-reset or blocked -- but
    // fail loudly rather than silently completing acceptance with no
    // session if it ever happens.
    throw createError({ statusCode: 500, statusMessage: 'Your invitation was accepted, but signing you in failed. Please sign in normally.' })
  }
  setLocalSessionCookie(event, issued.token, issued.expiresAt)

  return {
    ok: true,
    worldId: result.worldId,
    role: result.role,
    accountId: account.id,
    platformCapabilities
  }
})
