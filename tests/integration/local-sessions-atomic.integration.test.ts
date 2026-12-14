// Real PostgreSQL integration tests -- Password Recovery for Invited
// Players, local-sessions.ts's issueLocalSessionAtomic (the ONE raw-SQL
// statement this module needs) and the login-race it exists to close.
//
// Runs against the SAME disposable instance as
// password-reset-atomic.integration.test.ts (ELDRA_RECOVERY_DB_URL) --
// both modules share server/utils/recovery-pool.ts's one lazy pool.
// Requires `eldra_accounts` (recovery fields),
// `eldra_password_reset_tokens`, and `eldra_local_sessions` tables already
// created (run scripts/directus/bootstrap.mjs against it first).
//
// THE RACE THIS FILE PROVES CLOSED: a login captures the account's
// reset_generation via an ordinary, UNLOCKED read, then performs a slow,
// network-bound step (Directus's own /auth/login -- not reproduced here;
// what matters is that it happens entirely OUTSIDE this one atomic
// statement) before calling issueLocalSessionAtomic with the generation it
// captured earlier. If a password reset's own fence-acquire -- a genuine
// row-locked transaction -- completes and bumps the generation at any
// point in that window, EVEN IF its own fence is later released,
// issueLocalSessionAtomic's real `SELECT ... FOR UPDATE` re-check must
// still catch the staleness and refuse to insert a session, no cookie of
// any kind.
//
// Run via `pnpm run test:integration`, never as part of the ordinary
// `pnpm run test`.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Client, Pool } from 'pg'
import { acquireFenceAndConsumeTokenAtomic, releaseAccountResetFence } from '../../server/utils/password-reset-atomic'
import { issueLocalSessionAtomic } from '../../server/utils/local-sessions'
import { __closeRecoveryPoolForTesting, __setRecoveryPoolForTesting } from '../../server/utils/recovery-pool'

const DATABASE_URL = process.env.ELDRA_RECOVERY_DB_URL
const ADMIN_DATABASE_URL = process.env.ELDRA_RECOVERY_TEST_ADMIN_DB_URL ?? DATABASE_URL

if (!DATABASE_URL) {
  throw new Error(
    'ELDRA_RECOVERY_DB_URL is not set -- these are real integration tests against a disposable ' +
    'PostgreSQL instance and cannot run without one. See this file\'s own header.'
  )
}

process.env.ELDRA_RECOVERY_DB_URL = DATABASE_URL

let admin: Client

beforeAll(async () => {
  admin = new Client({ connectionString: ADMIN_DATABASE_URL })
  await admin.connect()
})

afterAll(async () => {
  await admin.end()
  await __closeRecoveryPoolForTesting()
})

beforeEach(async () => {
  await admin.query('TRUNCATE eldra_local_sessions')
  await admin.query('TRUNCATE eldra_password_reset_tokens')
  await admin.query('TRUNCATE eldra_accounts CASCADE')
})

afterEach(async () => {
  await admin.query('TRUNCATE eldra_local_sessions')
  await admin.query('TRUNCATE eldra_password_reset_tokens')
  await admin.query('TRUNCATE eldra_accounts CASCADE')
})

