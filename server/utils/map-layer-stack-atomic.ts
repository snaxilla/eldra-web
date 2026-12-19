// Map Layer Stack -- Atomic Persistence.
//
// ---------------------------------------------------------------------------
// WHY THIS MODULE EXISTS
// ---------------------------------------------------------------------------
// A structural stack edit (create/delete/reorder layers, reparent/reorder an
// object) is a read-modify-write over shared state. Doing it through
// Directus's REST API cannot be made safe: a client-side revision check
// followed by an unconditional PATCH is not a concurrency guarantee, and
// Directus's own filtered PATCH is not atomic either (it resolves ids by a
// separate earlier SELECT, then writes `WHERE id IN (keys)` -- documented in
// server/utils/content-workspace-entity-atomic.ts, proven against Directus
// 11.12.0). So every mutation here is ONE Postgres transaction that first
// takes `SELECT ... FOR UPDATE` on the map's stack row. Concurrent mutators
// of the SAME map serialize on that lock; the second one re-reads the state
// the first committed and evaluates its expected revision against it. A
// stale expected revision is rejected with `reason: 'stale'` and nothing is
// written. This is a real server-side guarantee (not a UI check), for stack
// structure and membership only -- object geometry/properties edits remain
// the existing last-write-wins PATCH routes.
//
// What a mutation may change is decided by a PURE callback
// (app/lib/eldra/map-layer-stack.ts holds the pure logic): it receives the
// current layers read INSIDE the transaction and returns the next layers.
// Whole-state write-back is therefore safe: the callback's input is the
// locked, current state, so a rename can never overwrite a concurrent
// opacity change and a reorder never touches names/opacity/audience.
//
// ---------------------------------------------------------------------------
// READS LIVE HERE TOO -- DIRECTUS RESPONSE-CACHE COHERENCY
// ---------------------------------------------------------------------------
// Directus (CACHE_ENABLED=true, CACHE_STORE=redis, CACHE_AUTO_PURGE=true in
// production) purges its response cache only as a side effect of
// ItemsService writes. These writes go straight to Postgres, so a Directus
// REST read of these two tables could return a pre-write picture
// indefinitely (the Campaign placement incident,
// character-campaign-placement-atomic.ts). Therefore NOTHING reads
// map_layer_stacks/map_stack_layers through Directus: every read uses this same
// pool. No cache-busting parameters, delays or cache flushes are involved.
// Pins/overlays/labels are never written by this module, so their Directus
// reads are unaffected.
//
// ---------------------------------------------------------------------------
// CONFIGURATION
// ---------------------------------------------------------------------------
// `ELDRA_MAP_STACK_DB_URL` -> least-privilege role `eldra_map_stack_writer`
// (scripts/directus/create-eldra-map-stack-writer-role.mjs). Read lazily.
// When it is unset (or the tables are missing / the database is unreachable)
// both READS and WRITES fail with 'persistence-unconfigured' /
// 'persistence-failure'. Reads FAIL CLOSED (see loadMapLayerStack): only a
// successful read that finds no row for a map may use the legacy default
// stack, because a persisted stack carries private layers and ordering that
// the defaults would discard.

import { Pool, type PoolConfig, type PoolClient } from 'pg'
import {
  isLayerContentType,
  type LayerContentType,
  type StackLayer
} from '../../app/lib/eldra/map-layer-stack'

export type StackRow = {
  mapId: string
  revision: number
  layers: StackLayer[]
}

export type StackMutationPlan<T> =
  | { ok: true; layers: StackLayer[]; bumpRevision: boolean; result?: T }
  | { ok: false; reason: string; detail?: unknown }

export type StackMutationOptions = {
  // When set, the mutation is rejected as 'stale' unless the locked row's
  // revision equals it.
  expectedRevision?: number | null
}

export type StackMutationOutcome<T> =
  | { ok: true; row: StackRow; result: T | undefined }
  | { ok: false; reason: 'not-found' | 'stale'; currentRevision?: number }
  | { ok: false; reason: 'rejected'; rejection: string; detail?: unknown }
  | { ok: false; reason: 'persistence-unconfigured' | 'persistence-failure'; message: string }

export type StackReadOutcome =
  | { ok: true; row: StackRow | null }
  | { ok: false; reason: 'persistence-unconfigured' | 'persistence-failure'; message: string }

export type StackEnsureOutcome =
  | { ok: true; row: StackRow }
  | { ok: false; reason: 'persistence-unconfigured' | 'persistence-failure'; message: string }

