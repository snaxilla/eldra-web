// Unit tests for server/utils/homebrew-spell-catalogue.ts -- Character
// Sheet Homebrew Spell Picker. The deployed bug: a custom spell ("Aids 2:
// The Squeakquel") appeared on the World's Spells list but never in the
// Character Sheet's Add Spell dialog, because that dialog's search is
// backed exclusively by getWorldContentCatalogue's Content-Pack-sourced
// `spells` category -- it never reads the legacy `entities` table a
// Homebrew spell lives in. getHomebrewSpellCatalogueEntries/
// getWorldGameplayCatalogueWithHomebrewSpells are the fix. Mirrors
// world-content-catalogue.test.ts's own mocking shape: resolveWorldContent
// is mocked so getWorldContentCatalogue's real mapping logic still runs;
// directusServiceRequest is mocked as the legacy-entities read boundary,
// matching tests/server/utils/homebrew.test.ts's own convention.

import { beforeEach, describe, expect, it, vi } from 'vitest'

const { resolveWorldContentMock, directusServiceRequestMock } = vi.hoisted(() => ({
  resolveWorldContentMock: vi.fn(),
  directusServiceRequestMock: vi.fn()
}))

vi.mock('../../../server/utils/world-content-runtime', async () => {
  const actual = await vi.importActual<typeof import('../../../server/utils/world-content-runtime')>(
    '../../../server/utils/world-content-runtime'
  )
  return {
    ...actual,
    resolveWorldContent: resolveWorldContentMock
  }
})

vi.mock('../../../server/utils/directus', () => ({
  directusServiceRequest: directusServiceRequestMock
}))

import {
  getHomebrewSpellCatalogueEntries,
  getHomebrewSpellCatalogueEntriesUnfiltered,
  getWorldGameplayCatalogueWithHomebrewSpells,
  getWorldGameplayCatalogueWithHomebrewSpellsUnfiltered,
  HOMEBREW_SPELL_PACKAGE_ID
} from '../../../server/utils/homebrew-spell-catalogue'
import type { WorldContentEntry } from '../../../server/utils/world-content-runtime'
import type { Principal, WorldCapability } from '../../../server/utils/authorization'

function principal(accountId: string, worldCaps: Record<string, WorldCapability[]>): Principal {
  return {
    accountId,
    accountLookupKeys: [accountId],
    platformCapabilities: new Set(),
    worldCapabilities: new Map(Object.entries(worldCaps).map(([world, caps]) => [world, new Set(caps)]))
  }
}

function publishedEntry(overrides: Partial<WorldContentEntry> = {}): WorldContentEntry {
  return {
    systemKey: 'dnd5e',
    entityType: 'spell',
    title: 'Aid',
    slug: 'aid-xphb',
    externalId: 'Aid__XPHB',
    provider: '5etools-json',
    sourceBook: 'XPHB',
    sourcePage: '239',
    data: { name: 'Aid', level: 2, school: 'A' },
    packageId: 'eldra.content.srd-5.1',
    packageVersion: '1.0.0',
    ...overrides
  }
}

function resolvedCatalogue(entries: WorldContentEntry[]) {
  const byEntityType: Record<string, WorldContentEntry[]> = {}
  for (const e of entries) {
    byEntityType[e.entityType] = byEntityType[e.entityType] || []
    byEntityType[e.entityType].push(e)
  }
  return { worldId: '5', packs: [], entries, byEntityType }
}

function homebrewRow(overrides: Partial<{
  id: number
  title: string
  slug: string
  world_id: number
  entity_type: string
  system_key: string
  visibility: string | null
  owner_account_id: string | null
}> = {}) {
  return {
    id: 90,
    title: 'Aids 2: The Squeakquel',
    slug: 'aids-2-the-squeakquel',
    world_id: 5,
    entity_type: 'spell',
    system_key: 'dnd5e',
    visibility: null,
    owner_account_id: null,
    ...overrides
  }
}

