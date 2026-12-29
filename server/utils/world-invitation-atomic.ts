// World Invitation Atomic Persistence -- Player Onboarding Pass 2 (Email
// Invite Flow).
//
// ---------------------------------------------------------------------------
// WHY THIS MODULE EXISTS
// ---------------------------------------------------------------------------
// Every status/ownership TRANSITION an invitation goes through -- claim,
// provisioning-lease acquire, record-account, mark-needs-review, finalize,
// resend, revoke -- is a conditional write ("only if the row is still in
// state X") that MUST be genuinely atomic under concurrency: two players
// opening the same emailed link at once, a GM resending while an accept is
// mid-flight, two requests racing to resume the same stalled provisioning
// attempt. Directus's filtered bulk-PATCH (`PATCH /items/x?filter[...]`)
// is NOT atomic for this purpose -- proven by direct inspection of Directus
// 11.12.0's own `ItemsService` source (the same finding
// server/utils/character-resource-atomic.ts's own header documents):
// `getKeysByQuery` resolves matching ids via a SEPARATE, earlier SELECT;
// the later `updateMany` writes `WHERE id IN (keys)`, never re-checking
// the original filter condition at write time. Two concurrent requests
// racing the identical filtered PATCH can both "win".
//
// This module is the single place that performs a genuinely atomic,
// database-level conditional mutation against the `world_invitations` row,
// by issuing one parameterized SQL statement directly against the
// Postgres instance Directus itself uses -- mirroring
// character-resource-atomic.ts's pattern exactly, including its Pool/
// ConfigurationError/withPersistenceFailureHandling shape.
//
// ---------------------------------------------------------------------------
// WHAT THIS MODULE IS NOT
// ---------------------------------------------------------------------------
// Not a general persistence layer for invitations: creating a new
// invitation row and reading the roster list for a GM's Pending Invites
// panel are both plain, ordinary Directus REST writes/reads (no
// conditional transition is involved in either), and stay in
// server/utils/world-invitations.ts using the ordinary service token.
// Only the conditional TRANSITIONS live here.
//
// ---------------------------------------------------------------------------
// CONFIGURATION
// ---------------------------------------------------------------------------
// Reads `process.env.ELDRA_INVITATIONS_DB_URL` lazily, on first use,
// throwing a clear configuration error rather than silently falling back
// to a less-safe path. The credential names the least-privilege
// `eldra_invitations_writer` role (scripts/directus/create-invitations-writer-role.mjs)
// -- SELECT/UPDATE only on `world_invitations`, nothing else.
//
// SQL INJECTION -- every value this module receives is passed as a bound
// parameter, never interpolated into SQL text.
//
// NO-RECLAIM RULE (see the approved plan's own "Acceptance and recovery"
// section). `acquireProvisioningLeaseAtomic` NEVER takes over an
// already-held lease, even a stale one -- a timeout does not prove the
// original holder stopped. A second request that finds a stale lease must
// call `flagStaleProvisioningAtomic` instead, which moves the row straight
// to `needs_review` rather than letting anyone provision from it again.

import { randomUUID } from 'node:crypto'
import { Pool, type PoolConfig } from 'pg'

let pool: Pool | null = null

function getPool(): Pool {
  if (pool) return pool

  const connectionString = process.env.ELDRA_INVITATIONS_DB_URL
  if (!connectionString) {
    throw new ConfigurationError('ELDRA_INVITATIONS_DB_URL is not configured -- atomic invitation persistence cannot run')
  }

  const config: PoolConfig = {
    connectionString,
    // Small and bounded -- invitation accept/resend/revoke volume is low
    // and bursty, never a bulk path.
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000
  }

  pool = new Pool(config)
  return pool
}

class ConfigurationError extends Error {}

type PersistenceFailure = { ok: false; reason: 'persistence-unconfigured' | 'persistence-failure'; message: string }