// The store seam. Production = Postgres below; unit tests inject an
// in-memory store with identical semantics, and the integration suite
// proves the SQL against a real database.
export type MapLayerStackStore = {
  read(mapId: string): Promise<StackReadOutcome>
  ensure(mapId: string, seed: StackLayer[]): Promise<StackEnsureOutcome>
  mutate<T>(
    mapId: string,
    options: StackMutationOptions,
    plan: (current: StackRow) => StackMutationPlan<T>
  ): Promise<StackMutationOutcome<T>>
}

class ConfigurationError extends Error {}

let pool: Pool | null = null

function getPool(): Pool {
  if (pool) return pool

  const connectionString = process.env.ELDRA_MAP_STACK_DB_URL
  if (!connectionString) {
    throw new ConfigurationError(
      'ELDRA_MAP_STACK_DB_URL is not configured -- atomic map layer stack persistence cannot run'
    )
  }

  const config: PoolConfig = {
    connectionString,
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000
  }

  pool = new Pool(config)
  return pool
}

// ---------------------------------------------------------------------------
// DIAGNOSTICS -- sanitized, server-side only
// ---------------------------------------------------------------------------
// A persistence failure is logged once, as one line, from an ALLOWLIST of
// structural facts: the operation, the Postgres SQLSTATE and the schema object
// it names (table / column / constraint), or the network errno. It never logs
// the connection string, credentials, the driver's free-text message (which
// can quote values and hosts), `detail` (Postgres quotes the failing row
// there), SQL parameters, request bodies or layer/object names. The client
// only ever receives the static 503 built in map-layer-stack.ts.
const SAFE_TOKEN = /^[A-Za-z0-9_.:-]{1,80}$/

function safeToken(value: unknown): string | undefined {
  return typeof value === 'string' && SAFE_TOKEN.test(value) ? value : undefined
}

export function describeStackPersistenceFailure(error: unknown): Record<string, string> {
  const e = (error ?? {}) as Record<string, unknown>
  const facts: Record<string, string | undefined> = {
    errorName: safeToken(error instanceof Error ? error.name : undefined),
    sqlState: typeof e.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code) ? e.code : undefined,
    errno: typeof e.code === 'string' && /^E[A-Z]+$/.test(e.code) ? e.code : undefined,
    table: safeToken(e.table),
    column: safeToken(e.column),
    constraint: safeToken(e.constraint)
  }
  return Object.fromEntries(Object.entries(facts).filter((entry): entry is [string, string] => entry[1] != null))
}

function logStackPersistenceFailure(operation: string, error: unknown) {
  const facts = describeStackPersistenceFailure(error)
  const rendered = Object.entries(facts).map(([key, value]) => `${key}=${value}`).join(' ')
  console.error(`[map-layer-stack] persistence ${operation} failed${rendered ? ` ${rendered}` : ''}`)
}

async function withFailureHandling<R>(
  operation: string,
  fn: () => Promise<R>
): Promise<R | { ok: false; reason: 'persistence-unconfigured' | 'persistence-failure'; message: string }> {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof ConfigurationError) {
      console.error(`[map-layer-stack] persistence ${operation} not configured (ELDRA_MAP_STACK_DB_URL unset)`)
      return { ok: false, reason: 'persistence-unconfigured', message: 'Map layer stack persistence is not configured' }
    }
    logStackPersistenceFailure(operation, error)
    // 42P01 = undefined_table: code deployed before the schema script ran.
    // Treated as "not configured": it says nothing about whether a stack
    // exists (the URL could even point at the wrong database), so reads fail
    // closed too.
    if ((error as { code?: string } | null)?.code === '42P01') {
      return {
        ok: false,
        reason: 'persistence-unconfigured',
        message: 'Map layer stack tables are not provisioned (run scripts/directus/create-map-layer-stack-schema.mjs)'
      }
    }
    return {
      ok: false,
      reason: 'persistence-failure',
      message: 'Atomic map layer stack persistence failed'
    }
  }
}

type Queryable = Pick<PoolClient, 'query'> | Pick<Pool, 'query'>

function layerFromRow(row: Record<string, unknown> | null | undefined): StackLayer | null {
  const contentType = String(row?.content_type ?? '')
  if (!isLayerContentType(contentType)) return null
  const members = Array.isArray(row?.members) ? (row.members as unknown[]).map((id) => String(id)) : []
  const opacity = Number(row?.opacity)
  return {
    layerId: String(row?.layer_key),
    name: String(row?.name ?? ''),
    contentType: contentType as LayerContentType,
    locked: row?.locked === true,
    opacity: Number.isFinite(opacity) ? opacity : 1,
    members
  }
}

