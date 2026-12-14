// Unit tests for server/utils/world-search.ts -- the World-Wide Search
// orchestrator. Mocks every I/O boundary (directusServiceRequest,
// catalogue-entity-bridge) so these tests exercise the ACTUAL visibility
// filtering, bounded-query, ranking, identity, and failure-isolation
// logic, not a real Directus instance. Principal fixtures mirror
// tests/server/utils/record-visibility.test.ts's own convention.
//
// `directusServiceRequestMock` is a SIMULATOR, not a fixed call sequence:
// world-search.ts issues a VARIABLE number of requests per source (a
// discovery `aggregate`/`groupBy` read plus three per-type title tiers
// for legacy entities; three title tiers for maps/events; one bounded
// read for eras -- see `fetchTieredTitleMatches`/`discoverMatchingEntityTypes`).
// `installFixtures` registers each collection's FULL candidate row set
// once, and `simulateDirectusQuery` evaluates the REAL filter/aggregate/
// sort/limit object world-search.ts sends -- the same `_eq`/`_in`/`_null`/
// `_istarts_with`/`_iends_with`/`_nistarts_with`/`_niends_with`/
// `_icontains`/`_and`/`_or`/`aggregate`/`groupBy` shapes
// `buildReadableVisibilityFilter`/`fetchTieredTitleMatches`/
// `discoverMatchingEntityTypes` actually produce -- against those rows,
// so a test failure here means the REAL query shape is wrong, not that a
// mock's hard-coded sequence drifted from the implementation.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Principal, WorldCapability } from '../../../server/utils/authorization'

const { directusServiceRequestMock } = vi.hoisted(() => ({
  directusServiceRequestMock: vi.fn()
}))

vi.mock('../../../server/utils/directus', () => ({
  directusServiceRequest: directusServiceRequestMock
}))

const { getCatalogueBackedEntityRowsMock, getCatalogueBackedEnemyRowsMock } = vi.hoisted(() => ({
  getCatalogueBackedEntityRowsMock: vi.fn(),
  getCatalogueBackedEnemyRowsMock: vi.fn()
}))

vi.mock('../../../server/utils/catalogue-entity-bridge', () => ({
  getCatalogueBackedEntityRows: getCatalogueBackedEntityRowsMock,
  getCatalogueBackedEnemyRows: getCatalogueBackedEnemyRowsMock
}))

