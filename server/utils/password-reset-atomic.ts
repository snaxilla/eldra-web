// Password Recovery for Invited Players -- atomic reset-fence persistence.
//
// ---------------------------------------------------------------------------
// WHY THIS MODULE EXISTS
// ---------------------------------------------------------------------------
// Mirrors server/utils/world-invitation-atomic.ts's own header exactly, for
// the identical reason: every state TRANSITION a password reset goes
// through -- acquiring the per-account fence while consuming a token,
// blocking an account on an uncertain outcome, releasing the fence on a
// clean success -- must be genuinely atomic under concurrency (two valid
// reset links for the same account used at once; a login racing a reset;
// a crashed process leaving a fence held). Directus's filtered bulk-PATCH
// is NOT atomic for this purpose (see world-invitation-atomic.ts's header
// for the proof, from direct inspection of Directus 11.12.0's own
// `ItemsService` source) -- this module issues parameterized SQL directly
// against the same Postgres instance Directus uses, taking real row locks
// where a genuine compare-and-swap is required.
//
// ---------------------------------------------------------------------------
// THE FENCE, AND WHY IT HAS NO AUTOMATIC "RELEASE AND RETRY" ON FAILURE
// ---------------------------------------------------------------------------
// `eldra_accounts.active_reset_token_hash` is the fence: at most one reset
// attempt may hold it for a given account at a time. Acquiring it also
// bumps `eldra_accounts.reset_generation` by exactly 1, in the SAME
// transaction, as early as possible -- this is what closes the login race
// in server/utils/local-sessions.ts's `issueLocalSessionAtomic`: a login
// that captured the account's generation before this moment can never
// succeed after it, even if this fence is later released.
//
// Releasing the fence after ANY failure and letting a fresh attempt retry
// immediately would be actively dangerous here: a Directus password PATCH
// that Eldra gave up waiting on (timeout, connection reset, an unrecognized
// thrown error) is not guaranteed to have stopped running on Directus's own
// side. If a late-landing write from an abandoned attempt overwrote a
// LATER, successful reset's password, nothing would ever surface that to
// anyone. So: only a fully-committed, clean success ever releases the
// fence (`releaseAccountResetFence` below). Everything else sets
// `reset_blocked_reason` instead -- a terminal state with no automated
// path out, mirroring `world-invitations.ts`'s own `needs_review` posture
// for an uncertain write. Clearing it is a direct, documented manual data
// fix (see the plan's Final Report section); no admin UI exists yet.
//
// `releaseAccountResetFence`'s own gate additionally requires
// `reset_blocked_reason IS NULL` -- this is deliberate, not redundant: a
// delayed/zombie confirm attempt whose provider write actually landed must
// NOT clear a block an observer placed on this account while that attempt
// was still in flight, even though its own write succeeded. See the
// function's own comment below.
//
// ---------------------------------------------------------------------------
// CONFIGURATION
// ---------------------------------------------------------------------------
// Uses the shared lazy pool in server/utils/recovery-pool.ts
// (`ELDRA_RECOVERY_DB_URL`, the least-privilege `eldra_recovery_writer`
// role -- scripts/directus/create-eldra-recovery-writer-role.mjs), shared
// with server/utils/local-sessions.ts's own atomic session-issuance
// statement, since both operate on the same `eldra_accounts` row under the
// same role. Every value this module receives is passed as a bound
// parameter, never interpolated into SQL text.
import { getRecoveryPool, withPersistenceFailureHandling } from './recovery-pool'

const RESET_FENCE_STALE_AFTER_MS = 60_000

export type AcquireFenceFailureReason =
  | 'not-found'
  | 'already-used'
  | 'expired'
  | 'account-blocked'
  | 'reset-in-progress'
  | 'persistence-unconfigured'
  | 'persistence-failure'

export type AcquireFenceResult =
  | { ok: true; accountId: string; directusUserId: string; email: string; tokenId: string; newGeneration: number }
  | { ok: false; reason: AcquireFenceFailureReason; message: string }

