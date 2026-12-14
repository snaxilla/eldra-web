// Real PostgreSQL integration tests -- Password Recovery for Invited
// Players, eldra_accounts reset-fence/generation transitions and
// eldra_password_reset_tokens consumption.
//
// Runs against a DISPOSABLE Postgres instance only (never production,
// never the live dev Directus database) -- mirrors
// world-invitation-atomic.integration.test.ts's own structure exactly:
// `ELDRA_RECOVERY_DB_URL` is deliberately the LEAST-PRIVILEGE
// `eldra_recovery_writer` role (scripts/directus/create-eldra-recovery-writer-role.mjs),
// never a superuser -- test setup/teardown (TRUNCATE, seeding rows) uses a
// SEPARATE `ELDRA_RECOVERY_TEST_ADMIN_DB_URL` superuser connection, never
// imported by the module under test.
//
// Requires `eldra_accounts` (with the recovery fields --
// scripts/directus/add-eldra-accounts-recovery-fields.mjs) and
// `eldra_password_reset_tokens` (scripts/directus/create-password-reset-tokens-schema.mjs)
// tables already created against this disposable instance (run
// scripts/directus/bootstrap.mjs against it first).
//
// Run via `pnpm run test:integration`, never as part of the ordinary
// `pnpm run test` (see vitest.integration.config.ts's own separate
// `include`).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Client, Pool } from 'pg'
import {
  acquireFenceAndConsumeTokenAtomic,
  blockAccountReset,
  invalidateSiblingTokensAtomic,
  releaseAccountResetFence,
  __closePoolForTesting,
  __setPoolForTesting
} from '../../server/utils/password-reset-atomic'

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
  await __closePoolForTesting()
})

beforeEach(async () => {
  await admin.query('TRUNCATE eldra_password_reset_tokens')
  await admin.query('TRUNCATE eldra_accounts CASCADE')
})