async function readLayers(db: Queryable, mapId: string): Promise<StackLayer[]> {
  const res = await db.query(
    `SELECT layer_key, name, content_type, locked, opacity, members
       FROM map_stack_layers
      WHERE map_id = $1::uuid
      ORDER BY position ASC, layer_key ASC`,
    [mapId]
  )
  return res.rows.map(layerFromRow).filter((layer): layer is StackLayer => layer != null)
}

async function readRow(db: Queryable, mapId: string): Promise<StackRow | null> {
  const header = await db.query('SELECT revision FROM map_layer_stacks WHERE map_id = $1::uuid', [mapId])
  if (!header.rowCount) return null
  return { mapId, revision: Number(header.rows[0].revision), layers: await readLayers(db, mapId) }
}

function sameLayer(a: StackLayer, b: StackLayer): boolean {
  return a.layerId === b.layerId
    && a.name === b.name
    && a.contentType === b.contentType
    && a.locked === b.locked
    && a.opacity === b.opacity
    && a.members.length === b.members.length
    && a.members.every((id, i) => id === b.members[i])
}

// Writes `next` as the full layer set (position = index). Rows whose content
// and position are unchanged are not rewritten.
async function writeLayers(client: PoolClient, mapId: string, previous: StackLayer[], next: StackLayer[]): Promise<void> {
  const nextKeys = next.map((layer) => layer.layerId)

  if (previous.some((layer) => !nextKeys.includes(layer.layerId))) {
    await client.query(
      'DELETE FROM map_stack_layers WHERE map_id = $1::uuid AND NOT (layer_key = ANY($2::text[]))',
      [mapId, nextKeys]
    )
  }

  const previousByKey = new Map(previous.map((layer, index) => [layer.layerId, { layer, index }]))

  for (let index = 0; index < next.length; index++) {
    const layer = next[index]!
    const before = previousByKey.get(layer.layerId)
    if (before && before.index === index && sameLayer(before.layer, layer)) continue

    await client.query(
      `INSERT INTO map_stack_layers
         (id, map_id, layer_key, identity_key, name, content_type, position, locked, opacity, members, created_at, updated_at)
       VALUES
         (gen_random_uuid(), $1::uuid, $2, $3, $4, $5, $6, $7, $8, $9::json, now(), now())
       ON CONFLICT (identity_key) DO UPDATE SET
         name = EXCLUDED.name,
         content_type = EXCLUDED.content_type,
         position = EXCLUDED.position,
         locked = EXCLUDED.locked,
         opacity = EXCLUDED.opacity,
         members = EXCLUDED.members,
         updated_at = now()`,
      [mapId, layer.layerId, `${mapId}:${layer.layerId}`, layer.name, layer.contentType, index, layer.locked, layer.opacity, JSON.stringify(layer.members)]
    )
  }
}

async function rollbackQuietly(client: PoolClient) {
  await client.query('ROLLBACK').catch(() => {})
}

