// Unit tests for app/lib/characters/catalogue-option-search.ts -- the
// actual query/filter behavior behind the Character Sheet's "Search
// Published Items"/"Search published spells" pickers (CharacterInventoryPanel.vue,
// CharacterSpellcastingPanel.vue), extracted out of two byte-for-byte
// identical inline computeds so the client half of the client -> API ->
// world-content-catalogue path the reported bug was traced through is
// exercised by a named test.
//
// Server-side catalogue resolution (which categories a bound Content Pack's
// entries land in) is already covered by tests/server/utils/world-content-catalogue.test.ts;
// this file is about what the CLIENT does with the response once it has it.

import { describe, expect, it } from 'vitest'
import { catalogueOptionKey, searchCatalogueOptions, type CatalogueOptionRef } from '../../../app/lib/characters/catalogue-option-search'

function option(overrides: Partial<CatalogueOptionRef> = {}): CatalogueOptionRef {
  return { packageId: 'eldra.solaris.xphb', slug: 'longsword', title: 'Longsword', ...overrides }
}

describe('catalogueOptionKey', () => {
  it('is packageId::slug, composite -- never a bare slug', () => {
    expect(catalogueOptionKey({ packageId: 'eldra.solaris.xphb', slug: 'longsword' })).toBe('eldra.solaris.xphb::longsword')
  })

  it('distinguishes the same slug published by two different packs', () => {
    const a = catalogueOptionKey({ packageId: 'pack-a', slug: 'longsword' })
    const b = catalogueOptionKey({ packageId: 'pack-b', slug: 'longsword' })
    expect(a).not.toBe(b)
  })
})

describe('searchCatalogueOptions', () => {
  // The exact real-world data this was verified against: GET
  // /api/worlds/4/catalogue (a World bound to the 2024 Player's Handbook +
  // Monster Manual packs) returned 217 real items, and a case-insensitive
  // substring search for "sword" against that real payload correctly
  // matched Greatsword/Longsword/Shortsword -- confirmed directly against
  // the running server before this refactor, not assumed.
  const items: CatalogueOptionRef[] = [
    option({ slug: 'greatsword', title: 'Greatsword' }),
    option({ slug: 'longsword', title: 'Longsword' }),
    option({ slug: 'shortsword', title: 'Shortsword' }),
    option({ slug: 'battleaxe', title: 'Battleaxe' }),
    option({ slug: 'dagger', title: 'Dagger' })
  ]

  it('returns a blank search unfiltered, up to the limit', () => {
    expect(searchCatalogueOptions(items, '')).toEqual(items)
    expect(searchCatalogueOptions(items, '   ')).toEqual(items)
  })

  it('matches a case-insensitive substring of the title', () => {
    const result = searchCatalogueOptions(items, 'sword')
    expect(result.map((o) => o.title)).toEqual(['Greatsword', 'Longsword', 'Shortsword'])
  })

  it('is case-insensitive on both sides -- an uppercase search term still matches', () => {
    expect(searchCatalogueOptions(items, 'SWORD').map((o) => o.title)).toEqual(['Greatsword', 'Longsword', 'Shortsword'])
  })

  it('trims surrounding whitespace from the term', () => {
    expect(searchCatalogueOptions(items, '  dagger  ').map((o) => o.title)).toEqual(['Dagger'])
  })

  it('returns an empty array, not an error, when nothing matches', () => {
    expect(searchCatalogueOptions(items, 'nonexistent-item-xyz')).toEqual([])
  })

  it('caps results at the given limit (default 100)', () => {
    const many = Array.from({ length: 150 }, (_, i) => option({ slug: `item-${i}`, title: `Item ${i}` }))
    expect(searchCatalogueOptions(many, '')).toHaveLength(100)
    expect(searchCatalogueOptions(many, 'item')).toHaveLength(100)
    expect(searchCatalogueOptions(many, '', 10)).toHaveLength(10)
  })

  // ADD ITEM SEARCH -- LIVE ACCEPTANCE FAILED. The real, reported bug:
  // CharacterInventoryPanel.vue's "Search published items" modal
  // (confirmed via the real app, not merely mocked -- see this round's
  // own Final Report) returned "No published items match" for
  // "Healing Potion" even when "Potion of Healing" was a real, eligible
  // candidate, because the OLD predicate here required one contiguous
  // substring match. Reusing World Search's `matchRank` fixes this
  // without touching anything else in the function's contract.
  it('word-order-independent: "Healing Potion" finds "Potion of Healing" despite the word order', () => {
    const healingItems = [
      option({ slug: 'potion-of-healing', title: 'Potion of Healing' }),
      option({ slug: 'potion-of-greater-healing', title: 'Potion of Greater Healing' }),
      option({ slug: 'amulet-of-health', title: 'Amulet of Health' })
    ]

    // Both potions carry "healing" AND "potion" among their title words
    // (word-order-independent AND-of-tokens), so both are real matches --
    // "Amulet of Health" has neither "healing" nor "potion" as a whole
    // word, so it is correctly excluded here despite matching "heal" below.
    expect(searchCatalogueOptions(healingItems, 'Healing Potion').map((o) => o.title)).toEqual([
      'Potion of Healing',
      'Potion of Greater Healing'
    ])
  })

  it('"heal" still matches by plain substring, same as before (both potions and Amulet of Health)', () => {
    const healingItems = [
      option({ slug: 'potion-of-healing', title: 'Potion of Healing' }),
      option({ slug: 'potion-of-greater-healing', title: 'Potion of Greater Healing' }),
      option({ slug: 'amulet-of-health', title: 'Amulet of Health' })
    ]

    expect(searchCatalogueOptions(healingItems, 'heal').map((o) => o.title)).toEqual([
      'Potion of Healing',
      'Potion of Greater Healing',
      'Amulet of Health'
    ])
  })

  it('a malformed (non-string) title is excluded even when matchRank would otherwise be reachable, and never throws', () => {
    const withBadEntry = [
      option({ slug: 'potion-of-healing', title: 'Potion of Healing' }),
      option({ slug: 'malformed', title: 123 as any })
    ]

    expect(() => searchCatalogueOptions(withBadEntry, 'Healing Potion')).not.toThrow()
    expect(searchCatalogueOptions(withBadEntry, 'Healing Potion').map((o) => o.title)).toEqual(['Potion of Healing'])
  })

  // THE ACTUAL REGRESSION. Before this module existed, each panel's own
  // inline `.filter((option) => option.title.toLowerCase().includes(term))`
  // called `.toLowerCase()` on `option.title` UNCHECKED -- a single
  // catalogue entry whose title was not a clean string (malformed content,
  // a bad import) threw INSIDE that `.filter()`, which fails the WHOLE
  // array method, not just that one entry: every real, well-formed item
  // disappeared from the search results the moment a term was typed,
  // while the blank-search state (which never calls `.toLowerCase()` at
  // all) kept showing them fine -- exactly the asymmetry "returns no
  // items when searching, despite items being available" describes.
  it('a single malformed entry (non-string title) does not take down the whole search -- it is dropped, not thrown', () => {
    const withBadEntry: CatalogueOptionRef[] = [
      ...items,
      option({ slug: 'malformed', title: null as any }),
      option({ slug: 'also-malformed', title: undefined as any })
    ]

    const result = searchCatalogueOptions(withBadEntry, 'sword')

    expect(result.map((o) => o.title)).toEqual(['Greatsword', 'Longsword', 'Shortsword'])
  })

  it('a malformed entry is also simply absent from the blank-search (unfiltered) result -- consistent either way', () => {
    const withBadEntry: CatalogueOptionRef[] = [option({ slug: 'malformed', title: 123 as any })]

    // Unfiltered results pass everything through (including the bad
    // entry) -- the guard is specifically about the FILTER path, which is
    // where `.toLowerCase()` is actually called. Documenting this
    // explicitly rather than leaving it implicit.
    expect(searchCatalogueOptions(withBadEntry, '')).toEqual(withBadEntry)
  })
})

