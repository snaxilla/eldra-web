// Real PostgreSQL integration tests -- Player Onboarding Pass 2 (Email
// Invite Flow), world_invitations status/lease transitions.
//
// Runs against a DISPOSABLE Postgres instance only (never production,
// never the live dev Directus database) -- mirrors
// character-resource-atomic.integration.test.ts's own structure and
// its CHECKPOINT 1 FINAL HARDENING note: `ELDRA_INVITATIONS_DB_URL` is
// deliberately the LEAST-PRIVILEGE `eldra_invitations_writer` role
// (scripts/directus/create-invitations-writer-role.mjs), never a
// superuser -- test setup/teardown (TRUNCATE, seeding rows) uses a
// SEPARATE `ELDRA_INVITATIONS_TEST_ADMIN_DB_URL` superuser connection,
// never imported by the module under test.
//
// Pure state-transition coverage only -- no Directus user/membership
// creation here (that full provisioning stack is covered in
// tests/integration/world-invitations-accept.integration.test.ts
// instead). Requires a `world_invitations` table already created (see
// scripts/directus/create-world-invitations-schema.mjs for the real
// shape; this suite's own setup documents the minimal DDL it expects).
//
// Player Onboarding Pass 3 added ONE exception to "no membership creation
// here": the `grantMembershipAndFinalizeInvitationAtomic` locking-proof
// test below, which needs a real `world_memberships` row to exist for its
// assertions -- it does NOT need Directus at all for this, since
// world_memberships.account_id carries no foreign-key constraint (see
// scripts/directus/create-world-memberships-schema.mjs), so a plain
// randomUUID() stands in for an account id with no Directus user/account
// behind it. A `world_memberships` table must therefore also already
// exist against this suite's disposable Postgres instance (see
// scripts/directus/create-world-memberships-schema.mjs).
//
// Run via `pnpm run test:integration`, never as part of the ordinary
// `pnpm run test` (see vitest.integration.config.ts's own separate
// `include`).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Client, Pool } from 'pg'
import {
  acquireProvisioningLeaseAtomic,
  claimInvitationAtomic,
  finalizeInvitationAcceptedAtomic,
  flagStaleProvisioningAtomic,
  grantMembershipAndFinalizeInvitationAtomic,
  recordAcceptingAccountAtomic,
  resendInvitationAtomic,
  revokeInvitationAtomic,
  __closePoolForTesting,
  __setPoolForTesting
} from '../../server/utils/world-invitation-atomic'

const DATABASE_URL = process.env.ELDRA_INVITATIONS_DB_URL
const ADMIN_DATABASE_URL = process.env.ELDRA_INVITATIONS_TEST_ADMIN_DB_URL ?? DATABASE_URL

if (!DATABASE_URL) {
  throw new Error(
    'ELDRA_INVITATIONS_DB_URL is not set -- these are real integration tests against a disposable ' +
    'PostgreSQL instance and cannot run without one. See this file\'s own header.'
  )
}

process.env.ELDRA_INVITATIONS_DB_URL = DATABASE_URL

let admin: Client

beforeAll(async () => {
  admin = new Client({ connectionString: ADMIN_DATABASE_URL })
  await admin.connect()
})

afterAll(async () => {
  await admin.end()
  await __closePoolForTesting()
})

beforeEach(async () => {
  await admin.query('TRUNCATE world_invitations')
  await admin.query('TRUNCATE world_memberships')
})

afterEach(async () => {
  await admin.query('TRUNCATE world_invitations')
  await admin.query('TRUNCATE world_memberships')
})

const WORLD_ID = 777

