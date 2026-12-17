// Character Campaign/Party Placement -- Atomic Persistence.
//
// ---------------------------------------------------------------------------
// WHY THIS MODULE EXISTS
// ---------------------------------------------------------------------------
// character-campaign-placements.ts's own writers (assignCharacterPlacement,
// endPlacementRow, unpartyActivePlacementsForParty, and
// getEffectiveCharacterPlacement's stale-Party-cleanup branch) each perform a
// Directus PATCH/POST against `character_campaign_placements` and THEN,
// separately, a best-effort POST to `character_party_placement_history` --
// two independent network calls with no shared transaction. That has two
// concrete, demonstrated defects:
//
//   1. A forced failure of the second (history) call could leave a
//      SUCCESSFUL, already-committed placement mutation with permanently
//      missing history -- simply logging and swallowing the history error,
//      as the old code did, does not satisfy "a successful change must not
//      have missing history."
//   2. Several callers (the stale-Party-cleanup branch above all) read a
//      placement row, decide to alter it based on what they read, and then
//      blindly PATCH it by id with no re-check that the row's live state
//      still matches what was read -- a genuinely newer, valid write from a
//      concurrent request can be silently clobbered. Proven non-atomic even
//      with a `filter` attached to the PATCH, by the same Directus
//      11.12.0 `ItemsService` finding `character-resource-atomic.ts`'s own
//      header documents (`getKeysByQuery` resolves ids via a SEPARATE,
//      earlier SELECT; the later update runs `WHERE id IN (keys)`, never
//      re-checking the filter condition at write time).
//
// This module is the single place that performs genuinely atomic,
// database-level, conditional mutations against `character_campaign_placements`
// and `character_party_placement_history` together, by issuing hand-written
// parameterized SQL directly against the Postgres instance Directus itself
// uses (never a second persistence family) inside one transaction per
// operation. A `SELECT ... FOR UPDATE` row lock closes the read-then-write
// race completely (not just narrows it): any concurrent writer touching the
// SAME row blocks until this transaction commits or rolls back, so the
// in-transaction comparison against the caller's expected prior state can
// never be stale by the time the conditional UPDATE runs.
//
// Three narrow operations exist -- insert a brand-new active row (optionally
// recording an "assigned" history row), conditionally change party_id on an
// existing active row (recording the transition), and end an active row
// entirely (recording a "leaving the Party" transition using the row's OWN
// live party_id at lock time, never a caller-supplied snapshot that might
// already be stale). Every existing writer in character-campaign-placements.ts
// is retargeted to call through here instead of its own
// PATCH-then-best-effort-history pair.
//
// ---------------------------------------------------------------------------
// CONFIGURATION
// ---------------------------------------------------------------------------
// Reads `process.env.ELDRA_CAMPAIGN_PLACEMENT_DB_URL` lazily, throwing a
// clear, actionable configuration error rather than silently falling back to
// the old, known-unsafe PATCH-then-best-effort-history path if it is ever
// unset -- mirroring character-resource-atomic.ts's own "a misconfigured
// deployment must fail loudly" rationale. This is a NEW least-privilege role
// (`eldra_campaign_placement_writer`,
// scripts/directus/create-eldra-campaign-placement-writer-role.mjs),
// distinct from `eldra_resource_writer`/`eldra_recovery_writer` -- it needs
// SELECT/INSERT/UPDATE only on `character_campaign_placements` and INSERT
// only on `character_party_placement_history`, nothing else.
//
// Any environment running Campaigns & Parties (including local dev) must
// provision this role and set this env var before placement writes will
// succeed -- see this feature's deployment note for the exact command.
//
// ---------------------------------------------------------------------------
// READS LIVE HERE TOO -- PRODUCTION CACHE-COHERENCY FIX (2026-12-17)
// ---------------------------------------------------------------------------
// Directus 11.12.0's response cache (CACHE_ENABLED=true, CACHE_STORE=redis,
// CACHE_AUTO_PURGE=true in production) invalidates ONLY as a side effect of
// `ItemsService` create/update/delete calls (same finding
// character-resource-atomic.ts's own header documents for a different
// table). The write functions above go straight to Postgres and never touch
// `ItemsService`, so they never trigger that invalidation -- confirmed by
// direct reproduction against a disposable Directus instance with matching
// cache config: prime a `GET /items/character_campaign_placements?filter=...`
// response, write the SAME row via this module's raw SQL, repeat the EXACT
// same GET -- it kept returning the pre-write cached response indefinitely,
// while a never-before-asked query against the identical row returned the
// fresh data correctly. This matches production evidence exactly (a roster
// staying empty/"0 placed" after a confirmed-committed assignment/move,
// until an unrelated Directus write anywhere eventually triggered
// CACHE_AUTO_PURGE's blanket cache.clear() and the stale response finally
// fell out of cache).
//
// The fix mirrors `readCharacterResourcesAtomic`'s own precedent in
// character-resource-atomic.ts: make the READ path for these two tables
// exactly as Directus-independent as the WRITE path already is.
// `character-campaign-placements.ts`'s own read functions
// (getActivePlacementForEntity, listPlacementHistoryForEntity,
// listActivePlacementsForCampaign, the active-placement listing inside
// endActivePlacementsForCampaign/endActivePlacementsForOwnerInCampaign/
// unpartyActivePlacementsForParty, listPartyHistoryForEntity,
// listPartyHistoryForCampaign) are retargeted onto the six `read*Atomic`
// functions below instead of `directusServiceRequest` GETs. No other table
// this feature touches (`entities`, `campaigns`, `parties`,
// `campaign_memberships`) is affected -- those are written through ordinary
// Directus REST calls that DO trigger `ItemsService`'s own cache
// invalidation, so their existing `directusServiceRequest` reads stay
// exactly as they were. Scoped entirely to this persistence adapter, per
// this table's own "backend-specific handling stays inside the persistence
// adapter" requirement -- nothing in `character-campaign-placements.ts`,
// the API routes, or any Vue component needed to change to pick this up.
import { Pool, type PoolConfig } from 'pg'
import { randomUUID } from 'node:crypto'
import type { DirectusRow } from './directus-row'