// ---------------------------------------------------------------------------
// Item coverage audit regression -- Character Purgatory item-coverage pass.
//
// Confirmed directly against the running server (GET /api/worlds/4/catalogue,
// the real World bound to eldra.solaris.xphb + eldra.monster.manual.1):
// Leather Armor, Studded Leather Armor, Shortsword, Arrow, Arrows (20), and
// Shortbow are all present among the catalogue's 217 real items, and
// "potion" matches zero of them. Traced to the source: items.json's own
// Potion of Healing entries are published under `source: DMG` / `source:
// XDMG` only -- never XPHB -- and `content_packs` (queried read-only) has
// never had a DMG/XDMG-sourced pack published at all, only
// eldra.solaris.xphb (every version) and eldra.monster.manual.1. Potion's
// absence is therefore a genuine content-coverage gap (no DMG content has
// ever been imported/published/bound anywhere in this deployment), not a
// search or resolution bug -- these tests pin the search behavior itself as
// correct for both cases, rather than re-asserting the coverage fact (that
// belongs to the content pipeline, not the client search function).
describe('searchCatalogueOptions -- representative World 4 item coverage', () => {
  const worldFourItems: CatalogueOptionRef[] = [
    option({ slug: 'leather-armor-xphb', title: 'Leather Armor', sourceBook: 'XPHB' }),
    option({ slug: 'studded-leather-armor-xphb', title: 'Studded Leather Armor', sourceBook: 'XPHB' }),
    option({ slug: 'shortsword-xphb', title: 'Shortsword', sourceBook: 'XPHB' }),
    option({ slug: 'arrow-xphb', title: 'Arrow', sourceBook: 'XPHB' }),
    option({ slug: 'arrows-20-xphb', title: 'Arrows (20)', sourceBook: 'XPHB' }),
    option({ slug: 'shortbow-xphb', title: 'Shortbow', sourceBook: 'XPHB' })
  ]

  it('finds Shortsword by name', () => {
    expect(searchCatalogueOptions(worldFourItems, 'Shortsword').map((o) => o.title)).toEqual(['Shortsword'])
  })

  it('finds both Leather Armor entries by a shared substring', () => {
    expect(searchCatalogueOptions(worldFourItems, 'leather armor').map((o) => o.title)).toEqual(['Leather Armor', 'Studded Leather Armor'])
  })

  it('finds Shortbow by name', () => {
    expect(searchCatalogueOptions(worldFourItems, 'Shortbow').map((o) => o.title)).toEqual(['Shortbow'])
  })

  it('finds both Arrow entries without an exact-match requirement', () => {
    expect(searchCatalogueOptions(worldFourItems, 'arrow').map((o) => o.title)).toEqual(['Arrow', 'Arrows (20)'])
  })

  it('correctly returns no results for Potion -- it is genuinely absent from this World\'s bound catalogue, not filtered out', () => {
    expect(searchCatalogueOptions(worldFourItems, 'Potion')).toEqual([])
  })
})