// ---------------------------------------------------------------------------
// acquireFenceAndConsumeTokenAtomic -- validates+consumes a reset token AND
// acquires the account-wide fence (bumping reset_generation) in ONE
// transaction, using real row locks (`FOR UPDATE`) on both the token row
// and the account row, so a second concurrent token for the same account
// genuinely serializes against this one rather than racing it.
// ---------------------------------------------------------------------------
export async function acquireFenceAndConsumeTokenAtomic(tokenHash: string, now: Date = new Date()): Promise<AcquireFenceResult> {
  const result = await withPersistenceFailureHandling(async () => {
    const client = await getRecoveryPool().connect()
    try {
      const nowIso = now.toISOString()

      await client.query('BEGIN')
      try {
        const tokenRows = await client.query(
          `SELECT id, account_id, directus_user_id, email, used_at, expires_at
             FROM eldra_password_reset_tokens
            WHERE token_hash = $1
            FOR UPDATE`,
          [tokenHash]
        )

        if ((tokenRows.rowCount ?? 0) === 0) {
          await client.query('ROLLBACK')
          return { ok: false as const, reason: 'not-found' as const, message: 'This reset link is not valid.' }
        }

        const tokenRow = tokenRows.rows[0]

        if (tokenRow.used_at) {
          await client.query('ROLLBACK')
          return { ok: false as const, reason: 'already-used' as const, message: 'This reset link has already been used.' }
        }

        if (new Date(tokenRow.expires_at).getTime() <= now.getTime()) {
          await client.query('ROLLBACK')
          return { ok: false as const, reason: 'expired' as const, message: 'This reset link has expired.' }
        }

        const accountId = String(tokenRow.account_id)

        const accountRows = await client.query(
          `SELECT id, active_reset_token_hash, reset_fence_acquired_at, reset_blocked_reason, reset_generation
             FROM eldra_accounts
            WHERE id = $1
            FOR UPDATE`,
          [accountId]
        )

        if ((accountRows.rowCount ?? 0) === 0) {
          // The token outlived its account somehow -- treat identically to
          // "not found" rather than exposing any detail about why.
          await client.query('ROLLBACK')
          return { ok: false as const, reason: 'not-found' as const, message: 'This reset link is not valid.' }
        }

        const accountRow = accountRows.rows[0]

        if (accountRow.reset_blocked_reason) {
          await client.query('ROLLBACK')
          return { ok: false as const, reason: 'account-blocked' as const, message: 'This account needs administrator review before a password reset can continue.' }
        }

        if (accountRow.active_reset_token_hash === null) {
          const newGeneration = Number(accountRow.reset_generation ?? 0) + 1

          await client.query(
            `UPDATE eldra_accounts
                SET active_reset_token_hash = $2, reset_fence_acquired_at = $3, reset_generation = $4, updated_at = $3
              WHERE id = $1`,
            [accountId, tokenHash, nowIso, newGeneration]
          )
          await client.query('UPDATE eldra_password_reset_tokens SET used_at = $2 WHERE id = $1', [tokenRow.id, nowIso])

          await client.query('COMMIT')
          return {
            ok: true as const,
            accountId,
            directusUserId: String(tokenRow.directus_user_id),
            email: String(tokenRow.email),
            tokenId: String(tokenRow.id),
            newGeneration
          }
        }

        // Fence held by a different attempt. Age it to decide whether this
        // is merely "in progress" or has stalled (possibly crashed).
        const fenceAgeMs = accountRow.reset_fence_acquired_at
          ? now.getTime() - new Date(accountRow.reset_fence_acquired_at).getTime()
          : Number.POSITIVE_INFINITY

        if (fenceAgeMs < RESET_FENCE_STALE_AFTER_MS) {
          // This token is left unconsumed -- a legitimate retry of this
          // same link once the other attempt finishes is still possible.
          await client.query('ROLLBACK')
          return { ok: false as const, reason: 'reset-in-progress' as const, message: 'A password reset is already in progress for this account. Try again shortly.' }
        }

        // Stale fence -- the holder may have crashed. Flag the account for
        // review rather than silently reclaiming the fence; see this
        // module's header for why reclaiming would be unsafe.
        await client.query(
          `UPDATE eldra_accounts
              SET reset_blocked_reason = $2, updated_at = $3
            WHERE id = $1`,
          [accountId, 'Reset fence held by a previous attempt exceeded 60 seconds without completing; flagged for administrator review.', nowIso]
        )
        await client.query('COMMIT')
        return { ok: false as const, reason: 'account-blocked' as const, message: 'This account needs administrator review before a password reset can continue.' }
      } catch (txError) {
        await client.query('ROLLBACK').catch(() => {})
        throw txError
      }
    } finally {
      client.release()
    }
  })

  return result
}

export type BlockAccountResetResult =
  | { ok: true; alreadyBlocked: boolean }
  | { ok: false; reason: 'fence-lost' | 'persistence-unconfigured' | 'persistence-failure'; message: string }