// entities.get.ts is a Nitro route file (uses defineEventHandler et al at
// import time, same reason tests/server/api/worlds/entities.get.test.ts
// shims these globals before importing it) -- world-search.ts imports two
// of its named exports directly (buildCollectionTextFields,
// resolveLegacyOrFluffImageUrl), so this file needs the identical shim.
vi.hoisted(() => Object.assign(globalThis as any, {
  defineEventHandler: (handler: any) => handler,
  getRouterParam: (event: any, name: string) => event?.context?.params?.[name],
  getQuery: () => ({}),
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const { searchWorld } = await import('../../../server/utils/world-search')

const WORLD_ID = '5'
const OWNER_ACCOUNT_ID = 'acct-owner'
const PLAYER_ACCOUNT_ID = 'acct-player'

function principal(accountId: string, worldCaps: Record<string, WorldCapability[]>): Principal {
  return {
    accountId,
    accountLookupKeys: [accountId],
    platformCapabilities: new Set(),
    worldCapabilities: new Map(Object.entries(worldCaps).map(([world, caps]) => [world, new Set(caps)]))
  }
}

const GM_CAPS: WorldCapability[] = ['world.read', 'world.character.edit_any']
const PLAYER_CAPS: WorldCapability[] = ['world.read']

// A small, deliberately narrow Directus-filter evaluator -- same scope
// restriction as record-visibility.test.ts's own `evaluateFilter`:
// understands only the operators this codebase's own filters actually
// use, never a general-purpose Directus filter engine. Multiple operators
// under the SAME field key are ANDed (confirmed against the live
// disposable Directus instance: `{title: {_istarts_with: q, _iends_with: q}}`
// behaves as a true AND of both conditions, not "last key wins"), which
// is exactly the shape `fetchTieredTitleMatches`'s three tiers rely on.
function matchesClause(row: any, field: string, cond: Record<string, any>): boolean {
  const value = row[field]
  return Object.entries(cond).every(([op, opValue]) => {
    switch (op) {
      case '_eq': return value === opValue
      case '_in': return (opValue as any[]).includes(value)
      case '_null': return opValue ? (value === null || value === undefined) : !(value === null || value === undefined)
      case '_empty': {
        const isEmpty = value === null || value === undefined || value === ''
        return opValue ? isEmpty : !isEmpty
      }
      case '_starts_with': return String(value ?? '').startsWith(opValue)
      case '_istarts_with': return String(value ?? '').toLowerCase().startsWith(String(opValue).toLowerCase())
      case '_iends_with': return String(value ?? '').toLowerCase().endsWith(String(opValue).toLowerCase())
      case '_nistarts_with': return !String(value ?? '').toLowerCase().startsWith(String(opValue).toLowerCase())
      case '_niends_with': return !String(value ?? '').toLowerCase().endsWith(String(opValue).toLowerCase())
      case '_icontains': return String(value ?? '').toLowerCase().includes(String(opValue).toLowerCase())
      default: throw new Error(`matchesClause: unsupported operator ${op}`)
    }
  })
}

function matchesFilter(row: any, filter: any): boolean {
  if (!filter) return true
  // `_or`/`_and` are ANDed together with whatever SIBLING keys share the
  // same filter object (e.g. `{ world_id: {...}, _or: [...], entity_type:
  // {...}, title: {...} }`, exactly what `{ ...baseFilter, entity_type:
  // {...}, title: {...} }` produces) -- an early return on `_or`/`_and`
  // alone would silently ignore those siblings, which is wrong for any
  // filter object world-search.ts actually builds.
  return Object.entries(filter).every(([key, value]) => {
    if (key === '_or') return (value as any[]).some((clause) => matchesFilter(row, clause))
    if (key === '_and') return (value as any[]).every((clause) => matchesFilter(row, clause))
    return matchesClause(row, key, value as Record<string, any>)
  })
}

// Simulates both shapes world-search.ts actually sends: a plain row read
// (filter + sort + limit) and the `discoverMatchingEntityTypes`
// aggregate/groupBy read (filter + aggregate.count + groupBy), returning
// `[{ <groupField>: value, count: { id: '<n>' } }, ...]` -- the same
// shape the live disposable Directus instance was confirmed to return for
// `aggregate[count]=id&groupBy[]=entity_type`.
function simulateDirectusQuery(allRows: any[], query: any): any[] {
  const filter = query?.filter || {}
  const matched = allRows.filter((row) => matchesFilter(row, filter))

  if (query?.aggregate && Array.isArray(query?.groupBy)) {
    const groupField = query.groupBy[0]
    const counts = new Map<string, number>()
    for (const row of matched) {
      const key = String(row[groupField])
      counts.set(key, (counts.get(key) || 0) + 1)
    }
    return Array.from(counts.entries()).map(([value, count]) => ({ [groupField]: value, count: { id: String(count) } }))
  }

  const limit = query?.limit
  const sortField = typeof query?.sort === 'string'
    ? query.sort
    : (Object.prototype.hasOwnProperty.call(matched[0] || {}, 'name') && !Object.prototype.hasOwnProperty.call(matched[0] || {}, 'title') ? 'name' : 'title')
  matched.sort((a, b) => String(a[sortField] ?? '').localeCompare(String(b[sortField] ?? '')))
  return typeof limit === 'number' && limit >= 0 ? matched.slice(0, limit) : matched
}

function installFixtures(fixtures: { entities?: any[]; maps?: any[]; eras?: any[]; events?: any[]; block_instances?: any[] }) {
  directusServiceRequestMock.mockImplementation(async (path: string, config: any) => {
    const collection = path.replace('/items/', '')
    const rows = (fixtures as Record<string, any[]>)[collection] || []
    return { data: simulateDirectusQuery(rows, config?.query) }
  })
}

beforeEach(() => {
  directusServiceRequestMock.mockReset()
  getCatalogueBackedEntityRowsMock.mockReset().mockResolvedValue([])
  getCatalogueBackedEnemyRowsMock.mockReset().mockResolvedValue([])
  installFixtures({})
})

function legacyRow(overrides: Partial<Record<string, any>>) {
  return {
    id: '1', title: 'Untitled', slug: 'untitled', world_id: WORLD_ID,
    entity_type: 'location', summary: '', visibility: 'world', owner_account_id: null, image: null,
    ...overrides
  }
}

describe('searchWorld -- visibility filtering (DB-level filter + mayReadRecord re-check)', () => {
  it('a Player never sees a private, unowned legacy entity a GM/Owner can see', async () => {
    const privateLocation = legacyRow({ id: '1', title: 'Secret Fireball Vault', visibility: 'private', owner_account_id: null })

    installFixtures({ entities: [privateLocation] })
    const player = principal(PLAYER_ACCOUNT_ID, { [WORLD_ID]: PLAYER_CAPS })
    const playerResult = await searchWorld(WORLD_ID, player, 'fireball')
    expect(playerResult.results).toHaveLength(0)

    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const gmResult = await searchWorld(WORLD_ID, gm, 'fireball')
    expect(gmResult.results).toHaveLength(1)
    expect(gmResult.results[0].title).toBe('Secret Fireball Vault')
  })

  it('a Player sees their OWN private character but not another player\'s', async () => {
    const ownCharacter = legacyRow({ id: '2', title: 'Fireheart', entity_type: 'character', visibility: 'private', owner_account_id: PLAYER_ACCOUNT_ID })
    const otherCharacter = legacyRow({ id: '3', title: 'Firebrand', entity_type: 'character', visibility: 'private', owner_account_id: 'acct-someone-else' })

    installFixtures({ entities: [ownCharacter, otherCharacter] })
    const player = principal(PLAYER_ACCOUNT_ID, { [WORLD_ID]: PLAYER_CAPS })
    const result = await searchWorld(WORLD_ID, player, 'fire')

    expect(result.results.map((r) => r.title)).toEqual(['Fireheart'])
  })

  it('an Observer (world.read only) sees world-visibility content, matching mayReadRecord\'s own rule', async () => {
    const worldVisibleItem = legacyRow({ id: '4', title: 'Flametongue Sword', entity_type: 'item', visibility: 'world' })

    installFixtures({ entities: [worldVisibleItem] })
    const observer = principal('acct-observer', { [WORLD_ID]: ['world.read'] })
    const result = await searchWorld(WORLD_ID, observer, 'flame')

    expect(result.results).toHaveLength(1)
  })

  it('legacy-empty (null) and legacy-empty ("") visibility are both treated as world-readable, matching mayReadRecord', async () => {
    const nullVisibility = legacyRow({ id: '5', title: 'Nullborn Relic', visibility: null })
    const emptyVisibility = legacyRow({ id: '6', title: 'Nullborn Charm', visibility: '' })

    // GM-only articles by default pass: this row's entity type (the
    // default, 'location') is world-article-eligible, so a Player also
    // needs an explicit 'world' reveal on top of mayReadRecord's own
    // visibility policy -- this test is about THAT policy, not the new
    // gate, so both rows are given one.
    installFixtures({
      entities: [nullVisibility, emptyVisibility],
      block_instances: [
        { entity_id: '5', block_key: 'article_override', data: { audience: { mode: 'world' } } },
        { entity_id: '6', block_key: 'article_override', data: { audience: { mode: 'world' } } }
      ]
    })
    const player = principal(PLAYER_ACCOUNT_ID, { [WORLD_ID]: PLAYER_CAPS })
    const result = await searchWorld(WORLD_ID, player, 'nullborn')

    expect(result.results.map((r) => r.title).sort()).toEqual(['Nullborn Charm', 'Nullborn Relic'])
  })

  it('an unrecognized visibility value fails closed for an ordinary reader but not for GM/Owner', async () => {
    const bogus = legacyRow({ id: '7', title: 'Mystery Box', visibility: 'bogus-value' })

    installFixtures({ entities: [bogus] })
    const player = principal(PLAYER_ACCOUNT_ID, { [WORLD_ID]: PLAYER_CAPS })
    const playerResult = await searchWorld(WORLD_ID, player, 'mystery')
    expect(playerResult.results).toHaveLength(0)

    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const gmResult = await searchWorld(WORLD_ID, gm, 'mystery')
    expect(gmResult.results).toHaveLength(1)
  })

  it('a private era hides its OWN events even when the event itself carries no restrictive visibility', async () => {
    const privateEra = { id: 'era-1', name: 'The Hidden Age', slug: `w${WORLD_ID}-hidden`, visibility: 'private' }
    const readableEvent = { id: 'event-1', title: 'Fire Falls', era: 'era-1', summary: '', visibility: 'world' }

    installFixtures({ eras: [privateEra], events: [readableEvent] })
    const player = principal(PLAYER_ACCOUNT_ID, { [WORLD_ID]: PLAYER_CAPS })
    const result = await searchWorld(WORLD_ID, player, 'fire')

    // The era itself is excluded (private, Player, no owner branch) at
    // the DB-filter level already, so its id never enters the readable
    // -era-id set the Events query is scoped by.
    expect(result.results).toHaveLength(0)
  })
})

describe('searchWorld -- catalogue identity (collision case)', () => {
  it('a Spell and an Item sharing one slug within the SAME package resolve to two DISTINCT refs, never collapsed', async () => {
    const sharedSlug = 'light'
    getCatalogueBackedEntityRowsMock.mockResolvedValue([
      {
        id: 'catalogue:phb:light', title: 'Light', slug: sharedSlug, world_id: WORLD_ID, system_key: 'dnd5e',
        entity_type: 'spell', status: 'published', visibility: 'world', summary: '', image: null,
        packageId: 'phb', customized: false, blocks: []
      },
      {
        id: 'catalogue:phb:light', title: 'Light', slug: sharedSlug, world_id: WORLD_ID, system_key: 'dnd5e',
        entity_type: 'item', status: 'published', visibility: 'world', summary: '', image: null,
        packageId: 'phb', customized: false, blocks: []
      }
    ])

    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const result = await searchWorld(WORLD_ID, gm, 'light')

    expect(result.results).toHaveLength(2)
    const refs = result.results.map((r) => r.ref)
    expect(refs).toEqual(
      expect.arrayContaining([
        { kind: 'catalogue', packageId: 'phb', entityType: 'spell', slug: 'light' },
        { kind: 'catalogue', packageId: 'phb', entityType: 'item', slug: 'light' }
      ])
    )
    // Never collapsed to one result despite identical packageId+slug.
    expect(new Set(refs.map((r: any) => JSON.stringify(r))).size).toBe(2)
  })
})

describe('searchWorld -- failure isolation', () => {
  it('one source throwing does not empty the others, and is reported in partialFailures', async () => {
    const fireIsle = { id: 'map-1', title: 'Fire Isle', slug: 'fire-isle', world: WORLD_ID, image_file: null }
    installFixtures({ maps: [fireIsle] })

    directusServiceRequestMock.mockImplementation(async (path: string, config: any) => {
      if (path === '/items/entities') throw new Error('entities source down')
      const collection = path.replace('/items/', '')
      const rows = collection === 'maps' ? [fireIsle] : []
      return { data: simulateDirectusQuery(rows, config?.query) }
    })

    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const result = await searchWorld(WORLD_ID, gm, 'fire')

    expect(result.results.map((r) => r.title)).toEqual(['Fire Isle'])
    expect(result.partialFailures).toContain('entity')
    // The entities source's own failure must not ALSO be reported for an
    // unrelated type it never touches.
    expect(result.partialFailures).not.toContain('map')
  })

  it('a catalogue-entity failure is reported for every type that one resolution covers, not just one', async () => {
    getCatalogueBackedEntityRowsMock.mockRejectedValue(new Error('pack load failure'))

    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const result = await searchWorld(WORLD_ID, gm, 'fire')

    for (const type of ['species', 'class', 'item', 'spell', 'feat']) {
      expect(result.partialFailures).toContain(type)
    }
  })

  it('partial source failures are reported, not presented as a misleading successful empty result', async () => {
    directusServiceRequestMock.mockRejectedValue(new Error('every Directus source down'))

    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const result = await searchWorld(WORLD_ID, gm, 'anything')

    // Every source failed -- the correct, honest response is zero results
    // PLUS a populated partialFailures list (a visible "search degraded"
    // signal), never zero results with an empty partialFailures (which a
    // caller could only read as "there is genuinely nothing").
    expect(result.results).toEqual([])
    expect(result.partialFailures.length).toBeGreaterThan(0)
    expect(result.partialFailures).toEqual(expect.arrayContaining(['entity', 'map', 'timeline']))
  })
})

describe('searchWorld -- bounded, ranked results', () => {
  it('ranks an exact title match above a contains match across different sources', async () => {
    const containsMatch = legacyRow({ id: '1', title: 'Greater Fire Elemental', entity_type: 'enemy' })
    const exactMap = { id: 'map-1', title: 'Fire', slug: 'fire', world: WORLD_ID, image_file: null }

    installFixtures({ entities: [containsMatch], maps: [exactMap] })
    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const result = await searchWorld(WORLD_ID, gm, 'fire')

    expect(result.results[0].title).toBe('Fire')
    expect(result.results.map((r) => r.title)).toContain('Greater Fire Elemental')
  })

  // Regression (original bug): `searchLegacyEntities` (and, identically,
  // maps/events) applied `limit: 100` BEFORE mayReadRecord filtering and
  // BEFORE ranking, with `sort: 'title'` (alphabetical, not
  // accessibility- or relevance-ordered). A World with >100 entities
  // matching a common substring, most private to OTHER accounts, could
  // silently drop an accessible -- even exact-name -- match that simply
  // sorted alphabetically after the 100th inaccessible row.
  //
  // Fixed properly (not by removing bounding): the visibility predicate
  // is applied AT THE DATABASE LEVEL (`buildReadableVisibilityFilter`),
  // before any tiered query's own small row cap -- so the cap only ever
  // consumes rows this principal could read in the first place.
  it('an accessible exact-name match is never crowded out by >100 inaccessible, alphabetically-earlier rows', async () => {
    const inaccessibleRows = Array.from({ length: 150 }, (_, index) => legacyRow({
      id: `private-${index}`,
      // Alphabetically BEFORE "Zyn" (the accessible exact match below).
      title: `Aardvark Den Zyn ${String(index).padStart(3, '0')}`,
      visibility: 'private',
      owner_account_id: 'acct-someone-else'
    }))

    const exactMatch = legacyRow({ id: 'the-real-one', title: 'Zyn', visibility: 'world' })

    // GM-only articles by default pass: `exactMatch`'s entity type (the
    // default, 'location') needs an explicit 'world' reveal to be
    // readable at all now -- this test is about the row-cap/ranking
    // regression, not the new gate.
    installFixtures({
      entities: [...inaccessibleRows, exactMatch],
      block_instances: [{ entity_id: 'the-real-one', block_key: 'article_override', data: { audience: { mode: 'world' } } }]
    })
    const player = principal(PLAYER_ACCOUNT_ID, { [WORLD_ID]: PLAYER_CAPS })
    const result = await searchWorld(WORLD_ID, player, 'zyn')

    expect(result.results.map((r) => r.title)).toEqual(['Zyn'])
  })

  // Regression (second adversarial shape the same review named
  // explicitly): more ACCESSIBLE rows matching a tier than that tier's
  // own query cap (TIER_CAP) -- confirms the true top-K (by title, the
  // tier's own tie-break) still comes through, and confirms it is NOT
  // simply because the final per-type cap (5) happens to be smaller than
  // the number of accessible matches -- the per-type cap must pick the
  // correct top 5, not an arbitrary 5.
  it('the correct top results are returned when there are more ACCESSIBLE contains-matches than the per-type cap', async () => {
    // 12 accessible, same-tier (contains, not prefix) matches -- titles
    // chosen so alphabetical order is Charlie01..Charlie11 (ascending);
    // the final per-type cap (5) must keep exactly the alphabetically
    // -first 5 of this accessible set, not an arbitrary subset.
    const rows = Array.from({ length: 12 }, (_, index) => legacyRow({
      id: `item-${index}`,
      title: `Charlie${String(index).padStart(2, '0')} Fire Opal`,
      entity_type: 'item',
      visibility: 'world'
    }))

    installFixtures({ entities: rows })
    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const result = await searchWorld(WORLD_ID, gm, 'fire opal')

    expect(result.results).toHaveLength(5)
    expect(result.results.map((r) => r.title)).toEqual([
      'Charlie00 Fire Opal',
      'Charlie01 Fire Opal',
      'Charlie02 Fire Opal',
      'Charlie03 Fire Opal',
      'Charlie04 Fire Opal'
    ])
  })

  it('issues the legacy-entities Directus query bounded (never limit: -1) -- one discovery query plus exactly three tiered queries per discovered type', async () => {
    const match = legacyRow({ id: 'x1', title: 'Zyn', entity_type: 'item', visibility: 'world' })
    installFixtures({ entities: [match] })
    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    await searchWorld(WORLD_ID, gm, 'zyn')

    const entityCalls = directusServiceRequestMock.mock.calls.filter(([path]: [string]) => path === '/items/entities')
    // 1 discovery (aggregate/groupBy) + 3 tiered queries for the one
    // discovered type ('item') -- never an unbounded single read, and
    // never one query per matching ROW.
    expect(entityCalls.length).toBe(4)

    const discoveryCall = entityCalls.find(([, config]: [string, any]) => config.query.aggregate)
    expect(discoveryCall).toBeTruthy()
    // Bounded by the finite, DISCOVERED type vocabulary (one row per
    // distinct entity_type), not by a row limit -- there is no `limit`
    // on this query at all because `groupBy` already bounds its own
    // response size to "how many distinct types matched," never to data
    // volume.
    expect(discoveryCall![1].query.limit).toBeUndefined()

    const tierCalls = entityCalls.filter(([, config]: [string, any]) => !config.query.aggregate)
    expect(tierCalls.length).toBe(3)
    for (const [, config] of tierCalls) {
      expect(typeof config.query.limit).toBe('number')
      expect(config.query.limit).toBeGreaterThan(0)
      // Every tier query is additionally scoped to the ONE discovered
      // type -- never a bare, cross-type collection read.
      expect(config.query.filter.entity_type).toEqual({ _eq: 'item' })
    }
  })

  it('a non-GM/Owner principal\'s legacy-entities query carries the DB-level visibility filter; a GM/Owner\'s does not', async () => {
    const player = principal(PLAYER_ACCOUNT_ID, { [WORLD_ID]: PLAYER_CAPS })
    await searchWorld(WORLD_ID, player, 'zyn')
    const playerCall = directusServiceRequestMock.mock.calls.find(([path]: [string]) => path === '/items/entities')
    expect(JSON.stringify(playerCall![1].query.filter)).toContain('_or')

    directusServiceRequestMock.mockClear()
    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    await searchWorld(WORLD_ID, gm, 'zyn')
    const gmCall = directusServiceRequestMock.mock.calls.find(([path]: [string]) => path === '/items/entities')
    expect(JSON.stringify(gmCall![1].query.filter)).not.toContain('_or')
  })

  it('issues a bounded, finite number of Directus requests per search regardless of matches (bounded request COUNT)', async () => {
    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    await searchWorld(WORLD_ID, gm, 'zyn')

    const callsByCollection = new Map<string, number>()
    for (const [path] of directusServiceRequestMock.mock.calls) {
      callsByCollection.set(path, (callsByCollection.get(path) || 0) + 1)
    }

    // entities: 1 (discovery only -- no fixture rows match 'zyn' at all,
    // so zero types are discovered and zero tier queries fan out); maps:
    // 3 (always run -- a single output type, no discovery gate); eras: 1
    // (bounded truncation-probe read, see the era-truncation describe
    // block below); events: 0, since no era exists to scope them by in
    // this test. Total Directus requests for this search: 5.
    expect(callsByCollection.get('/items/entities')).toBe(1)
    expect(callsByCollection.get('/items/maps')).toBe(3)
    expect(callsByCollection.get('/items/eras')).toBe(1)
    expect(callsByCollection.has('/items/events')).toBe(false)
    expect(directusServiceRequestMock).toHaveBeenCalledTimes(5)
  })

  it('catalogue resolution happens exactly twice per search request (once for the five shared types, once for enemies), never once per type', async () => {
    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    await searchWorld(WORLD_ID, gm, 'zyn')

    expect(getCatalogueBackedEntityRowsMock).toHaveBeenCalledTimes(1)
    expect(getCatalogueBackedEntityRowsMock).toHaveBeenCalledWith(WORLD_ID, ['species', 'class', 'item', 'spell', 'feat'])
    expect(getCatalogueBackedEnemyRowsMock).toHaveBeenCalledTimes(1)
  })
})

// "FINAL CORRECTNESS CHECK" adversarial tests (item 1): the prior
// two-tier (prefix/contains), post-fetch-id-Set-dedup design did not
// itself guarantee exact-first ranking or a correct 5-per-type result
// when multiple types/rows shared one candidate cap. These three tests
// reproduce the adversarial shapes named explicitly by that review.
describe('searchWorld -- adversarial ranking/cap correctness (final correctness pass)', () => {
  // "An exact match sorts behind more than 10 prefix matches [of the
  // same type]." The fix is a DEDICATED exact-tier query
  // (`_istarts_with q AND _iends_with q`), issued and capped completely
  // independently of the prefix tier -- so the exact match's own slot
  // can never be consumed by however many genuine (longer, non-exact)
  // prefix matches of the SAME type exist. This test proves the
  // mechanism, not just a convenient sort order: 11 genuine prefix
  // matches (more than the old TIER_QUERY_CAP of 10) of the SAME type as
  // the exact match.
  it('an exact match is never excluded by more than 10 prefix matches of the SAME type -- separate, independently-capped tier queries', async () => {
    const prefixMatches = Array.from({ length: 11 }, (_, index) => legacyRow({
      id: `prefix-${index}`,
      title: `Zyn Blade ${String(index).padStart(2, '0')}`,
      entity_type: 'item',
      visibility: 'world'
    }))
    const exactMatch = legacyRow({ id: 'exact-1', title: 'Zyn', entity_type: 'item', visibility: 'world' })

    installFixtures({ entities: [...prefixMatches, exactMatch] })
    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const result = await searchWorld(WORLD_ID, gm, 'zyn')

    // Exact match ranks first; the per-type cap (5) is filled out by the
    // exact match plus the top-4-by-title prefix matches.
    expect(result.results).toHaveLength(5)
    expect(result.results[0].title).toBe('Zyn')

    // Mechanism proof: the exact tier's OWN query (identifiable by its
    // `_iends_with` clause) is a request entirely separate from the
    // prefix tier's, scoped to the SAME discovered type, so its result
    // is structurally independent of how many prefix-only rows exist.
    const entityTierCalls = directusServiceRequestMock.mock.calls.filter(
      ([path, config]: [string, any]) => path === '/items/entities' && !config.query.aggregate
    )
    const exactTierCall = entityTierCalls.find(([, config]: [string, any]) => '_iends_with' in (config.query.filter.title || {}) && !('_nistarts_with' in (config.query.filter.title || {})) && !('_niends_with' in (config.query.filter.title || {})))
    expect(exactTierCall).toBeTruthy()
  })

  // "More than 10 matches of one entity type precede an exact match of
  // another [in a shared, non-type-scoped cap]." Reproduced with a
  // genuinely adversarial DB tie-break: 15 rows of entity_type 'enemy'
  // and 1 row of entity_type 'item', ALL sharing the IDENTICAL title
  // "Zyn" (a true exact match for every one of them) -- under the PRIOR
  // design (one shared, non-type-scoped prefix-tier query, cap 10,
  // sorted by title with ties broken by incidental row order), the single
  // 'item' row placed after all 15 'enemy' rows would have been past the
  // cap and excluded entirely, even though it is an equally-valid exact
  // match of a DIFFERENT type with its own 5-slot budget. Per-type
  // query scoping (each discovered type gets its own exact-tier query)
  // fixes this: type 'item' is never competing with type 'enemy' for any
  // shared cap at all.
  it('more than 10 same-titled matches of one entity type never crowd out an exact match of a DIFFERENT entity type', async () => {
    const enemyDuplicates = Array.from({ length: 15 }, (_, index) => legacyRow({
      id: `enemy-dup-${index}`,
      title: 'Zyn',
      entity_type: 'enemy',
      visibility: 'world'
    }))
    const itemExactMatch = legacyRow({ id: 'item-exact', title: 'Zyn', entity_type: 'item', visibility: 'world' })

    // Fixture array order simulates the worst-case DB tie-break order --
    // the type-B row placed LAST, after all 15 type-A duplicates.
    installFixtures({ entities: [...enemyDuplicates, itemExactMatch] })
    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const result = await searchWorld(WORLD_ID, gm, 'zyn')

    const itemResults = result.results.filter((r) => r.type === 'item')
    const enemyResults = result.results.filter((r) => r.type === 'enemy')
    expect(itemResults).toHaveLength(1)
    expect(itemResults[0].title).toBe('Zyn')
    // Type 'enemy' still gets its own, independent 5-slot share -- its
    // 15 duplicates do not get zeroed out by the type-B fix either.
    expect(enemyResults).toHaveLength(5)
  })

  // "Catalogue/legacy duplicates consume candidate slots." A SMALL
  // number of exact-duplicate-titled rows (fewer than the final per-type
  // cap) must not consume so much of a SHARED tier's candidate window
  // that genuine, non-duplicate prefix matches of the SAME type are
  // excluded from the final top-5 they should legitimately be part of.
  // The fix (filter-level tier exclusivity: the prefix tier's own filter
  // structurally EXCLUDES exact matches via `_niends_with`, rather than a
  // post-fetch id-Set dedup) means an unbounded number of exact
  // duplicates can never consume even one slot of the prefix tier's own
  // query.
  it('a handful of exact-duplicate-titled rows does not consume the prefix tier\'s own candidate budget', async () => {
    // 3 exact duplicates (fewer than the 5-per-type cap, so there is
    // legitimately room left for prefix matches too) plus 4 genuine
    // (longer, non-exact) prefix matches of the SAME type.
    const exactDuplicates = Array.from({ length: 3 }, (_, index) => legacyRow({
      id: `dup-${index}`,
      title: 'Zyn',
      entity_type: 'item',
      visibility: 'world'
    }))
    const prefixMatches = Array.from({ length: 4 }, (_, index) => legacyRow({
      id: `prefix-${index}`,
      title: `Zyn Ember ${String(index).padStart(2, '0')}`,
      entity_type: 'item',
      visibility: 'world'
    }))

    installFixtures({ entities: [...exactDuplicates, ...prefixMatches] })
    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const result = await searchWorld(WORLD_ID, gm, 'zyn')

    // Final cap is 5 per type: 3 exact duplicates (rank 0) + the top 2
    // (by title) of the 4 genuine prefix matches (rank 1) -- never "3
    // duplicates and nothing else" (the bug this test guards against).
    expect(result.results).toHaveLength(5)
    expect(result.results.filter((r) => r.title === 'Zyn')).toHaveLength(3)
    expect(result.results.some((r) => r.title.startsWith('Zyn Ember'))).toBe(true)
  })
})

// Word-order-independent matching pass: "Healing Potion" must find
// "Potion of Healing" through the REAL DB-level 4th tier
// (fetchTieredTitleMatches's allTokensExcludingPhraseTitleFilter) and the
// REAL discoverMatchingEntityTypes OR-of-(phrase, all-tokens) clause --
// these tests exercise both through the simulator, not matchRank alone
// (already covered directly in tests/lib/eldra/world-search.test.ts).
describe('searchWorld -- word-order-independent matching (4th tier)', () => {
  it('finds a legacy entity whose title has the query words in a different order', async () => {
    const potion = legacyRow({ id: 'potion-1', title: 'Potion of Healing', entity_type: 'item', visibility: 'world' })
    installFixtures({ entities: [potion] })

    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const result = await searchWorld(WORLD_ID, gm, 'healing potion')

    expect(result.results.map((r) => r.title)).toEqual(['Potion of Healing'])
  })

  it('finds the same result with the query words in the opposite order too', async () => {
    const potion = legacyRow({ id: 'potion-1', title: 'Potion of Healing', entity_type: 'item', visibility: 'world' })
    installFixtures({ entities: [potion] })

    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const result = await searchWorld(WORLD_ID, gm, 'potion healing')

    expect(result.results.map((r) => r.title)).toEqual(['Potion of Healing'])
  })

  it('is case-insensitive and tolerates repeated whitespace/words in the query', async () => {
    const potion = legacyRow({ id: 'potion-1', title: 'Potion of Healing', entity_type: 'item', visibility: 'world' })
    installFixtures({ entities: [potion] })

    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const result = await searchWorld(WORLD_ID, gm, '  HEALING   healing   PoTiOn  ')

    expect(result.results.map((r) => r.title)).toEqual(['Potion of Healing'])
  })

  it('still requires every token -- a title missing one query word is not returned', async () => {
    const sword = legacyRow({ id: 'sword-1', title: 'Longsword', entity_type: 'item', visibility: 'world' })
    installFixtures({ entities: [sword] })

    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const result = await searchWorld(WORLD_ID, gm, 'healing sword')

    expect(result.results).toEqual([])
  })

  it('still respects DB-level visibility filtering for a word-order match', async () => {
    const privatePotion = legacyRow({ id: 'potion-1', title: 'Potion of Healing', entity_type: 'item', visibility: 'private', owner_account_id: null })
    installFixtures({ entities: [privatePotion] })

    const player = principal(PLAYER_ACCOUNT_ID, { [WORLD_ID]: PLAYER_CAPS })
    const playerResult = await searchWorld(WORLD_ID, player, 'healing potion')
    expect(playerResult.results).toEqual([])

    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const gmResult = await searchWorld(WORLD_ID, gm, 'healing potion')
    expect(gmResult.results.map((r) => r.title)).toEqual(['Potion of Healing'])
  })

  it('ranks an existing exact/prefix/contains phrase match ahead of a word-order-only match of the same type', async () => {
    const phraseMatch = legacyRow({ id: 'item-1', title: 'Healing Potion', entity_type: 'item', visibility: 'world' })
    const tokenOnlyMatch = legacyRow({ id: 'item-2', title: 'Potion of Healing', entity_type: 'item', visibility: 'world' })
    installFixtures({ entities: [phraseMatch, tokenOnlyMatch] })

    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const result = await searchWorld(WORLD_ID, gm, 'healing potion')

    expect(result.results.map((r) => r.title)).toEqual(['Healing Potion', 'Potion of Healing'])
  })

  it('issues exactly 4 tiered queries per discovered type for a multi-token query (never for a single-token one)', async () => {
    const potion = legacyRow({ id: 'potion-1', title: 'Potion of Healing', entity_type: 'item', visibility: 'world' })
    installFixtures({ entities: [potion] })
    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })

    await searchWorld(WORLD_ID, gm, 'healing potion')
    let entityCalls = directusServiceRequestMock.mock.calls.filter(([path]: [string]) => path === '/items/entities')
    let tierCalls = entityCalls.filter(([, config]: [string, any]) => !config.query.aggregate)
    expect(tierCalls.length).toBe(4)

    directusServiceRequestMock.mockClear()
    await searchWorld(WORLD_ID, gm, 'healing')
    entityCalls = directusServiceRequestMock.mock.calls.filter(([path]: [string]) => path === '/items/entities')
    tierCalls = entityCalls.filter(([, config]: [string, any]) => !config.query.aggregate)
    expect(tierCalls.length).toBe(3)
  })

  it('applies the same word-order semantics to catalogue-backed content (in-memory matchRank, no DB query change)', async () => {
    getCatalogueBackedEntityRowsMock.mockResolvedValue([
      {
        id: 'catalogue:phb:potion-of-healing', title: 'Potion of Healing', slug: 'potion-of-healing',
        world_id: WORLD_ID, system_key: 'dnd5e', entity_type: 'item', status: 'published',
        visibility: 'world', summary: '', image: null, packageId: 'phb', customized: false, blocks: []
      }
    ])

    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const result = await searchWorld(WORLD_ID, gm, 'healing potion')

    expect(result.results.map((r) => r.title)).toEqual(['Potion of Healing'])
  })

  // No Directus operator can express "does not case-insensitively contain
  // the phrase" (see allTokensTitleFilter's own header) -- the word-order
  // tier's own exclusion of phrase matches happens in application code
  // against a generously-capped (TOKEN_TIER_FETCH_CAP) raw fetch instead
  // of a DB-level filter clause. With MORE phrase-matching rows than
  // TIER_CAP (so the phrase tiers themselves are truncated, and an
  // id-based exclusion set built only from THEIR truncated output would
  // miss some), every result returned must still be a DISTINCT row --
  // the text-based exclusion must catch every real phrase match in the
  // fetched batch, not just the ones tiers 1-3 happened to return,
  // or the SAME row could surface twice (once per tier).
  it('never returns the same row twice even with more phrase-matching rows than the per-tier cap', async () => {
    const phraseMatches = Array.from({ length: 8 }, (_, index) => legacyRow({
      id: `phrase-${index}`,
      title: `Ancient Healing Potion Mk${String(index).padStart(2, '0')}`,
      entity_type: 'item',
      visibility: 'world'
    }))

    installFixtures({ entities: phraseMatches })
    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const result = await searchWorld(WORLD_ID, gm, 'healing potion')

    const ids = result.results.map((r) => r.ref)
    expect(new Set(ids.map((ref) => JSON.stringify(ref))).size).toBe(ids.length)
  })

  // The 4th tier's DB query now carries a PARTIAL exclusion filter
  // (`title: { _nistarts_with: q, _niends_with: q }`) alongside the
  // token-AND clauses -- a true complement confirmed against the live
  // disposable Directus instance, same as tiers 1-3's own mutual
  // exclusions. This is a real reduction in false-positive row volume
  // (every exact/prefix/suffix phrase match is excluded before the row is
  // even fetched, not merely after), even though it cannot exclude a
  // MIDDLE occurrence of the phrase (see the starvation test below).
  it('excludes a prefix-phrase and a suffix-phrase match from the 4th-tier DB fetch itself, not only afterward', async () => {
    const prefixPhrase = legacyRow({ id: 'item-prefix', title: 'Healing Potion Deluxe', entity_type: 'item', visibility: 'world' })
    const suffixPhrase = legacyRow({ id: 'item-suffix', title: 'Deluxe Healing Potion', entity_type: 'item', visibility: 'world' })
    const wordOrderOnly = legacyRow({ id: 'item-order', title: 'Potion of Healing', entity_type: 'item', visibility: 'world' })
    installFixtures({ entities: [prefixPhrase, suffixPhrase, wordOrderOnly] })

    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const result = await searchWorld(WORLD_ID, gm, 'healing potion')

    // All three are returned (ranked: the two phrase matches first, the
    // word-order-only match last) -- the prefix/suffix rows reach the
    // response via tiers 1-3 (their own dedicated, DB-level-exact tiers),
    // not via the 4th tier at all; this test's point is specifically that
    // the 4th tier's OWN fetch never had to carry them in the first place.
    const entityCalls = directusServiceRequestMock.mock.calls.filter(([path]: [string]) => path === '/items/entities')
    const tokenTierCall = entityCalls.find(([, config]: [string, any]) =>
      !config.query.aggregate && Array.isArray(config.query.filter?._and)
    )
    expect(tokenTierCall![1].query.filter.title).toEqual({ _nistarts_with: 'healing potion', _niends_with: 'healing potion' })

    expect(result.results.map((r) => r.title)).toEqual([
      'Healing Potion Deluxe', 'Deluxe Healing Potion', 'Potion of Healing'
    ])
  })

  // KNOWN, DOCUMENTED RELEASE LIMITATION (reported explicitly per this
  // round's review -- NOT owner-accepted, NOT claimed as fixed): the 4th
  // tier's DB-level filter cannot exclude a MIDDLE occurrence of the
  // phrase (no case-insensitive "not contains" operator exists in this
  // Directus version -- see `tokenTierExclusionFilter`'s header in
  // world-search.ts). If more than TOKEN_TIER_FETCH_CAP (TIER_CAP * 20 =
  // 100) same-type rows all contain the phrase in the middle of their
  // title, AND all of them sort (by title, ascending) before the one
  // genuine word-order-only match, the bounded fetch is entirely consumed
  // by rows that get excluded afterward, and the genuine match is NEVER
  // FETCHED AT ALL -- not merely de-prioritized, but absent from the
  // response. This is a real, constructed failure of the bounded design,
  // not a hypothetical one; it requires an adversarial volume (101+) of
  // near-duplicate titles sharing the exact phrase in the middle, which is
  // an unlikely real-world authoring pattern. Per the owner review that
  // followed this test's original version: the response is NO LONGER
  // silent about it -- reaching TOKEN_TIER_FETCH_CAP now raises this
  // type through the existing `partialFailures` channel (same mechanism
  // MAX_ERAS_PER_WORLD's own truncation already uses), so the caller
  // always has a visible "this type's results may be incomplete" signal
  // even though the specific missing row cannot be recovered within the
  // bounded design. The cap is NOT increased and unbounded pagination is
  // NOT introduced to chase a complete fix for this case.
  it('DOCUMENTS (does not claim to fix): a flood of more than TOKEN_TIER_FETCH_CAP middle-phrase matches, all sorting ahead of a genuine word-order-only match, starves it out of the response -- but is now visibly flagged as partial', async () => {
    const TOKEN_TIER_FETCH_CAP = 100 // TIER_CAP (5) * 20 -- see world-search.ts
    const floodOfMiddlePhraseMatches = Array.from({ length: TOKEN_TIER_FETCH_CAP + 1 }, (_, index) => legacyRow({
      id: `flood-${index}`,
      // "AAA ..." sorts alphabetically ahead of "Potion of Healing" below;
      // the phrase "Healing Potion" sits in the MIDDLE of the title, so
      // the new _nistarts_with/_niends_with DB filter cannot exclude it.
      title: `AAA Healing Potion Variant ${String(index).padStart(3, '0')}`,
      entity_type: 'item',
      visibility: 'world'
    }))
    const genuineWordOrderMatch = legacyRow({ id: 'potion-1', title: 'Potion of Healing', entity_type: 'item', visibility: 'world' })

    installFixtures({ entities: [...floodOfMiddlePhraseMatches, genuineWordOrderMatch] })
    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const result = await searchWorld(WORLD_ID, gm, 'healing potion')

    // Every "AAA..." flood row is ALSO a genuine tier-3 (contains-excluding-
    // prefix) phrase match -- a middle occurrence of a phrase is still a
    // "contains" match, just not a "starts-with" one -- so up to TIER_CAP
    // of them legitimately surface via that tier's OWN dedicated, capped
    // query. That is correct, intended behavior, unrelated to this test.
    // The actual gap this test documents is narrower and specific: the
    // genuine word-order-ONLY match ("Potion of Healing", which the phrase
    // tiers can never reach at all, since it does not contain "healing
    // potion" as a contiguous substring in either order) is starved out of
    // the 4th tier's own fetch and is therefore absent from the response
    // entirely -- not merely out-ranked.
    expect(result.results.map((r) => r.title)).not.toContain('Potion of Healing')

    // The NEW signal this test now also proves: 'item' (the type whose own
    // word-order tier actually hit the cap) is reported through
    // `partialFailures` -- never exposed as a specific inaccessible-row
    // COUNT, just the type-level "may be incomplete" flag, same shape the
    // era-truncation case already uses.
    expect(result.partialFailures).toContain('item')
  })

  it('does NOT flag a type as partial when its word-order tier has not reached TOKEN_TIER_FETCH_CAP', async () => {
    const potion = legacyRow({ id: 'potion-1', title: 'Potion of Healing', entity_type: 'item', visibility: 'world' })
    installFixtures({ entities: [potion] })

    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const result = await searchWorld(WORLD_ID, gm, 'healing potion')

    expect(result.partialFailures).not.toContain('item')
  })
})

// Item 2 of the "FINAL CORRECTNESS CHECK" pass: a 500-era cap must not
// silently exclude matching timelines (or the events under the eras it
// drops) -- it must visibly mark the result incomplete through the
// EXISTING `partialFailures` channel instead.
describe('searchWorld -- era truncation is detected and reported, never silently dropped', () => {
  it('a World with more readable eras than MAX_ERAS_PER_WORLD reports timeline/timeline_event as partial, rather than silently omitting the overflow', async () => {
    // 501 readable eras -- one more than the documented MAX_ERAS_PER_WORLD
    // (500) bound -- none matching the query by name, so this test
    // isolates the TRUNCATION SIGNAL itself from ranking/matching.
    const eras = Array.from({ length: 501 }, (_, index) => ({
      id: `era-${index}`,
      name: `Age ${index}`,
      slug: `w${WORLD_ID}-age-${index}`,
      visibility: 'world'
    }))

    installFixtures({ eras })
    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const result = await searchWorld(WORLD_ID, gm, 'nonmatching-query-xyz')

    expect(result.partialFailures).toContain('timeline')
    expect(result.partialFailures).toContain('timeline_event')

    const erasCall = directusServiceRequestMock.mock.calls.find(([path]: [string]) => path === '/items/eras')
    // Probes exactly one row past the documented cap to DETECT
    // truncation -- bounded (never -1), but large enough to tell "exactly
    // at the cap" apart from "one over."
    expect(erasCall![1].query.limit).toBe(501)
  })

  it('a World at or under MAX_ERAS_PER_WORLD reports no truncation', async () => {
    const eras = Array.from({ length: 10 }, (_, index) => ({
      id: `era-${index}`,
      name: `Age ${index}`,
      slug: `w${WORLD_ID}-age-${index}`,
      visibility: 'world'
    }))

    installFixtures({ eras })
    const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
    const result = await searchWorld(WORLD_ID, gm, 'age')

    expect(result.partialFailures).not.toContain('timeline')
    expect(result.partialFailures).not.toContain('timeline_event')
    // All 10 eras genuinely match "age" by name -- capped to the final
    // per-type cap (5), same as any other source.
    expect(result.results.filter((r) => r.type === 'timeline')).toHaveLength(5)
  })
})