async function withPersistenceFailureHandling<T>(fn: () => Promise<T>): Promise<T | PersistenceFailure> {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof ConfigurationError) {
      return { ok: false, reason: 'persistence-unconfigured', message: error.message }
    }
    return {
      ok: false,
      reason: 'persistence-failure',
      message: error instanceof Error ? error.message : 'Atomic invitation persistence failed for an unknown reason'
    }
  }
}

export type InvitationSnapshot = {
  id: string
  worldId: string
  email: string
  role: string
  status: string
  acceptingAccountId: string | null
  processingAttemptId: string | null
  processingStartedAt: string | null
}

function toSnapshot(row: any): InvitationSnapshot {
  return {
    id: String(row.id),
    worldId: String(row.world_id),
    email: String(row.email),
    role: String(row.role),
    status: String(row.status),
    acceptingAccountId: row.accepting_account_id ?? null,
    processingAttemptId: row.processing_attempt_id ?? null,
    processingStartedAt: row.processing_started_at ? new Date(row.processing_started_at).toISOString() : null
  }
}

const SNAPSHOT_COLUMNS = 'id, world_id, email, role, status, accepting_account_id, processing_attempt_id, processing_started_at'

async function readSnapshotByTokenHash(client: { query: (sql: string, params: unknown[]) => Promise<any> }, tokenHash: string): Promise<InvitationSnapshot | null> {
  const rows = await client.query(`SELECT ${SNAPSHOT_COLUMNS} FROM world_invitations WHERE token_hash = $1`, [tokenHash])
  return (rows.rowCount ?? 0) > 0 ? toSnapshot(rows.rows[0]) : null
}

async function readSnapshotById(client: { query: (sql: string, params: unknown[]) => Promise<any> }, invitationId: string, worldId: string | number): Promise<InvitationSnapshot | null> {
  const rows = await client.query(`SELECT ${SNAPSHOT_COLUMNS} FROM world_invitations WHERE id = $1 AND world_id = $2`, [invitationId, Number(worldId)])
  return (rows.rowCount ?? 0) > 0 ? toSnapshot(rows.rows[0]) : null
}

// ---------------------------------------------------------------------------
// claimInvitationAtomic -- issued -> claimed, gated on expires_at > now.
// ---------------------------------------------------------------------------
export type ClaimInvitationFailureReason =
  | 'not-found'
  | 'expired'
  | 'revoked'
  | 'needs-review'
  | 'already-accepted'
  | 'persistence-unconfigured'
  | 'persistence-failure'

export type ClaimInvitationResult =
  | { ok: true; freshlyClaimed: boolean; invitation: InvitationSnapshot }
  | { ok: false; reason: ClaimInvitationFailureReason; message: string }

export async function claimInvitationAtomic(tokenHash: string, now: Date = new Date()): Promise<ClaimInvitationResult> {
  const result = await withPersistenceFailureHandling(async () => {
    const client = await getPool().connect()
    try {
      const nowIso = now.toISOString()
      const sql = `
        UPDATE world_invitations
        SET status = 'claimed', claimed_at = $2, updated_at = $2
        WHERE token_hash = $1 AND status = 'issued' AND expires_at > $2
        RETURNING ${SNAPSHOT_COLUMNS}
      `
      const rows = await client.query(sql, [tokenHash, nowIso])

      if ((rows.rowCount ?? 0) > 0) {
        return { ok: true as const, freshlyClaimed: true, invitation: toSnapshot(rows.rows[0]) }
      }

      // Zero rows matched -- disambiguate with a read-only follow-up,
      // purely for an honest outcome, never to decide whether to retry.
      const snapshot = await readSnapshotByTokenHash(client, tokenHash)
      if (!snapshot) {
        return { ok: false as const, reason: 'not-found' as const, message: 'This invitation link is not valid.' }
      }

      if (snapshot.status === 'claimed') {
        // A legitimate retry of a still-in-flight accept attempt -- the
        // ONLY non-terminal miss outcome. The caller proceeds to step 3
        // (acquire the provisioning lease) using this same snapshot.
        return { ok: true as const, freshlyClaimed: false, invitation: snapshot }
      }

      if (snapshot.status === 'accepted') {
        return { ok: false as const, reason: 'already-accepted' as const, message: 'This invitation has already been completed. Sign in with the email and password you set.' }
      }

      if (snapshot.status === 'revoked') {
        return { ok: false as const, reason: 'revoked' as const, message: 'This invitation has been revoked.' }
      }

      if (snapshot.status === 'needs_review') {
        return { ok: false as const, reason: 'needs-review' as const, message: 'This invitation needs administrator review before it can be used.' }
      }

      // status === 'issued' but expires_at <= now.
      return { ok: false as const, reason: 'expired' as const, message: 'This invitation has expired.' }
    } finally {
      client.release()
    }
  })

  return result
}

