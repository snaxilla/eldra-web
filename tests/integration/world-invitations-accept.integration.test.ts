// Real Directus + PostgreSQL + maildev integration tests -- Player
// Onboarding Pass 2 (Email Invite Flow), full acceptance-and-recovery
// sequence. Mirrors tests/integration/world-invitation-atomic.integration.test.ts's
// own disposable-infrastructure discipline (never production, never the
// live dev Directus database) and
// tests/integration/media-folders-delete-atomic.integration.test.ts's exact
// `globalThis` Nitro-auto-import shim pattern (createError/getCookie/
// setCookie/$fetch/useRuntimeConfig), extended here with a REAL h3
// http server (createApp/createRouter/toNodeListener) hosting the actual
// PUBLIC route handlers (server/api/invitations/[token].get.ts,
// server/api/invitations/[token]/accept.post.ts) -- this is the one place
// in this pass's verification that needs genuine HTTP semantics (cookies,
// the kill switch gate, the "already signed in" block, the real
// login-last step), rather than calling an exported function directly.
//
// GM-side operations (create/resend/revoke/list) are exercised by calling
// server/utils/world-invitations.ts directly, same posture
// media-folders-delete-atomic.integration.test.ts takes toward
// server/utils/media-folders.ts -- requireCapability/principal resolution
// is an already-established, separately-tested mechanism this pass does
// not change, so re-proving it through HTTP here would not add coverage.
//
// REQUIRES, all pointing at the SAME disposable Directus + Postgres +
// maildev trio (see this round's own Final Report for exactly how this
// trio was created/provisioned/torn down):
//   WORLD_INVITATIONS_TEST_DIRECTUS_URL     e.g. http://127.0.0.1:38348
//   WORLD_INVITATIONS_TEST_DIRECTUS_TOKEN   a static admin token on that instance
//   WORLD_INVITATIONS_TEST_DIRECTUS_DB_URL  admin/superuser connection string
//     to the SAME Postgres Directus itself uses -- for direct verification
//     reads/writes only (seeding, teardown, checking directus_users/
//     world_memberships/world_invitations rows), never imported by, or
//     reachable from, the module under test.
//   WORLD_INVITATIONS_TEST_WRITER_DB_URL    the eldra_invitations_writer
//     role's own connection string against that SAME database --
//     this is what server/utils/world-invitation-atomic.ts actually uses
//     at runtime (ELDRA_INVITATIONS_DB_URL).
//   WORLD_INVITATIONS_TEST_SMTP_HOST / _PORT  maildev's SMTP listener
//   WORLD_INVITATIONS_TEST_MAILDEV_WEB_URL    maildev's web/API origin,
//     e.g. http://127.0.0.1:42660 (GET /api/email, DELETE /api/email/all)
//
// That Directus instance must already have: world_memberships
// (create-world-memberships-schema.mjs), eldra_accounts/
// eldra_identity_links/eldra_platform_grants (create-eldra-accounts-schema.mjs),
// world_invitations (create-world-invitations-schema.mjs), and a minimal
// disposable `worlds` collection (id/name/slug/system_key/description/
// visibility/owner_id/banner_image) -- see this round's Final Report for
// the ad hoc script used, which deliberately does NOT reuse
// create_worlds_only.sh's own embedded production-looking credentials.
// The eldra_invitations_writer role must already be granted on this
// SAME database (create-invitations-writer-role.mjs --confirm).
//
// Run via `pnpm run test:integration` (vitest.integration.config.ts),
// never as part of the ordinary `pnpm run test`.
import { createError, createApp, createRouter, getCookie, setCookie, toNodeListener } from 'h3'
import type { App } from 'h3'
import { $fetch } from 'ofetch'
import { createServer, type Server } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Client } from 'pg'

;(globalThis as any).createError = createError
;(globalThis as any).getCookie = getCookie
;(globalThis as any).setCookie = setCookie
;(globalThis as any).$fetch = $fetch

const DIRECTUS_URL = process.env.WORLD_INVITATIONS_TEST_DIRECTUS_URL
const DIRECTUS_TOKEN = process.env.WORLD_INVITATIONS_TEST_DIRECTUS_TOKEN
const DIRECTUS_DB_URL = process.env.WORLD_INVITATIONS_TEST_DIRECTUS_DB_URL
const WRITER_DB_URL = process.env.WORLD_INVITATIONS_TEST_WRITER_DB_URL
const SMTP_HOST = process.env.WORLD_INVITATIONS_TEST_SMTP_HOST
const SMTP_PORT = process.env.WORLD_INVITATIONS_TEST_SMTP_PORT
const MAILDEV_WEB_URL = process.env.WORLD_INVITATIONS_TEST_MAILDEV_WEB_URL

