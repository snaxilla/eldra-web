// World Invitations orchestration -- Player Onboarding Pass 2 (Email
// Invite Flow). See the approved plan (Player Onboarding Pass 2) for the
// full design; this module is the "everything except the atomic status
// transitions" layer -- creation, listing, preview, and the full
// Acceptance and recovery sequence, which calls into
// server/utils/world-invitation-atomic.ts for every conditional write.
//
// SCOPE NARROWING (approved plan): this pass is NEW-ACCOUNT ONLY.
// `redeemInvitation` refuses outright if the caller already has an active
// session -- never offers to create a second account for someone already
// signed in, and never reuses an existing Directus account found by an
// email lookup (a coincidental email match is never evidence of anything
// -- see the "durable evidence only" rule below).
//
// PRODUCTION KILL SWITCH. `isInvitationsEnabled()` must be checked at the
// top of every route under server/api/worlds/[id]/invitations/** and
// server/api/invitations/** -- including the public preview/accept
// routes. Default off. This is a deliberate exception to not adding
// feature flags for hypothetical scenarios: password recovery and the
// Map/Layer-Object visibility gap must both be verified before any real
// invite goes out, and "don't deploy it yet" is not sufficient once this
// code ships in the same artifact as everything else.
import { createError } from 'h3'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { directusServiceRequest } from './directus'
import { markAccountEmailVerified, resolveAccountForIdentity } from './eldra-accounts'
import { sendInvitationEmail } from './mailer'
import { getWorldById } from './worlds'
import {
  acquireProvisioningLeaseAtomic,
  claimInvitationAtomic,
  flagStaleProvisioningAtomic,
  grantMembershipAndFinalizeInvitationAtomic,
  markInvitationNeedsReviewAtomic,
  recordAcceptingAccountAtomic,
  resendInvitationAtomic,
  revokeInvitationAtomic
} from './world-invitation-atomic'

const COLLECTION = 'world_invitations'
const INVITATION_FIELDS =
  'id,world_id,email,role,status,token_hash,invited_by_account_id,accepting_account_id,' +
  'processing_attempt_id,processing_started_at,review_reason,created_at,updated_at,expires_at,' +
  'claimed_at,accepted_at,revoked_at'

// 7 days -- matches eldra-sessions.ts's own refresh-cookie lifetime.
const INVITATION_TTL_SECONDS = 60 * 60 * 24 * 7
export const MIN_PASSWORD_LENGTH = 8

export function isInvitationsEnabled(): boolean {
  return process.env.INVITATIONS_ENABLED === 'true'
}

export function hashToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex')
}

export function generateRawToken(): string {
  return randomBytes(32).toString('base64url')
}

export function normalizeInvitationEmail(raw: string): string {
  return String(raw ?? '').trim().toLowerCase()
}

export function isValidEmail(email: string): boolean {
  // Deliberately permissive -- the real validation that matters is
  // Directus's own /users email-format check at account-creation time
  // (players.ts's own header documents this same division). This is only
  // a courtesy pre-check so a GM gets an immediate 400 for an obviously
  // malformed address rather than a confusing failure after an email is
  // already queued to send.
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
}

// ---------------------------------------------------------------------------
// THE ERROR BOUNDARY -- mirrors server/utils/eldra-accounts.ts's own
// identityStoreRequest/identityStoreError exactly, for the identical
// reason: an unprovisioned or inaccessible world_invitations collection
// must never leak Directus's own 403 wording to a caller.
// ---------------------------------------------------------------------------
const INVITATION_STORE_UNAVAILABLE = 'Invitation store unavailable'

function invitationStoreError(operation: string, error: any): never {
  const status = error?.response?.status ?? error?.statusCode ?? error?.status ?? 'unknown'
  const directusMessage =
    error?.data?.errors?.[0]?.message ??
    error?.response?._data?.errors?.[0]?.message ??
    error?.message ??
    String(error)

  console.error(
    `[world-invitations] invitation store request failed (operation=${operation}, status=${status}): ${directusMessage}`,
    error
  )

  throw createError({ statusCode: 503, statusMessage: INVITATION_STORE_UNAVAILABLE })
}