// ---------------------------------------------------------------------------
// acquireProvisioningLeaseAtomic -- claimed, no lease held -> lease held by
// this attemptId. NEVER reclaims an already-held lease, stale or not.
// ---------------------------------------------------------------------------
export type AcquireLeaseFailureReason =
  | 'not-found'
  | 'status-changed'
  | 'lease-held-fresh'
  | 'lease-held-stale'
  | 'persistence-unconfigured'
  | 'persistence-failure'

export type AcquireLeaseResult =
  | { ok: true; invitation: InvitationSnapshot }
  | { ok: false; reason: AcquireLeaseFailureReason; message: string; currentStatus?: string; leaseAgeMs?: number }

const LEASE_STALE_AFTER_MS = 60_000

export async function acquireProvisioningLeaseAtomic(tokenHash: string, attemptId: string, now: Date = new Date()): Promise<AcquireLeaseResult> {
  const result = await withPersistenceFailureHandling(async () => {
    const client = await getPool().connect()
    try {
      const nowIso = now.toISOString()
      const sql = `
        UPDATE world_invitations
        SET processing_attempt_id = $2, processing_started_at = $3, updated_at = $3
        WHERE token_hash = $1 AND status = 'claimed' AND processing_attempt_id IS NULL
        RETURNING ${SNAPSHOT_COLUMNS}
      `
      const rows = await client.query(sql, [tokenHash, attemptId, nowIso])

      if ((rows.rowCount ?? 0) > 0) {
        return { ok: true as const, invitation: toSnapshot(rows.rows[0]) }
      }

      const snapshot = await readSnapshotByTokenHash(client, tokenHash)
      if (!snapshot) {
        return { ok: false as const, reason: 'not-found' as const, message: 'This invitation link is not valid.' }
      }

      if (snapshot.status !== 'claimed') {
        // Moved on since the caller's own claim read (e.g. a concurrent
        // observer already flagged needs_review, or this exact attempt's
        // own earlier call already finished the whole flow).
        return { ok: false as const, reason: 'status-changed' as const, message: 'This invitation is no longer awaiting acceptance.', currentStatus: snapshot.status }
      }

      // status === 'claimed' and a lease IS held (processing_attempt_id
      // set) -- otherwise the UPDATE above would have matched. Never
      // reclaimed here, regardless of age -- the caller decides whether
      // to report "try again shortly" (fresh) or call
      // flagStaleProvisioningAtomic (stale).
      const leaseAgeMs = snapshot.processingStartedAt ? now.getTime() - new Date(snapshot.processingStartedAt).getTime() : Number.POSITIVE_INFINITY

      if (leaseAgeMs < LEASE_STALE_AFTER_MS) {
        return { ok: false as const, reason: 'lease-held-fresh' as const, message: 'This invitation is currently being processed. Try again shortly.', leaseAgeMs }
      }

      return { ok: false as const, reason: 'lease-held-stale' as const, message: 'This invitation\'s provisioning attempt has stalled and needs administrator review.', leaseAgeMs }
    } finally {
      client.release()
    }
  })

  return result
}