async function seedAccount(overrides: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID()
  const now = new Date().toISOString()
  const row = {
    id,
    display_name: 'Test Player',
    status: 'active',
    email_verified_at: now,
    verified_email: 'player@example.test',
    active_reset_token_hash: null,
    reset_fence_acquired_at: null,
    reset_blocked_reason: null,
    reset_generation: 0,
    created_at: now,
    updated_at: now,
    ...overrides
  }

  await admin.query(
    `INSERT INTO eldra_accounts
      (id, display_name, status, email_verified_at, verified_email, active_reset_token_hash, reset_fence_acquired_at, reset_blocked_reason, reset_generation, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [row.id, row.display_name, row.status, row.email_verified_at, row.verified_email, row.active_reset_token_hash, row.reset_fence_acquired_at, row.reset_blocked_reason, row.reset_generation, row.created_at, row.updated_at]
  )

  return id
}

async function seedToken(accountId: string): Promise<{ id: string; tokenHash: string }> {
  const tokenHash = randomUUID()
  const now = new Date()
  // Directus generates ids at the app layer (`special: ['uuid']`, not a
  // Postgres column default) -- a raw SQL insert bypassing Directus must
  // supply its own, same as production's issueLocalSessionAtomic does.
  const id = randomUUID()
  const res = await admin.query(
    `INSERT INTO eldra_password_reset_tokens
      (id, account_id, directus_user_id, email, token_hash, created_at, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     RETURNING id`,
    [id, accountId, randomUUID(), 'player@example.test', tokenHash, now.toISOString(), new Date(now.getTime() + 30 * 60 * 1000).toISOString()]
  )
  return { id: res.rows[0].id, tokenHash }
}

async function readAccount(id: string): Promise<any> {
  const res = await admin.query('SELECT * FROM eldra_accounts WHERE id = $1', [id])
  return res.rows[0] ?? null
}

async function countLocalSessions(accountId: string): Promise<number> {
  const res = await admin.query('SELECT count(*)::int AS count FROM eldra_local_sessions WHERE account_id = $1', [accountId])
  return res.rows[0].count
}

describe('issueLocalSessionAtomic -- ordinary cases', () => {
  it('a clean issue against a fresh, unblocked, un-fenced account at generation 0 succeeds', async () => {
    const accountId = await seedAccount()

    const result = await issueLocalSessionAtomic(accountId, 0, 'directus-access-token', 'directus-refresh-token')

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.token).toBeTruthy()
    expect(await countLocalSessions(accountId)).toBe(1)
  })

  it('a stale expectedGeneration (account has since moved to a later generation) is refused: superseded, no session row', async () => {
    const accountId = await seedAccount({ reset_generation: 1 })

    const result = await issueLocalSessionAtomic(accountId, 0, 'at', 'rt')

    expect(result).toMatchObject({ ok: false, reason: 'superseded' })
    expect(await countLocalSessions(accountId)).toBe(0)
  })

  it('an account with a reset fence currently held is refused: reset-in-progress, no session row', async () => {
    const accountId = await seedAccount({ active_reset_token_hash: randomUUID(), reset_fence_acquired_at: new Date().toISOString() })

    const result = await issueLocalSessionAtomic(accountId, 0, 'at', 'rt')

    expect(result).toMatchObject({ ok: false, reason: 'reset-in-progress' })
    expect(await countLocalSessions(accountId)).toBe(0)
  })

  it('a blocked account is refused: blocked, no session row', async () => {
    const accountId = await seedAccount({ reset_blocked_reason: 'needs review' })

    const result = await issueLocalSessionAtomic(accountId, 0, 'at', 'rt')

    expect(result).toMatchObject({ ok: false, reason: 'blocked' })
    expect(await countLocalSessions(accountId)).toBe(0)
  })
})

describe('persistence error shapes', () => {
  it('reports persistence-unconfigured when ELDRA_RECOVERY_DB_URL is unset', async () => {
    __setRecoveryPoolForTesting(null)
    const previous = process.env.ELDRA_RECOVERY_DB_URL
    delete process.env.ELDRA_RECOVERY_DB_URL

    try {
      const result = await issueLocalSessionAtomic(randomUUID(), 0, 'at', 'rt')
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.reason).toBe('persistence-unconfigured')
    } finally {
      process.env.ELDRA_RECOVERY_DB_URL = previous
      __setRecoveryPoolForTesting(new Pool({ connectionString: DATABASE_URL }))
    }
  })
})

describe('issueLocalSessionAtomic -- THE LOGIN RACE', () => {
  it('a generation captured BEFORE a full password reset (acquire + release) is rejected even though the reset\'s own fence has already been released by the time the login resumes', async () => {
    const accountId = await seedAccount()

    // The login's own pre-auth read -- captured BEFORE anything else
    // happens, exactly as server/api/auth/login.post.ts does via
    // resolveRecoveryEligibilityByEmail.
    const capturedGeneration = (await readAccount(accountId)).reset_generation
    expect(capturedGeneration).toBe(0)

    // While the login is "paused" (standing in for Directus's own
    // /auth/login network round trip, which happens entirely outside this
    // one atomic statement), a FULL password reset runs to completion --
    // fence acquired, generation bumped, fence released. By the time the
    // login resumes, there is no fence held at all.
    const { tokenHash } = await seedToken(accountId)
    const acquired = await acquireFenceAndConsumeTokenAtomic(tokenHash)
    expect(acquired.ok).toBe(true)
    if (!acquired.ok) return
    const released = await releaseAccountResetFence(accountId, tokenHash)
    expect(released.ok).toBe(true)

    const accountAfterReset = await readAccount(accountId)
    expect(accountAfterReset.reset_generation).toBe(1)
    expect(accountAfterReset.active_reset_token_hash).toBeNull() // fence genuinely released

    // The login now resumes and calls the one atomic statement with its
    // EARLIER-captured (now stale) generation.
    const loginResult = await issueLocalSessionAtomic(accountId, capturedGeneration, 'stale-login-access-token', 'stale-login-refresh-token')

    expect(loginResult).toMatchObject({ ok: false, reason: 'superseded' })
    expect(await countLocalSessions(accountId)).toBe(0)
  })

  it('REAL concurrency: a login racing a reset fence-acquire on the same account row -- whichever genuinely locks first wins, and the outcome is internally consistent either way', async () => {
    const accountId = await seedAccount()
    const { tokenHash } = await seedToken(accountId)

    const [loginResult, resetResult] = await Promise.all([
      issueLocalSessionAtomic(accountId, 0, 'at', 'rt'),
      acquireFenceAndConsumeTokenAtomic(tokenHash)
    ])

    // The reset's own fence-acquire always takes its lock and commits
    // (nothing here can make IT fail) -- it is the login's outcome that
    // depends on ordering.
    expect(resetResult.ok).toBe(true)

    if (loginResult.ok) {
      // The login's SELECT ... FOR UPDATE locked the account row and
      // committed BEFORE the reset's own lock attempt -- a legitimate
      // ordering (the login genuinely happened first). A session row
      // must exist.
      expect(await countLocalSessions(accountId)).toBe(1)
    } else {
      // The reset locked first, bumped the generation, and committed
      // before the login's own statement could acquire the same lock --
      // the login then correctly observes the new generation and refuses.
      expect(loginResult.reason).toBe('superseded')
      expect(await countLocalSessions(accountId)).toBe(0)
    }
  })
})
