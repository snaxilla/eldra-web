import { describe, expect, it } from 'vitest'
import {
  isSearchableQuery,
  matchRank,
  rankAndCapSearchResults,
  tokenizeSearchText,
  MAX_QUERY_TOKENS,
  type RankedSearchCandidate
} from '../../../app/lib/eldra/world-search'

describe('matchRank', () => {
  it('ranks an exact match above a prefix match above a contains match', () => {
    expect(matchRank('fire', 'Fire')).toBe(0)
    expect(matchRank('fire', 'Fireball')).toBe(1)
    expect(matchRank('fire', 'Greater Fire Elemental')).toBe(2)
  })

  it('returns null for no match, or an empty query/title', () => {
    expect(matchRank('fire', 'Ice Storm')).toBeNull()
    expect(matchRank('', 'Fireball')).toBeNull()
    expect(matchRank('fire', '')).toBeNull()
  })

  describe('word-order-independent tier (rank 3)', () => {
    it('finds a title whose words are in a different order than the query', () => {
      expect(matchRank('healing potion', 'Potion of Healing')).toBe(3)
      expect(matchRank('potion healing', 'Potion of Healing')).toBe(3)
    })

    it('is case-insensitive', () => {
      expect(matchRank('HEALING potion', 'potion of healing')).toBe(3)
    })

    it('normalizes repeated internal whitespace in the query', () => {
      expect(matchRank('healing    potion', 'Potion of Healing')).toBe(3)
    })

    it('dedupes repeated query words without affecting the result', () => {
      expect(matchRank('potion potion healing', 'Potion of Healing')).toBe(3)
    })

    it('requires EVERY token to match, never just one (no broad OR)', () => {
      // "healing" matches nothing in this title; "sword" alone would
      // otherwise contains-match -- the missing token must still fail
      // the whole candidate.
      expect(matchRank('healing sword', 'Longsword')).toBeNull()
    })

    it('ranks a phrase match ahead of a token-order match for the same title', () => {
      expect(matchRank('potion of healing', 'Potion of Healing')).toBe(0)
      expect(matchRank('potion healing', 'Potion of Healing')).toBe(3)
    })

    it('does not apply to a single-token query that already failed the contains check', () => {
      expect(matchRank('zzzznomatch', 'Potion of Healing')).toBeNull()
    })

    it('bounds the number of tokens considered', () => {
      const manyWords = Array.from({ length: MAX_QUERY_TOKENS + 10 }, (_, i) => `word${i}`)
      const title = `word0 ${manyWords.slice(1, MAX_QUERY_TOKENS).join(' ')}`
      // Only the first MAX_QUERY_TOKENS distinct words are considered --
      // a title containing just those still matches even though it is
      // missing every word beyond the bound.
      expect(matchRank(manyWords.join(' '), title)).toBe(3)
    })
  })
})

describe('tokenizeSearchText', () => {
  it('splits on whitespace, lowercases, and drops empties', () => {
    expect(tokenizeSearchText('  Healing   Potion  ')).toEqual(['healing', 'potion'])
  })

  it('returns an empty array for empty input', () => {
    expect(tokenizeSearchText('')).toEqual([])
  })
})

function candidate(overrides: Partial<RankedSearchCandidate>): RankedSearchCandidate {
  return {
    ref: { kind: 'row', collection: 'entities', id: '1' },
    type: 'item',
    title: 'Untitled',
    sourceLabel: 'Homebrew',
    summary: '',
    thumbnailUrl: null,
    __rank: 2,
    ...overrides
  }
}

describe('rankAndCapSearchResults', () => {
  it('orders exact match above prefix above contains, regardless of input order', () => {
    const results = rankAndCapSearchResults([
      candidate({ title: 'Greater Fireball', __rank: 2 }),
      candidate({ title: 'Fireball', __rank: 0 }),
      candidate({ title: 'Firebolt', __rank: 1 })
    ])

    expect(results.map((r) => r.title)).toEqual(['Fireball', 'Firebolt', 'Greater Fireball'])
  })

  it('orders a word-order-tier (rank 3) match after exact/prefix/contains', () => {
    const results = rankAndCapSearchResults([
      candidate({ title: 'Potion of Healing', __rank: 3 }),
      candidate({ title: 'Healing Salve', __rank: 2 })
    ])

    expect(results.map((r) => r.title)).toEqual(['Healing Salve', 'Potion of Healing'])
  })

  it('breaks ties within the same rank alphabetically by title', () => {
    const results = rankAndCapSearchResults([
      candidate({ title: 'Zebra Statue', __rank: 1 }),
      candidate({ title: 'Apple Statue', __rank: 1 })
    ])

    expect(results.map((r) => r.title)).toEqual(['Apple Statue', 'Zebra Statue'])
  })

  it('caps results per type', () => {
    const many = Array.from({ length: 8 }, (_, index) =>
      candidate({ title: `Spell ${index}`, type: 'spell', __rank: 2 }))

    const results = rankAndCapSearchResults(many, { perTypeCap: 5, overallCap: 20 })
    expect(results).toHaveLength(5)
  })

  it('caps the overall response across multiple types', () => {
    const items = Array.from({ length: 6 }, (_, index) => candidate({ title: `Item ${index}`, type: 'item', __rank: 2 }))
    const spells = Array.from({ length: 6 }, (_, index) => candidate({ title: `Spell ${index}`, type: 'spell', __rank: 2 }))

    const results = rankAndCapSearchResults([...items, ...spells], { perTypeCap: 5, overallCap: 8 })
    expect(results).toHaveLength(8)
  })

  it('strips the internal __rank field from every returned result', () => {
    const results = rankAndCapSearchResults([candidate({ title: 'Fireball', __rank: 0 })])
    expect(results[0]).not.toHaveProperty('__rank')
  })

  it('deterministically tiebreaks an identical rank AND title (e.g. a cross-pack title collision) by ref, not insertion order', () => {
    const a = candidate({ title: 'Fireball', __rank: 0, ref: { kind: 'catalogue', packageId: 'phb', entityType: 'spell', slug: 'fireball' } })
    const b = candidate({ title: 'Fireball', __rank: 0, ref: { kind: 'catalogue', packageId: 'xphb', entityType: 'spell', slug: 'fireball' } })

    const forward = rankAndCapSearchResults([a, b])
    const backward = rankAndCapSearchResults([b, a])

    expect(forward.map((r) => JSON.stringify(r.ref))).toEqual(backward.map((r) => JSON.stringify(r.ref)))
  })
})

describe('isSearchableQuery', () => {
  it('requires at least 2 non-whitespace characters', () => {
    expect(isSearchableQuery('a')).toBe(false)
    expect(isSearchableQuery(' a ')).toBe(false)
    expect(isSearchableQuery('ab')).toBe(true)
    expect(isSearchableQuery('')).toBe(false)
  })

  it('rejects a query past the explicit upper bound', () => {
    expect(isSearchableQuery('a'.repeat(200))).toBe(true)
    expect(isSearchableQuery('a'.repeat(201))).toBe(false)
  })
})