// ---------------------------------------------------------------------------
// flagStaleProvisioningAtomic -- claimed -> needs_review. Deliberately NOT
// gated on any particular attemptId -- any observer that finds a stale
// lease may flag it; the point is to stop EVERY further caller, including
// the original (possibly still-running) holder.
// ---------------------------------------------------------------------------
export type FlagNeedsReviewResult =
  | { ok: true; alreadyFlagged: boolean }
  | { ok: false; reason: 'not-found' | 'not-claimed' | 'persistence-unconfigured' | 'persistence-failure'; message: string; currentStatus?: string }

export async function flagStaleProvisioningAtomic(tokenHash: string, reviewReason: string, now: Date = new Date()): Promise<FlagNeedsReviewResult> {
  return flagNeedsReviewByTokenHash(tokenHash, reviewReason, now)
}

async function flagNeedsReviewByTokenHash(tokenHash: string, reviewReason: string, now: Date): Promise<FlagNeedsReviewResult> {
  const result = await withPersistenceFailureHandling(async () => {
    const client = await getPool().connect()
    try {
      const nowIso = now.toISOString()
      const sql = `
        UPDATE world_invitations
        SET status = 'needs_review', review_reason = $2, updated_at = $3
        WHERE token_hash = $1 AND status = 'claimed'
        RETURNING id
      `
      const rows = await client.query(sql, [tokenHash, reviewReason, nowIso])

      if ((rows.rowCount ?? 0) > 0) {
        return { ok: true as const, alreadyFlagged: false }
      }

      const snapshot = await readSnapshotByTokenHash(client, tokenHash)
      if (!snapshot) {
        return { ok: false as const, reason: 'not-found' as const, message: 'This invitation link is not valid.' }
      }

      if (snapshot.status === 'needs_review') {
        // Another concurrent observer already flagged it -- idempotent.
        return { ok: true as const, alreadyFlagged: true }
      }

      return { ok: false as const, reason: 'not-claimed' as const, message: 'This invitation is no longer awaiting acceptance.', currentStatus: snapshot.status }
    } finally {
      client.release()
    }
  })

  return result
}

// ---------------------------------------------------------------------------
// recordAcceptingAccountAtomic -- claimed (held by this attemptId, no
// account recorded yet) -> accepting_account_id set.
// ---------------------------------------------------------------------------
export type RecordAccountFailureReason =
  | 'not-found'
  | 'lease-lost'
  | 'persistence-unconfigured'
  | 'persistence-failure'

export type RecordAccountResult =
  | { ok: true }
  | { ok: false; reason: RecordAccountFailureReason; message: string; currentStatus?: string }

export async function recordAcceptingAccountAtomic(tokenHash: string, attemptId: string, accountId: string, now: Date = new Date()): Promise<RecordAccountResult> {
  const result = await withPersistenceFailureHandling(async () => {
    const client = await getPool().connect()
    try {
      const nowIso = now.toISOString()
      const sql = `
        UPDATE world_invitations
        SET accepting_account_id = $3, updated_at = $4
        WHERE token_hash = $1 AND status = 'claimed' AND processing_attempt_id = $2 AND accepting_account_id IS NULL
        RETURNING id
      `
      const rows = await client.query(sql, [tokenHash, attemptId, accountId, nowIso])

      if ((rows.rowCount ?? 0) > 0) {
        return { ok: true as const }
      }

      const snapshot = await readSnapshotByTokenHash(client, tokenHash)
      if (!snapshot) {
        return { ok: false as const, reason: 'not-found' as const, message: 'This invitation link is not valid.' }
      }

      // Lost the lease (another observer flagged needs_review, or this
      // row somehow moved on) between acquiring it and this call.
      return { ok: false as const, reason: 'lease-lost' as const, message: 'This invitation is no longer held by this attempt.', currentStatus: snapshot.status }
    } finally {
      client.release()
    }
  })

  return result
}