const postgresStore: MapLayerStackStore = {
  async read(mapId) {
    return withFailureHandling('read', async () => {
      return { ok: true as const, row: await readRow(getPool(), mapId) }
    })
  },

  async ensure(mapId, seed) {
    return withFailureHandling('ensure', async () => {
      const client = await getPool().connect()
      try {
        await client.query('BEGIN')
        // Idempotent under races: the unique key on map_id lets exactly one
        // concurrent "first edit" create the header and its seed layers.
        const inserted = await client.query(
          `INSERT INTO map_layer_stacks (id, map_id, revision, created_at, updated_at)
           VALUES (gen_random_uuid(), $1::uuid, 0, now(), now())
           ON CONFLICT (map_id) DO NOTHING
           RETURNING revision`,
          [mapId]
        )
        if (inserted.rowCount) await writeLayers(client, mapId, [], seed)
        await client.query('COMMIT')
      } catch (error) {
        await rollbackQuietly(client)
        throw error
      } finally {
        client.release()
      }

      const row = await readRow(getPool(), mapId)
      if (!row) throw new Error('Stack row missing immediately after ensure')
      return { ok: true as const, row }
    })
  },

  async mutate<T>(mapId: string, options: StackMutationOptions, plan: (current: StackRow) => StackMutationPlan<T>) {
    const outcome = await withFailureHandling<StackMutationOutcome<T>>('mutate', async () => {
      const client = await getPool().connect()
      try {
        await client.query('BEGIN')
        const locked = await client.query(
          'SELECT revision FROM map_layer_stacks WHERE map_id = $1::uuid FOR UPDATE',
          [mapId]
        )
        if (!locked.rowCount) {
          await client.query('ROLLBACK')
          return { ok: false as const, reason: 'not-found' as const }
        }

        const revision = Number(locked.rows[0].revision)
        if (options.expectedRevision != null && options.expectedRevision !== revision) {
          await client.query('ROLLBACK')
          return { ok: false as const, reason: 'stale' as const, currentRevision: revision }
        }

        const layers = await readLayers(client, mapId)
        const decision = plan({ mapId, revision, layers })

        if (!decision.ok) {
          await client.query('ROLLBACK')
          return { ok: false as const, reason: 'rejected' as const, rejection: decision.reason, detail: decision.detail }
        }

        await writeLayers(client, mapId, layers, decision.layers)
        const nextRevision = revision + (decision.bumpRevision ? 1 : 0)
        await client.query(
          'UPDATE map_layer_stacks SET revision = $2, updated_at = now() WHERE map_id = $1::uuid',
          [mapId, nextRevision]
        )
        await client.query('COMMIT')

        return {
          ok: true as const,
          row: { mapId, revision: nextRevision, layers: decision.layers },
          result: decision.result
        }
      } catch (error) {
        await rollbackQuietly(client)
        throw error
      } finally {
        client.release()
      }
    })

    return outcome
  }
}

let activeStore: MapLayerStackStore = postgresStore

export function getMapLayerStackStore(): MapLayerStackStore {
  return activeStore
}

// Test-only seams. Named distinctly from the other atomic modules' hooks:
// Nuxt auto-import collapses same-named exports onto one winner.
export function __setMapLayerStackStoreForTesting(store: MapLayerStackStore | null): void {
  activeStore = store ?? postgresStore
}

export function __setMapLayerStackPoolForTesting(testPool: Pool | null): void {
  pool = testPool
}

export async function __closeMapLayerStackPoolForTesting(): Promise<void> {
  if (pool) {
    await pool.end()
    pool = null
  }
}

// In-memory store with the SAME contract as the Postgres one: mutations are
// serialized per map, the plan sees the current committed state, expected
// revisions are checked against it, and a rejected plan writes nothing.
export function createInMemoryMapLayerStackStore(): MapLayerStackStore & { snapshot(mapId: string): StackRow | null } {
  const rows = new Map<string, StackRow>()
  const queues = new Map<string, Promise<unknown>>()
  const clone = (row: StackRow): StackRow => ({
    mapId: row.mapId,
    revision: row.revision,
    layers: row.layers.map((layer) => ({ ...layer, members: [...layer.members] }))
  })

  function serialize<R>(mapId: string, fn: () => Promise<R>): Promise<R> {
    const previous = queues.get(mapId) ?? Promise.resolve()
    const next = previous.then(fn, fn)
    queues.set(mapId, next.catch(() => {}))
    return next
  }

  return {
    snapshot: (mapId) => (rows.has(mapId) ? clone(rows.get(mapId)!) : null),
    async read(mapId) {
      return { ok: true, row: rows.has(mapId) ? clone(rows.get(mapId)!) : null }
    },
    async ensure(mapId, seed) {
      return serialize(mapId, async () => {
        if (!rows.has(mapId)) rows.set(mapId, clone({ mapId, revision: 0, layers: seed }))
        return { ok: true as const, row: clone(rows.get(mapId)!) }
      })
    },
    async mutate<T>(mapId: string, options: StackMutationOptions, plan: (current: StackRow) => StackMutationPlan<T>) {
      return serialize(mapId, async (): Promise<StackMutationOutcome<T>> => {
        const current = rows.get(mapId)
        if (!current) return { ok: false, reason: 'not-found' }
        if (options.expectedRevision != null && options.expectedRevision !== current.revision) {
          return { ok: false, reason: 'stale', currentRevision: current.revision }
        }
        const decision = plan(clone(current))
        if (!decision.ok) return { ok: false, reason: 'rejected', rejection: decision.reason, detail: decision.detail }
        const next: StackRow = {
          mapId,
          revision: current.revision + (decision.bumpRevision ? 1 : 0),
          layers: decision.layers.map((layer) => ({ ...layer, members: [...layer.members] }))
        }
        rows.set(mapId, next)
        return { ok: true, row: clone(next), result: decision.result }
      })
    }
  }
}
