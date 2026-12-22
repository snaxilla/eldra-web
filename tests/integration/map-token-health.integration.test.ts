// Per-placement enemy health, against a REAL disposable Directus (response
// cache ENABLED -- see the CACHE_ENABLED the disposable container runs with).
// Only authorization/layer-stack lookups and the content catalogue are stubbed;
// map-token-store.ts and the health service run for real.
//
// REQUIRES: OWNERSHIP_TEST_DIRECTUS_URL, OWNERSHIP_TEST_DIRECTUS_TOKEN pointing
// at the disposable instance, with map_tokens carrying the health fields
// (scripts/directus/alter-map-tokens-enemy-health.mjs). Run via
// `pnpm run test:integration`.
import { createError, getCookie, setCookie } from 'h3'
import { $fetch } from 'ofetch'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const DIRECTUS_URL = process.env.OWNERSHIP_TEST_DIRECTUS_URL
const DIRECTUS_TOKEN = process.env.OWNERSHIP_TEST_DIRECTUS_TOKEN
if (!DIRECTUS_URL || !DIRECTUS_TOKEN) {
  throw new Error('OWNERSHIP_TEST_DIRECTUS_URL / OWNERSHIP_TEST_DIRECTUS_TOKEN are not both set -- see this file\'s header.')
}
process.env.DIRECTUS_URL = DIRECTUS_URL
process.env.DIRECTUS_TOKEN = DIRECTUS_TOKEN

const shims = globalThis as unknown as Record<string, unknown>
shims.createError = createError
shims.getCookie = getCookie
shims.setCookie = setCookie
shims.$fetch = $fetch
shims.useRuntimeConfig = () => ({ public: {}, directusToken: '' })
shims.defineEventHandler = <T>(fn: T): T => fn

const WORLD = '987654'
const MAP = '6d6f636b-0000-4000-8000-000000000001'
const REF_FULL = 'catalogue:test:aboleth'
const REF_BLANK = 'catalogue:test:mystery'

vi.mock('../../server/utils/map-visibility', () => ({
  requireMapReadAccess: async () => ({}),
  isLayerReadable: () => true
}))
vi.mock('../../server/utils/map-layer-stack', () => ({
  loadMapLayerStack: async () => ({
    layers: [{ layerId: 'tokens-1', name: 'Tokens', contentType: 'tokens', locked: false, opacity: 1, members: [] }]
  })
}))
vi.mock('../../server/utils/record-visibility', () => ({
  isWorldOwnerOrGM: (principal: { manager?: boolean } | null) => principal?.manager === true,
  mayReadRecord: () => true
}))
vi.mock('../../server/utils/catalogue-entity-bridge', () => ({
  getCatalogueBackedEnemyRows: async () => [
    { id: 'catalogue:test:aboleth', title: 'Aboleth', summary: 'Ancient.', blocks: [], statblock: { armor_class: 17, hit_points_average: 135 }, actions: [{ name: 'Tentacle' }], monsterProfile: null, imageUrl: null },
    { id: 'catalogue:test:mystery', title: 'Mystery', summary: '', blocks: [], statblock: { armor_class: 10 }, actions: [], monsterProfile: null, imageUrl: null }
  ]
}))

const manager = { manager: true, accountId: 'gm' } as never
const player = { manager: false, accountId: 'player' } as never

const created: string[] = []