// ---------------------------------------------------------------------------
// markInvitationNeedsReviewAtomic -- claimed (held by this attemptId) ->
// needs_review. Used for the email-collision case and any other uncertain
// write at steps 4/5/6 -- gated on still holding the lease, unlike
// flagStaleProvisioningAtomic above.
// ---------------------------------------------------------------------------
export async function markInvitationNeedsReviewAtomic(tokenHash: string, attemptId: string, reviewReason: string, now: Date = new Date()): Promise<FlagNeedsReviewResult> {
  const result = await withPersistenceFailureHandling(async () => {
    const client = await getPool().connect()
    try {
      const nowIso = now.toISOString()
      const sql = `
        UPDATE world_invitations
        SET status = 'needs_review', review_reason = $3, updated_at = $4
        WHERE token_hash = $1 AND status = 'claimed' AND processing_attempt_id = $2
        RETURNING id
      `
      const rows = await client.query(sql, [tokenHash, attemptId, reviewReason, nowIso])

      if ((rows.rowCount ?? 0) > 0) {
        return { ok: true as const, alreadyFlagged: false }
      }

      const snapshot = await readSnapshotByTokenHash(client, tokenHash)
      if (!snapshot) {
        return { ok: false as const, reason: 'not-found' as const, message: 'This invitation link is not valid.' }
      }

      if (snapshot.status === 'needs_review') {
        return { ok: true as const, alreadyFlagged: true }
      }

      return { ok: false as const, reason: 'not-claimed' as const, message: 'This invitation is no longer awaiting acceptance.', currentStatus: snapshot.status }
    } finally {
      client.release()
    }
  })

  return result
}

// ---------------------------------------------------------------------------
// finalizeInvitationAcceptedAtomic -- claimed (held by this attemptId,
// accepting_account_id matching) -> accepted.
// ---------------------------------------------------------------------------
export type FinalizeFailureReason =
  | 'not-found'
  | 'status-changed'
  | 'persistence-unconfigured'
  | 'persistence-failure'

export type FinalizeResult =
  | { ok: true; alreadyFinalized: boolean; worldId: string; role: string }
  | { ok: false; reason: FinalizeFailureReason; message: string; currentStatus?: string }

export async function finalizeInvitationAcceptedAtomic(tokenHash: string, attemptId: string, accountId: string, now: Date = new Date()): Promise<FinalizeResult> {
  const result = await withPersistenceFailureHandling(async () => {
    const client = await getPool().connect()
    try {
      const nowIso = now.toISOString()
      const sql = `
        UPDATE world_invitations
        SET status = 'accepted', accepted_at = $4, updated_at = $4
        WHERE token_hash = $1 AND status = 'claimed' AND processing_attempt_id = $2 AND accepting_account_id = $3
        RETURNING id, world_id, role
      `
      const rows = await client.query(sql, [tokenHash, attemptId, accountId, nowIso])

      if ((rows.rowCount ?? 0) > 0) {
        return { ok: true as const, alreadyFinalized: false, worldId: String(rows.rows[0].world_id), role: String(rows.rows[0].role) }
      }

      const snapshot = await readSnapshotByTokenHash(client, tokenHash)
      if (!snapshot) {
        return { ok: false as const, reason: 'not-found' as const, message: 'This invitation link is not valid.' }
      }

      if (snapshot.status === 'accepted' && snapshot.acceptingAccountId === accountId) {
        // Idempotent: this exact attempt's own earlier finalize already
        // landed -- a lost response, not a new outcome. Safe to report
        // success without writing anything further.
        return { ok: true as const, alreadyFinalized: true, worldId: snapshot.worldId, role: snapshot.role }
      }

      // Anything else -- including the row now being needs_review,
      // flagged by a concurrent observer while this write was in flight --
      // is a genuine stop. The caller never logs in on this outcome.
      return { ok: false as const, reason: 'status-changed' as const, message: 'This invitation could not be finalized.', currentStatus: snapshot.status }
    } finally {
      client.release()
    }
  })

  return result
}

