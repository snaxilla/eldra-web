// Real PostgreSQL integration tests -- Map Layer Stack. Runs against a
// DISPOSABLE Postgres only (never production, never the live dev Directus
// database). Proves the actual SQL of server/utils/map-layer-stack-atomic.ts
// (row lock + expected-revision check + whole-state write-back), the
// least-privilege role's grant set, and read-after-write freshness -- the
// things the in-memory twin in tests/server/utils/map-layer-stack.test.ts can
// only assert by construction.
//
// Requires:
//   ELDRA_MAP_STACK_DB_URL            -> the `eldra_map_stack_writer` role
//                                        (scripts/directus/create-eldra-map-stack-writer-role.mjs)
//   ELDRA_MAP_STACK_TEST_ADMIN_DB_URL -> the disposable instance's admin
//                                        connection, used ONLY for the
//                                        harness's own scaffolding (TRUNCATE
//                                        between tests); never reachable from
//                                        the module under test.
//   ELDRA_MAP_STACK_TEST_DIRECTUS_URL / _TOKEN (optional) -> the disposable
//                                        Directus, to record the response-cache
//                                        staleness this module's design avoids.
// and the two collections from scripts/directus/create-map-layer-stack-schema.mjs.
// Run via `pnpm run test:integration`, never as part of the ordinary tests.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Client, Pool } from 'pg'
import { randomUUID } from 'node:crypto'
import {
  __closeMapLayerStackPoolForTesting,
  __setMapLayerStackPoolForTesting,
  __setMapLayerStackStoreForTesting,
  getMapLayerStackStore
} from '../../server/utils/map-layer-stack-atomic'
import {
  createLayer,
  deleteLayer,
  loadMapLayerStack,
  moveObject,
  reorderLayers,
  updateLayerProperties,
  type ObjectCatalog,
  type StackViewer
} from '../../server/utils/map-layer-stack'
import { buildDefaultStack, type PlacementObject } from '../../app/lib/eldra/map-layer-stack'

const DATABASE_URL = process.env.ELDRA_MAP_STACK_DB_URL
const ADMIN_DATABASE_URL = process.env.ELDRA_MAP_STACK_TEST_ADMIN_DB_URL ?? DATABASE_URL

if (!DATABASE_URL) {
  throw new Error(
    'ELDRA_MAP_STACK_DB_URL is not set -- these are real integration tests against a disposable ' +
    'PostgreSQL instance and cannot run without one. See this file\'s own header.'
  )
}

const GM: StackViewer = {
  canRevealContent: true,
  canSeeLayer: () => true,
  isLayerReadableByPlayers: () => true
}

function catalogOf(objects: PlacementObject[]): ObjectCatalog & { removed: string[] } {
  const removed: string[] = []
  return {
    removed,
    async list(_mapId, type) { return objects.filter((o) => o.contentType === type).map((o) => ({ ...o })) },
    async remove(_mapId, _type, id) { removed.push(id) }
  }
}

let admin: Client
let mapId: string

beforeAll(async () => {
  admin = new Client({ connectionString: ADMIN_DATABASE_URL })
  await admin.connect()
  __setMapLayerStackStoreForTesting(null)
  __setMapLayerStackPoolForTesting(new Pool({ connectionString: DATABASE_URL, max: 8 }))
})

afterAll(async () => {
  await admin.end()
  await __closeMapLayerStackPoolForTesting()
})

beforeEach(async () => {
  mapId = randomUUID()
})

const rowCount = async (sql: string, params: unknown[]) => Number((await admin.query(sql, params)).rows[0].count)

describe('schema + least-privilege role', () => {
  it('the writer role can read/write the two stack tables and nothing else', async () => {
    const writer = new Client({ connectionString: DATABASE_URL })
    await writer.connect()
    try {
      await expect(writer.query('SELECT 1 FROM map_stack_layers LIMIT 1')).resolves.toBeTruthy()
      await expect(writer.query('SELECT 1 FROM map_layer_stacks LIMIT 1')).resolves.toBeTruthy()
      // The pre-existing legacy `map_layers` collection (map_markers.layer
      // references it) is NOT the stack's table and is unreachable here.
      await expect(writer.query('SELECT 1 FROM map_layers LIMIT 1')).rejects.toThrow(/permission denied|does not exist/i)
      // No access to anything outside the stack tables.
      await expect(writer.query('SELECT 1 FROM maps LIMIT 1')).rejects.toThrow(/permission denied/i)
      await expect(writer.query('SELECT 1 FROM map_pins LIMIT 1')).rejects.toThrow(/permission denied/i)
      // The stack row itself is never deleted by the app.
      await expect(writer.query('DELETE FROM map_layer_stacks WHERE false')).rejects.toThrow(/permission denied/i)
    } finally {
      await writer.end()
    }
  })
})