async function invitationStoreRequest(operation: string, path: string, options: any): Promise<any> {
  try {
    return await directusServiceRequest(path, options)
  } catch (error: any) {
    invitationStoreError(operation, error)
  }
}

export type InvitationStatus = 'issued' | 'claimed' | 'needs_review' | 'accepted' | 'revoked' | 'expired'

export type InvitationRecord = {
  id: string
  worldId: string
  email: string
  role: string
  status: InvitationStatus
  invitedByAccountId: string
  acceptingAccountId: string | null
  reviewReason: string | null
  createdAt: string
  updatedAt: string
  expiresAt: string
  claimedAt: string | null
  acceptedAt: string | null
  revokedAt: string | null
}

function isExpired(row: any, now: Date): boolean {
  return Boolean(row?.expires_at) && new Date(row.expires_at).getTime() <= now.getTime()
}

// Lazy expiry classification -- `expired` is NEVER written to the row; it
// is derived at read time from `status === 'issued' && expires_at <= now`.
// Every other status is taken at face value.
function normalizeInvitation(row: any, now: Date = new Date()): InvitationRecord {
  const rawStatus = String(row?.status ?? 'issued') as InvitationStatus
  const status: InvitationStatus = rawStatus === 'issued' && isExpired(row, now) ? 'expired' : rawStatus

  return {
    id: String(row?.id ?? ''),
    worldId: String(row?.world_id ?? ''),
    email: String(row?.email ?? ''),
    role: String(row?.role ?? 'player'),
    status,
    invitedByAccountId: String(row?.invited_by_account_id ?? ''),
    acceptingAccountId: row?.accepting_account_id ?? null,
    reviewReason: row?.review_reason ?? null,
    createdAt: String(row?.created_at ?? ''),
    updatedAt: String(row?.updated_at ?? ''),
    expiresAt: String(row?.expires_at ?? ''),
    claimedAt: row?.claimed_at ?? null,
    acceptedAt: row?.accepted_at ?? null,
    revokedAt: row?.revoked_at ?? null
  }
}

async function findActiveInvitation(worldId: string | number, email: string): Promise<InvitationRecord | null> {
  const res: any = await invitationStoreRequest('findActiveInvitation', `/items/${COLLECTION}`, {
    method: 'GET',
    query: {
      filter: {
        _and: [
          { world_id: { _eq: Number(worldId) } },
          { email: { _eq: email } },
          { status: { _in: ['issued', 'claimed'] } }
        ]
      },
      limit: -1,
      fields: INVITATION_FIELDS
    }
  })

  const rows = Array.isArray(res?.data) ? res.data : []
  const now = new Date()
  // An `issued` row that has lazily expired does not block a new invite.
  const active = rows.map((row: any) => normalizeInvitation(row, now)).find((inv: InvitationRecord) => inv.status === 'issued' || inv.status === 'claimed')
  return active ?? null
}

async function findInvitationById(invitationId: string, worldId: string | number): Promise<InvitationRecord | null> {
  const res: any = await invitationStoreRequest('findInvitationById', `/items/${COLLECTION}`, {
    method: 'GET',
    query: {
      filter: {
        _and: [{ id: { _eq: invitationId } }, { world_id: { _eq: Number(worldId) } }]
      },
      limit: 1,
      fields: INVITATION_FIELDS
    }
  })

  const row = Array.isArray(res?.data) ? res.data[0] : null
  return row ? normalizeInvitation(row) : null
}

async function findInvitationByTokenHash(tokenHash: string): Promise<{ row: any; invitation: InvitationRecord } | null> {
  const res: any = await invitationStoreRequest('findInvitationByTokenHash', `/items/${COLLECTION}`, {
    method: 'GET',
    query: {
      filter: { token_hash: { _eq: tokenHash } },
      limit: 1,
      fields: INVITATION_FIELDS
    }
  })

  const row = Array.isArray(res?.data) ? res.data[0] : null
  return row ? { row, invitation: normalizeInvitation(row) } : null
}