afterEach(async () => {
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

async function seedToken(accountId: string, overrides: Record<string, unknown> = {}): Promise<{ id: string; tokenHash: string }> {
  const tokenHash = (overrides.token_hash as string) ?? randomUUID()
  const now = new Date()
  const row = {
    // Directus generates ids at the app layer (`special: ['uuid']`, not a
    // Postgres column default) -- a raw SQL insert bypassing Directus must
    // supply its own, same as production's issueLocalSessionAtomic does.
    id: randomUUID(),
    account_id: accountId,
    directus_user_id: randomUUID(),
    email: 'player@example.test',
    token_hash: tokenHash,
    created_at: now.toISOString(),
    expires_at: new Date(now.getTime() + 30 * 60 * 1000).toISOString(),
    used_at: null,
    requested_ip: null,
    ...overrides
  }

  const res = await admin.query(
    `INSERT INTO eldra_password_reset_tokens
      (id, account_id, directus_user_id, email, token_hash, created_at, expires_at, used_at, requested_ip)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     RETURNING id`,
    [row.id, row.account_id, row.directus_user_id, row.email, row.token_hash, row.created_at, row.expires_at, row.used_at, row.requested_ip]
  )

  return { id: res.rows[0].id, tokenHash: row.token_hash }
}

async function readAccount(id: string): Promise<any> {
  const res = await admin.query('SELECT * FROM eldra_accounts WHERE id = $1', [id])
  return res.rows[0] ?? null
}

async function readToken(id: string): Promise<any> {
  const res = await admin.query('SELECT * FROM eldra_password_reset_tokens WHERE id = $1', [id])
  return res.rows[0] ?? null
}

describe('acquireFenceAndConsumeTokenAtomic', () => {
  it('a clean acquire: consumes the token, sets the fence, and bumps the generation by exactly 1', async () => {
    const accountId = await seedAccount()
    const { id: tokenId, tokenHash } = await seedToken(accountId)

    const result = await acquireFenceAndConsumeTokenAtomic(tokenHash)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.accountId).toBe(accountId)
    expect(result.newGeneration).toBe(1)

    const account = await readAccount(accountId)
    expect(account.active_reset_token_hash).toBe(tokenHash)
    expect(account.reset_generation).toBe(1)
    expect(account.reset_fence_acquired_at).not.toBeNull()

    const token = await readToken(tokenId)
    expect(token.used_at).not.toBeNull()
  })

  it('an unknown token hash: not-found, nothing written', async () => {
    const result = await acquireFenceAndConsumeTokenAtomic(randomUUID())
    expect(result).toMatchObject({ ok: false, reason: 'not-found' })
  })

  it('an already-used token: already-used, nothing re-written', async () => {
    const accountId = await seedAccount()
    const usedAt = new Date().toISOString()
    const { tokenHash } = await seedToken(accountId, { used_at: usedAt })

    const result = await acquireFenceAndConsumeTokenAtomic(tokenHash)
    expect(result).toMatchObject({ ok: false, reason: 'already-used' })

    const account = await readAccount(accountId)
    expect(account.active_reset_token_hash).toBeNull()
  })

  it('an expired token: expired, nothing written', async () => {
    const accountId = await seedAccount()
    const past = new Date(Date.now() - 60_000).toISOString()
    const { tokenHash } = await seedToken(accountId, { expires_at: past })

    const result = await acquireFenceAndConsumeTokenAtomic(tokenHash)
    expect(result).toMatchObject({ ok: false, reason: 'expired' })
  })

  it('an already-blocked account: account-blocked, and this token is left UNCONSUMED', async () => {
    const accountId = await seedAccount({ reset_blocked_reason: 'blocked for a prior uncertain write' })
    const { id: tokenId, tokenHash } = await seedToken(accountId)

    const result = await acquireFenceAndConsumeTokenAtomic(tokenHash)
    expect(result).toMatchObject({ ok: false, reason: 'account-blocked' })

    const token = await readToken(tokenId)
    expect(token.used_at).toBeNull()
  })

  it('two genuinely concurrent tokens for the SAME account: exactly one acquires the fence and bumps the generation; the loser is left unconsumed and reports reset-in-progress', async () => {
    const accountId = await seedAccount()
    const tokenA = await seedToken(accountId)
    const tokenB = await seedToken(accountId)

    const [resultA, resultB] = await Promise.all([
      acquireFenceAndConsumeTokenAtomic(tokenA.tokenHash),
      acquireFenceAndConsumeTokenAtomic(tokenB.tokenHash)
    ])

    const results = [resultA, resultB]
    const winners = results.filter((r) => r.ok)
    const losers = results.filter((r) => !r.ok)

    expect(winners).toHaveLength(1)
    expect(losers).toHaveLength(1)
    expect((losers[0] as any).reason).toBe('reset-in-progress')

    const account = await readAccount(accountId)
    expect(account.reset_generation).toBe(1) // bumped exactly once, not twice

    const [rowA, rowB] = await Promise.all([readToken(tokenA.id), readToken(tokenB.id)])
    const consumedCount = [rowA, rowB].filter((r) => r.used_at !== null).length
    expect(consumedCount).toBe(1) // exactly the winner's token was consumed
  })

  it('a stale fence (held 60s+ by a different token): flags the account blocked rather than silently reclaiming it, and this token is left unconsumed', async () => {
    const staleFenceHash = randomUUID()
    const staleAcquiredAt = new Date(Date.now() - 61_000).toISOString()
    const accountId = await seedAccount({ active_reset_token_hash: staleFenceHash, reset_fence_acquired_at: staleAcquiredAt })
    const { id: tokenId, tokenHash } = await seedToken(accountId)

    const result = await acquireFenceAndConsumeTokenAtomic(tokenHash)
    expect(result).toMatchObject({ ok: false, reason: 'account-blocked' })

    const account = await readAccount(accountId)
    expect(account.reset_blocked_reason).not.toBeNull()
    // The STALE fence is left exactly as it was -- this function never
    // clears a fence it didn't itself acquire.
    expect(account.active_reset_token_hash).toBe(staleFenceHash)

    const token = await readToken(tokenId)
    expect(token.used_at).toBeNull()
  })

  it('a fresh fence (under 60s, held by a different token): reset-in-progress, nothing blocked, nothing consumed', async () => {
    const freshFenceHash = randomUUID()
    const accountId = await seedAccount({ active_reset_token_hash: freshFenceHash, reset_fence_acquired_at: new Date().toISOString() })
    const { id: tokenId, tokenHash } = await seedToken(accountId)

    const result = await acquireFenceAndConsumeTokenAtomic(tokenHash)
    expect(result).toMatchObject({ ok: false, reason: 'reset-in-progress' })

    const account = await readAccount(accountId)
    expect(account.reset_blocked_reason).toBeNull()

    const token = await readToken(tokenId)
    expect(token.used_at).toBeNull()
  })
})

describe('releaseAccountResetFence -- round-4 correction: conditional on reset_blocked_reason IS NULL', () => {
  it('a clean release after a clean acquire: succeeds, fence cleared', async () => {
    const accountId = await seedAccount()
    const { tokenHash } = await seedToken(accountId)
    const acquired = await acquireFenceAndConsumeTokenAtomic(tokenHash)
    expect(acquired.ok).toBe(true)

    const released = await releaseAccountResetFence(accountId, tokenHash)
    expect(released).toMatchObject({ ok: true })

    const account = await readAccount(accountId)
    expect(account.active_reset_token_hash).toBeNull()
    expect(account.reset_fence_acquired_at).toBeNull()
  })

  it('THE BUG THIS CLOSES: a delayed worker whose provider write landed late must NOT clear a block an observer placed while it was in flight', async () => {
    const accountId = await seedAccount()
    const { tokenHash } = await seedToken(accountId)
    const acquired = await acquireFenceAndConsumeTokenAtomic(tokenHash)
    expect(acquired.ok).toBe(true)

    // An observer (e.g. a thrown error from the SAME attempt's own
    // provider-write step) blocks the account WHILE the original attempt
    // is still "in flight" from the test's point of view.
    const blocked = await blockAccountReset(accountId, tokenHash, 'simulated uncertain provider write')
    expect(blocked).toMatchObject({ ok: true, alreadyBlocked: false })

    // The ORIGINAL attempt's delayed success path now tries to release --
    // as if its own password write actually landed moments later. This
    // must NOT succeed, and must NOT clear the block.
    const released = await releaseAccountResetFence(accountId, tokenHash)
    expect(released).toMatchObject({ ok: false, reason: 'fence-lost' })

    const account = await readAccount(accountId)
    expect(account.reset_blocked_reason).not.toBeNull()
    // The fence itself is untouched by the failed release attempt.
    expect(account.active_reset_token_hash).toBe(tokenHash)
  })
})

describe('blockAccountReset', () => {
  it('idempotent: a second call while already blocked by this same token reports alreadyBlocked, does not error', async () => {
    const accountId = await seedAccount()
    const { tokenHash } = await seedToken(accountId)
    await acquireFenceAndConsumeTokenAtomic(tokenHash)

    const first = await blockAccountReset(accountId, tokenHash, 'first reason')
    expect(first).toMatchObject({ ok: true, alreadyBlocked: false })

    const second = await blockAccountReset(accountId, tokenHash, 'second reason')
    expect(second).toMatchObject({ ok: true, alreadyBlocked: true })
  })
})

describe('persistence error shapes', () => {
  it('reports persistence-unconfigured when ELDRA_RECOVERY_DB_URL is unset', async () => {
    __setPoolForTesting(null)
    const previous = process.env.ELDRA_RECOVERY_DB_URL
    delete process.env.ELDRA_RECOVERY_DB_URL

    try {
      const result = await acquireFenceAndConsumeTokenAtomic(randomUUID())
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.reason).toBe('persistence-unconfigured')
    } finally {
      process.env.ELDRA_RECOVERY_DB_URL = previous
      __setPoolForTesting(new Pool({ connectionString: DATABASE_URL }))
    }
  })
})

describe('invalidateSiblingTokensAtomic', () => {
  it('marks every OTHER unused token for the account used, leaving the excluded one untouched', async () => {
    const accountId = await seedAccount()
    const own = await seedToken(accountId)
    const sibling = await seedToken(accountId)

    const result = await invalidateSiblingTokensAtomic(accountId, own.tokenHash)
    expect(result).toMatchObject({ ok: true, invalidatedCount: 1 })

    const ownRow = await readToken(own.id)
    const siblingRow = await readToken(sibling.id)
    expect(ownRow.used_at).toBeNull()
    expect(siblingRow.used_at).not.toBeNull()
  })
})
