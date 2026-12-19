// Sanitized persistence diagnostics + the schema-spec invariant that keeps the
// stack off the pre-existing legacy `map_layers` collection.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Pool } from 'pg'
import {
  __setMapLayerStackPoolForTesting,
  __setMapLayerStackStoreForTesting,
  describeStackPersistenceFailure,
  getMapLayerStackStore
} from '../../../server/utils/map-layer-stack-atomic'
import { loadMapLayerStack } from '../../../server/utils/map-layer-stack'
import { MAP_LAYER_STACK_COLLECTIONS } from '../../../scripts/directus/lib/map-layer-stack-schema-spec.mjs'

const SECRET_URL = 'postgres://eldra_map_stack_writer:Sup3rSecretPw@10.9.8.7:5432/directus'
const SECRET_ROW = 'Failing row contains (11111111-2222-3333-4444-555555555555, GM-ONLY secret layer name)'
const MAP_ID = '0b9d5c1e-1c3a-4a3b-9a58-6d3e3d1a0001'

function notNullViolation() {
  return Object.assign(new Error(`null value in column "map" of relation "map_layers" violates not-null constraint ${SECRET_URL}`), {
    code: '23502',
    table: 'map_layers',
    column: 'map',
    detail: SECRET_ROW,
    parameters: ['GM-ONLY secret layer name']
  })
}

function failingPool(error: unknown) {
  return { query: async () => { throw error }, connect: async () => { throw error } } as unknown as Pool
}

afterEach(() => {
  __setMapLayerStackPoolForTesting(null)
  __setMapLayerStackStoreForTesting(null)
  vi.restoreAllMocks()
})

describe('describeStackPersistenceFailure', () => {
  it('keeps only structural facts and drops message/detail/parameters/credentials', () => {
    const facts = describeStackPersistenceFailure(notNullViolation())
    expect(facts).toEqual({ errorName: 'Error', sqlState: '23502', table: 'map_layers', column: 'map' })
    expect(JSON.stringify(facts)).not.toMatch(/Sup3rSecretPw|10\.9\.8\.7|GM-ONLY|postgres:\/\//)
  })

  it('reports network errnos and ignores unsafe token values', () => {
    expect(describeStackPersistenceFailure(Object.assign(new Error('connect ECONNREFUSED 10.9.8.7:5432'), { code: 'ECONNREFUSED' })))
      .toEqual({ errorName: 'Error', errno: 'ECONNREFUSED' })
    expect(describeStackPersistenceFailure({ code: '23502', table: 'x; DROP TABLE y', constraint: 'a b' })).toEqual({ sqlState: '23502' })
    expect(describeStackPersistenceFailure(null)).toEqual({})
  })
})

describe('persistence failure handling', () => {
  it('logs one sanitized line server-side and returns a safe, static 503 to the client', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    __setMapLayerStackPoolForTesting(failingPool(notNullViolation()))

    const store = getMapLayerStackStore()
    const outcome = await store.ensure(MAP_ID, [])
    expect(outcome).toEqual({ ok: false, reason: 'persistence-failure', message: 'Atomic map layer stack persistence failed' })

    const lines = logged.mock.calls.map((call) => call.map(String).join(' '))
    expect(lines).toEqual(['[map-layer-stack] persistence ensure failed errorName=Error sqlState=23502 table=map_layers column=map'])

    let thrown: { statusCode?: number; statusMessage?: string; data?: unknown } | undefined
    await loadMapLayerStack(MAP_ID).catch((error) => { thrown = error })
    expect(thrown?.statusCode).toBe(503)
    expect(thrown?.data).toEqual({ code: 'stack-storage-unavailable' })
    const everything = JSON.stringify({ outcome, status: thrown?.statusMessage, data: thrown?.data, lines: logged.mock.calls })
    expect(everything).not.toMatch(/Sup3rSecretPw|10\.9\.8\.7|GM-ONLY|postgres:\/\/|11111111-2222/)
  })

  it('an undefined table is reported as unconfigured and still fails closed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    __setMapLayerStackPoolForTesting(failingPool(Object.assign(new Error('relation "map_stack_layers" does not exist'), { code: '42P01' })))
    const outcome = await getMapLayerStackStore().read(MAP_ID)
    expect(outcome.ok).toBe(false)
    expect(!outcome.ok && outcome.reason).toBe('persistence-unconfigured')
    await expect(loadMapLayerStack(MAP_ID)).rejects.toMatchObject({ statusCode: 503, data: { code: 'stack-storage-unconfigured' } })
  })
})

describe('schema spec', () => {
  it('never targets the pre-existing legacy map_layers collection', () => {
    const names = MAP_LAYER_STACK_COLLECTIONS.map((spec: { collection: string }) => spec.collection)
    expect(names).toEqual(['map_layer_stacks', 'map_stack_layers'])
    expect(names).not.toContain('map_layers')
  })

  it('every NOT NULL column the writer omits has a default, and the INSERT column list matches the spec', async () => {
    const layers = MAP_LAYER_STACK_COLLECTIONS.find((spec: { collection: string }) => spec.collection === 'map_stack_layers')!
    const fields = layers.fields.map((field: { field: string }) => field.field)
    expect(fields).toEqual(['map_id', 'layer_key', 'identity_key', 'name', 'content_type', 'position', 'locked', 'opacity', 'members', 'created_at', 'updated_at'])
    const { readFileSync } = await import('node:fs')
    const source = readFileSync('server/utils/map-layer-stack-atomic.ts', 'utf8')
    const insert = /INSERT INTO map_stack_layers\s*\(([^)]*)\)/.exec(source)!
    const columns = insert[1]!.split(',').map((column) => column.trim())
    // `id` is the primary key (gen_random_uuid()); every other column the spec
    // declares is written, so no required column can be omitted again.
    expect(columns).toEqual(['id', ...fields])
    expect(source).not.toMatch(/\bmap_layers\b(?![-_a-z])/)
  })
})