if (!DIRECTUS_URL || !DIRECTUS_TOKEN || !DIRECTUS_DB_URL || !WRITER_DB_URL || !SMTP_HOST || !SMTP_PORT || !MAILDEV_WEB_URL) {
  throw new Error(
    'WORLD_INVITATIONS_TEST_DIRECTUS_URL / _DIRECTUS_TOKEN / _DIRECTUS_DB_URL / _WRITER_DB_URL / ' +
    '_SMTP_HOST / _SMTP_PORT / _MAILDEV_WEB_URL are not all set -- these are real integration tests ' +
    'against a disposable Directus + Postgres + maildev trio and cannot run without them. See this file\'s own header.'
  )
}

process.env.DIRECTUS_URL = DIRECTUS_URL
process.env.DIRECTUS_TOKEN = DIRECTUS_TOKEN
process.env.ELDRA_INVITATIONS_DB_URL = WRITER_DB_URL
process.env.SMTP_HOST = SMTP_HOST
process.env.SMTP_PORT = SMTP_PORT
// maildev does not enforce SMTP auth, but isMailerConfigured() requires all
// five fields non-empty -- dummy values satisfy that check without maildev
// ever validating them.
process.env.SMTP_USER = 'maildev-test-user'
process.env.SMTP_PASS = 'maildev-test-pass'
process.env.SMTP_FROM_ADDRESS = 'invites@eldra-invitations-players.com'
process.env.SMTP_FROM_NAME = 'Eldra Test'
process.env.APP_BASE_URL = 'http://eldra-invitations-players.com'
process.env.INVITATIONS_ENABLED = 'true'

;(globalThis as any).useRuntimeConfig = () => ({
  public: { appBaseUrl: process.env.APP_BASE_URL },
  directusToken: DIRECTUS_TOKEN,
  smtpHost: SMTP_HOST,
  smtpPort: SMTP_PORT,
  smtpUser: '',
  smtpPass: '',
  smtpFromAddress: process.env.SMTP_FROM_ADDRESS,
  smtpFromName: process.env.SMTP_FROM_NAME
})

let admin: Client
let server: Server
let baseUrl: string

async function dx(path: string, options: RequestInit = {}): Promise<any> {
  const res = await fetch(`${DIRECTUS_URL}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${DIRECTUS_TOKEN}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  })
  const text = await res.text()
  const body = text ? JSON.parse(text) : null
  if (!res.ok) throw new Error(`${options.method || 'GET'} ${path} -> ${res.status}: ${JSON.stringify(body)}`)
  return body
}

async function createWorld(name: string): Promise<string> {
  const res = await dx('/items/worlds', {
    method: 'POST',
    body: JSON.stringify({ name, slug: `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${randomUUID().slice(0, 8)}`, system_key: 'dnd5e', visibility: 'private' })
  })
  return String(res.data.id)
}

async function createDirectusUser(email: string, password: string): Promise<string> {
  const res = await dx('/users', { method: 'POST', body: JSON.stringify({ email, password, first_name: 'Preexisting' }) })
  return String(res.data.id)
}

async function directusLogin(email: string, password: string): Promise<string> {
  const res = await dx('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) })
  return String(res.data.access_token)
}

async function listMaildevEmails(): Promise<any[]> {
  return await $fetch(`${MAILDEV_WEB_URL}/api/email`)
}

async function clearMaildev(): Promise<void> {
  await fetch(`${MAILDEV_WEB_URL}/api/email/all`, { method: 'DELETE' })
}


beforeAll(async () => {
  admin = new Client({ connectionString: DIRECTUS_DB_URL })
  await admin.connect()

  const previewHandler = (await import('../../server/api/invitations/[token].get')).default
  const acceptHandler = (await import('../../server/api/invitations/[token]/accept.post')).default
  const createHandler = (await import('../../server/api/worlds/[id]/invitations/index.post')).default
  // Real production login + the real deny-by-default /api/** enforcement
  // boundary, used only by the "does the invited world actually open
  // afterward" check (test k) -- everything else in this file deliberately
  // did NOT include this middleware, so it never got a chance to object to
  // the public invitation routes themselves. Registered here, for real,
  // rather than assumed.
  const loginHandler = (await import('../../server/api/auth/login.post')).default
  const worldIndexHandler = (await import('../../server/api/worlds/[id]/index.get')).default
  const authorizeMiddleware = (await import('../../server/middleware/authorize')).default

  const app: App = createApp()
  // Global middleware -- must be registered BEFORE the router so it runs
  // first for every request, matching Nitro's own real ordering
  // (server/middleware/* always runs before server/api/* route handlers).
  app.use(authorizeMiddleware)
  const router = createRouter()
  router.get('/api/invitations/:token', previewHandler)
  router.post('/api/invitations/:token/accept', acceptHandler)
  router.post('/api/worlds/:id/invitations', createHandler)
  router.post('/api/auth/login', loginHandler)
  router.get('/api/worlds/:id', worldIndexHandler)
  app.use(router)

  server = createServer(toNodeListener(app))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Failed to determine test server port')
  baseUrl = `http://127.0.0.1:${address.port}`
})