// ---------------------------------------------------------------------------
// grantMembershipAndFinalizeInvitationAtomic -- Player Onboarding Pass 3.
//
// THE BUG THIS CLOSES: finalizeInvitationAcceptedAtomic above and
// world-memberships.ts's addMember are two SEPARATE writes, against two
// different tables, through two different clients (this module's raw pg
// connection vs. addMember's Directus-REST service-token call). If a
// concurrent observer flags the lease stale (flagStaleProvisioningAtomic)
// in the gap between them, addMember's write can still land for real
// while the finalize UPDATE then (correctly) fails -- leaving a REAL
// world_memberships row attached to an invitation that never finished.
// Nothing in world_memberships references the invitation it came from, so
// an ordinary subsequent Eldra sign-in grants world.read with no trace of
// the unresolved invite. Verified empirically in Pass 2's own close-out
// (tests/integration/world-invitations-accept.integration.test.ts, test
// h2) before this fix existed.
//
// THE FIX: perform the membership check/insert and the invitation-finalize
// UPDATE inside ONE Postgres transaction, on one connection. Either both
// commit or neither does:
//   - If this transaction's own finalize UPDATE wins the race against a
//     concurrent flagStaleProvisioningAtomic UPDATE (same row, same
//     token_hash -- Postgres's normal row lock + read-committed semantics
//     make the two mutually exclusive), it commits, and the membership
//     INSERT that was part of the SAME transaction commits with it.
//   - If the flagger wins instead, this transaction's own finalize UPDATE
//     matches zero rows (status is no longer 'claimed') and the whole
//     transaction is rolled back -- discarding the membership INSERT too.
//     No membership row is left behind for an invitation that didn't
//     finalize.
//
// SCHEMA: no DDL change was needed (confirmed by reading
// scripts/directus/create-world-memberships-schema.mjs) -- world_memberships
// has no database-level unique constraint on (world_id, account_id); it is
// documented there as an APPLICATION-level invariant. This function
// replicates the exact same check-then-insert idempotency
// addMember/membershipExists already rely on (an existing row is treated
// as already-satisfied and is never touched/overwritten), just inside one
// transaction instead of two separate Directus REST calls. The uuid
// primary key is generated here in JS (randomUUID), matching how every
// other uuid-pk row in this codebase is written by its own creator rather
// than relying on a Postgres-level DEFAULT.
//
// WHAT THIS FUNCTION DOES NOT GUARANTEE: it does NOT give this invite path
// and the ordinary GM "Add Member" path a shared uniqueness guarantee for
// (world_id, account_id). Both still only ever check-then-insert on their
// own, and nothing in the database stops a genuinely concurrent GM Add
// Member call and this transaction from both deciding "no existing row"
// at the same moment and each inserting one. That TOCTOU window is
// unchanged from addMember/membershipExists's own, pre-existing behavior
// (see above) -- closing it would mean adding a real database constraint
// across both paths, which is a separate, not-yet-approved piece of work,
// deliberately left out of this pass.
//
// PRIVILEGE: this is the ONE reason eldra_invitations_writer's grants
// (scripts/directus/create-invitations-writer-role.mjs) were widened
// beyond world_invitations to include SELECT, INSERT on world_memberships
// -- deliberately NOT UPDATE/DELETE on that table, so this role can only
// ever create a brand-new membership tied to its own invitation-acceptance
// transaction, never modify or remove an existing one.
//
// DOES NOT TOUCH: addMember/membershipExists (world-memberships.ts) and the
// ordinary GM "Add Member" route that uses them are completely unchanged
// and still go through Directus REST with the service token -- this
// function is used ONLY by world-invitations.ts's redeemInvitation, in
// place of its own former separate membershipExists+addMember+
// finalizeInvitationAcceptedAtomic sequence.
// ---------------------------------------------------------------------------
const INVITATION_ACCEPTANCE_MEMBERSHIP_ROLE = 'player'

export type GrantMembershipAndFinalizeFailureReason =
  | 'not-found'
  | 'status-changed'
  | 'persistence-unconfigured'
  | 'persistence-failure'

export type GrantMembershipAndFinalizeResult =
  | { ok: true; alreadyFinalized: boolean; worldId: string; role: string }
  | { ok: false; reason: GrantMembershipAndFinalizeFailureReason; message: string; currentStatus?: string }