// ---------------------------------------------------------------------------
// createInvitation / resendInvitation / revokeInvitation / list -- the GM
// panel's own operations. The actual row create/read uses the ordinary
// service-token Directus REST client (no conditional transition
// involved); resend/revoke delegate their conditional UPDATE to the
// atomic module.
// ---------------------------------------------------------------------------
export type CreateInvitationResult = {
  invitation: InvitationRecord
  rawToken: string
}

// `useRuntimeConfig` as a bare Nitro auto-import global, matching
// server/utils/directus.ts's own convention -- see mailer.ts's
// readSmtpEnv for the identical reasoning.
export function buildAcceptUrl(rawToken: string): string {
  const config: any = useRuntimeConfig()
  const base = String(process.env.APP_BASE_URL || config?.public?.appBaseUrl || '').replace(/\/$/, '')
  return `${base}/invitations/${rawToken}`
}

// Shared by createInvitation and resendInvitation -- a send failure here
// is surfaced to the GM as a clear, retryable error (this task's own
// "verify a send failure is visible to the GM and can be retried"
// requirement). The invitation ROW is never rolled back on a send
// failure -- the token is already durably stored, and "resend" (which
// rotates the token) is the retry path, not re-running create.
async function sendInvitationEmailForInvitation(worldId: string | number, email: string, rawToken: string): Promise<void> {
  const world = await getWorldById(worldId)
  const worldName = world?.name ?? `World ${worldId}`
  const acceptUrl = buildAcceptUrl(rawToken)

  try {
    await sendInvitationEmail({ to: email, worldName, acceptUrl })
  } catch (error: any) {
    throw createError({
      statusCode: 502,
      statusMessage: `The invitation was saved, but the email could not be sent (${error?.message ?? 'unknown error'}). Use Resend to try again.`
    })
  }
}

export async function createInvitation(worldId: string | number, rawEmail: string, invitedByAccountId: string): Promise<CreateInvitationResult> {
  const email = normalizeInvitationEmail(rawEmail)
  if (!email || !isValidEmail(email)) {
    throw createError({ statusCode: 400, statusMessage: 'A valid email address is required' })
  }

  const existingActive = await findActiveInvitation(worldId, email)
  if (existingActive) {
    throw createError({ statusCode: 409, statusMessage: `An active invitation already exists for ${email} in this world` })
  }

  const rawToken = generateRawToken()
  const now = new Date()
  const expiresAt = new Date(now.getTime() + INVITATION_TTL_SECONDS * 1000)

  const res: any = await invitationStoreRequest('createInvitation', `/items/${COLLECTION}`, {
    method: 'POST',
    query: { fields: INVITATION_FIELDS },
    body: {
      world_id: Number(worldId),
      email,
      role: 'player',
      status: 'issued',
      token_hash: hashToken(rawToken),
      invited_by_account_id: invitedByAccountId,
      created_at: now.toISOString(),
      updated_at: now.toISOString(),
      expires_at: expiresAt.toISOString()
    }
  })

  const invitation = normalizeInvitation(res?.data ?? res)
  await sendInvitationEmailForInvitation(worldId, email, rawToken)

  return { invitation, rawToken }
}

export type ResendInvitationResult = {
  invitation: InvitationRecord
  rawToken: string
}

export async function resendInvitation(invitationId: string, worldId: string | number): Promise<ResendInvitationResult> {
  const existing = await findInvitationById(invitationId, worldId)
  if (!existing) {
    throw createError({ statusCode: 404, statusMessage: 'Invitation not found' })
  }

  const rawToken = generateRawToken()
  const now = new Date()
  const expiresAt = new Date(now.getTime() + INVITATION_TTL_SECONDS * 1000)

  const result = await resendInvitationAtomic(invitationId, worldId, hashToken(rawToken), expiresAt, now)
  if (!result.ok) {
    if (result.reason === 'not-found') {
      throw createError({ statusCode: 404, statusMessage: 'Invitation not found' })
    }
    if (result.reason === 'persistence-unconfigured' || result.reason === 'persistence-failure') {
      invitationStoreError('resendInvitation', new Error(result.message))
    }
    throw createError({ statusCode: 409, statusMessage: result.message })
  }

  // The OLD token is already invalidated (resendInvitationAtomic rotated
  // token_hash) regardless of whether this send succeeds -- a send
  // failure here still leaves the row resendable again (status is still
  // 'issued'), matching createInvitation's own "row persists, resend is
  // the retry path" rule.
  await sendInvitationEmailForInvitation(worldId, existing.email, rawToken)

  const refreshed = await findInvitationById(invitationId, worldId)
  return { invitation: refreshed ?? { ...existing, expiresAt: expiresAt.toISOString() }, rawToken }
}

