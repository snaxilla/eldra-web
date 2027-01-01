/* eslint-disable @typescript-eslint/no-explicit-any, import/first -- test fixtures: loose rows; mocks must precede imports */
// Real PostgreSQL integration tests for V2 grants and trades
// (server/utils/character-holdings-atomic.ts + character-v2-holdings.ts).
// DISPOSABLE Postgres only, with the real table DDL for `entities`,
// `block_instances` and `character_sheet_inventory_transfers` (+ the V2 ledger
// columns from scripts/directus/extend-inventory-transfer-ledger-v2.mjs).
//
//   ELDRA_RESOURCE_DB_URL      the RESTRICTED role under test (eldra_resource_writer's
//                              grants, plus grant-resource-writer-ledger-access.mjs).
//                              Every service call below runs as this role.
//   ELDRA_TEST_ADMIN_DB_URL    fixtures only (truncate, seed entities, read the ledger back).
//
// Run via `pnpm run test:integration`. Only the entity lookups are faked
// (Directus REST); holdings AND the ledger are real Postgres.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client, Pool } from 'pg'

type Row = Record<string, any>
const entityRows = new Map<number, Row>()
// Entities with an active legacy character_sheets row, and with a V2 `catalogue_selection` block.
const sheetRows = new Set<number>()
const v2Marked = new Set<number>()

function matches(row: Row, filter: any): boolean {
  if (!filter) return true
  if (filter._and) return filter._and.every((part: any) => matches(row, part))
  if (filter._or) return filter._or.some((part: any) => matches(row, part))
  return Object.entries(filter).every(([field, cond]: [string, any]) => {
    if ('_eq' in cond) return String(row[field]) === String(cond._eq)
    if ('_neq' in cond) return String(row[field]) !== String(cond._neq)
    if ('_in' in cond) return cond._in.map(String).includes(String(row[field]))
    return true
  })
}

vi.mock('../../server/utils/directus', () => ({
  directusServiceRequest: async (path: string, options: any = {}) => {
    if (path.startsWith('/items/entities')) return { data: [...entityRows.values()].filter(row => matches(row, options.query?.filter)) }
    if (path.startsWith('/items/block_instances')) return { data: [...v2Marked].map(entity_id => ({ entity_id, block_key: 'catalogue_selection' })).filter(row => matches(row, options.query?.filter)) }
    if (path.startsWith('/items/character_sheets')) return { data: [...sheetRows].map(entity_id => ({ id: entity_id, entity_id, world_id: 501, is_active: true })).filter(row => matches(row, options.query?.filter)) }
    throw new Error(`unexpected directus call ${options.method ?? 'GET'} ${path} (the ledger must go through Postgres)`)
  }
}))

import { runHoldingsTransaction, HoldingsRejected, readCharacterHoldings, __setHoldingsPoolForTesting } from '../../server/utils/character-holdings-atomic'
import { acceptV2Transfer, cancelV2Transfer, grantToV2Character, listV2Transfers, offerV2Transfer, resolveHoldingsModel } from '../../server/utils/character-v2-holdings'
import { spendCurrency } from '../../app/lib/characters/holdings'
import { mergeKeyedList } from '../../app/lib/characters/stale-merge'

const URL_ = process.env.ELDRA_RESOURCE_DB_URL
const ADMIN_URL = process.env.ELDRA_TEST_ADMIN_DB_URL
if (!URL_ || !ADMIN_URL) throw new Error('ELDRA_RESOURCE_DB_URL and ELDRA_TEST_ADMIN_DB_URL are required -- see this file\'s header.')
const COPPER = 'currency:xphb.copper'
const WORLD = '501'
let admin: Client
let pool: Pool
let a: string, b: string, c: string, outsider: string