async function dx(path: string, init: RequestInit = {}) {
  const res = await fetch(`${DIRECTUS_URL}${path}`, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${DIRECTUS_TOKEN}`, ...(init.headers || {}) } })
  return res.status === 204 ? null : res.json() as Promise<{ data?: Record<string, unknown> & { id?: string }, [key: string]: unknown } | null>
}

const service = await import('../../server/utils/map-tokens')
const store = await import('../../server/utils/map-token-store')
const rawRow = async (id: string) => (await dx(`/items/map_tokens/${id}`)).data

async function place(ref: string) {
  const { token } = await service.placeMapToken(manager, WORLD, MAP, { sourceType: 'enemy', sourceRef: ref, x: 10, y: 10 })
  created.push(token.id)
  return token
}

let requestCounter = 0
const rid = () => `req-${Date.now()}-${requestCounter++}`

beforeAll(async () => {
  const stale = await dx(`/items/map_tokens?filter[map_id][_eq]=${MAP}&limit=-1`)
  for (const row of stale.data ?? []) await dx(`/items/map_tokens/${row.id}`, { method: 'DELETE' })
})
afterAll(async () => {
  for (const id of created) await dx(`/items/map_tokens/${id}`, { method: 'DELETE' }).catch(() => undefined)
})

describe('enemy health on a real backend with response caching on', () => {
  it('starts each copy from the source once, independently', async () => {
    const a = await place(REF_FULL)
    const b = await place(REF_FULL)
    expect(a.id).not.toBe(b.id)
    expect((await service.getEnemyTokenHealth(manager, WORLD, MAP, a.id))).toMatchObject({ maxHp: 135, currentHp: 135, tempHp: 0, initialized: true })

    await service.applyEnemyTokenHealth(manager, WORLD, MAP, a.id, { requestId: rid(), op: 'damage', amount: 40 })
    expect((await service.getEnemyTokenHealth(manager, WORLD, MAP, a.id)).currentHp).toBe(95)
    expect((await service.getEnemyTokenHealth(manager, WORLD, MAP, b.id)).currentHp).toBe(135)
  })

  it('never invents hit points for a source without a usable value', async () => {
    const blank = await place(REF_BLANK)
    const health = await service.getEnemyTokenHealth(manager, WORLD, MAP, blank.id)
    expect(health).toMatchObject({ initialized: false, maxHp: null, currentHp: null, sourceMaxHp: null })
    await expect(service.applyEnemyTokenHealth(manager, WORLD, MAP, blank.id, { requestId: rid(), op: 'damage', amount: 1 })).rejects.toMatchObject({ statusCode: 422 })
    await service.applyEnemyTokenHealth(manager, WORLD, MAP, blank.id, { requestId: rid(), op: 'set-max', value: 22 })
    expect(await service.getEnemyTokenHealth(manager, WORLD, MAP, blank.id)).toMatchObject({ maxHp: 22, currentHp: 22 })
  })

  it('applies concurrent changes without losing any (read-after-write through the cache)', async () => {
    const token = await place(REF_FULL)
    await Promise.all(Array.from({ length: 25 }, () => service.applyEnemyTokenHealth(manager, WORLD, MAP, token.id, { requestId: rid(), op: 'damage', amount: 3 })))
    const health = await service.getEnemyTokenHealth(manager, WORLD, MAP, token.id)
    expect(health.currentHp).toBe(135 - 75)
    expect(health.revision).toBe(25)
    expect((await rawRow(token.id)).current_hp).toBe(60)
  })

  it('does not apply a retried request twice', async () => {
    const token = await place(REF_FULL)
    const requestId = rid()
    const first = await service.applyEnemyTokenHealth(manager, WORLD, MAP, token.id, { requestId, op: 'damage', amount: 10 })
    const retry = await service.applyEnemyTokenHealth(manager, WORLD, MAP, token.id, { requestId, op: 'damage', amount: 10 })
    expect(first.applied).toBe(true)
    expect(retry.applied).toBe(false)
    expect(retry.health.currentHp).toBe(125)
    // Two retries racing each other still land once.
    const racing = rid()
    await Promise.all([1, 2, 3].map(() => service.applyEnemyTokenHealth(manager, WORLD, MAP, token.id, { requestId: racing, op: 'damage', amount: 5 })))
    expect((await service.getEnemyTokenHealth(manager, WORLD, MAP, token.id)).currentHp).toBe(120)
  })

  // Health, revision and the remembered request ids are columns of the SAME map_tokens
  // row and change in ONE PATCH, so there are no separate persistence steps to tear.
  describe('retry durability', () => {
    const realFetch = shims.$fetch as (url: string, init?: { method?: string }) => Promise<unknown>
    const swapFetch = (impl: typeof realFetch) => { shims.$fetch = impl }
    afterAll(() => swapFetch(realFetch))

    it('keeps the operation id in the row itself, not in memory', async () => {
      const token = await place(REF_FULL)
      const requestId = rid()
      await service.applyEnemyTokenHealth(manager, WORLD, MAP, token.id, { requestId, op: 'damage', amount: 7 })
      const row = await rawRow(token.id)
      expect(row.hp_request_ids).toContain(requestId)
      expect(row.hp_revision).toBe(1)
      expect(row.current_hp).toBe(128)
    })

    it('applies once when the write lands but its response is lost', async () => {
      const token = await place(REF_FULL)
      const requestId = rid()
      swapFetch(async (url, init) => {
        const result = await realFetch(url, init)
        if (init?.method === 'PATCH' && url.includes('/items/map_tokens')) throw new Error('connection reset after commit')
        return result
      })
      await expect(service.applyEnemyTokenHealth(manager, WORLD, MAP, token.id, { requestId, op: 'damage', amount: 20 })).rejects.toThrow('connection reset')
      swapFetch(realFetch)
      expect((await rawRow(token.id)).current_hp).toBe(115)
      const retry = await service.applyEnemyTokenHealth(manager, WORLD, MAP, token.id, { requestId, op: 'damage', amount: 20 })
      expect(retry.applied).toBe(false)
      expect((await rawRow(token.id)).current_hp).toBe(115)
    })

    it('applies once on retry when the write never reached the backend', async () => {
      const token = await place(REF_FULL)
      const requestId = rid()
      swapFetch(async (url, init) => {
        if (init?.method === 'PATCH' && url.includes('/items/map_tokens')) throw new Error('connection refused')
        return realFetch(url, init)
      })
      await expect(service.applyEnemyTokenHealth(manager, WORLD, MAP, token.id, { requestId, op: 'damage', amount: 20 })).rejects.toThrow('connection refused')
      swapFetch(realFetch)
      const untouched = await rawRow(token.id)
      expect(untouched.current_hp).toBe(135)
      expect(untouched.hp_request_ids ?? []).not.toContain(requestId)
      expect((await service.applyEnemyTokenHealth(manager, WORLD, MAP, token.id, { requestId, op: 'damage', amount: 20 })).applied).toBe(true)
      expect((await rawRow(token.id)).current_hp).toBe(115)
    })

    it('still dedupes after the application restarts (fresh module state)', async () => {
      const token = await place(REF_FULL)
      const requestId = rid()
      await service.applyEnemyTokenHealth(manager, WORLD, MAP, token.id, { requestId, op: 'damage', amount: 30 })
      vi.resetModules()
      const restarted = await import('../../server/utils/map-tokens')
      expect(restarted).not.toBe(service)
      const retry = await restarted.applyEnemyTokenHealth(manager, WORLD, MAP, token.id, { requestId, op: 'damage', amount: 30 })
      expect(retry.applied).toBe(false)
      expect((await rawRow(token.id)).current_hp).toBe(105)
    })

    it('remembers only the last 16 operation ids (documented bound)', async () => {
      const token = await place(REF_FULL)
      const first = rid()
      await service.applyEnemyTokenHealth(manager, WORLD, MAP, token.id, { requestId: first, op: 'damage', amount: 1 })
      for (let i = 0; i < 16; i++) await service.applyEnemyTokenHealth(manager, WORLD, MAP, token.id, { requestId: rid(), op: 'damage', amount: 1 })
      expect((await rawRow(token.id)).hp_request_ids).toHaveLength(16)
      expect((await rawRow(token.id)).hp_request_ids).not.toContain(first)
    })
  })

  it('refuses an absolute edit made against a stale revision', async () => {
    const token = await place(REF_FULL)
    const seen = await service.getEnemyTokenHealth(manager, WORLD, MAP, token.id)
    await service.applyEnemyTokenHealth(manager, WORLD, MAP, token.id, { requestId: rid(), op: 'damage', amount: 1 })
    await expect(service.applyEnemyTokenHealth(manager, WORLD, MAP, token.id, { requestId: rid(), op: 'set-current', value: 5, expectedRevision: seen.revision })).rejects.toMatchObject({ statusCode: 409 })
  })

  it('keeps health through hide, reveal and move, and out of token payloads', async () => {
    const token = await place(REF_FULL)
    await service.applyEnemyTokenHealth(manager, WORLD, MAP, token.id, { requestId: rid(), op: 'damage', amount: 35 })
    await service.updateMapToken(manager, WORLD, MAP, token.id, { visibility: 'world' })
    await service.updateMapToken(manager, WORLD, MAP, token.id, { x: 500, y: 600 })
    await service.updateMapToken(manager, WORLD, MAP, token.id, { visibility: 'private' })
    expect((await service.getEnemyTokenHealth(manager, WORLD, MAP, token.id)).currentHp).toBe(100)
    const views = await service.listMapTokens(manager, WORLD, MAP)
    expect(JSON.stringify(views)).not.toMatch(/maxHp|currentHp|tempHp|hpRevision|current_hp|max_hp/)
  })

  it('refuses anyone but the Owner/GM, and unknown tokens', async () => {
    const token = await place(REF_FULL)
    await service.updateMapToken(manager, WORLD, MAP, token.id, { visibility: 'world' })
    await expect(service.getEnemyTokenHealth(player, WORLD, MAP, token.id)).rejects.toMatchObject({ statusCode: 403 })
    await expect(service.getEnemyTokenStatBlock(player, WORLD, MAP, token.id)).rejects.toMatchObject({ statusCode: 403 })
    await expect(service.applyEnemyTokenHealth(player, WORLD, MAP, token.id, { requestId: rid(), op: 'heal', amount: 1 })).rejects.toMatchObject({ statusCode: 403 })
    await expect(service.getEnemyTokenHealth(manager, WORLD, MAP, 'no-such-token')).rejects.toMatchObject({ statusCode: 404 })
  })

  it('gives the GM the stat block, not the player', async () => {
    const token = await place(REF_FULL)
    const block = await service.getEnemyTokenStatBlock(manager, WORLD, MAP, token.id)
    expect(block).toMatchObject({ title: 'Aboleth', statblock: { hit_points_average: 135 } })
  })

  it('leaves a placement that predates health uninitialized and changes nothing silently', async () => {
    // A row exactly as the previous version wrote it: no health columns set.
    const legacy = (await dx('/items/map_tokens', {
      method: 'POST',
      body: JSON.stringify({ world_id: Number(WORLD), map_id: MAP, source_type: 'enemy', source_ref: REF_FULL, slot_key: `${MAP}:enemy:${REF_FULL}:99`, name: 'Old Aboleth', x: 1, y: 1, size: 64, visibility: 'private', layer_id: 'tokens-1', created_by_account_id: 'gm', created_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    })).data
    created.push(legacy.id)
    const before = await service.getEnemyTokenHealth(manager, WORLD, MAP, legacy.id)
    expect(before).toMatchObject({ initialized: false, currentHp: null, sourceMaxHp: 135, revision: 0 })
    await service.applyEnemyTokenHealth(manager, WORLD, MAP, legacy.id, { requestId: rid(), op: 'init-from-source' })
    expect(await service.getEnemyTokenHealth(manager, WORLD, MAP, legacy.id)).toMatchObject({ initialized: true, maxHp: 135, currentHp: 135, revision: 1 })
  })

  // MEASURED, NOT ASSUMED: Directus's items API cannot compare-and-set. A
  // batch update "where hp_revision = N" selects the matching keys and then
  // updates them as two steps, so 12 writers that all read revision N were
  // observed to ALL succeed (12/12, repeatably). The revision guard therefore
  // only catches a writer working from a STALE revision (the sequential case
  // below); what prevents lost updates between concurrent writers is the
  // per-token in-process lock, which is sufficient for the single application
  // instance map-tokens.md already assumes. Atomicity across several
  // instances would need a database-level compare-and-set (a new role and DB
  // URL, like eldra_map_stack_writer) and is deliberately NOT built here.
  it('the revision guard refuses a writer that read an older revision', async () => {
    const token = await place(REF_FULL)
    const base = (await store.readTokenRowFresh(token.id))!
    const first = await store.writeTokenHealthGuarded(token.id, base.hpRevision, { health: { maxHp: 135, currentHp: 100, tempHp: 0 }, hpRequestIds: ['a'] })
    const stale = await store.writeTokenHealthGuarded(token.id, base.hpRevision, { health: { maxHp: 135, currentHp: 1, tempHp: 0 }, hpRequestIds: ['b'] })
    expect(first?.hpRevision).toBe(base.hpRevision + 1)
    expect(stale).toBeNull()
    expect((await store.readTokenRowFresh(token.id))?.health.currentHp).toBe(100)
  })
})