function mockEntitiesStore(rows: any[]) {
  directusServiceRequestMock.mockImplementation(async (path: string, options: any = {}) => {
    if (path === '/items/entities' && (options.method || 'GET') === 'GET') {
      const and: any[] = options.query?.filter?._and || []
      const worldFilter = and.find((f: any) => f.world_id)
      const typeFilter = and.find((f: any) => f.entity_type)
      const worldId = worldFilter?.world_id?._eq
      const entityType = typeFilter?.entity_type?._eq

      return {
        data: rows.filter((row) =>
          String(row.world_id) === String(worldId) && row.entity_type === entityType
        )
      }
    }

    return { data: [] }
  })
}

beforeEach(() => {
  resolveWorldContentMock.mockReset()
  directusServiceRequestMock.mockReset()
})

// These tests exercise the core bridging mechanism (name/identity/World
// -scoping) independent of visibility filtering, so they deliberately use
// the UNFILTERED variant -- the one genuinely internal caller's own shape
// (character-assembly.ts) -- rather than fabricating an always-permitted
// principal for every assertion that has nothing to do with permissions.
// The REQUIRED-principal, filtering-relevant behavior of
// `getHomebrewSpellCatalogueEntries` itself is covered in its own describe
// block below.
describe('getHomebrewSpellCatalogueEntriesUnfiltered', () => {
  it('finds this World\'s Homebrew spell by its exact authored name, with no "Homebrew:" prefix', async () => {
    mockEntitiesStore([homebrewRow()])

    const entries = await getHomebrewSpellCatalogueEntriesUnfiltered(5)

    expect(entries).toHaveLength(1)
    expect(entries[0].title).toBe('Aids 2: The Squeakquel')
    expect(entries[0].title.startsWith('Homebrew')).toBe(false)
  })

  it('carries explicit source identity (provider/sourceBook) without touching the authored title', async () => {
    mockEntitiesStore([homebrewRow()])

    const [entry] = await getHomebrewSpellCatalogueEntriesUnfiltered(5)

    expect(entry.provider).toBe('eldra-homebrew')
    expect(entry.sourceBook).toBe('Homebrew')
    expect(entry.title).toBe('Aids 2: The Squeakquel')
  })

  it('uses a stable sentinel packageId paired with the entity\'s own slug, never a real published packageId', async () => {
    mockEntitiesStore([homebrewRow()])

    const [entry] = await getHomebrewSpellCatalogueEntriesUnfiltered(5)

    expect(entry.packageId).toBe(HOMEBREW_SPELL_PACKAGE_ID)
    expect(entry.packageId).not.toMatch(/^eldra\.content\./)
    expect(entry.slug).toBe('aids-2-the-squeakquel')
  })

  it('never returns a spell authored in a different World', async () => {
    mockEntitiesStore([homebrewRow({ id: 91, world_id: 7, title: 'Some Other World\'s Spell', slug: 'some-other-worlds-spell' })])

    const entries = await getHomebrewSpellCatalogueEntriesUnfiltered(5)

    expect(entries).toEqual([])
  })

  it('returns an empty list for a World with no Homebrew spells', async () => {
    mockEntitiesStore([])

    expect(await getHomebrewSpellCatalogueEntriesUnfiltered(5)).toEqual([])
  })

  it('is unfiltered by design: a private, unowned Homebrew spell is still included -- the one audited caller (character-assembly.ts) relies on this, never exposed as a list to an HTTP response (see that module\'s own comment)', async () => {
    mockEntitiesStore([homebrewRow({ visibility: 'private', owner_account_id: null })])

    expect(await getHomebrewSpellCatalogueEntriesUnfiltered(5)).toHaveLength(1)
  })
})