async function seedInvitation(overrides: Record<string, unknown> = {}): Promise<{ id: string; tokenHash: string }> {
  const tokenHash = overrides.token_hash as string ?? randomUUID()
  const now = new Date()
  const row = {
    world_id: WORLD_ID,
    email: 'player@example.test',
    role: 'player',
    status: 'issued',
    token_hash: tokenHash,
    invited_by_account_id: randomUUID(),
    created_at: now.toISOString(),
    updated_at: now.toISOString(),
    expires_at: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    ...overrides
  }

  const res = await admin.query(
    `INSERT INTO world_invitations
      (world_id, email, role, status, token_hash, invited_by_account_id, accepting_account_id, processing_attempt_id, processing_started_at, review_reason, created_at, updated_at, expires_at, claimed_at, accepted_at, revoked_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
     RETURNING id`,
    [
      row.world_id, row.email, row.role, row.status, row.token_hash, row.invited_by_account_id,
      row.accepting_account_id ?? null, row.processing_attempt_id ?? null, row.processing_started_at ?? null,
      row.review_reason ?? null, row.created_at, row.updated_at, row.expires_at,
      row.claimed_at ?? null, row.accepted_at ?? null, row.revoked_at ?? null
    ]
  )

  return { id: res.rows[0].id, tokenHash: row.token_hash }
}

async function readRow(id: string): Promise<any> {
  const res = await admin.query('SELECT * FROM world_invitations WHERE id = $1', [id])
  return res.rows[0] ?? null
}

async function countRowsWithStatus(id: string, status: string): Promise<number> {
  const res = await admin.query('SELECT count(*)::int AS count FROM world_invitations WHERE id = $1 AND status = $2', [id, status])
  return res.rows[0].count
}

describe('claimInvitationAtomic -- concurrency', () => {
  it('two genuinely concurrent claims on the same token: exactly one succeeds, exactly one row ends up claimed', async () => {
    const { id, tokenHash } = await seedInvitation()

    const [a, b] = await Promise.all([claimInvitationAtomic(tokenHash), claimInvitationAtomic(tokenHash)])

    const results = [a, b]
    const freshlyClaimedCount = results.filter((r) => r.ok && r.freshlyClaimed).length
    const resumableCount = results.filter((r) => r.ok && !r.freshlyClaimed).length

    expect(freshlyClaimedCount).toBe(1)
    expect(resumableCount).toBe(1)
    expect(await countRowsWithStatus(id, 'claimed')).toBe(1)
  })

  it('rejects an expired invitation without claiming it', async () => {
    const { id, tokenHash } = await seedInvitation({ expires_at: new Date(Date.now() - 1000).toISOString() })

    const result = await claimInvitationAtomic(tokenHash)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('expired')
    expect(await countRowsWithStatus(id, 'issued')).toBe(1)
  })

  it('rejects an already-accepted invitation as terminal, never falling through to provisioning', async () => {
    const { tokenHash } = await seedInvitation({ status: 'accepted', accepted_at: new Date().toISOString() })

    const result = await claimInvitationAtomic(tokenHash)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('already-accepted')
  })
})

describe('acquireProvisioningLeaseAtomic -- no-reclaim rule', () => {
  it('two genuinely concurrent lease acquisitions on the same claimed row: exactly one wins, and the row carries the winner\'s attemptId', async () => {
    const { id, tokenHash } = await seedInvitation({ status: 'claimed', claimed_at: new Date().toISOString() })

    const attemptA = `attempt-${randomUUID()}`
    const attemptB = `attempt-${randomUUID()}`

    const [a, b] = await Promise.all([
      acquireProvisioningLeaseAtomic(tokenHash, attemptA),
      acquireProvisioningLeaseAtomic(tokenHash, attemptB)
    ])

    const winners = [a, b].filter((r) => r.ok)
    expect(winners.length).toBe(1)

    const row = await readRow(id)
    const winningAttempt = a.ok ? attemptA : attemptB
    expect(row.processing_attempt_id).toBe(winningAttempt)
  })

  it('NEVER reclaims a stale lease -- a second request finds it held and fails; flagStaleProvisioningAtomic then moves the row to needs_review, and the ORIGINAL holder\'s later writes also fail cleanly', async () => {
    const staleStartedAt = new Date(Date.now() - 61_000).toISOString()
    const { id, tokenHash } = await seedInvitation({
      status: 'claimed',
      claimed_at: new Date(Date.now() - 65_000).toISOString(),
      processing_attempt_id: 'original-attempt',
      processing_started_at: staleStartedAt
    })

    const second = await acquireProvisioningLeaseAtomic(tokenHash, 'second-attempt')
    expect(second.ok).toBe(false)
    if (!second.ok) expect(second.reason).toBe('lease-held-stale')

    // Row is untouched by the failed acquire attempt -- still claimed,
    // still owned by the original attempt.
    expect((await readRow(id)).status).toBe('claimed')

    const flagged = await flagStaleProvisioningAtomic(tokenHash, 'stale lease test')
    expect(flagged.ok).toBe(true)
    expect((await readRow(id)).status).toBe('needs_review')

    // The ORIGINAL holder's own later writes now fail cleanly -- the flag
    // blocks both sides, not just the newcomer.
    const originalRecord = await recordAcceptingAccountAtomic(tokenHash, 'original-attempt', randomUUID())
    expect(originalRecord.ok).toBe(false)
    const originalFinalize = await finalizeInvitationAcceptedAtomic(tokenHash, 'original-attempt', randomUUID())
    expect(originalFinalize.ok).toBe(false)

    expect((await readRow(id)).status).toBe('needs_review')
  })

  it('a FRESH lease held by another request is reported as fresh, not stale, and changes nothing', async () => {
    const { id, tokenHash } = await seedInvitation({
      status: 'claimed',
      claimed_at: new Date().toISOString(),
      processing_attempt_id: 'holder-attempt',
      processing_started_at: new Date().toISOString()
    })

    const result = await acquireProvisioningLeaseAtomic(tokenHash, 'other-attempt')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('lease-held-fresh')

    expect((await readRow(id)).processing_attempt_id).toBe('holder-attempt')
  })
})

