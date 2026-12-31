// Character Holdings -- ONE database transaction for what V2 characters carry.
//
// Grants (a reward that creates items/currency) and trades (debit one
// character, credit another) both end here. The `inventory` and `currency`
// blocks stay exactly where they already live (`block_instances`); what this
// adds is the guarantee Directus's REST API cannot give: every character
// involved is locked for the duration of ONE Postgres transaction
// (`pg_advisory_xact_lock`, so it holds across server processes, unlike
// character-write-lock.ts), both sides are read, checked and written inside
// it, and the whole thing commits or rolls back together. A trade can no
// longer debit one side and fail before crediting the other.
//
// The existing offer/grant ledger (`character_sheet_inventory_transfers`) is
// written in the SAME transaction (`tx.ledger`): an offer's status and the
// balances it moved commit together or not at all, so there is no state in
// which an offer reads "completed" but nothing moved, and no REST write that
// could succeed or fail independently of the Postgres one.
//
// Same infrastructure as character-resource-atomic.ts: the same pool
// credential (`ELDRA_RESOURCE_DB_URL`, the least-privilege role). It needs
// SELECT/INSERT/UPDATE on block_instances, SELECT on entities, and (for the
// ledger) SELECT/INSERT/UPDATE on the ledger table + its id sequence -- see
// scripts/directus/grant-resource-writer-ledger-access.mjs. Unconfigured
// fails closed with a clear error rather than falling back to a non-atomic path.
//
// COMMIT OUTCOME. If COMMIT itself errors (a lost connection) the outcome is
// UNKNOWN, not "rolled back". Nothing here guesses: it reports "could not be
// confirmed", still publishes change signals so open sheets refetch the real
// state, and callers resolve a retry from durable identity (the offer's own
// id/status, or a caller-supplied `operation_key`) read back from the database.
//
// Because these writes go straight to Postgres, reads of the two blocks must
// come from Postgres too (see `readCharacterHoldings`) or a cached Directus
// response could show the pre-reward state, the same hazard
// character-resource-atomic.ts documents for `resources`. Character Assembly
// reads through here.

import { Pool } from 'pg'
import { createError } from 'h3'
import { markCharacterChanged } from './character-change-scope'
import { normalizeStoredInventory, emptyInventory, type StoredInventory } from '../../app/lib/characters/inventory'
import { normalizeStoredCurrency, emptyCurrency, type StoredCharacterCurrency } from '../../app/lib/characters/currency'

const INVENTORY_KEY = 'inventory'
const CURRENCY_KEY = 'currency'
const SORTS: Record<string, [string, number]> = { [INVENTORY_KEY]: ['Inventory', 40], [CURRENCY_KEY]: ['Currency', 50] }
const CHARACTER_TYPES = ['character', 'npc', 'npc_sheet', 'pc', 'player_character']

let pool: Pool | null = null

function getPool(): Pool {
  if (pool) return pool
  const connectionString = process.env.ELDRA_RESOURCE_DB_URL
  if (!connectionString) {
    throw createError({ statusCode: 503, statusMessage: 'Inventory changes are unavailable: atomic character persistence is not configured (ELDRA_RESOURCE_DB_URL).' })
  }
  pool = new Pool({ connectionString, max: 5, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000 })
  return pool
}

export function __setHoldingsPoolForTesting(next: Pool | null) {
  pool = next
}

// Thrown by callers inside a transaction to abort it with a user-facing error.
export class HoldingsRejected extends Error {
  constructor(public statusCode: number, message: string) {
    super(message)
  }
}

// A ledger row exactly as stored (snake_case, like the table).
export type LedgerRecord = {
  id: number
  world_id: number
  source_sheet_id: number | null
  source_entity_id: number | null
  target_sheet_id: number | null
  target_entity_id: number
  item_entity_id: number | null
  item_name: string
  quantity: number
  status: string
  message: string | null
  item_snapshot: Record<string, unknown> | null
  ledger_model: string | null
  operation_key: string | null
  created_at: string | null
  updated_at: string | null
  accepted_at: string | null
  declined_at: string | null
  cancelled_at: string | null
  completed_at: string | null
  source_cleared_at: string | null
  target_cleared_at: string | null
}
export type LedgerInsert = Partial<Omit<LedgerRecord, 'id'>> & Pick<LedgerRecord, 'world_id' | 'target_entity_id' | 'item_name' | 'quantity' | 'status'>
const LEDGER_TABLE = 'character_sheet_inventory_transfers'
const LEDGER_INSERT_COLUMNS = ['world_id', 'source_sheet_id', 'source_entity_id', 'target_sheet_id', 'target_entity_id', 'item_entity_id', 'item_name', 'quantity', 'status', 'message', 'item_snapshot', 'ledger_model', 'operation_key', 'created_at', 'updated_at', 'accepted_at', 'declined_at', 'cancelled_at', 'completed_at', 'source_cleared_at', 'target_cleared_at'] as const
const LEDGER_PATCH_COLUMNS = new Set(['status', 'message', 'updated_at', 'accepted_at', 'declined_at', 'cancelled_at', 'completed_at', 'source_cleared_at', 'target_cleared_at'])