export async function grantMembershipAndFinalizeInvitationAtomic(
  tokenHash: string,
  attemptId: string,
  accountId: string,
  worldId: string | number,
  now: Date = new Date()
): Promise<GrantMembershipAndFinalizeResult> {
  const result = await withPersistenceFailureHandling(async () => {
    const client = await getPool().connect()
    try {
      const nowIso = now.toISOString()

      await client.query('BEGIN')
      try {
        // Check-then-insert, same idempotency as addMember/membershipExists:
        // an existing row is treated as already-satisfied and is never
        // touched. No unique constraint exists to lean on (see this
        // function's own header), but only the lease holder for THIS
        // invitation ever reaches this code for THIS (worldId, accountId)
        // pair, so the narrow TOCTOU window this leaves is the same
        // pre-existing tolerance addMember's own check-then-insert already
        // has -- not a new regression.
        const existing = await client.query(
          'SELECT 1 FROM world_memberships WHERE world_id = $1 AND account_id = $2',
          [Number(worldId), accountId]
        )

        if ((existing.rowCount ?? 0) === 0) {
          await client.query(
            `INSERT INTO world_memberships (id, world_id, account_id, role, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $5)`,
            [randomUUID(), Number(worldId), accountId, INVITATION_ACCEPTANCE_MEMBERSHIP_ROLE, nowIso]
          )
        }

        const finalizeSql = `
          UPDATE world_invitations
          SET status = 'accepted', accepted_at = $4, updated_at = $4
          WHERE token_hash = $1 AND status = 'claimed' AND processing_attempt_id = $2 AND accepting_account_id = $3
          RETURNING id, world_id, role
        `
        const rows = await client.query(finalizeSql, [tokenHash, attemptId, accountId, nowIso])

        if ((rows.rowCount ?? 0) > 0) {
          await client.query('COMMIT')
          return { ok: true as const, alreadyFinalized: false, worldId: String(rows.rows[0].world_id), role: String(rows.rows[0].role) }
        }

        // Finalize didn't match -- roll back, discarding the membership
        // INSERT from this same transaction too. Either both land or
        // neither does; this is the whole point of the fix.
        await client.query('ROLLBACK')
      } catch (txError) {
        await client.query('ROLLBACK').catch(() => {})
        throw txError
      }

      // The transaction above rolled back -- this connection is back to a
      // normal (non-transactional) state, so a plain read is safe here.
      // Read-only disambiguation, purely for an honest outcome, never to
      // decide whether to retry.
      const snapshot = await readSnapshotByTokenHash(client, tokenHash)
      if (!snapshot) {
        return { ok: false as const, reason: 'not-found' as const, message: 'This invitation link is not valid.' }
      }

      if (snapshot.status === 'accepted' && snapshot.acceptingAccountId === accountId) {
        // Idempotent: this exact attempt's own earlier call already landed
        // (a lost response), not a new outcome.
        return { ok: true as const, alreadyFinalized: true, worldId: snapshot.worldId, role: snapshot.role }
      }

      // Anything else -- including the row now being needs_review, flagged
      // by a concurrent observer while this transaction was in flight -- is
      // a genuine stop. The caller never logs in on this outcome, and (per
      // the rollback above) no membership row was left behind either.
      return { ok: false as const, reason: 'status-changed' as const, message: 'This invitation could not be finalized.', currentStatus: snapshot.status }
    } finally {
      client.release()
    }
  })

  return result
}

// ---------------------------------------------------------------------------
// resendInvitationAtomic -- issued -> issued, with a rotated token/expiry.
// Gated on status='issued' -- cannot invalidate a claimed/accepted invite.
// ---------------------------------------------------------------------------
export type ResendFailureReason =
  | 'not-found'
  | 'not-resendable'
  | 'persistence-unconfigured'
  | 'persistence-failure'

export type ResendResult =
  | { ok: true }
  | { ok: false; reason: ResendFailureReason; message: string; currentStatus?: string }

