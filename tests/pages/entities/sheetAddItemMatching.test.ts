// ELDRA -- SHARED SEARCH, FIRST PASS: ADD ITEM.
//
// Unit coverage for the Add Item picker's matching/ranking, which lives
// inline inside app/pages/worlds/[id]/entities/[entityId]/sheet.vue
// (`inventoryOptionMatchScore` / `filteredInventoryItemOptions`) -- a
// ~9,000-line Nuxt PAGE (definePageMeta, many top-level `await useFetch`
// calls) with no existing precedent in this repo for importing or
// mounting it in isolation under plain Vitest (unlike this codebase's
// existing `defineExpose`-based component tests, e.g.
// tests/components/world/*RendererAdapter.test.ts, which test plain
// components, not pages). Rather than invent a new, fragile way to boot
// that whole page just for this one function, this file imports the REAL
// production `matchRank`/`tokenizeSearchText` (app/lib/eldra/world-search.ts)
// and exercises the EXACT SAME composition sheet.vue's own
// `inventoryOptionMatchScore` now uses -- see that function's own header
// comment for why: primary tier is `matchRank(query, title)` (reused,
// not reimplemented), falling back to a broader-haystack token-AND test
// (type/rarity/etc., reusing `tokenizeSearchText` for the split) only
// when the title itself doesn't match, ranked strictly worse than any
// title match. If sheet.vue's own composition ever drifts from this, the
// fix is to update this mirror, not to treat a difference here as
// meaningless -- this is intentionally the smallest faithful proxy for a
// page this repo has no other way to unit-test.
import { describe, expect, it } from 'vitest'
import { matchRank, tokenizeSearchText } from '../../../app/lib/eldra/world-search'

function inventoryOptionSearchText(option: { title: string; type?: string; rarity?: string }) {
  return [option.title, option.type, option.rarity].filter(Boolean).join(' ').toLowerCase()
}

function inventoryOptionMatchScore(option: { title: string; type?: string; rarity?: string }, query: string): number {
  const q = query.trim().toLowerCase()
  if (!q) return 0

  const title = String(option?.title || '').trim().toLowerCase()

  const titleRank = matchRank(q, title)
  if (titleRank !== null) return titleRank

  const haystack = inventoryOptionSearchText(option)
  const tokens = tokenizeSearchText(q)
  if (tokens.length > 0 && tokens.every((token) => haystack.includes(token))) return 4

  return 9999
}

const ITEM_OPTIONS = [
  { title: 'Potion of Healing', type: 'Potion', rarity: 'Common' },
  { title: 'Potion of Greater Healing', type: 'Potion', rarity: 'Uncommon' },
  { title: 'Cloak of Protection', type: 'Wondrous Item', rarity: 'Uncommon' },
  { title: 'Longsword', type: 'Weapon', rarity: 'Common' },
  { title: 'Bag of Holding', type: 'Wondrous Item', rarity: 'Uncommon' }
]

function filteredTitles(query: string): string[] {
  return ITEM_OPTIONS
    .map((option) => ({ option, score: inventoryOptionMatchScore(option, query) }))
    .filter((entry) => entry.score < 9999)
    .sort((a, b) => a.score - b.score || a.option.title.localeCompare(b.option.title))
    .map((entry) => entry.option.title)
}

describe('Add Item picker matching -- reused World Search ranking', () => {
  it('"heal" finds both Potion of Healing and Potion of Greater Healing', () => {
    // Both match at the same rank (title.includes('heal')) -- alphabetical
    // tiebreak within a rank, same as filteredInventoryItemOptions's own
    // sort, puts "Greater" before "Healing" lexicographically.
    expect(filteredTitles('heal')).toEqual(['Potion of Greater Healing', 'Potion of Healing'])
  })

  it('"Healing Potion" finds Potion of Healing despite the word order', () => {
    expect(filteredTitles('Healing Potion')).toContain('Potion of Healing')
  })

  it('an exact title match ranks above a word-order match for the same query set', () => {
    const titles = filteredTitles('Potion of Healing')
    expect(titles[0]).toBe('Potion of Healing')
  })

  it('a non-title field (type/rarity) still surfaces items via the fallback tier -- existing behavior preserved', () => {
    expect(filteredTitles('wondrous')).toEqual(['Bag of Holding', 'Cloak of Protection'])
  })

  it('title matches always outrank haystack-only (fallback) matches when both would match', () => {
    // "potion" matches both titles directly (title-tier, rank 1 -- both
    // start with "Potion") AND happens to be in "Potion" as a type string
    // too -- title-tier must still decide the order, not the fallback
    // tier. Both are real title matches, so the fallback tier (rank 4)
    // should never be what's observed here.
    const titles = filteredTitles('potion')
    expect(titles).toEqual(['Potion of Greater Healing', 'Potion of Healing'])
  })

  it('an empty query matches nothing excluded (score 0 for every option)', () => {
    expect(filteredTitles('')).toEqual(ITEM_OPTIONS.map((o) => o.title).sort())
  })

  it('a query matching nothing in title or haystack is excluded entirely', () => {
    expect(filteredTitles('nonexistent-item-xyz')).toEqual([])
  })
})