describe('getWorldGameplayCatalogueWithHomebrewSpellsUnfiltered', () => {
  it('keeps every published-pack spell exactly as getWorldContentCatalogue produced it', async () => {
    resolveWorldContentMock.mockResolvedValue(resolvedCatalogue([publishedEntry()]))
    mockEntitiesStore([])

    const catalogue = await getWorldGameplayCatalogueWithHomebrewSpellsUnfiltered(5)

    expect(catalogue.spells).toHaveLength(1)
    expect(catalogue.spells[0]).toMatchObject({ packageId: 'eldra.content.srd-5.1', slug: 'aid-xphb', title: 'Aid' })
  })

  it('additively appends this World\'s Homebrew spells alongside published ones, in the same `spells` category', async () => {
    resolveWorldContentMock.mockResolvedValue(resolvedCatalogue([publishedEntry()]))
    mockEntitiesStore([homebrewRow()])

    const catalogue = await getWorldGameplayCatalogueWithHomebrewSpellsUnfiltered(5)

    expect(catalogue.spells).toHaveLength(2)
    const titles = catalogue.spells.map((entry) => entry.title)
    expect(titles).toContain('Aid')
    expect(titles).toContain('Aids 2: The Squeakquel')
  })

  it('leaves every other catalogue category (species/classes/items/etc.) completely untouched', async () => {
    resolveWorldContentMock.mockResolvedValue(resolvedCatalogue([
      publishedEntry(),
      publishedEntry({ entityType: 'item', title: 'Potion of Healing', slug: 'potion-of-healing-phb' })
    ]))
    mockEntitiesStore([homebrewRow()])

    const catalogue = await getWorldGameplayCatalogueWithHomebrewSpellsUnfiltered(5)

    expect(catalogue.items).toHaveLength(1)
    expect(catalogue.items[0].title).toBe('Potion of Healing')
  })

  it('returns exactly getWorldContentCatalogue\'s own result, unchanged, when this World has no Homebrew spells', async () => {
    resolveWorldContentMock.mockResolvedValue(resolvedCatalogue([publishedEntry()]))
    mockEntitiesStore([])

    const catalogue = await getWorldGameplayCatalogueWithHomebrewSpellsUnfiltered(5)

    expect(catalogue.spells).toHaveLength(1)
    expect(catalogue.spells[0].packageId).toBe('eldra.content.srd-5.1')
  })
})

// READ-VISIBILITY POLICY pass, CORRECTED (Round F boundary review).
// `principal` is now a REQUIRED parameter on `getHomebrewSpellCatalogueEntries`
// / `getWorldGameplayCatalogueWithHomebrewSpells` -- an optional one that
// silently defaulted to "unfiltered" was exactly the shape the review
// flagged as a latent bypass. There is no "omitted principal" case left to
// test for these two functions; the Unfiltered variants above are the
// explicit, separately-named escape hatch instead.
describe('getHomebrewSpellCatalogueEntries -- required principal filtering', () => {
  it('a private Homebrew spell owned by someone else is excluded for an ordinary Player', async () => {
    mockEntitiesStore([homebrewRow({ visibility: 'private', owner_account_id: 'acct-someone-else' })])
    const player = principal('acct-1', { '5': ['world.read', 'world.character.edit_own'] })
    expect(await getHomebrewSpellCatalogueEntries(5, player)).toEqual([])
  })

  it('a private, unowned Homebrew spell (GM-only secret) is excluded for a Player, included for Owner/GM', async () => {
    mockEntitiesStore([homebrewRow({ visibility: 'private', owner_account_id: null })])
    const player = principal('acct-1', { '5': ['world.read'] })
    const gm = principal('acct-gm', { '5': ['world.read', 'world.character.edit_any'] })

    expect(await getHomebrewSpellCatalogueEntries(5, player)).toEqual([])
    expect(await getHomebrewSpellCatalogueEntries(5, gm)).toHaveLength(1)
  })

  it('a world-visible (the hardcoded creation default) Homebrew spell is included for any member', async () => {
    mockEntitiesStore([homebrewRow({ visibility: 'world' })])
    const observer = principal('acct-1', { '5': ['world.read'] })
    expect(await getHomebrewSpellCatalogueEntries(5, observer)).toHaveLength(1)
  })

  it('getWorldGameplayCatalogueWithHomebrewSpells passes the principal through to the Homebrew merge only', async () => {
    resolveWorldContentMock.mockResolvedValue(resolvedCatalogue([publishedEntry()]))
    mockEntitiesStore([homebrewRow({ visibility: 'private', owner_account_id: 'acct-someone-else' })])
    const player = principal('acct-1', { '5': ['world.read'] })

    const catalogue = await getWorldGameplayCatalogueWithHomebrewSpells(5, player)

    // The private Homebrew spell is excluded; the published entry (no
    // visibility concept at all) is always kept.
    expect(catalogue.spells).toHaveLength(1)
    expect(catalogue.spells[0].packageId).toBe('eldra.content.srd-5.1')
  })
})