export async function revokeInvitation(invitationId: string, worldId: string | number): Promise<InvitationRecord> {
  const existing = await findInvitationById(invitationId, worldId)
  if (!existing) {
    throw createError({ statusCode: 404, statusMessage: 'Invitation not found' })
  }

  const result = await revokeInvitationAtomic(invitationId, worldId)
  if (!result.ok) {
    if (result.reason === 'not-found') {
      throw createError({ statusCode: 404, statusMessage: 'Invitation not found' })
    }
    if (result.reason === 'persistence-unconfigured' || result.reason === 'persistence-failure') {
      invitationStoreError('revokeInvitation', new Error(result.message))
    }
    throw createError({ statusCode: 409, statusMessage: result.message })
  }

  const refreshed = await findInvitationById(invitationId, worldId)
  return refreshed ?? { ...existing, status: 'revoked' }
}

export async function listInvitationsForWorld(worldId: string | number): Promise<InvitationRecord[]> {
  const res: any = await invitationStoreRequest('listInvitationsForWorld', `/items/${COLLECTION}`, {
    method: 'GET',
    query: {
      filter: { world_id: { _eq: Number(worldId) } },
      sort: ['-created_at'],
      limit: -1,
      fields: INVITATION_FIELDS
    }
  })

  const rows = Array.isArray(res?.data) ? res.data : []
  const now = new Date()
  return rows.map((row: any) => normalizeInvitation(row, now))
}

// ---------------------------------------------------------------------------
// getInvitationPreview -- NEVER mutates. Always returns 200-shaped data
// (the caller always gets `{valid, reason?}` back, never an HTTP 404) --
// an unknown/retired/expired/revoked/needs_review token is simply
// `valid:false` with a `reason`; an already-accepted token gets its own
// distinct reason so the frontend can show "sign in instead" immediately.
// ---------------------------------------------------------------------------
export type InvitationPreviewReason = 'not-found' | 'expired' | 'revoked' | 'needs-review' | 'already-accepted'

export type InvitationPreview =
  | { valid: true; worldName: string; email: string; role: string }
  | { valid: false; reason: InvitationPreviewReason }

export async function getInvitationPreview(rawToken: string): Promise<InvitationPreview> {
  const tokenHash = hashToken(String(rawToken ?? '').trim())
  const found = await findInvitationByTokenHash(tokenHash)

  if (!found) {
    return { valid: false, reason: 'not-found' }
  }

  const { invitation } = found

  if (invitation.status === 'accepted') {
    return { valid: false, reason: 'already-accepted' }
  }
  if (invitation.status === 'revoked') {
    return { valid: false, reason: 'revoked' }
  }
  if (invitation.status === 'needs_review') {
    return { valid: false, reason: 'needs-review' }
  }
  if (invitation.status === 'expired') {
    return { valid: false, reason: 'expired' }
  }

  // 'issued' (unexpired) or 'claimed' (a legitimate in-flight/retryable
  // accept attempt) are both still a valid link to open.
  const world = await getWorldById(invitation.worldId)
  return { valid: true, worldName: world?.name ?? `World ${invitation.worldId}`, email: invitation.email, role: invitation.role }
}

// ---------------------------------------------------------------------------
// redeemInvitation -- the full Acceptance and recovery sequence. See the
// approved plan's own "Acceptance and recovery" section for the complete
// rationale; this function implements steps 2-6. Step 1 (reject if
// already signed in) and step 7 (Directus /auth/login + setSessionCookies)
// are the CALLER's job (server/api/invitations/[token]/accept.post.ts),
// matching login.post.ts's own "cookies are set last" boundary -- this
// function never issues a session itself.
// ---------------------------------------------------------------------------
export type RedeemInvitationFailureReason =
  | 'not-found'
  | 'expired'
  | 'revoked'
  | 'needs-review'
  | 'already-accepted'
  | 'lease-held'
  | 'invalid-input'
  | 'persistence-unavailable'

