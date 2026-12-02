import { describe, expect, it } from 'vitest'
import {
  isSearchableQuery,
  matchRank,
  rankAndCapSearchResults,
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
})