// How the next COMMIT behaves, to simulate a lost connection. 'lands-then-fails':
// the database commits but the caller sees an error. 'never-lands': the error
// arrives before the database committed anything.
let commitMode: 'normal' | 'lands-then-fails' | 'never-lands' = 'normal'
function flakyPool(real: Pool): Pool {
  return new Proxy(real, {
    get(target, prop) {
      if (prop !== 'connect') return Reflect.get(target, prop)
      return async () => {
        const client = await target.connect()
        return new Proxy(client, {
          get(inner, key) {
            if (key !== 'query') {
              const value = Reflect.get(inner, key)
              return typeof value === 'function' ? value.bind(inner) : value
            }
            return async (sql: any, ...rest: any[]) => {
              if (sql === 'COMMIT' && commitMode !== 'normal') {
                const mode = commitMode
                commitMode = 'normal'
                if (mode === 'lands-then-fails') {
                  await inner.query('COMMIT')
                  throw new Error('connection lost after commit')
                }
                throw new Error('connection lost before commit')
              }
              return (inner.query as any)(sql, ...rest)
            }
          }
        })
      }
    }
  }) as Pool
}

async function addCharacter(world: number, title: string) {
  const res = await admin.query("INSERT INTO entities (world_id, title, slug, entity_type, status) VALUES ($1, $2, $3, 'pc', 'published') RETURNING id", [world, title, title.toLowerCase()])
  const id = Number(res.rows[0].id)
  entityRows.set(id, { id, world_id: world, title, entity_type: 'pc', status: 'published', system_key: 'dnd5e' })
  return String(id)
}

const ledgerRows = async () => (await admin.query('SELECT * FROM character_sheet_inventory_transfers ORDER BY id')).rows as Row[]
// Trade rows only (grants have no giver); setup grants also write ledger rows.
const tradeRows = async () => (await ledgerRows()).filter(row => row.source_entity_id !== null)
const offerId = async (index = 0) => Number((await tradeRows())[index]!.id)

beforeAll(async () => {
  admin = new Client({ connectionString: ADMIN_URL })
  await admin.connect()
  pool = new Pool({ connectionString: URL_, max: 8 })
  __setHoldingsPoolForTesting(flakyPool(pool))
})
afterAll(async () => {
  __setHoldingsPoolForTesting(null)
  await pool.end()
  await admin.end()
})
beforeEach(async () => {
  await admin.query('DROP TRIGGER IF EXISTS fail_completed ON character_sheet_inventory_transfers')
  await admin.query('TRUNCATE block_instances, entities, character_sheet_inventory_transfers RESTART IDENTITY')
  entityRows.clear()
  sheetRows.clear()
  v2Marked.clear()
  commitMode = 'normal'
  a = await addCharacter(501, 'Aria')
  b = await addCharacter(501, 'Brann')
  c = await addCharacter(501, 'Cael')
  outsider = await addCharacter(777, 'Elsewhere')
})

const grantTo = (target: Awaited<ReturnType<typeof resolveHoldingsModel>>, input: Parameters<typeof grantToV2Character>[2], options: Partial<Parameters<typeof grantToV2Character>[3]> = {}) =>
  grantToV2Character(WORLD, target, input, { label: 'Test grant', ...options })
const holder = (id: string) => resolveHoldingsModel(WORLD, id)
const inventoryOf = async (id: string) => (await readCharacterHoldings(id)).inventory?.items ?? []
const copperOf = async (id: string) => (await readCharacterHoldings(id)).currency?.amounts[COPPER] ?? 0
const blockCount = async (id: string, key: string) => Number((await admin.query('SELECT count(*)::int AS n FROM block_instances WHERE entity_id = $1 AND block_key = $2', [id, key])).rows[0].n)