export type RedeemInvitationResult =
  | { ok: true; worldId: string; role: string; accountId: string; email: string }
  | { ok: false; reason: RedeemInvitationFailureReason; message: string }

export type RedeemInvitationInput = {
  displayName: string
  password: string
}

function fail(reason: RedeemInvitationFailureReason, message: string): RedeemInvitationResult {
  return { ok: false, reason, message }
}

// Best-effort flag -- used when this function finds itself in a state it
// cannot safely resolve (an uncertain write at steps 4-6). Never thrown
// further: a failure to WRITE the needs_review flag must not change what
// is reported to the caller (still needs-review), since the caller must
// never retry or guess either way.
async function tryMarkNeedsReview(tokenHash: string, attemptId: string, reviewReason: string): Promise<void> {
  try {
    await markInvitationNeedsReviewAtomic(tokenHash, attemptId, reviewReason)
  } catch (error) {
    console.error('[world-invitations] failed to flag needs_review after an uncertain write:', error)
  }
}

export async function redeemInvitation(rawToken: string, input: RedeemInvitationInput): Promise<RedeemInvitationResult> {
  const displayName = String(input?.displayName ?? '').trim()
  const password = String(input?.password ?? '')

  if (!displayName) {
    return fail('invalid-input', 'Display name is required.')
  }
  if (!password || password.length < MIN_PASSWORD_LENGTH) {
    return fail('invalid-input', `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
  }

  const tokenHash = hashToken(String(rawToken ?? '').trim())
  if (!tokenHash) {
    return fail('not-found', 'This invitation link is not valid.')
  }

  // Step 2: claim.
  const claim = await claimInvitationAtomic(tokenHash)
  if (!claim.ok) {
    if (claim.reason === 'persistence-unconfigured' || claim.reason === 'persistence-failure') {
      invitationStoreError('redeemInvitation.claim', new Error(claim.message))
    }
    return fail(claim.reason, claim.message)
  }

  const email = claim.invitation.email
  const worldId = claim.invitation.worldId

  // Step 3: acquire the provisioning lease. A fresh attemptId every call --
  // never reused across retries, so two concurrent requests for the same
  // token can never be mistaken for the same attempt.
  const attemptId = randomUUID()
  const lease = await acquireProvisioningLeaseAtomic(tokenHash, attemptId)

  if (!lease.ok) {
    if (lease.reason === 'persistence-unconfigured' || lease.reason === 'persistence-failure') {
      invitationStoreError('redeemInvitation.lease', new Error(lease.message))
    }
    if (lease.reason === 'lease-held-stale') {
      // Flag for review rather than taking over -- a timeout does not
      // prove the original holder stopped. This request performs no
      // account or membership write of its own either way.
      await flagStaleProvisioningAtomic(tokenHash, 'A provisioning attempt exceeded 60 seconds and may or may not have completed.')
      return fail('needs-review', 'This invitation needs administrator review before it can be used.')
    }
    if (lease.reason === 'lease-held-fresh') {
      return fail('lease-held', lease.message)
    }
    // 'not-found' / 'status-changed'.
    return fail(lease.reason === 'not-found' ? 'not-found' : 'needs-review', lease.message)
  }

  let accountId = lease.invitation.acceptingAccountId

  if (!accountId) {
    // Step 4: resolve the account -- only using this invitation's own
    // durable evidence (there is none yet, since acceptingAccountId was
    // null), so attempt to create a brand-new Directus user directly. No
    // pre-creation email lookup -- see the approved plan's "Scope
    // narrowing" section for why a lookup would only invite the exact
    // guess that section forbids.
    let eldraAccountId: string | null = null
    try {
      const res: any = await directusServiceRequest('/users', {
        method: 'POST',
        query: { fields: 'id,email' },
        body: {
          email,
          password,
          first_name: displayName
        }
      })
      const createdUserId = String((res?.data ?? res)?.id ?? '') || null
      if (!createdUserId) {
        throw new Error('Directus user creation returned no user id')
      }

      // world_memberships.account_id (and the invitation's own
      // accepting_account_id) is an ELDRA Account id, never a raw Directus
      // user id -- the same resolution createPlayer/login.post.ts already
      // perform for every other new Directus user. Done BEFORE recording,
      // so what gets recorded as "this invitation's own durable evidence"
      // is the real identity a later membership check will match against.
      const account = await resolveAccountForIdentity({
        provider: 'directus',
        providerSubject: createdUserId,
        displayName
      })
      eldraAccountId = account.id

      // Password Recovery for Invited Players: this is the ONE event this
      // codebase treats as "verified email" -- a human just proved control
      // of `email` by receiving and completing this invitation. Set here,
      // once, on the fresh-account-creation branch only -- never on the
      // `accepting_account_id` reuse branch below (that one implies an
      // earlier attempt already set it).
      await markAccountEmailVerified(eldraAccountId, email)
    } catch (error: any) {
      const directusMessage = String(error?.data?.errors?.[0]?.message ?? error?.message ?? '')
      const isUniqueCollision = directusMessage.toLowerCase().includes('unique')

      await tryMarkNeedsReview(
        tokenHash,
        attemptId,
        isUniqueCollision
          ? `The email ${email} already belongs to an existing account. This is never auto-reused -- an admin must check both the account and world membership before reissuing.`
          : `Account creation failed with an uncertain outcome (${directusMessage || 'unknown error'}) -- the write may or may not have landed.`
      )

      return fail('needs-review', 'This invitation needs administrator review before it can be used.')
    }

    if (!eldraAccountId) {
      await tryMarkNeedsReview(tokenHash, attemptId, 'Account resolution returned no account id -- an uncertain outcome.')
      return fail('needs-review', 'This invitation needs administrator review before it can be used.')
    }

    const recorded = await recordAcceptingAccountAtomic(tokenHash, attemptId, eldraAccountId)
    if (!recorded.ok) {
      if (recorded.reason === 'persistence-unconfigured' || recorded.reason === 'persistence-failure') {
        invitationStoreError('redeemInvitation.recordAccount', new Error(recorded.message))
      }
      // The account WAS created (eldraAccountId is real), but this
      // invitation lost its lease before the account could be recorded --
      // e.g. a concurrent observer flagged needs_review while this
      // Directus call was still in flight. Never attempt to clean up the
      // orphaned Directus user; the admin resolution procedure covers it.
      return fail('needs-review', 'This invitation needs administrator review before it can be used.')
    }

    accountId = eldraAccountId
  }

  // Steps 5+6: grant membership and finalize, together, in ONE Postgres
  // transaction (Player Onboarding Pass 3). See
  // grantMembershipAndFinalizeInvitationAtomic's own header in
  // world-invitation-atomic.ts for the full rationale -- this closes the
  // split-brain window where a membership write could land for real while
  // the invitation itself stayed needs_review. The ordinary GM "Add
  // Member" flow (addMember/membershipExists) is untouched and still used
  // for every other membership grant in the app; this call path is used
  // only here.
  const finalized = await grantMembershipAndFinalizeInvitationAtomic(tokenHash, attemptId, accountId, worldId)
  if (!finalized.ok) {
    if (finalized.reason === 'persistence-unconfigured' || finalized.reason === 'persistence-failure') {
      invitationStoreError('redeemInvitation.finalize', new Error(finalized.message))
    }
    // Including the row now being needs_review, flagged by a concurrent
    // observer while this transaction was in flight -- stop, no login, per
    // the invariant below. No membership row is left behind either (the
    // whole transaction rolled back). Best-effort flag in case it is
    // something else.
    await tryMarkNeedsReview(tokenHash, attemptId, `Finalization could not confirm acceptance (${finalized.message}) -- an uncertain outcome.`)
    return fail('needs-review', 'This invitation needs administrator review before it can be used.')
  }

  // INVARIANT: the caller (accept.post.ts) may issue a session ONLY after
  // this function returns ok:true, and only in the SAME request --
  // step 7, performed by the caller itself, mirrors login.post.ts's own
  // "cookies are set last" ordering.
  return { ok: true, worldId: finalized.worldId, role: finalized.role, accountId, email }
}