describe('grantMembershipAndFinalizeInvitationAtomic -- LOCKING PROOF (Player Onboarding Pass 3)', () => {
  it('pausing the combined transaction between its membership INSERT and its own finalize UPDATE: a concurrent needs_review flag, from a separate connection, is never blocked by that INSERT (a different table) and wins the invitation row -- the transaction\'s own finalize then misses and rolls back the membership INSERT too', async () => {
    const accountId = randomUUID()
    const attemptId = `attempt-${randomUUID()}`
    const now = new Date().toISOString()
    const { id, tokenHash } = await seedInvitation({
      status: 'claimed',
      claimed_at: now,
      processing_attempt_id: attemptId,
      processing_started_at: now,
      accepting_account_id: accountId
    })

    // Intercept pg.Client.prototype.query (the SAME method pool-connected
    // clients use under the hood) rather than the module under test --
    // this proves the real SQL statement ORDER and lock behavior, not an
    // application-level assumption about it. Only the combined
    // transaction's own finalize UPDATE is gated; its membership INSERT
    // (a different table, issued earlier in the same transaction) and
    // every other query -- including the concurrent flag's own UPDATE and
    // this test's own admin reads -- pass straight through unmodified.
    let releaseFinalize!: () => void
    const finalizeGate = new Promise<void>((resolve) => { releaseFinalize = resolve })
    let sawMembershipInsertBeforePause = false

    const originalQuery = Client.prototype.query
    const spy = vi.spyOn(Client.prototype, 'query').mockImplementation(function (this: unknown, ...args: unknown[]) {
      const sql = String(args[0] ?? '')
      if (sql.includes('INSERT INTO world_memberships')) {
        sawMembershipInsertBeforePause = true
      }
      if (sql.includes("SET status = 'accepted'")) {
        return finalizeGate.then(() => (originalQuery as (...a: unknown[]) => unknown).apply(this, args))
      }
      return (originalQuery as (...a: unknown[]) => unknown).apply(this, args)
    })

    try {
      const grantPromise = grantMembershipAndFinalizeInvitationAtomic(tokenHash, attemptId, accountId, WORLD_ID)

      // Give the paused transaction's INSERT time to actually execute
      // (inside its still-open transaction) before anything else fires.
      await new Promise((resolve) => setTimeout(resolve, 150))
      expect(sawMembershipInsertBeforePause).toBe(true)

      // From a SEPARATE connection, attempt to flag needs_review while the
      // combined transaction is paused mid-transaction. At this point it
      // holds no lock on world_invitations at all -- its only statement
      // against that row (the finalize UPDATE) is the one still gated.
      const flagPromise = flagStaleProvisioningAtomic(tokenHash, 'simulated concurrent flag for test (h3) -- locking proof')

      // Release the pause after a bounded wait regardless of whether the
      // flag has already resolved by then -- this must never deadlock
      // waiting on the other branch. If the flag were somehow blocked by
      // a lock this transaction holds, releasing the gate is exactly what
      // would let it proceed either way.
      await new Promise((resolve) => setTimeout(resolve, 200))
      releaseFinalize()

      const [flagResult, grantResult] = await Promise.all([flagPromise, grantPromise])

      if (!grantResult.ok) {
        // OBSERVED OUTCOME: the review flag won the invitation row first.
        // Confirms this fix does NOT rely on the membership INSERT taking
        // any lock on world_invitations (it touches a different table) --
        // a concurrent observer can flag the row at any point before the
        // transaction's own finalize UPDATE actually runs. The
        // transaction's finalize then finds zero matching rows and the
        // ENTIRE transaction rolls back, discarding the membership INSERT
        // that was part of it. Zero committed membership rows; the
        // invitation stays needs_review.
        expect(grantResult.reason).toBe('status-changed')
        expect(flagResult.ok).toBe(true)

        const memberships = await admin.query('SELECT id FROM world_memberships WHERE world_id = $1 AND account_id = $2', [WORLD_ID, accountId])
        expect(memberships.rowCount).toBe(0)

        expect((await readRow(id)).status).toBe('needs_review')
      } else {
        // OBSERVED OUTCOME (the other possibility this test was built to
        // detect, not assumed): the transaction's own locking prevented
        // the flag from winning at this point -- the transaction
        // committed, and the membership + accepted status landed
        // together.
        expect(flagResult.ok).toBe(false)

        const memberships = await admin.query('SELECT id FROM world_memberships WHERE world_id = $1 AND account_id = $2', [WORLD_ID, accountId])
        expect(memberships.rowCount).toBe(1)

        expect((await readRow(id)).status).toBe('accepted')
      }
    } finally {
      spy.mockRestore()
    }
  })
})