export async function resendInvitationAtomic(invitationId: string, worldId: string | number, newTokenHash: string, newExpiresAt: Date, now: Date = new Date()): Promise<ResendResult> {
  const result = await withPersistenceFailureHandling(async () => {
    const client = await getPool().connect()
    try {
      const sql = `
        UPDATE world_invitations
        SET token_hash = $3, expires_at = $4, updated_at = $5
        WHERE id = $1 AND world_id = $2 AND status = 'issued'
        RETURNING id
      `
      const rows = await client.query(sql, [invitationId, Number(worldId), newTokenHash, newExpiresAt.toISOString(), now.toISOString()])

      if ((rows.rowCount ?? 0) > 0) {
        return { ok: true as const }
      }

      const snapshot = await readSnapshotById(client, invitationId, worldId)
      if (!snapshot) {
        return { ok: false as const, reason: 'not-found' as const, message: 'Invitation not found.' }
      }

      return {
        ok: false as const,
        reason: 'not-resendable' as const,
        message: snapshot.status === 'claimed'
          ? 'This invite is currently being accepted and cannot be resent.'
          : `This invite cannot be resent (current status: ${snapshot.status}).`,
        currentStatus: snapshot.status
      }
    } finally {
      client.release()
    }
  })

  return result
}

// ---------------------------------------------------------------------------
// revokeInvitationAtomic -- (issued | needs_review) -> revoked. Never
// claimed/accepted -- a claim in flight runs to completion; revoking
// afterward never undoes a write that already landed (see the admin
// resolution procedure in the approved plan).
// ---------------------------------------------------------------------------
export type RevokeFailureReason =
  | 'not-found'
  | 'not-revocable'
  | 'persistence-unconfigured'
  | 'persistence-failure'

export type RevokeResult =
  | { ok: true }
  | { ok: false; reason: RevokeFailureReason; message: string; currentStatus?: string }

export async function revokeInvitationAtomic(invitationId: string, worldId: string | number, now: Date = new Date()): Promise<RevokeResult> {
  const result = await withPersistenceFailureHandling(async () => {
    const client = await getPool().connect()
    try {
      const nowIso = now.toISOString()
      const sql = `
        UPDATE world_invitations
        SET status = 'revoked', revoked_at = $3, updated_at = $3
        WHERE id = $1 AND world_id = $2 AND status IN ('issued', 'needs_review')
        RETURNING id
      `
      const rows = await client.query(sql, [invitationId, Number(worldId), nowIso])

      if ((rows.rowCount ?? 0) > 0) {
        return { ok: true as const }
      }

      const snapshot = await readSnapshotById(client, invitationId, worldId)
      if (!snapshot) {
        return { ok: false as const, reason: 'not-found' as const, message: 'Invitation not found.' }
      }

      return {
        ok: false as const,
        reason: 'not-revocable' as const,
        message: `This invite cannot be revoked (current status: ${snapshot.status}). Revoking never undoes a write that already landed -- see the admin resolution procedure.`,
        currentStatus: snapshot.status
      }
    } finally {
      client.release()
    }
  })

  return result
}

// Test-only: allows the integration suite to point this module at a
// disposable database and to close the pool between runs. Never imported
// by any production code path.
export function __setPoolForTesting(testPool: Pool | null): void {
  pool = testPool
}

export async function __closePoolForTesting(): Promise<void> {
  if (pool) {
    await pool.end()
    pool = null
  }
}

// Shared with world-invite-link-atomic.ts so invite links use this module's
// pool, env var and test seam instead of a second connection path. Named
// uniquely on purpose: Nitro auto-imports every server/utils export by name,
// and the generic names (getPool, ConfigurationError, PersistenceFailure,
// withPersistenceFailureHandling) already collide with recovery-pool.ts.
export const getInvitationsPool = getPool
export const withInvitationsPersistenceFailureHandling = withPersistenceFailureHandling
export type InvitationsPersistenceFailure = PersistenceFailure