export type HoldingsLedger = {
  // The row for a caller-supplied operation key, if that operation already committed.
  byOperationKey(key: string): Promise<LedgerRecord | null>
  // Locks the row (FOR UPDATE) so a concurrent decision on it waits.
  get(worldId: string, id: number): Promise<LedgerRecord | null>
  insert(row: LedgerInsert): Promise<LedgerRecord>
  update(id: number, patch: Record<string, unknown>): Promise<LedgerRecord>
}

export type HoldingsTransaction = {
  ledger: HoldingsLedger
  inventory(characterId: string): Promise<StoredInventory>
  currency(characterId: string): Promise<StoredCharacterCurrency>
  setInventory(characterId: string, value: StoredInventory): Promise<void>
  setCurrency(characterId: string, value: StoredCharacterCurrency): Promise<void>
}

type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>>, rowCount: number | null }> }

async function readBlock(client: Queryable, characterId: string, key: string): Promise<{ id: number | null, data: unknown }> {
  const res = await client.query(
    'SELECT id, data::jsonb AS data FROM block_instances WHERE entity_id = $1 AND block_key = $2 ORDER BY id LIMIT 1',
    [characterId, key]
  )
  const row = res.rows[0]
  return { id: row ? Number(row.id) : null, data: row?.data ?? null }
}

const q = (client: Queryable, sql: string, params: unknown[]) => client.query(sql, params)

function ledgerOf(client: Queryable, onWrite: (row: LedgerRecord) => void): HoldingsLedger {
  return {
    async byOperationKey(key) {
      const res = await q(client, `SELECT * FROM ${LEDGER_TABLE} WHERE operation_key = $1 LIMIT 1`, [key])
      return (res.rows[0] as LedgerRecord | undefined) ?? null
    },
    async get(worldId, id) {
      const res = await q(client, `SELECT * FROM ${LEDGER_TABLE} WHERE id = $1 AND world_id = $2 FOR UPDATE`, [id, Number(worldId)])
      return (res.rows[0] as LedgerRecord | undefined) ?? null
    },
    async insert(row) {
      const columns = LEDGER_INSERT_COLUMNS.filter(column => (row as Record<string, unknown>)[column] !== undefined)
      const values = columns.map(column => {
        const value = (row as Record<string, unknown>)[column]
        return column === 'item_snapshot' && value !== null ? JSON.stringify(value) : value
      })
      const placeholders = columns.map((column, index) => column === 'item_snapshot' ? `($${index + 1}::text)::jsonb::json` : `$${index + 1}`)
      const res = await q(client, `INSERT INTO ${LEDGER_TABLE} (${columns.join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING *`, values)
      const created = res.rows[0] as LedgerRecord
      onWrite(created)
      return created
    },
    async update(id, patch) {
      const entries = Object.entries(patch).filter(([column]) => LEDGER_PATCH_COLUMNS.has(column))
      if (!entries.length) throw new Error('Ledger update with no permitted columns')
      const res = await q(client, `UPDATE ${LEDGER_TABLE} SET ${entries.map(([column], index) => `${column} = $${index + 2}`).join(', ')} WHERE id = $1 RETURNING *`, [id, ...entries.map(([, value]) => value)])
      const row = res.rows[0] as LedgerRecord
      onWrite(row)
      return row
    }
  }
}

// Committed ledger reads for lists/previews (outside a transaction). Straight
// from Postgres so a just-committed row is never hidden by a cached REST read.
export async function readV2Ledger(worldId: string, input: { entityId?: string, id?: number, limit?: number }): Promise<LedgerRecord[]> {
  const client = await getPool().connect()
  try {
    if (input.id) {
      const res = await client.query(`SELECT * FROM ${LEDGER_TABLE} WHERE id = $1 AND world_id = $2 AND ledger_model = 'v2'`, [input.id, Number(worldId)])
      return res.rows as LedgerRecord[]
    }
    const res = await client.query(
      `SELECT * FROM ${LEDGER_TABLE} WHERE world_id = $1 AND ledger_model = 'v2' AND ($2::int IS NULL OR source_entity_id = $2 OR target_entity_id = $2) ORDER BY created_at DESC NULLS LAST, id DESC LIMIT $3`,
      [Number(worldId), input.entityId ? Number(input.entityId) : null, Math.min(Math.max(input.limit ?? 200, 1), 500)]
    )
    return res.rows as LedgerRecord[]
  } finally {
    client.release()
  }
}