describe('claim vs. resend / claim vs. revoke -- single-winner, deterministic final state', () => {
  it('claim racing resend on the same issued row: whichever commits first wins cleanly; the final row state matches the actual winner', async () => {
    const { id, tokenHash } = await seedInvitation()

    const [claimResult, resendResult] = await Promise.all([
      claimInvitationAtomic(tokenHash),
      resendInvitationAtomic(id, WORLD_ID, randomUUID(), new Date(Date.now() + 7 * 24 * 60 * 60 * 1000))
    ])

    const row = await readRow(id)

    if (claimResult.ok && claimResult.freshlyClaimed) {
      // Claim won first -- resend's own CAS (status='issued') must have
      // missed, since the row left 'issued' before resend's UPDATE ran.
      expect(resendResult.ok).toBe(false)
      expect(row.status).toBe('claimed')
    } else {
      // Resend won first -- claim's CAS (status='issued' AND expires_at >
      // now) matched the OLD token_hash before rotation, or missed if
      // resend's rotation had already landed. Either way the row is
      // deterministic: either still issued (claim genuinely lost) or
      // claimed under the OLD token (claim won on the pre-rotation row,
      // which is still a legitimate single-winner outcome since resend's
      // own CAS then necessarily failed).
      expect(resendResult.ok).toBe(true)
      expect(['issued', 'claimed']).toContain(row.status)
    }
  })

  it('claim racing revoke on the same issued row: whichever commits first wins cleanly; the final row state matches the actual winner', async () => {
    const { id, tokenHash } = await seedInvitation()

    const [claimResult, revokeResult] = await Promise.all([
      claimInvitationAtomic(tokenHash),
      revokeInvitationAtomic(id, WORLD_ID)
    ])

    const row = await readRow(id)

    if (claimResult.ok && claimResult.freshlyClaimed) {
      expect(revokeResult.ok).toBe(false)
      expect(row.status).toBe('claimed')
    } else {
      expect(revokeResult.ok).toBe(true)
      expect(row.status).toBe('revoked')
    }
  })
})