// ---------------------------------------------------------------------------
// blockAccountReset -- called on any provider-write outcome Eldra cannot
// confirm succeeded or failed cleanly (a thrown error from the Directus
// password PATCH itself). Gated on this exact attempt's token hash still
// holding the fence, so a late call from an attempt that was already
// superseded cannot clobber a state some other process has since moved on
// from.
// ---------------------------------------------------------------------------
export async function blockAccountReset(accountId: string, tokenHash: string, reason: string, now: Date = new Date()): Promise<BlockAccountResetResult> {
  const result = await withPersistenceFailureHandling(async () => {
    const client = await getRecoveryPool().connect()
    try {
      const rows = await client.query(
        `UPDATE eldra_accounts
            SET reset_blocked_reason = $3, updated_at = $4
          WHERE id = $1 AND active_reset_token_hash = $2 AND reset_blocked_reason IS NULL
          RETURNING id`,
        [accountId, tokenHash, reason, now.toISOString()]
      )

      if ((rows.rowCount ?? 0) > 0) {
        return { ok: true as const, alreadyBlocked: false }
      }

      const check = await client.query('SELECT reset_blocked_reason FROM eldra_accounts WHERE id = $1 AND active_reset_token_hash = $2', [accountId, tokenHash])
      if ((check.rowCount ?? 0) > 0) {
        // Still holds the fence, already blocked by a concurrent caller --
        // idempotent, not an error.
        return { ok: true as const, alreadyBlocked: true }
      }

      // This attempt no longer holds the fence at all (released or
      // superseded by something else) -- nothing safe to do here; the
      // caller should treat this the same as "needs administrator review"
      // regardless, since the uncertain write still happened.
      return { ok: false as const, reason: 'fence-lost' as const, message: 'This attempt no longer holds the reset fence for this account.' }
    } finally {
      client.release()
    }
  })

  return result
}

export type ReleaseFenceResult =
  | { ok: true }
  | { ok: false; reason: 'fence-lost' | 'persistence-unconfigured' | 'persistence-failure'; message: string }

// ---------------------------------------------------------------------------
// releaseAccountResetFence -- called ONLY after a fully successful,
// confirmed password write. The gate on `reset_blocked_reason IS NULL` is
// load-bearing, not defensive filler: if an observer blocked this account
// WHILE this attempt's own provider write was still in flight, this
// attempt must not clear that block or report success, even though its
// write may have actually landed for real. A 0-row result here means
// exactly that happened -- the caller converges to the same "needs
// administrator review" outcome a freshly-blocked account already shows,
// and must not mark sibling tokens used.
// ---------------------------------------------------------------------------
export async function releaseAccountResetFence(accountId: string, tokenHash: string, now: Date = new Date()): Promise<ReleaseFenceResult> {
  const result = await withPersistenceFailureHandling(async () => {
    const client = await getRecoveryPool().connect()
    try {
      const rows = await client.query(
        `UPDATE eldra_accounts
            SET active_reset_token_hash = NULL, reset_fence_acquired_at = NULL, updated_at = $3
          WHERE id = $1 AND active_reset_token_hash = $2 AND reset_blocked_reason IS NULL
          RETURNING id`,
        [accountId, tokenHash, now.toISOString()]
      )

      if ((rows.rowCount ?? 0) > 0) {
        return { ok: true as const }
      }

      return { ok: false as const, reason: 'fence-lost' as const, message: 'This account was blocked or its reset fence was already released by another attempt; this write needs administrator review.' }
    } finally {
      client.release()
    }
  })

  return result
}

export type InvalidateSiblingsResult =
  | { ok: true; invalidatedCount: number }
  | { ok: false; reason: 'persistence-unconfigured' | 'persistence-failure'; message: string }

// ---------------------------------------------------------------------------
// invalidateSiblingTokensAtomic -- after a successful reset, every other
// still-unused token for the same account is marked used so it can never
// be redeemed later. No row lock needed: the fence above already
// serializes resets for this account, and double-marking a token used is
// harmless (used_at is one-way).
// ---------------------------------------------------------------------------
export async function invalidateSiblingTokensAtomic(accountId: string, excludeTokenHash: string, now: Date = new Date()): Promise<InvalidateSiblingsResult> {
  const result = await withPersistenceFailureHandling(async () => {
    const client = await getRecoveryPool().connect()
    try {
      const rows = await client.query(
        `UPDATE eldra_password_reset_tokens
            SET used_at = $3
          WHERE account_id = $1 AND token_hash <> $2 AND used_at IS NULL
          RETURNING id`,
        [accountId, excludeTokenHash, now.toISOString()]
      )
      return { ok: true as const, invalidatedCount: rows.rowCount ?? 0 }
    } finally {
      client.release()
    }
  })

  return result
}

export { __setRecoveryPoolForTesting as __setPoolForTesting, __closeRecoveryPoolForTesting as __closePoolForTesting } from './recovery-pool'
