// Restricted Article Blocks pass -- server-side enforcement
// (server/utils/article-restricted-blocks.ts).
import { describe, expect, it } from 'vitest'
import type { Principal, WorldCapability } from '../../../server/utils/authorization'
import { articleContainsRestrictedBlock, filterArticleOverrideBlocks, filterRestrictedBlocksForPrincipal } from '../../../server/utils/article-restricted-blocks'

const WORLD_ID = '7'

function principal(accountId: string, worldCaps: Record<string, WorldCapability[]>): Principal {
  return {
    accountId,
    accountLookupKeys: [accountId],
    platformCapabilities: new Set(),
    worldCapabilities: new Map(Object.entries(worldCaps).map(([world, caps]) => [world, new Set(caps)]))
  }
}

const gm = principal('acct-gm', { [WORLD_ID]: ['world.read', 'world.character.edit_any', 'world.entity.edit'] })
// Worldbuilder: may edit ordinary article prose (world.entity.edit) but is
// NOT Owner/GM (no world.character.edit_any) and is not this block's own
// audience -- gets the SAME filtered view as a Player on every read; the
// matching write-side refusal for an article that still contains a
// Restricted Block lives in the PUT route, covered by
// articleContainsRestrictedBlock below.
const worldbuilder = principal('acct-wb', { [WORLD_ID]: ['world.read', 'world.entity.edit'] })
const playerA = principal('acct-a', { [WORLD_ID]: ['world.read'] })
const playerB = principal('acct-b', { [WORLD_ID]: ['world.read'] })

function restrictedDiv(mode: string, accountIdsCsv: string, inner: string) {
  return `<div data-eldra-restricted-block="true" data-eldra-audience-mode="${mode}" data-eldra-audience-account-ids="${accountIdsCsv}">${inner}</div>`
}

describe('filterRestrictedBlocksForPrincipal', () => {
  const html = `<p>Everyone reads this.</p>${restrictedDiv('specific-players', 'acct-a', '<p>Only A reads this.</p>')}`

  it('returns the full html unchanged for Owner/GM', () => {
    expect(filterRestrictedBlocksForPrincipal(html, gm, WORLD_ID)).toBe(html)
  })

  it('filters for a Worldbuilder exactly like a non-included Player -- only Owner/GM ever bypass', () => {
    const result = filterRestrictedBlocksForPrincipal(html, worldbuilder, WORLD_ID)
    expect(result).toBe('<p>Everyone reads this.</p>')
  })

  it('keeps the block (metadata stripped) for the included player, as a private-knowledge marker', () => {
    const result = filterRestrictedBlocksForPrincipal(html, playerA, WORLD_ID)
    expect(result).toBe(
      '<p>Everyone reads this.</p>' +
      '<div data-eldra-private-knowledge="true">' +
      '<span class="eldra-private-knowledge-label">Private knowledge</span>' +
      '<p>Only A reads this.</p></div>'
    )
  })

  it('removes the block entirely for an excluded player', () => {
    const result = filterRestrictedBlocksForPrincipal(html, playerB, WORLD_ID)
    expect(result).toBe('<p>Everyone reads this.</p>')
  })

  it('is a no-op fast path for markdown with no restricted block at all', () => {
    const plain = '<p>Nothing secret here.</p>'
    expect(filterRestrictedBlocksForPrincipal(plain, playerB, WORLD_ID)).toBe(plain)
  })
})

describe('filterArticleOverrideBlocks', () => {
  const blocks = [
    { block_key: 'location_core', data: { locationType: 'city' } },
    {
      block_key: 'article_override',
      data: { markdown: `<p>Intro.</p>${restrictedDiv('gm-only', '', '<p>GM secret.</p>')}` }
    }
  ]

  it('only touches the article_override block, leaving every other block untouched', () => {
    const result = filterArticleOverrideBlocks(blocks, playerA, WORLD_ID)
    expect(result[0]).toBe(blocks[0])
  })

  it('removes a gm-only block from article_override for a Player', () => {
    const result = filterArticleOverrideBlocks(blocks, playerA, WORLD_ID)
    expect(result[1].data.markdown).toBe('<p>Intro.</p>')
  })

  it('leaves article_override untouched for Owner/GM', () => {
    const result = filterArticleOverrideBlocks(blocks, gm, WORLD_ID)
    expect(result[1]).toBe(blocks[1])
  })

  it('filters article_override for a Worldbuilder exactly like a Player -- no bypass', () => {
    const result = filterArticleOverrideBlocks(blocks, worldbuilder, WORLD_ID)
    expect(result[1].data.markdown).toBe('<p>Intro.</p>')
  })

  it('passes through a block whose markdown has no restricted content unchanged', () => {
    const noSecret = [{ block_key: 'article_override', data: { markdown: '<p>Plain article.</p>' } }]
    const result = filterArticleOverrideBlocks(noSecret, playerA, WORLD_ID)
    expect(result[0]).toBe(noSecret[0])
  })

  it('handles an empty or missing blocks array', () => {
    expect(filterArticleOverrideBlocks([], playerA, WORLD_ID)).toEqual([])
    expect(filterArticleOverrideBlocks(undefined as any, playerA, WORLD_ID)).toBeUndefined()
  })
})

describe('articleContainsRestrictedBlock', () => {
  it('is true for markdown containing a restricted block', () => {
    expect(articleContainsRestrictedBlock(`<p>Intro.</p>${restrictedDiv('gm-only', '', '<p>Secret.</p>')}`)).toBe(true)
  })

  it('is false for plain markdown with no restricted block', () => {
    expect(articleContainsRestrictedBlock('<p>Nothing secret here.</p>')).toBe(false)
  })

  it('is false for empty, missing, or non-string values', () => {
    expect(articleContainsRestrictedBlock('')).toBe(false)
    expect(articleContainsRestrictedBlock(undefined)).toBe(false)
    expect(articleContainsRestrictedBlock(null)).toBe(false)
    expect(articleContainsRestrictedBlock(42)).toBe(false)
  })
})