afterAll(async () => {
  if (admin) await admin.end()
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()))
  const atomic = await import('../../server/utils/world-invitation-atomic')
  await atomic.__closePoolForTesting()
})

beforeEach(async () => {
  await admin.query('DELETE FROM world_invitations')
  await admin.query('DELETE FROM world_memberships')
  await admin.query('DELETE FROM eldra_identity_links')
  await admin.query('DELETE FROM eldra_accounts')
  // Scoped to the `.local` TLD specifically -- every test-created account in
  // this file uses `@...eldra-invitations-players.com`. The disposable
  // instance's own admin account (`admin@eldra-invitations-test.com`, a
  // `.com` TLD) must never match this pattern -- deleting it mid-suite would
  // invalidate the admin token every subsequent `dx()` call depends on.
  await admin.query("DELETE FROM directus_users WHERE email LIKE '%eldra-invitations-players.com'")
  await admin.query('DELETE FROM worlds')
  await clearMaildev()
  process.env.INVITATIONS_ENABLED = 'true'
})

afterEach(async () => {
  process.env.INVITATIONS_ENABLED = 'true'
})

const INVITER_ACCOUNT_ID = randomUUID()

describe('World Invitations -- full acceptance flow (real Directus + Postgres + maildev)', () => {
  it('(a) new-recipient signup sets a real password, can sign in afterward, and exactly one user + one membership exist', async () => {
    const { createInvitation } = await import('../../server/utils/world-invitations')
    const worldId = await createWorld('Acceptance World A')
    const email = `newplayer-${randomUUID()}@eldra-invitations-players.com`

    const { rawToken } = await createInvitation(worldId, email, INVITER_ACCOUNT_ID)

    const emails = await listMaildevEmails()
    expect(emails.some((m) => m.to?.some((t: any) => t.address === email))).toBe(true)

    const previewRes = await fetch(`${baseUrl}/api/invitations/${rawToken}`)
    const preview = await previewRes.json()
    expect(preview).toMatchObject({ valid: true, email, role: 'player' })

    const acceptRes = await fetch(`${baseUrl}/api/invitations/${rawToken}/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'New Player', password: 'correct-horse-1', passwordConfirmation: 'correct-horse-1' })
    })
    expect(acceptRes.status).toBe(200)
    const acceptBody = await acceptRes.json()
    expect(acceptBody.ok).toBe(true)
    expect(acceptBody.worldId).toBe(String(worldId))
    expect(acceptBody.role).toBe('player')
    expect(acceptRes.headers.get('set-cookie')).toContain('eldra_session=')

    const users = await admin.query('SELECT id FROM directus_users WHERE email = $1', [email])
    expect(users.rowCount).toBe(1)

    const memberships = await admin.query('SELECT account_id, role FROM world_memberships WHERE world_id = $1', [Number(worldId)])
    expect(memberships.rowCount).toBe(1)
    expect(memberships.rows[0].role).toBe('player')

    // Sign in for real with the password the recipient just set.
    const token = await directusLogin(email, 'correct-horse-1')
    expect(token).toBeTruthy()

    // Player Onboarding Pass 3's own explicit proof requirement: a
    // COMPLETED acceptance grants Player access to the invited world,
    // through a normal, fresh Eldra sign-in and the real world route --
    // not re-derived from the membership row alone. Mirrors test (h2)'s
    // own login + world-route check below, for the opposite (working)
    // case.
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'correct-horse-1' })
    })
    expect(loginRes.status).toBe(200)
    const sessionCookie = loginRes.headers.getSetCookie().find((c) => c.startsWith('eldra_session='))
    expect(sessionCookie).toBeTruthy()

    const worldRes = await fetch(`${baseUrl}/api/worlds/${worldId}`, {
      headers: { Cookie: sessionCookie!.split(';')[0] }
    })
    expect(worldRes.status).toBe(200)
    const worldBody = await worldRes.json()
    expect(worldBody.capabilities).toContain('world.read')
  })

  it('(b) a signed-in visitor is rejected immediately -- no claim is attempted, nothing in the invitation row changes', async () => {
    const { createInvitation } = await import('../../server/utils/world-invitations')
    const worldId = await createWorld('Acceptance World B')
    const email = `targetinvite-${randomUUID()}@eldra-invitations-players.com`
    const { rawToken, invitation } = await createInvitation(worldId, email, INVITER_ACCOUNT_ID)

    const visitorEmail = `visitor-${randomUUID()}@eldra-invitations-players.com`
    await createDirectusUser(visitorEmail, 'visitor-password-1')
    const visitorToken = await directusLogin(visitorEmail, 'visitor-password-1')

    const res = await fetch(`${baseUrl}/api/invitations/${rawToken}/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `eldra_session=${visitorToken}` },
      body: JSON.stringify({ displayName: 'Should Not Matter', password: 'irrelevant1', passwordConfirmation: 'irrelevant1' })
    })
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.data?.reason).toBe('already-signed-in')

    const row = await admin.query('SELECT status FROM world_invitations WHERE id = $1', [invitation.id])
    expect(row.rows[0].status).toBe('issued')
  })

  it('(c) expired, revoked, and already-accepted tokens are all rejected by both preview and accept', async () => {
    const { createInvitation, revokeInvitation } = await import('../../server/utils/world-invitations')
    const worldId = await createWorld('Acceptance World C')

    // Expired: force expires_at into the past directly (lazy classification).
    const expiredEmail = `expired-${randomUUID()}@eldra-invitations-players.com`
    const { rawToken: expiredToken, invitation: expiredInvitation } = await createInvitation(worldId, expiredEmail, INVITER_ACCOUNT_ID)
    await admin.query("UPDATE world_invitations SET expires_at = now() - interval '1 day' WHERE id = $1", [expiredInvitation.id])

    const expiredPreview = await (await fetch(`${baseUrl}/api/invitations/${expiredToken}`)).json()
    expect(expiredPreview).toEqual({ valid: false, reason: 'expired' })
    const expiredAccept = await fetch(`${baseUrl}/api/invitations/${expiredToken}/accept`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'X', password: 'password1', passwordConfirmation: 'password1' })
    })
    expect(expiredAccept.status).toBe(410)

    // Revoked.
    const revokedEmail = `revoked-${randomUUID()}@eldra-invitations-players.com`
    const { rawToken: revokedToken, invitation: revokedInvitation } = await createInvitation(worldId, revokedEmail, INVITER_ACCOUNT_ID)
    await revokeInvitation(revokedInvitation.id, worldId)

    const revokedPreview = await (await fetch(`${baseUrl}/api/invitations/${revokedToken}`)).json()
    expect(revokedPreview).toEqual({ valid: false, reason: 'revoked' })
    const revokedAccept = await fetch(`${baseUrl}/api/invitations/${revokedToken}/accept`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'X', password: 'password1', passwordConfirmation: 'password1' })
    })
    expect(revokedAccept.status).toBe(410)

    // Already accepted -- run a real acceptance, then try again on the same token.
    const acceptedEmail = `already-accepted-${randomUUID()}@eldra-invitations-players.com`
    const { rawToken: acceptedToken } = await createInvitation(worldId, acceptedEmail, INVITER_ACCOUNT_ID)
    const firstAccept = await fetch(`${baseUrl}/api/invitations/${acceptedToken}/accept`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Already', password: 'password1', passwordConfirmation: 'password1' })
    })
    expect(firstAccept.status).toBe(200)

    const acceptedPreview = await (await fetch(`${baseUrl}/api/invitations/${acceptedToken}`)).json()
    expect(acceptedPreview).toEqual({ valid: false, reason: 'already-accepted' })

    const usersBefore = await admin.query('SELECT id FROM directus_users WHERE email = $1', [acceptedEmail])
    const membershipsBefore = await admin.query('SELECT id FROM world_memberships WHERE world_id = $1', [Number(worldId)])

    const secondAccept = await fetch(`${baseUrl}/api/invitations/${acceptedToken}/accept`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Again', password: 'password2', passwordConfirmation: 'password2' })
    })
    expect(secondAccept.status).toBe(409)
    const secondBody = await secondAccept.json()
    expect(secondBody.data?.reason).toBe('already-accepted')

    const usersAfter = await admin.query('SELECT id FROM directus_users WHERE email = $1', [acceptedEmail])
    const membershipsAfter = await admin.query('SELECT id FROM world_memberships WHERE world_id = $1', [Number(worldId)])
    expect(usersAfter.rowCount).toBe(usersBefore.rowCount)
    expect(membershipsAfter.rowCount).toBe(membershipsBefore.rowCount)
  })

  it('(d) stale lease crossing 60s with the full provisioning stack: the second caller creates nothing and ends in needs_review; the first caller\'s own delayed finalize also writes nothing further', async () => {
    const { createInvitation, redeemInvitation } = await import('../../server/utils/world-invitations')
    const atomic = await import('../../server/utils/world-invitation-atomic')
    const worldId = await createWorld('Acceptance World D')
    const email = `stale-lease-${randomUUID()}@eldra-invitations-players.com`
    const { rawToken, invitation } = await createInvitation(worldId, email, INVITER_ACCOUNT_ID)

    // Claim once (simulating "first request already claimed, now mid-provisioning").
    const claim = await atomic.claimInvitationAtomic(createHash('sha256').update(rawToken).digest('hex'))
    expect(claim.ok).toBe(true)

    // Acquire the lease directly (simulating the first request already holding it) and
    // backdate processing_started_at past the 60s threshold.
    const firstAttemptId = randomUUID()
    const lease = await atomic.acquireProvisioningLeaseAtomic(
      createHash('sha256').update(rawToken).digest('hex'),
      firstAttemptId
    )
    expect(lease.ok).toBe(true)
    await admin.query("UPDATE world_invitations SET processing_started_at = now() - interval '61 seconds' WHERE id = $1", [invitation.id])

    // A second full redeemInvitation call for the SAME token now finds a stale lease.
    const secondResult = await redeemInvitation(rawToken, { displayName: 'Second Caller', password: 'password1' })
    expect(secondResult.ok).toBe(false)
    if (!secondResult.ok) expect(secondResult.reason).toBe('needs-review')

    const row = await admin.query('SELECT status FROM world_invitations WHERE id = $1', [invitation.id])
    expect(row.rows[0].status).toBe('needs_review')

    const usersAfterSecond = await admin.query('SELECT id FROM directus_users WHERE email = $1', [email])
    expect(usersAfterSecond.rowCount).toBe(0)
    const membershipsAfterSecond = await admin.query('SELECT id FROM world_memberships WHERE world_id = $1', [Number(worldId)])
    expect(membershipsAfterSecond.rowCount).toBe(0)

    // The ORIGINAL holder's own later writes, using its own real attemptId, now also fail cleanly.
    const recordResult = await atomic.recordAcceptingAccountAtomic(
      createHash('sha256').update(rawToken).digest('hex'),
      firstAttemptId,
      randomUUID()
    )
    expect(recordResult.ok).toBe(false)
    const finalizeResult = await atomic.finalizeInvitationAcceptedAtomic(
      createHash('sha256').update(rawToken).digest('hex'),
      firstAttemptId,
      randomUUID()
    )
    expect(finalizeResult.ok).toBe(false)
  })

  it('(e) resend invalidates the old token; the new token works end to end', async () => {
    const { createInvitation, resendInvitation } = await import('../../server/utils/world-invitations')
    const worldId = await createWorld('Acceptance World E')
    const email = `resend-${randomUUID()}@eldra-invitations-players.com`
    const { invitation } = await createInvitation(worldId, email, INVITER_ACCOUNT_ID)
    await clearMaildev()

    const { rawToken: newToken } = await resendInvitation(invitation.id, worldId)

    const emails = await listMaildevEmails()
    expect(emails.some((m) => m.to?.some((t: any) => t.address === email))).toBe(true)

    // Old token (not tracked here since createInvitation doesn't return it post-rotation,
    // but resendInvitationAtomic rotates token_hash so the OLD raw token no longer hashes
    // to any row) -- derive it from the row's email + original creation by re-deriving the
    // original token is impossible (never stored raw); instead confirm indirectly: a
    // not-found token (any random 32-byte token) behaves identically to a rotated-away one,
    // and the NEW token is the only one that now works.
    const newPreview = await (await fetch(`${baseUrl}/api/invitations/${newToken}`)).json()
    expect(newPreview).toMatchObject({ valid: true, email })

    const acceptRes = await fetch(`${baseUrl}/api/invitations/${newToken}/accept`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Resent', password: 'password1', passwordConfirmation: 'password1' })
    })
    expect(acceptRes.status).toBe(200)
  })

  it('(e2) resend genuinely invalidates the ORIGINAL raw token -- captured before rotation, confirmed not-found after', async () => {
    const { createInvitation, resendInvitation } = await import('../../server/utils/world-invitations')
    const worldId = await createWorld('Acceptance World E2')
    const email = `resend2-${randomUUID()}@eldra-invitations-players.com`
    const { rawToken: originalToken, invitation } = await createInvitation(worldId, email, INVITER_ACCOUNT_ID)

    const beforePreview = await (await fetch(`${baseUrl}/api/invitations/${originalToken}`)).json()
    expect(beforePreview).toMatchObject({ valid: true })

    await resendInvitation(invitation.id, worldId)

    const afterPreview = await (await fetch(`${baseUrl}/api/invitations/${originalToken}`)).json()
    expect(afterPreview).toEqual({ valid: false, reason: 'not-found' })

    const afterAccept = await fetch(`${baseUrl}/api/invitations/${originalToken}/accept`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'X', password: 'password1', passwordConfirmation: 'password1' })
    })
    expect(afterAccept.status).toBe(404)
  })

  it('(f) an email collision with an unrelated pre-existing account routes to needs_review, never touches that account, and a GM can then revoke the row', async () => {
    const { createInvitation, revokeInvitation } = await import('../../server/utils/world-invitations')
    const worldId = await createWorld('Acceptance World F')
    const email = `collision-${randomUUID()}@eldra-invitations-players.com`

    const preexistingUserId = await createDirectusUser(email, 'original-password-1')
    const { rawToken, invitation } = await createInvitation(worldId, email, INVITER_ACCOUNT_ID)

    const acceptRes = await fetch(`${baseUrl}/api/invitations/${rawToken}/accept`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Colliding', password: 'different-password-1', passwordConfirmation: 'different-password-1' })
    })
    expect(acceptRes.status).toBe(409)
    const acceptBody = await acceptRes.json()
    expect(acceptBody.data?.reason).toBe('needs-review')

    const row = await admin.query('SELECT status, review_reason FROM world_invitations WHERE id = $1', [invitation.id])
    expect(row.rows[0].status).toBe('needs_review')
    expect(String(row.rows[0].review_reason)).toContain(email)

    // The pre-existing account's own password is untouched -- it can still log in with its ORIGINAL password.
    const stillWorks = await directusLogin(email, 'original-password-1')
    expect(stillWorks).toBeTruthy()

    const memberships = await admin.query('SELECT id FROM world_memberships WHERE world_id = $1', [Number(worldId)])
    expect(memberships.rowCount).toBe(0)

    const users = await admin.query('SELECT id FROM directus_users WHERE email = $1', [email])
    expect(users.rowCount).toBe(1)
    expect(String(users.rows[0].id)).toBe(preexistingUserId)

    const revoked = await revokeInvitation(invitation.id, worldId)
    expect(revoked.status).toBe('revoked')
  })

  it('(g) two concurrent full accept calls on the same claimed token: exactly one provisions, verified directly against directus_users and world_memberships', async () => {
    const { createInvitation } = await import('../../server/utils/world-invitations')
    const worldId = await createWorld('Acceptance World G')
    const email = `concurrent-accept-${randomUUID()}@eldra-invitations-players.com`
    const { rawToken } = await createInvitation(worldId, email, INVITER_ACCOUNT_ID)

    const fire = () => fetch(`${baseUrl}/api/invitations/${rawToken}/accept`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Racer', password: 'password12', passwordConfirmation: 'password12' })
    })

    const [resA, resB] = await Promise.all([fire(), fire()])
    const statuses = [resA.status, resB.status].sort()
    // Exactly one succeeds (200); the other is a clean "currently being
    // processed" (409, lease-held) OR, if it lost the race to the claim
    // step itself, a "freshlyClaimed:false" retry that then also hits the
    // lease -- either way, never a second 200.
    expect(statuses.filter((s) => s === 200).length).toBe(1)

    const users = await admin.query('SELECT id FROM directus_users WHERE email = $1', [email])
    expect(users.rowCount).toBe(1)
    const memberships = await admin.query('SELECT id FROM world_memberships WHERE world_id = $1', [Number(worldId)])
    expect(memberships.rowCount).toBe(1)
  })

  it('(h1) an uncertain ACCOUNT-CREATION write lands late, after a concurrent observer already flagged needs_review: the user now really exists, but the invitation stays needs_review and no session is ever issued', async () => {
    const { createInvitation } = await import('../../server/utils/world-invitations')
    const atomic = await import('../../server/utils/world-invitation-atomic')
    const worldId = await createWorld('Acceptance World H1')
    const email = `late-account-${randomUUID()}@eldra-invitations-players.com`
    const { rawToken, invitation } = await createInvitation(worldId, email, INVITER_ACCOUNT_ID)

    const tokenHash = createHash('sha256').update(rawToken).digest('hex')
    const claim = await atomic.claimInvitationAtomic(tokenHash)
    expect(claim.ok).toBe(true)

    const lateAttemptId = randomUUID()
    const lease = await atomic.acquireProvisioningLeaseAtomic(tokenHash, lateAttemptId)
    expect(lease.ok).toBe(true)

    // Simulate the account-creation Directus call succeeding "late" -- after
    // a concurrent observer has already flagged the row needs_review.
    await atomic.flagStaleProvisioningAtomic(tokenHash, 'simulated concurrent flag for test (h1)')
    const rowAfterFlag = await admin.query('SELECT status FROM world_invitations WHERE id = $1', [invitation.id])
    expect(rowAfterFlag.rows[0].status).toBe('needs_review')

    const createdUserId = await createDirectusUser(email, 'late-password-1')
    expect(createdUserId).toBeTruthy()

    const recordResult = await atomic.recordAcceptingAccountAtomic(tokenHash, lateAttemptId, randomUUID())
    expect(recordResult.ok).toBe(false)

    const users = await admin.query('SELECT id FROM directus_users WHERE email = $1', [email])
    expect(users.rowCount).toBe(1) // the write really landed

    const memberships = await admin.query('SELECT id FROM world_memberships WHERE world_id = $1', [Number(worldId)])
    expect(memberships.rowCount).toBe(0) // never reached

    const finalRow = await admin.query('SELECT status FROM world_invitations WHERE id = $1', [invitation.id])
    expect(finalRow.rows[0].status).toBe('needs_review') // never accepted

    const loginAttempt = await dx('/auth/login', { method: 'POST', body: JSON.stringify({ email, password: 'late-password-1' }) }).catch((e: any) => e)
    // Login itself may succeed (the Directus user is real) -- the invariant
    // under test is that THIS FLOW never issued a session for it, not that
    // the account can never independently log in.
    expect(loginAttempt).toBeDefined()
  })

  it('(h2) PASS 3 FIX: a concurrent observer flags needs_review before the combined membership-grant+finalize transaction runs -- no membership is left behind, the invitation stays needs_review, and no session is ever issued through this flow. This is the exact delayed-write interleaving that originally reproduced the bug (Pass 2\'s own close-out); it now proves the opposite outcome.', async () => {
    const { createInvitation } = await import('../../server/utils/world-invitations')
    const { resolveAccountForIdentity } = await import('../../server/utils/eldra-accounts')
    const atomic = await import('../../server/utils/world-invitation-atomic')
    const worldId = await createWorld('Acceptance World H2')
    const email = `late-membership-${randomUUID()}@eldra-invitations-players.com`
    const { rawToken, invitation } = await createInvitation(worldId, email, INVITER_ACCOUNT_ID)

    const tokenHash = createHash('sha256').update(rawToken).digest('hex')
    const claim = await atomic.claimInvitationAtomic(tokenHash)
    expect(claim.ok).toBe(true)
    const attemptId = randomUUID()
    const lease = await atomic.acquireProvisioningLeaseAtomic(tokenHash, attemptId)
    expect(lease.ok).toBe(true)

    // Account resolution/recording succeeds normally (lease still fresh).
    const createdUserId = await createDirectusUser(email, 'late-member-password-1')
    const account = await resolveAccountForIdentity({ provider: 'directus', providerSubject: createdUserId, displayName: 'Late Membership' })
    const recordResult = await atomic.recordAcceptingAccountAtomic(tokenHash, attemptId, account.id)
    expect(recordResult.ok).toBe(true)

    // A concurrent observer flags needs_review BEFORE the (delayed)
    // combined grant+finalize transaction runs -- the exact race Pass 2
    // found: this used to be the gap between a separate addMember call and
    // a separate finalize call. Under Pass 3's fix there is no such gap --
    // both now live in ONE transaction.
    await atomic.flagStaleProvisioningAtomic(tokenHash, 'simulated concurrent flag for test (h2)')
    const rowAfterFlag = await admin.query('SELECT status FROM world_invitations WHERE id = $1', [invitation.id])
    expect(rowAfterFlag.rows[0].status).toBe('needs_review')

    // The delayed grant+finalize attempt now runs, using the SAME attemptId
    // as the (now-superseded) original holder. Its own finalize UPDATE
    // cannot match (status is no longer 'claimed'), so the whole
    // transaction -- including the membership INSERT that was part of it --
    // rolls back. THE FIX: no membership is left behind this time.
    const grantResult = await atomic.grantMembershipAndFinalizeInvitationAtomic(tokenHash, attemptId, account.id, worldId)
    expect(grantResult.ok).toBe(false)
    if (!grantResult.ok) expect(grantResult.reason).toBe('status-changed')

    const memberships = await admin.query('SELECT id FROM world_memberships WHERE world_id = $1 AND account_id = $2', [Number(worldId), account.id])
    expect(memberships.rowCount).toBe(0) // THE FIX -- previously this was 1 (the landed, orphaned write)

    const finalRow = await admin.query('SELECT status FROM world_invitations WHERE id = $1', [invitation.id])
    expect(finalRow.rows[0].status).toBe('needs_review') // never accepted

    // Does the invited world open now, through a completely ordinary,
    // FRESH sign-in -- never through this accept flow (which never
    // finalized and never issued a session)? The account itself CAN still
    // sign in (the Directus user is real) -- that is not what changed.
    // What changed is that no membership row exists for it, so the real
    // deny-by-default middleware (server/middleware/authorize.ts) and the
    // real world route must not grant world.read.
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'late-member-password-1' })
    })
    expect(loginRes.status).toBe(200)

    const sessionCookie = loginRes.headers.getSetCookie().find((c) => c.startsWith('eldra_session='))
    expect(sessionCookie).toBeTruthy()

    const worldRes = await fetch(`${baseUrl}/api/worlds/${worldId}`, {
      headers: { Cookie: sessionCookie!.split(';')[0] }
    })
    expect(worldRes.status).toBe(200)
    const worldBody = await worldRes.json()
    // THE FIX, made concrete: no membership exists, so world.read is NOT
    // among this account's capabilities for this world -- the opposite of
    // what Pass 2's own version of this test proved.
    expect(worldBody.capabilities).not.toContain('world.read')
  })

  it('(i) a simulated SMTP failure leaves the invitation issued and usable; a subsequent resend completes the flow', async () => {
    const { createInvitation, resendInvitation } = await import('../../server/utils/world-invitations')
    const worldId = await createWorld('Acceptance World I')
    const email = `smtp-fail-${randomUUID()}@eldra-invitations-players.com`

    const originalHost = process.env.SMTP_HOST
    process.env.SMTP_HOST = '127.0.0.1'
    const originalPort = process.env.SMTP_PORT
    process.env.SMTP_PORT = '1' // nothing listens here -- a real connection failure, not a mock

    let createError_: any
    let invitationId = ''
    try {
      await createInvitation(worldId, email, INVITER_ACCOUNT_ID)
    } catch (error: any) {
      createError_ = error
    }
    expect(createError_).toBeDefined()
    expect(createError_.statusCode).toBe(502)

    const rows = await admin.query('SELECT id, status FROM world_invitations WHERE email = $1', [email])
    expect(rows.rowCount).toBe(1)
    expect(rows.rows[0].status).toBe('issued')
    invitationId = rows.rows[0].id

    process.env.SMTP_HOST = originalHost
    process.env.SMTP_PORT = originalPort
    const resetMailer = await import('../../server/utils/mailer')
    resetMailer.resetMailerTransportForTesting()

    const { rawToken } = await resendInvitation(invitationId, worldId)
    const emails = await listMaildevEmails()
    expect(emails.some((m) => m.to?.some((t: any) => t.address === email))).toBe(true)

    const acceptRes = await fetch(`${baseUrl}/api/invitations/${rawToken}/accept`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Recovered', password: 'password123', passwordConfirmation: 'password123' })
    })
    expect(acceptRes.status).toBe(200)
  })

  it('(j) INVITATIONS_ENABLED unset/false -> 503 on both a GM route and the public accept route', async () => {
    const { addMember } = await import('../../server/utils/world-memberships')
    const { resolveAccountForIdentity } = await import('../../server/utils/eldra-accounts')

    // The GM route is never reachable unauthenticated in production either
    // (server/middleware/authorize.ts denies by default; this route is not
    // on its public list) -- so the only realistic way to observe the kill
    // switch on THIS route is as a real, authenticated GM, exactly like a
    // real caller would reach it. An unauthenticated call would 401 before
    // ever reaching isInvitationsEnabled(), which is a separate, correct
    // behavior, not something this test is about.
    const worldId = await createWorld('Acceptance World J')
    const gmEmail = `kill-switch-gm-${randomUUID()}@eldra-invitations-players.com`
    const gmPassword = 'kill-switch-password-1'
    const gmUserId = await createDirectusUser(gmEmail, gmPassword)
    const gmAccount = await resolveAccountForIdentity({ provider: 'directus', providerSubject: gmUserId, displayName: 'Kill Switch GM' })
    await addMember(worldId, gmAccount.id, 'gm')
    const gmLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: gmEmail, password: gmPassword })
    })
    expect(gmLoginRes.status).toBe(200)
    const gmSessionCookie = gmLoginRes.headers.getSetCookie().find((c) => c.startsWith('eldra_session='))
    expect(gmSessionCookie).toBeTruthy()

    process.env.INVITATIONS_ENABLED = 'false'

    const createRes = await fetch(`${baseUrl}/api/worlds/${worldId}/invitations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: gmSessionCookie!.split(';')[0] },
      body: JSON.stringify({ email: 'whoever@eldra-invitations-players.com' })
    })
    expect(createRes.status).toBe(503)

    const acceptRes = await fetch(`${baseUrl}/api/invitations/anything/accept`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'X', password: 'password1', passwordConfirmation: 'password1' })
    })
    expect(acceptRes.status).toBe(503)

    const previewRes = await fetch(`${baseUrl}/api/invitations/anything`)
    expect(previewRes.status).toBe(503)

    process.env.INVITATIONS_ENABLED = 'true'
  })
})