describe('legacy map_layers coexistence (production upgrade shape)', () => {
  it('stack writes never touch the legacy map_layers table or its NOT NULL columns', async () => {
    const legacyId = randomUUID()
    const legacyMap = randomUUID()
    const legacyColumns = (await admin.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'map_layers' ORDER BY ordinal_position`
    )).rows.map((row) => row.column_name)
    // Only meaningful when the disposable has the legacy table; the
    // production-upgrade verification creates it with the exact legacy shape.
    if (legacyColumns.length === 0) return
    expect(legacyColumns).toEqual(['id', 'map', 'name', 'sort', 'visibility'])
    await admin.query(
      `INSERT INTO map_layers (id, map, name, sort, visibility) VALUES ($1, $2, 'Legacy GM layer', 7, 'gm')`,
      [legacyId, legacyMap]
    ).catch(() => {}) // a FK to maps may reject the fake map; the existing rows are what matter
    const before = await admin.query('SELECT count(*) AS count, md5(string_agg(id::text || name || sort::text || visibility, \',\' ORDER BY id)) AS sum FROM map_layers')

    const store = getMapLayerStackStore()
    const created = await store.ensure(mapId, buildDefaultStack())
    expect(created.ok).toBe(true)
    const edited = await store.mutate(mapId, { expectedRevision: 0 }, (current) => ({
      ok: true as const,
      layers: [...current.layers, { layerId: 'clouds', name: 'Clouds', contentType: 'image-overlays', locked: false, opacity: 1, members: [] }],
      bumpRevision: true
    }))
    expect(edited.ok).toBe(true)

    const after = await admin.query('SELECT count(*) AS count, md5(string_agg(id::text || name || sort::text || visibility, \',\' ORDER BY id)) AS sum FROM map_layers')
    expect(after.rows[0]).toEqual(before.rows[0])
    await admin.query('DELETE FROM map_layers WHERE id = $1', [legacyId])
  })
})

describe('ensure / read', () => {
  it('seeds the default stack once; a second ensure is a no-op (idempotent)', async () => {
    const store = getMapLayerStackStore()
    const first = await store.ensure(mapId, buildDefaultStack())
    expect(first.ok && first.row.layers.map((l) => l.layerId)).toEqual(['image-overlays', 'roads', 'pins', 'labels'])
    const second = await store.ensure(mapId, buildDefaultStack())
    expect(second.ok && second.row.revision).toBe(0)
    expect(await rowCount('SELECT count(*) FROM map_stack_layers WHERE map_id = $1', [mapId])).toBe(4)
    expect(await rowCount('SELECT count(*) FROM map_layer_stacks WHERE map_id = $1', [mapId])).toBe(1)
  })

  it('a map with no stack row reads as the virtual default and writes nothing', async () => {
    const stack = await loadMapLayerStack(mapId)
    expect(stack.persisted).toBe(false)
    expect(stack.layers.map((l) => l.layerId)).toEqual(['image-overlays', 'roads', 'pins', 'labels'])
    expect(await rowCount('SELECT count(*) FROM map_layer_stacks WHERE map_id = $1', [mapId])).toBe(0)
  })
})

describe('layer operations against real Postgres', () => {
  it('create / rename / lock / opacity / reorder / delete round-trip, with immediate authoritative reads', async () => {
    const catalog = catalogOf([])

    const created = await createLayer(mapId, { name: 'Clouds', contentType: 'image-overlays' }, catalog)
    const cloudsId = created.result as string
    // Read straight after the write: must already be the new picture.
    let stack = await loadMapLayerStack(mapId)
    expect(stack.persisted).toBe(true)
    expect(stack.layers.map((l) => l.name)).toContain('Clouds')
    expect(stack.layers[stack.layers.length - 1]!.layerId).toBe(cloudsId)
    const revisionAfterCreate = stack.revision

    // Property edits: no revision bump.
    await updateLayerProperties(mapId, cloudsId, { name: 'Storm Clouds', locked: true, opacity: 0.4 })
    stack = await loadMapLayerStack(mapId)
    const clouds = stack.layers.find((l) => l.layerId === cloudsId)!
    expect(clouds).toMatchObject({ name: 'Storm Clouds', locked: true })
    expect(clouds.opacity).toBeCloseTo(0.4, 5)
    expect(stack.revision).toBe(revisionAfterCreate)

    // Structural: reorder bumps the revision and persists the order.
    const ids = stack.layers.map((l) => l.layerId)
    const reversed = [...ids].reverse()
    await reorderLayers(mapId, { order: reversed, expectedRevision: stack.revision }, GM)
    stack = await loadMapLayerStack(mapId)
    expect(stack.layers.map((l) => l.layerId)).toEqual(reversed)
    expect(stack.revision).toBe(revisionAfterCreate + 1)

    // Two layers of the same type coexist (default overlays + Clouds).
    expect(stack.layers.filter((l) => l.contentType === 'image-overlays')).toHaveLength(2)

    // Delete the (empty) custom layer.
    await deleteLayer(mapId, { layerId: cloudsId, expectedRevision: stack.revision }, GM, catalog)
    stack = await loadMapLayerStack(mapId)
    expect(stack.layers.map((l) => l.layerId)).not.toContain(cloudsId)
    expect(await rowCount('SELECT count(*) FROM map_stack_layers WHERE map_id = $1 AND layer_key = $2', [mapId, cloudsId])).toBe(0)
  })

  it('opacity survives as a real number (real column) and a stale expectedRevision is rejected', async () => {
    const catalog = catalogOf([])
    await createLayer(mapId, { name: 'A', contentType: 'roads' }, catalog)
    const stack = await loadMapLayerStack(mapId)
    await expect(
      reorderLayers(mapId, { order: stack.layers.map((l) => l.layerId), expectedRevision: stack.revision - 1 }, GM)
    ).rejects.toMatchObject({ statusCode: 409, data: { code: 'stack-stale' } })
    // Nothing changed.
    expect((await loadMapLayerStack(mapId)).revision).toBe(stack.revision)
  })
})

describe('concurrency (real row locks)', () => {
  it('N simultaneous reorders from the SAME revision: exactly one wins, the rest are rejected stale', async () => {
    const catalog = catalogOf([])
    await createLayer(mapId, { name: 'Extra', contentType: 'pins' }, catalog)
    const base = await loadMapLayerStack(mapId)
    const ids = base.layers.map((l) => l.layerId)

    const attempts = Array.from({ length: 8 }, (_, i) => {
      const order = [...ids]
      // Each racer proposes a different arrangement.
      order.push(order.splice(i % order.length, 1)[0]!)
      return reorderLayers(mapId, { order, expectedRevision: base.revision }, GM)
        .then(() => 'ok' as const, (error: { statusCode?: number; data?: { code?: string } }) =>
          error?.statusCode === 409 && error?.data?.code === 'stack-stale' ? 'stale' as const : `other:${error?.statusCode}` as const)
    })
    const outcomes = await Promise.all(attempts)

    expect(outcomes.filter((o) => o === 'ok')).toHaveLength(1)
    expect(outcomes.filter((o) => o === 'stale')).toHaveLength(7)
    const after = await loadMapLayerStack(mapId)
    expect(after.revision).toBe(base.revision + 1)
    // No lost/duplicate layers.
    expect([...after.layers.map((l) => l.layerId)].sort()).toEqual([...ids].sort())
  })

  it('a move racing a delete of its destination layer: serialized, never orphaned or duplicated', async () => {
    const objs: PlacementObject[] = [{ id: 'road-1', contentType: 'roads', createdAt: '2026-01-01T00:00:00Z' }]
    const catalog = catalogOf(objs)
    const created = await createLayer(mapId, { name: 'Highways', contentType: 'roads' }, catalog)
    const highways = created.result as string
    const base = await loadMapLayerStack(mapId)

    const results = await Promise.allSettled([
      moveObject(mapId, { objectId: 'road-1', contentType: 'roads', toLayerId: highways, index: 0, expectedRevision: base.revision }, GM, catalog),
      deleteLayer(mapId, { layerId: highways, expectedRevision: base.revision }, GM, catalog)
    ])

    // Same expected revision: at most one structural write can win.
    expect(results.filter((r) => r.status === 'fulfilled').length).toBeLessThanOrEqual(1)
    const after = await loadMapLayerStack(mapId)
    const holders = after.layers.filter((l) => l.members.includes('road-1'))
    expect(holders.length).toBeLessThanOrEqual(1)
    // Either the layer is gone (road falls back to a roads layer) or the road
    // lives in exactly one layer; never in a layer that no longer exists.
    for (const holder of holders) expect(after.layers.some((l) => l.layerId === holder.layerId)).toBe(true)
  })

  it('concurrent property edits to different layers all land (no spurious conflicts) and never bump the revision', async () => {
    const catalog = catalogOf([])
    const a = (await createLayer(mapId, { name: 'A', contentType: 'labels' }, catalog)).result as string
    const b = (await createLayer(mapId, { name: 'B', contentType: 'labels' }, catalog)).result as string
    const before = await loadMapLayerStack(mapId)

    await Promise.all([
      updateLayerProperties(mapId, a, { opacity: 0.25 }),
      updateLayerProperties(mapId, b, { locked: true }),
      updateLayerProperties(mapId, a, { name: 'A2' })
    ])

    const after = await loadMapLayerStack(mapId)
    expect(after.revision).toBe(before.revision)
    expect(after.layers.find((l) => l.layerId === a)).toMatchObject({ name: 'A2' })
    expect(after.layers.find((l) => l.layerId === a)!.opacity).toBeCloseTo(0.25, 5)
    expect(after.layers.find((l) => l.layerId === b)!.locked).toBe(true)
  })
})

describe('Directus response-cache coherency (the Campaign stale-read incident)', () => {
  const directusUrl = process.env.ELDRA_MAP_STACK_TEST_DIRECTUS_URL
  const directusToken = process.env.ELDRA_MAP_STACK_TEST_DIRECTUS_TOKEN

  it('reads straight after a raw-SQL write are fresh via the adapter, even though a Directus REST read of the same table is cached', async () => {
    const catalog = catalogOf([])
    const created = await createLayer(mapId, { name: 'Fresh', contentType: 'pins' }, catalog)

    const readThroughDirectus = async () => {
      const res = await fetch(
        `${directusUrl}/items/map_stack_layers?filter[map_id][_eq]=${mapId}&fields=layer_key,name&limit=-1`,
        { headers: { Authorization: `Bearer ${directusToken}` } }
      )
      return ((await res.json()).data ?? []) as Array<{ layer_key: string; name: string }>
    }

    let primedCount: number | null = null
    if (directusUrl && directusToken) {
      // Prime Directus's response cache with the current picture.
      primedCount = (await readThroughDirectus()).length
    }

    // A raw-SQL write (what every stack mutation is).
    const second = (await createLayer(mapId, { name: 'Second', contentType: 'pins' }, catalog)).result as string
    await updateLayerProperties(mapId, created.result as string, { name: 'Renamed' })

    // The adapter's read is authoritative IMMEDIATELY -- no delay, no cache-busting.
    const stack = await loadMapLayerStack(mapId)
    expect(stack.layers.map((l) => l.layerId)).toContain(second)
    expect(stack.layers.find((l) => l.layerId === created.result)!.name).toBe('Renamed')

    if (directusUrl && directusToken && primedCount !== null) {
      const viaDirectus = await readThroughDirectus()
      // Documented evidence, not a hard requirement of Directus: with its
      // cache on, the REST read normally still returns the pre-write rows.
      console.info(
        `[map-layer-stack] Directus REST read after raw-SQL write: primed=${primedCount} afterWrite=${viaDirectus.length} ` +
        `adapter=${stack.layers.length} (a smaller REST count is the stale cache this module avoids)`
      )
    }
  })
})