export type PlacementFailureReason = 'not-found' | 'conflict' | 'persistence-unconfigured' | 'persistence-failure'

export type InsertPlacementResult =
  | {
      ok: true
      placement: {
        id: string
        entityId: string
        worldId: string
        campaignId: string
        partyId: string | null
        status: 'active'
        actorAccountId: string
        startedAt: string
        createdAt: string
        updatedAt: string
      }
    }
  | { ok: false; reason: PlacementFailureReason; message: string }

export type MovePartyResult =
  | { ok: true; applied: true; partyId: string | null; updatedAt: string }
  | { ok: true; applied: false; reason: 'not-found' | 'not-active' | 'stale' }
  | { ok: false; reason: 'persistence-unconfigured' | 'persistence-failure'; message: string }

export type EndPlacementResult =
  | { ok: true; applied: true; endedAt: string }
  | { ok: true; applied: false; reason: 'not-found' | 'already-ended' }
  | { ok: false; reason: 'persistence-unconfigured' | 'persistence-failure'; message: string }

// ---------------------------------------------------------------------------
// Pool -- one small, bounded, lazily-created pool, reused across calls.
// ---------------------------------------------------------------------------
let pool: Pool | null = null

function getPool(): Pool {
  if (pool) return pool

  const connectionString = process.env.ELDRA_CAMPAIGN_PLACEMENT_DB_URL
  if (!connectionString) {
    throw new ConfigurationError(
      'ELDRA_CAMPAIGN_PLACEMENT_DB_URL is not configured -- atomic Campaign/Party placement persistence cannot run'
    )
  }

  const config: PoolConfig = {
    connectionString,
    // Small and bounded -- placement/party-move volume is low and bursty,
    // never a bulk path.
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000
  }

  pool = new Pool(config)
  return pool
}

class ConfigurationError extends Error {}

// Named constant, not a bare string literal at the call site, so the ONE
// unique index this module's INSERT can legitimately collide with
// (create-campaign-placement-unique-index.mjs) is the only thing ever
// mapped to the "another request just placed this character" conflict.
// A bare `code === '23505'` check would also catch the PRIMARY KEY
// constraint (an id collision, which should never happen and is a real
// bug if it does) or any future unique constraint added to this table --
// mislabeling either of those as "placed concurrently" would hide a real
// defect behind a misleading, swallowed 409.
const ACTIVE_PLACEMENT_UNIQUE_INDEX = 'uq_character_campaign_placements_active_entity'

function isActivePlacementUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const pgError = error as { code?: string; constraint?: string }
  return pgError.code === '23505' && pgError.constraint === ACTIVE_PLACEMENT_UNIQUE_INDEX
}

async function withPersistenceFailureHandling<T>(
  fn: () => Promise<T>
): Promise<T | { ok: false; reason: 'persistence-unconfigured' | 'persistence-failure'; message: string }> {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof ConfigurationError) {
      return { ok: false, reason: 'persistence-unconfigured', message: error.message }
    }
    return {
      ok: false,
      reason: 'persistence-failure',
      message: error instanceof Error ? error.message : 'Atomic Campaign/Party placement persistence failed for an unknown reason'
    }
  }
}

async function insertPartyHistoryRow(
  client: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
  input: {
    entityId: number
    worldId: number
    campaignId: string
    placementId: string
    previousPartyId: string | null
    newPartyId: string | null
    actorAccountId: string
    reason: string
    createdAt: string
  }
): Promise<void> {
  // No-op when nothing actually changed -- mirrors the old
  // recordPartyTransition's own guard, which is what makes a
  // duplicate/retried identical request a no-op here instead of a second
  // misleading row.
  if (input.previousPartyId === input.newPartyId) return

  await client.query(
    `INSERT INTO character_party_placement_history
       (id, entity_id, world_id, campaign_id, placement_id, previous_party_id, new_party_id, actor_account_id, reason, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      randomUUID(),
      input.entityId,
      input.worldId,
      input.campaignId,
      input.placementId,
      input.previousPartyId,
      input.newPartyId,
      input.actorAccountId,
      input.reason,
      input.createdAt
    ]
  )
}

// Inserts a brand-new ACTIVE placement row and, when `partyId` is given,
// its matching "assigned" history row -- one transaction, so a forced
// history-write failure rolls back the insert too (no successful placement
// with missing history is possible). The partial unique index
// (entity_id WHERE status='active') still does the real concurrency
// enforcement; a 23505 here is mapped to `conflict`, the same shape
// character-campaign-placements.ts's caller already translates to a 409.
export async function insertPlacementAtomic(input: {
  entityId: number
  worldId: number
  campaignId: string
  partyId: string | null
  actorAccountId: string
}): Promise<InsertPlacementResult> {
  const result = await withPersistenceFailureHandling(async () => {
    const client = await getPool().connect()
    try {
      const now = new Date().toISOString()
      const id = randomUUID()

      await client.query('BEGIN')
      try {
        await client.query(
          `INSERT INTO character_campaign_placements
             (id, entity_id, world_id, campaign_id, party_id, status, actor_account_id, started_at, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, 'active', $6, $7, $7, $7)`,
          [id, input.entityId, input.worldId, input.campaignId, input.partyId, input.actorAccountId, now]
        )

        await insertPartyHistoryRow(client, {
          entityId: input.entityId,
          worldId: input.worldId,
          campaignId: input.campaignId,
          placementId: id,
          previousPartyId: null,
          newPartyId: input.partyId,
          actorAccountId: input.actorAccountId,
          reason: 'assigned',
          createdAt: now
        })

        await client.query('COMMIT')
        return {
          ok: true as const,
          placement: {
            id,
            entityId: String(input.entityId),
            worldId: String(input.worldId),
            campaignId: input.campaignId,
            partyId: input.partyId,
            status: 'active' as const,
            actorAccountId: input.actorAccountId,
            startedAt: now,
            createdAt: now,
            updatedAt: now
          }
        }
      } catch (txError) {
        await client.query('ROLLBACK').catch(() => {})
        if (isActivePlacementUniqueViolation(txError)) {
          return {
            ok: false as const,
            reason: 'conflict' as const,
            message: 'This character was just placed into a Campaign by another request'
          }
        }
        throw txError
      }
    } finally {
      client.release()
    }
  })

  return result
}

// Conditionally sets party_id on an existing ACTIVE placement row, recording
// the transition in the SAME transaction. Takes a row lock BEFORE deciding
// whether to proceed: if `expectedPartyId` is given and the row's LIVE
// party_id no longer matches it (a newer write landed since the caller last
// read this row), the write is skipped entirely (`applied: false, reason:
// 'stale'`) rather than blindly overwriting it -- this is what makes a stale
// lifecycle operation (cleanup, cascade) unable to clobber a newer, valid
// assignment. When `expectedPartyId` is omitted, only the row's active
// status is required (a direct, caller-initiated move, not a staleness
// check).
export async function movePartyAtomic(input: {
  placementId: string
  expectedPartyId?: string | null
  newPartyId: string | null
  actorAccountId: string
  reason: string
}): Promise<MovePartyResult> {
  const result = await withPersistenceFailureHandling(async () => {
    const client = await getPool().connect()
    try {
      const now = new Date().toISOString()

      await client.query('BEGIN')
      try {
        const rows = await client.query<{ entity_id: number; world_id: number; campaign_id: string; party_id: string | null; status: string }>(
          `SELECT entity_id, world_id, campaign_id, party_id, status
             FROM character_campaign_placements
            WHERE id = $1
            FOR UPDATE`,
          [input.placementId]
        )

        const row = rows.rows[0]

        if (!row) {
          await client.query('ROLLBACK')
          return { ok: true as const, applied: false as const, reason: 'not-found' as const }
        }

        if (row.status !== 'active') {
          await client.query('ROLLBACK')
          return { ok: true as const, applied: false as const, reason: 'not-active' as const }
        }

        if (input.expectedPartyId !== undefined && row.party_id !== input.expectedPartyId) {
          await client.query('ROLLBACK')
          return { ok: true as const, applied: false as const, reason: 'stale' as const }
        }

        await client.query(
          `UPDATE character_campaign_placements SET party_id = $2, updated_at = $3 WHERE id = $1`,
          [input.placementId, input.newPartyId, now]
        )

        await insertPartyHistoryRow(client, {
          entityId: row.entity_id,
          worldId: row.world_id,
          campaignId: row.campaign_id,
          placementId: input.placementId,
          previousPartyId: row.party_id,
          newPartyId: input.newPartyId,
          actorAccountId: input.actorAccountId,
          reason: input.reason,
          createdAt: now
        })

        await client.query('COMMIT')
        return { ok: true as const, applied: true as const, partyId: input.newPartyId, updatedAt: now }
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

// Ends an ACTIVE placement row entirely, recording a "leaving the Party"
// transition using the row's OWN live party_id (read fresh under the same
// lock), never a caller-supplied snapshot -- a caller that captured the row
// before some unrelated concurrent change (e.g. a Party move) cannot stamp
// an incorrect previous_party_id onto the history, and re-ending an
// already-ended row (two cascades racing on the same row) is a safe no-op
// (`applied: false, reason: 'already-ended'`) rather than a second,
// overwritten ended_reason/history entry.
export async function endPlacementAtomic(input: {
  placementId: string
  reason: string
  actorAccountId: string
}): Promise<EndPlacementResult> {
  const result = await withPersistenceFailureHandling(async () => {
    const client = await getPool().connect()
    try {
      const now = new Date().toISOString()

      await client.query('BEGIN')
      try {
        const rows = await client.query<{ entity_id: number; world_id: number; campaign_id: string; party_id: string | null; status: string }>(
          `SELECT entity_id, world_id, campaign_id, party_id, status
             FROM character_campaign_placements
            WHERE id = $1
            FOR UPDATE`,
          [input.placementId]
        )

        const row = rows.rows[0]

        if (!row) {
          await client.query('ROLLBACK')
          return { ok: true as const, applied: false as const, reason: 'not-found' as const }
        }

        if (row.status !== 'active') {
          await client.query('ROLLBACK')
          return { ok: true as const, applied: false as const, reason: 'already-ended' as const }
        }

        await client.query(
          `UPDATE character_campaign_placements
              SET status = 'ended', ended_reason = $2, ended_by_account_id = $3, ended_at = $4, updated_at = $4
            WHERE id = $1`,
          [input.placementId, input.reason, input.actorAccountId, now]
        )

        await insertPartyHistoryRow(client, {
          entityId: row.entity_id,
          worldId: row.world_id,
          campaignId: row.campaign_id,
          placementId: input.placementId,
          previousPartyId: row.party_id,
          newPartyId: null,
          actorAccountId: input.actorAccountId,
          reason: input.reason,
          createdAt: now
        })

        await client.query('COMMIT')
        return { ok: true as const, applied: true as const, endedAt: now }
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

// ---------------------------------------------------------------------------
// Authoritative reads -- see "READS LIVE HERE TOO" above. Each queries
// Postgres directly (through the SAME pool/role the writes above use,
// which also needs SELECT on `character_party_placement_history` now --
// see create-eldra-campaign-placement-writer-role.mjs) and returns plain
// snake_case-keyed rows, matching Directus's own REST response shape, so
// character-campaign-placements.ts's existing normalizePlacement/
// normalizePartyHistory can consume either source unchanged. None of
// these catch a configuration/query failure -- a broken read must fail
// loudly (propagate), never silently return stale or empty data, which is
// exactly the failure mode this fix exists to close.
export async function readActivePlacementForEntityAtomic(entityId: number): Promise<DirectusRow | null> {
  const result = await getPool().query(
    `SELECT id, entity_id, world_id, campaign_id, party_id, status, ended_reason, actor_account_id, ended_by_account_id, started_at, ended_at
       FROM character_campaign_placements
      WHERE entity_id = $1 AND status = 'active'
      LIMIT 1`,
    [entityId]
  )
  return result.rows[0] ?? null
}

export async function readPlacementHistoryForEntityAtomic(entityId: number): Promise<DirectusRow[]> {
  const result = await getPool().query(
    `SELECT id, entity_id, world_id, campaign_id, party_id, status, ended_reason, actor_account_id, ended_by_account_id, started_at, ended_at
       FROM character_campaign_placements
      WHERE entity_id = $1
      ORDER BY started_at DESC`,
    [entityId]
  )
  return result.rows
}

export async function readActivePlacementsForCampaignAtomic(campaignId: string): Promise<DirectusRow[]> {
  const result = await getPool().query(
    `SELECT id, entity_id, world_id, campaign_id, party_id, status, ended_reason, actor_account_id, ended_by_account_id, started_at, ended_at
       FROM character_campaign_placements
      WHERE campaign_id = $1 AND status = 'active'`,
    [campaignId]
  )
  return result.rows
}

export async function readActivePlacementsForPartyAtomic(partyId: string): Promise<DirectusRow[]> {
  const result = await getPool().query(
    `SELECT id, entity_id, world_id, campaign_id, party_id, status, ended_reason, actor_account_id, ended_by_account_id, started_at, ended_at
       FROM character_campaign_placements
      WHERE party_id = $1 AND status = 'active'`,
    [partyId]
  )
  return result.rows
}

export async function readPartyHistoryForEntityAtomic(entityId: number): Promise<DirectusRow[]> {
  const result = await getPool().query(
    `SELECT id, entity_id, world_id, campaign_id, placement_id, previous_party_id, new_party_id, actor_account_id, reason, created_at
       FROM character_party_placement_history
      WHERE entity_id = $1
      ORDER BY created_at DESC`,
    [entityId]
  )
  return result.rows
}

export async function readPartyHistoryForCampaignAtomic(campaignId: string): Promise<DirectusRow[]> {
  const result = await getPool().query(
    `SELECT id, entity_id, world_id, campaign_id, placement_id, previous_party_id, new_party_id, actor_account_id, reason, created_at
       FROM character_party_placement_history
      WHERE campaign_id = $1
      ORDER BY created_at DESC`,
    [campaignId]
  )
  return result.rows
}

// Test-only: allows the integration suite to point this module at a
// disposable database (and, for forced-failure tests, at an already-ended
// or otherwise broken pool) and to close the pool between runs. Never
// imported by any production code path. Named distinctly from
// character-resource-atomic.ts's own __setPoolForTesting/__closePoolForTesting
// -- both are auto-imported server utils, and Nuxt's auto-import resolver
// otherwise collapses same-named exports from different files onto
// whichever one wins the collision, silently pointing a test at the wrong
// module's pool.
export function __setCampaignPlacementPoolForTesting(testPool: Pool | null): void {
  pool = testPool
}

export async function __closeCampaignPlacementPoolForTesting(): Promise<void> {
  if (pool) {
    await pool.end()
    pool = null
  }
}