// Marks the entity-keyed history rows cleared for one side. One statement.
export async function clearV2LedgerHistory(worldId: string, entityId: string): Promise<number> {
  const client = await getPool().connect()
  try {
    const now = new Date().toISOString()
    const res = await client.query(
      `UPDATE ${LEDGER_TABLE} SET
         target_cleared_at = CASE WHEN target_entity_id = $2 AND target_cleared_at IS NULL THEN $3 ELSE target_cleared_at END,
         source_cleared_at = CASE WHEN source_entity_id = $2 AND target_entity_id <> $2 AND source_cleared_at IS NULL THEN $3 ELSE source_cleared_at END,
         updated_at = $3
       WHERE world_id = $1 AND ledger_model = 'v2' AND status <> 'offered'
         AND ((target_entity_id = $2 AND target_cleared_at IS NULL) OR (source_entity_id = $2 AND source_cleared_at IS NULL))`,
      [Number(worldId), Number(entityId), now]
    )
    return res.rowCount ?? 0
  } finally {
    client.release()
  }
}

async function writeBlock(client: Queryable, characterId: string, key: string, value: unknown) {
  const existing = await readBlock(client, characterId, key)
  const json = JSON.stringify(value)
  if (existing.id) {
    await client.query('UPDATE block_instances SET data = ($1::text)::jsonb::json WHERE id = $2', [json, existing.id])
    return
  }
  const [label, sort] = SORTS[key]!
  await client.query(
    'INSERT INTO block_instances (entity_id, block_key, label, sort, repeatable, data) VALUES ($1, $2, $3, $4, false, ($5::text)::jsonb::json)',
    [characterId, key, label, sort, json]
  )
}

// Runs `fn` with every named character locked, in one transaction. Locks are
// taken in sorted order so two trades between the same pair cannot deadlock.
// Every character must belong to `worldId` (no cross-World trading) and be a
// live character entity. Change signals are published only after COMMIT.
export async function runHoldingsTransaction<T>(
  input: { worldId: string, characterIds: string[] },
  fn: (tx: HoldingsTransaction) => Promise<T>
): Promise<T> {
  const ids = [...new Set(input.characterIds.map(String))].sort()
  const client = await getPool().connect()
  const touched = new Set<string>()
  let committed = false
  try {
    await client.query('BEGIN')
    for (const id of ids) await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`eldra-holdings:${id}`])

    const found = await client.query(
      'SELECT id, world_id, entity_type, status FROM entities WHERE id = ANY($1::int[])',
      [ids.map(Number)]
    )
    for (const id of ids) {
      const row = found.rows.find(candidate => String(candidate.id) === id)
      const status = String(row?.status ?? '').toLowerCase()
      if (!row || String(row.world_id) !== String(input.worldId)
        || !CHARACTER_TYPES.includes(String(row.entity_type ?? '').toLowerCase())
        || ['deleted', 'archived', 'trash', 'trashed'].includes(status)) {
        throw new HoldingsRejected(404, 'That character is not available in this World.')
      }
    }

    const tx: HoldingsTransaction = {
      ledger: ledgerOf(client, (row) => {
        // An offer/grant changing is a change to both characters' sheets.
        if (row.source_entity_id) touched.add(String(row.source_entity_id))
        if (row.target_entity_id) touched.add(String(row.target_entity_id))
      }),
      async inventory(characterId) {
        return normalizeStoredInventory((await readBlock(client, characterId, INVENTORY_KEY)).data) ?? emptyInventory()
      },
      async currency(characterId) {
        return normalizeStoredCurrency((await readBlock(client, characterId, CURRENCY_KEY)).data) ?? emptyCurrency()
      },
      async setInventory(characterId, value) {
        await writeBlock(client, characterId, INVENTORY_KEY, value)
        touched.add(characterId)
      },
      async setCurrency(characterId, value) {
        await writeBlock(client, characterId, CURRENCY_KEY, value)
        touched.add(characterId)
      }
    }
    const result = await fn(tx)
    try {
      await client.query('COMMIT')
    } catch (commitError) {
      // Unknown outcome: the server may have committed before the connection
      // dropped. Do not claim either result; make open sheets refetch the truth.
      for (const id of touched) markCharacterChanged(id, 'inventory')
      await client.query('ROLLBACK').catch(() => {})
      console.error('[holdings] COMMIT outcome unknown', commitError)
      throw createError({ statusCode: 503, statusMessage: 'The change could not be confirmed. Refresh to see the current state; repeating the same action is safe.' })
    }
    committed = true
    for (const id of touched) markCharacterChanged(id, 'inventory')
    return result
  } catch (error) {
    if (!committed) await client.query('ROLLBACK').catch(() => {})
    if (error instanceof HoldingsRejected) throw createError({ statusCode: error.statusCode, statusMessage: error.message })
    throw error
  } finally {
    client.release()
  }
}

// The two blocks straight from Postgres (never Directus's response cache), for
// Character Assembly. Null when the block was never written.
export async function readCharacterHoldings(characterId: string | number): Promise<{ inventory: StoredInventory | null, currency: StoredCharacterCurrency | null }> {
  const client = await getPool().connect()
  try {
    const id = String(characterId)
    const [inventory, currency] = await Promise.all([readBlock(client, id, INVENTORY_KEY), readBlock(client, id, CURRENCY_KEY)])
    return { inventory: normalizeStoredInventory(inventory.data), currency: normalizeStoredCurrency(currency.data) }
  } finally {
    client.release()
  }
}