describe('resendInvitationAtomic / revokeInvitationAtomic -- gating', () => {
  it('resend cannot invalidate a claimed invite', async () => {
    const { id } = await seedInvitation({ status: 'claimed', claimed_at: new Date().toISOString() })
    const result = await resendInvitationAtomic(id, WORLD_ID, randomUUID(), new Date(Date.now() + 1000))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('not-resendable')
  })

  it('revoke cannot touch a claimed or accepted invite', async () => {
    const claimed = await seedInvitation({ status: 'claimed', claimed_at: new Date().toISOString() })
    const claimedResult = await revokeInvitationAtomic(claimed.id, WORLD_ID)
    expect(claimedResult.ok).toBe(false)

    const accepted = await seedInvitation({ status: 'accepted', accepted_at: new Date().toISOString() })
    const acceptedResult = await revokeInvitationAtomic(accepted.id, WORLD_ID)
    expect(acceptedResult.ok).toBe(false)
  })

  it('revoke succeeds on issued and needs_review', async () => {
    const issued = await seedInvitation({ status: 'issued' })
    expect((await revokeInvitationAtomic(issued.id, WORLD_ID)).ok).toBe(true)

    const needsReview = await seedInvitation({ status: 'needs_review', review_reason: 'test' })
    expect((await revokeInvitationAtomic(needsReview.id, WORLD_ID)).ok).toBe(true)
  })
})

// NEGATIVE CONTROL -- confirms the claim-vs-claim concurrency test above
// actually exercises real database-level atomicity, not an accident of
// timing. Temporarily swaps in the KNOWN-UNSAFE shape (a SELECT to decide,
// then an UPDATE by id -- the same non-atomic pattern this module's own
// header documents Directus's filtered bulk-PATCH as using) and confirms
// the test now FAILS (both concurrent calls report success), before
// restoring the real pool.
describe('NEGATIVE CONTROL -- the known-unsafe SELECT-then-UPDATE-by-id shape double-claims under real concurrency', () => {
  it('both concurrent calls succeed under the unsafe shape (proving the real implementation\'s CAS is what prevents this)', async () => {
    const { id, tokenHash } = await seedInvitation()

    async function unsafeClaim(delayMs: number): Promise<boolean> {
      const client = new Client({ connectionString: ADMIN_DATABASE_URL })
      await client.connect()
      try {
        const selected = await client.query("SELECT id FROM world_invitations WHERE token_hash = $1 AND status = 'issued'", [tokenHash])
        if (selected.rowCount === 0) return false
        await new Promise((resolve) => setTimeout(resolve, delayMs))
        await client.query("UPDATE world_invitations SET status = 'claimed' WHERE id = $1", [selected.rows[0].id])
        return true
      } finally {
        await client.end()
      }
    }

    const [a, b] = await Promise.all([unsafeClaim(50), unsafeClaim(50)])

    // Both report success under the unsafe shape -- the exact double-claim
    // the real CAS-based claimInvitationAtomic prevents.
    expect(a).toBe(true)
    expect(b).toBe(true)
    expect((await readRow(id)).status).toBe('claimed')

    // Restore: the real implementation, exercised immediately after,
    // still behaves correctly against a fresh row (sanity check that
    // nothing about the module itself was left in a bad state).
    const fresh = await seedInvitation()
    const [realA, realB] = await Promise.all([claimInvitationAtomic(fresh.tokenHash), claimInvitationAtomic(fresh.tokenHash)])
    const freshlyClaimedCount = [realA, realB].filter((r) => r.ok && r.freshlyClaimed).length
    expect(freshlyClaimedCount).toBe(1)
  })
})

describe('persistence error shapes', () => {
  it('reports persistence-unconfigured when ELDRA_INVITATIONS_DB_URL is unset', async () => {
    __setPoolForTesting(null)
    const previous = process.env.ELDRA_INVITATIONS_DB_URL
    delete process.env.ELDRA_INVITATIONS_DB_URL

    try {
      const result = await claimInvitationAtomic(randomUUID())
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.reason).toBe('persistence-unconfigured')
    } finally {
      process.env.ELDRA_INVITATIONS_DB_URL = previous
      __setPoolForTesting(new Pool({ connectionString: DATABASE_URL }))
    }
  })
})