describe('grants', () => {
  it('grants a catalogue item and a package currency amount to the canonical blocks', async () => {
    await grantTo(await holder(a), { kind: 'item', ref: { packageId: 'pkg', slug: 'longsword' }, quantity: 1 })
    await grantTo(await holder(a), { kind: 'currency', denominationId: COPPER, amount: 250 })
    expect(await inventoryOf(a)).toEqual([expect.objectContaining({ ref: { packageId: 'pkg', slug: 'longsword' }, quantity: 1, equipped: false })])
    expect(await copperOf(a)).toBe(250)
  })

  it('stacks into a carried stack but never into an equipped one', async () => {
    const target = await holder(a)
    await grantTo(target, { kind: 'item', name: 'Torch', quantity: 2 })
    await grantTo(target, { kind: 'item', name: 'torch', quantity: 3 })
    expect((await inventoryOf(a)).map(i => i.quantity)).toEqual([5])
    await runHoldingsTransaction({ worldId: WORLD, characterIds: [a] }, async (tx) => {
      const inv = await tx.inventory(a)
      await tx.setInventory(a, { items: inv.items.map(i => ({ ...i, equipped: true })) })
    })
    await grantTo(target, { kind: 'item', name: 'Torch', quantity: 1 })
    expect((await inventoryOf(a)).map(i => [i.quantity, i.equipped])).toEqual([[5, true], [1, false]])
  })

  it('refuses a currency the ruleset does not define and creates nothing', async () => {
    await expect(grantTo(await holder(a), { kind: 'currency', denominationId: 'currency:made.up', amount: 5 })).rejects.toMatchObject({ statusCode: 400 })
    expect(await blockCount(a, 'currency')).toBe(0)
  })

  it('concurrent grants all land, and never create a second block row', async () => {
    const target = await holder(a)
    await Promise.all(Array.from({ length: 12 }, () => grantTo(target, { kind: 'item', name: 'Arrow', quantity: 1 })))
    await Promise.all(Array.from({ length: 12 }, () => grantTo(target, { kind: 'currency', denominationId: COPPER, amount: 10 })))
    expect((await inventoryOf(a))[0]!.quantity).toBe(12)
    expect(await copperOf(a)).toBe(120)
    expect(await blockCount(a, 'inventory')).toBe(1)
    expect(await blockCount(a, 'currency')).toBe(1)
  })

  it('a character from another World is not reachable', async () => {
    await expect(runHoldingsTransaction({ worldId: WORLD, characterIds: [outsider] }, async () => null)).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('grant bookkeeping', () => {
  it('records each grant in the existing ledger in the same transaction, entity-keyed', async () => {
    await grantTo(await holder(a), { kind: 'currency', denominationId: COPPER, amount: 250 }, { label: 'Copper pieces', notes: 'Quest reward' })
    const rows = await ledgerRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ ledger_model: 'v2', status: 'granted', source_sheet_id: null, target_sheet_id: null, source_entity_id: null, target_entity_id: Number(a), quantity: 250, item_name: 'Copper', message: 'Quest reward' })
    expect(rows[0]!.item_snapshot).toMatchObject({ v2: true, denominationId: COPPER })
  })

  it('a grant that cannot be recorded in the ledger grants nothing', async () => {
    await admin.query(`CREATE OR REPLACE FUNCTION fail_completed() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'ledger refused'; END $$ LANGUAGE plpgsql`)
    await admin.query('CREATE TRIGGER fail_completed BEFORE INSERT ON character_sheet_inventory_transfers FOR EACH ROW EXECUTE FUNCTION fail_completed()')
    await expect(grantTo(await holder(a), { kind: 'currency', denominationId: COPPER, amount: 250 })).rejects.toThrow('ledger refused')
    await admin.query('DROP TRIGGER fail_completed ON character_sheet_inventory_transfers')
    expect(await copperOf(a)).toBe(0)
    expect(await ledgerRows()).toHaveLength(0)
  })

  it('a grant retried under the same operation key after an uncertain commit is granted once', async () => {
    commitMode = 'lands-then-fails'
    await expect(grantTo(await holder(a), { kind: 'currency', denominationId: COPPER, amount: 250 }, { operationKey: 'k1' })).rejects.toMatchObject({ statusCode: 503 })
    expect(await copperOf(a)).toBe(250)
    const retry = await grantTo(await holder(a), { kind: 'currency', denominationId: COPPER, amount: 250 }, { operationKey: 'k1' })
    expect(retry).toMatchObject({ granted: true, replayed: true })
    expect(await copperOf(a)).toBe(250)
    // A genuinely new grant (new key) is a new grant.
    await grantTo(await holder(a), { kind: 'currency', denominationId: COPPER, amount: 250 }, { operationKey: 'k2' })
    expect(await copperOf(a)).toBe(500)
    expect(await ledgerRows()).toHaveLength(2)
  })

  it('the same key submitted concurrently grants once', async () => {
    const target = await holder(a)
    await Promise.all(Array.from({ length: 5 }, () => grantTo(target, { kind: 'item', name: 'Gem', quantity: 1 }, { operationKey: 'same' })))
    expect((await inventoryOf(a))[0]!.quantity).toBe(1)
    expect(await ledgerRows()).toHaveLength(1)
  })

  it('the same key on a different character is a different grant', async () => {
    await grantTo(await holder(a), { kind: 'item', name: 'Gem', quantity: 1 }, { operationKey: 'k' })
    await grantTo(await holder(b), { kind: 'item', name: 'Gem', quantity: 1 }, { operationKey: 'k' })
    expect(await inventoryOf(a)).toHaveLength(1)
    expect(await inventoryOf(b)).toHaveLength(1)
  })
})

describe('which workflow serves a character', () => {
  it('a V2 character that a legacy sheet route gave a stub sheet row is still V2 (its rewards must reach the V2 blocks)', async () => {
    v2Marked.add(Number(a))
    sheetRows.add(Number(a))
    expect((await holder(a)).model).toBe('v2')
    await grantTo(await holder(a), { kind: 'currency', denominationId: COPPER, amount: 200, unit: 'gp' })
    expect(await copperOf(a)).toBe(20000)
  })

  it('a character without the V2 block but with a sheet row is legacy; with neither it is V2', async () => {
    sheetRows.add(Number(b))
    expect((await holder(b)).model).toBe('legacy')
    expect((await holder(c)).model).toBe('v2')
  })
})

describe('currency units', () => {
  it('grants "200 gp" into the ONE canonical balance and records the unit in the ledger', async () => {
    const result = await grantTo(await holder(a), { kind: 'currency', denominationId: COPPER, amount: 200, unit: 'gp' }, { grantedByAccountId: 'gm-1' })
    await grantTo(await holder(a), { kind: 'currency', denominationId: COPPER, amount: 3, unit: 'sp' })
    expect(await copperOf(a)).toBe(20030)
    expect(Object.keys((await readCharacterHoldings(a)).currency!.amounts)).toEqual([COPPER])
    const [row] = await ledgerRows()
    expect(row).toMatchObject({ id: result.ledgerId, item_name: 'Gold', quantity: 20000 })
    expect(row!.item_snapshot).toMatchObject({ unit: 'gp', unitAmount: 200, grantedByAccountId: 'gm-1' })
  })

  it('refuses an unknown unit or a non-whole amount and changes nothing', async () => {
    await expect(grantTo(await holder(a), { kind: 'currency', denominationId: COPPER, amount: 5, unit: 'pp' })).rejects.toMatchObject({ statusCode: 400 })
    await expect(grantTo(await holder(a), { kind: 'currency', denominationId: COPPER, amount: 1.5, unit: 'gp' })).rejects.toMatchObject({ statusCode: 400 })
    expect(await copperOf(a)).toBe(0)
    expect(await ledgerRows()).toHaveLength(0)
  })

  it('a replayed grant reports the SAME ledger id (what a notice points at) and credits once', async () => {
    const first = await grantTo(await holder(a), { kind: 'currency', denominationId: COPPER, amount: 5, unit: 'gp' }, { operationKey: 'once' })
    const again = await grantTo(await holder(a), { kind: 'currency', denominationId: COPPER, amount: 5, unit: 'gp' }, { operationKey: 'once' })
    expect(again).toMatchObject({ replayed: true, ledgerId: first.ledgerId })
    expect(await copperOf(a)).toBe(500)
    const second = await grantTo(await holder(a), { kind: 'currency', denominationId: COPPER, amount: 5, unit: 'gp' }, { operationKey: 'twice' })
    expect(second.ledgerId).not.toBe(first.ledgerId)
    expect(await copperOf(a)).toBe(1000)
  })

  it('trades coin typed in a unit move the exact stored total', async () => {
    await grantTo(await holder(a), { kind: 'currency', denominationId: COPPER, amount: 10, unit: 'gp' })
    await offerV2Transfer(WORLD, await holder(a), { targetEntityId: b, kind: 'currency', denominationId: COPPER, unit: 'gp', amount: 4 })
    const [, offer] = await ledgerRows()
    expect(offer).toMatchObject({ quantity: 400, item_name: 'Gold' })
    await acceptV2Transfer(WORLD, await holder(b), Number(offer!.id))
    expect([await copperOf(a), await copperOf(b)]).toEqual([600, 400])
    await expect(offerV2Transfer(WORLD, await holder(a), { targetEntityId: b, kind: 'currency', denominationId: COPPER, unit: 'gp', amount: 7 })).rejects.toMatchObject({ statusCode: 409 })
  })
})

describe('ledger representation', () => {
  it('V2 trades are entity-keyed rows no legacy sheet-id reader can match', async () => {
    await grantTo(await holder(a), { kind: 'currency', denominationId: COPPER, amount: 100 })
    await offerV2Transfer(WORLD, await holder(a), { targetEntityId: b, kind: 'currency', denominationId: COPPER, amount: 60 })
    const [, offer] = await ledgerRows()
    expect(offer).toMatchObject({ ledger_model: 'v2', source_sheet_id: null, target_sheet_id: null, source_entity_id: Number(a), target_entity_id: Number(b) })
    // The legacy services select by sheet id; a sheet id never equals null.
    const legacy = await admin.query('SELECT id FROM character_sheet_inventory_transfers WHERE source_sheet_id = ANY($1) OR target_sheet_id = ANY($1)', [[0, 1, 2, 3]])
    expect(legacy.rowCount).toBe(0)
    const view = await listV2Transfers(WORLD, b)
    expect(view.incoming).toHaveLength(1)
    expect((await listV2Transfers(WORLD, c)).transfers.filter(t => t.direction !== 'related')).toHaveLength(0)
  })

  it('rows written before the V2 columns existed are never read as V2', async () => {
    await admin.query("INSERT INTO character_sheet_inventory_transfers (world_id, source_sheet_id, target_sheet_id, source_entity_id, target_entity_id, item_name, quantity, status) VALUES (501, 7, 8, $1, $2, 'Old', 1, 'offered')", [Number(a), Number(b)])
    expect((await listV2Transfers(WORLD, b)).transfers).toHaveLength(0)
    await expect(acceptV2Transfer(WORLD, await holder(b), await offerId(0))).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('restricted writer role', () => {
  it('has only the privileges holdings transactions need', async () => {
    const attempt = (sql: string) => pool.query(sql).then(() => 'allowed', (error: Error) => error.message)
    expect(await attempt('DELETE FROM character_sheet_inventory_transfers')).toMatch(/permission denied/)
    expect(await attempt('DELETE FROM block_instances')).toMatch(/permission denied/)
    expect(await attempt("UPDATE entities SET title = 'x'")).toMatch(/permission denied/)
    expect(await attempt('SELECT count(*) FROM character_sheet_inventory_transfers')).toBe('allowed')
  })
})

describe('trades', () => {
  async function give(id: string) {
    await grantTo(await holder(id), { kind: 'item', name: 'Rope', quantity: 4 })
    await grantTo(await holder(id), { kind: 'currency', denominationId: COPPER, amount: 100 })
  }

  it('a completed item trade debits and credits together, then closes the offer', async () => {
    await give(a)
    const source = await holder(a)
    const offerItem = (await inventoryOf(a))[0]!
    await offerV2Transfer(WORLD, source, { targetEntityId: b, kind: 'item', instanceId: offerItem.instanceId, quantity: 3 })
    await acceptV2Transfer(WORLD, await holder(b), await offerId(0))
    expect((await inventoryOf(a)).map(i => i.quantity)).toEqual([1])
    expect((await inventoryOf(b)).map(i => [i.name, i.quantity])).toEqual([['Rope', 3]])
    expect((await tradeRows())[0]!.status).toBe('completed')
  })

  it('a currency trade moves exactly the offered amount', async () => {
    await give(a)
    await offerV2Transfer(WORLD, await holder(a), { targetEntityId: b, kind: 'currency', denominationId: COPPER, amount: 60 })
    await acceptV2Transfer(WORLD, await holder(b), await offerId(0))
    expect([await copperOf(a), await copperOf(b)]).toEqual([40, 60])
  })

  it('cancelling leaves every balance unchanged and the offer cannot then be accepted', async () => {
    await give(a)
    await offerV2Transfer(WORLD, await holder(a), { targetEntityId: b, kind: 'currency', denominationId: COPPER, amount: 60 })
    await cancelV2Transfer(WORLD, await holder(a), await offerId(0))
    await expect(acceptV2Transfer(WORLD, await holder(b), await offerId(0))).rejects.toMatchObject({ statusCode: 400 })
    expect([await copperOf(a), await copperOf(b)]).toEqual([100, 0])
  })

  it('accepting repeatedly (double confirmation, retries) moves things once and reports the same completed offer', async () => {
    await give(a)
    await offerV2Transfer(WORLD, await holder(a), { targetEntityId: b, kind: 'currency', denominationId: COPPER, amount: 60 })
    const target = await holder(b)
    const id = await offerId(0)
    const results = await Promise.allSettled([acceptV2Transfer(WORLD, target, id), acceptV2Transfer(WORLD, target, id), acceptV2Transfer(WORLD, target, id)])
    expect(results.every(r => r.status === 'fulfilled')).toBe(true)
    await acceptV2Transfer(WORLD, target, id)
    expect([await copperOf(a), await copperOf(b)]).toEqual([40, 60])
    expect((await tradeRows())[0]!.status).toBe('completed')
  })

  it('funds are checked when the offer is accepted, not only when it was made', async () => {
    await give(a)
    await offerV2Transfer(WORLD, await holder(a), { targetEntityId: b, kind: 'currency', denominationId: COPPER, amount: 80 })
    await runHoldingsTransaction({ worldId: WORLD, characterIds: [a] }, async (tx) => {
      const spent = spendCurrency(await tx.currency(a), COPPER, 50)
      if (spent.ok) await tx.setCurrency(a, spent.value)
    })
    await expect(acceptV2Transfer(WORLD, await holder(b), await offerId(0))).rejects.toMatchObject({ statusCode: 409 })
    expect([await copperOf(a), await copperOf(b)]).toEqual([50, 0])
    expect((await tradeRows())[0]!.status).toBe('offered')
  })

  it('concurrent spending of the same funds in two trades lets only one through', async () => {
    await give(a)
    await offerV2Transfer(WORLD, await holder(a), { targetEntityId: b, kind: 'currency', denominationId: COPPER, amount: 70 })
    await offerV2Transfer(WORLD, await holder(a), { targetEntityId: c, kind: 'currency', denominationId: COPPER, amount: 70 })
    const results = await Promise.allSettled([
      acceptV2Transfer(WORLD, await holder(b), await offerId(0)),
      acceptV2Transfer(WORLD, await holder(c), await offerId(1))
    ])
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect((await copperOf(a)) + (await copperOf(b)) + (await copperOf(c))).toBe(100)
    expect(await copperOf(a)).toBe(30)
  })

  it('an item equipped, or reduced, after being offered cannot be accepted', async () => {
    await give(a)
    const item = (await inventoryOf(a))[0]!
    await offerV2Transfer(WORLD, await holder(a), { targetEntityId: b, kind: 'item', instanceId: item.instanceId, quantity: 2 })
    await runHoldingsTransaction({ worldId: WORLD, characterIds: [a] }, async (tx) => {
      const inv = await tx.inventory(a)
      await tx.setInventory(a, { items: inv.items.map(i => ({ ...i, equipped: true })) })
    })
    await expect(acceptV2Transfer(WORLD, await holder(b), await offerId(0))).rejects.toMatchObject({ statusCode: 409 })
    expect((await inventoryOf(a))[0]!.quantity).toBe(4)
    expect(await inventoryOf(b)).toEqual([])
  })

  it('if the offer cannot be recorded as completed, nothing moves (all-or-nothing)', async () => {
    await give(a)
    await offerV2Transfer(WORLD, await holder(a), { targetEntityId: b, kind: 'currency', denominationId: COPPER, amount: 60 })
    // The ledger write is rejected by the database itself, AFTER both balances were written.
    await admin.query(`CREATE OR REPLACE FUNCTION fail_completed() RETURNS trigger AS $$ BEGIN IF NEW.status = 'completed' THEN RAISE EXCEPTION 'ledger refused'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`)
    await admin.query('CREATE TRIGGER fail_completed BEFORE UPDATE ON character_sheet_inventory_transfers FOR EACH ROW EXECUTE FUNCTION fail_completed()')
    await expect(acceptV2Transfer(WORLD, await holder(b), await offerId(0))).rejects.toThrow('ledger refused')
    await admin.query('DROP TRIGGER fail_completed ON character_sheet_inventory_transfers')
    expect([await copperOf(a), await copperOf(b)]).toEqual([100, 0])
    expect((await tradeRows())[0]!.status).toBe('offered')
  })

  it('COMMIT lands but the connection drops: the outcome is not guessed, and a retry does not repeat it', async () => {
    await give(a)
    await offerV2Transfer(WORLD, await holder(a), { targetEntityId: b, kind: 'currency', denominationId: COPPER, amount: 60 })
    const id = await offerId(0)
    commitMode = 'lands-then-fails'
    await expect(acceptV2Transfer(WORLD, await holder(b), id)).rejects.toMatchObject({ statusCode: 503 })
    // Authoritative state: it did commit -- balances AND status, together.
    expect([await copperOf(a), await copperOf(b)]).toEqual([40, 60])
    expect((await tradeRows())[0]!.status).toBe('completed')
    // The retry resolves from that state: reported completed, nothing moves again.
    const retry = await acceptV2Transfer(WORLD, await holder(b), id)
    expect(retry.transfer.status).toBe('completed')
    expect([await copperOf(a), await copperOf(b)]).toEqual([40, 60])
  })

  it('COMMIT never lands: nothing moved and nothing is marked completed, and the retry then succeeds once', async () => {
    await give(a)
    await offerV2Transfer(WORLD, await holder(a), { targetEntityId: b, kind: 'currency', denominationId: COPPER, amount: 60 })
    const id = await offerId(0)
    commitMode = 'never-lands'
    await expect(acceptV2Transfer(WORLD, await holder(b), id)).rejects.toMatchObject({ statusCode: 503 })
    expect([await copperOf(a), await copperOf(b)]).toEqual([100, 0])
    expect((await tradeRows())[0]!.status).toBe('offered')
    await acceptV2Transfer(WORLD, await holder(b), id)
    await acceptV2Transfer(WORLD, await holder(b), id)
    expect([await copperOf(a), await copperOf(b)]).toEqual([40, 60])
  })

  it('an offer retried under the same request id (uncertain commit) is one offer', async () => {
    await give(a)
    const body = { targetEntityId: b, kind: 'currency', denominationId: COPPER, amount: 60, requestId: 'req-1' }
    commitMode = 'lands-then-fails'
    await expect(offerV2Transfer(WORLD, await holder(a), body)).rejects.toMatchObject({ statusCode: 503 })
    const retried = await offerV2Transfer(WORLD, await holder(a), body)
    expect(await tradeRows()).toHaveLength(1)
    expect(retried.transfer.id).toBe(await offerId(0))
    await offerV2Transfer(WORLD, await holder(a), { ...body, requestId: 'req-2' })
    expect(await tradeRows()).toHaveLength(2)
  })

  it('declining/cancelling twice is also idempotent and never touches balances', async () => {
    await give(a)
    await offerV2Transfer(WORLD, await holder(a), { targetEntityId: b, kind: 'currency', denominationId: COPPER, amount: 60 })
    const id = await offerId(0)
    await cancelV2Transfer(WORLD, await holder(a), id)
    await cancelV2Transfer(WORLD, await holder(a), id)
    expect([await copperOf(a), await copperOf(b)]).toEqual([100, 0])
    expect((await tradeRows())[0]!.status).toBe('cancelled')
  })

  it('only the target may accept; a stranger is refused and nothing moves', async () => {
    await give(a)
    await offerV2Transfer(WORLD, await holder(a), { targetEntityId: b, kind: 'currency', denominationId: COPPER, amount: 60 })
    await expect(acceptV2Transfer(WORLD, await holder(c), await offerId(0))).rejects.toMatchObject({ statusCode: 403 })
    expect(await copperOf(a)).toBe(100)
  })

  it('refuses to offer more than is held, and to offer into another World', async () => {
    await give(a)
    await expect(offerV2Transfer(WORLD, await holder(a), { targetEntityId: b, kind: 'currency', denominationId: COPPER, amount: 101 })).rejects.toMatchObject({ statusCode: 409 })
    await expect(offerV2Transfer(WORLD, await holder(a), { targetEntityId: outsider, kind: 'currency', denominationId: COPPER, amount: 1 })).rejects.toMatchObject({ statusCode: 404 })
    expect(await tradeRows()).toHaveLength(0)
  })

  it('a transaction that throws midway rolls both characters back', async () => {
    await give(a)
    await expect(runHoldingsTransaction({ worldId: WORLD, characterIds: [a, b] }, async (tx) => {
      await tx.setCurrency(a, { amounts: { [COPPER]: 0 } })
      await tx.setCurrency(b, { amounts: { [COPPER]: 100 } })
      throw new HoldingsRejected(500, 'boom')
    })).rejects.toBeTruthy()
    expect([await copperOf(a), await copperOf(b)]).toEqual([100, 0])
  })
})

describe('a stale sheet save', () => {
  it('cannot erase a reward that arrived after the sheet loaded', async () => {
    const base = { items: [{ instanceId: 'item-1', name: 'Rope', quantity: 1, equipped: false, attuned: false }] }
    await runHoldingsTransaction({ worldId: WORLD, characterIds: [a] }, async tx => tx.setInventory(a, base))
    await grantTo(await holder(a), { kind: 'item', name: 'Reward Gem', quantity: 1 })
    // The sheet still shows `base`; the player bumps the rope and saves with that base,
    // exactly as inventory.put does inside the same locked transaction.
    const stored = { items: [{ ...base.items[0]!, quantity: 2 }] }
    const saved = await runHoldingsTransaction({ worldId: WORLD, characterIds: [a] }, async (tx) => {
      const server = await tx.inventory(a)
      const merged = mergeKeyedList(base.items, stored.items, server.items, 'items')
      if (!merged.ok) throw new Error('conflict')
      await tx.setInventory(a, { items: merged.merged })
      return merged.merged
    })
    expect(saved.map((i: any) => [i.name, i.quantity])).toEqual([['Rope', 2], ['Reward Gem', 1]])
    expect((await inventoryOf(a)).map(i => i.name)).toEqual(['Rope', 'Reward Gem'])
  })
})
