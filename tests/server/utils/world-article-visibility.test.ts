// GM-only articles by default pass -- server-side enforcement
// (server/utils/world-article-visibility.ts).
import { describe, expect, it } from 'vitest'
import type { Principal, WorldCapability } from '../../../server/utils/authorization'
import { mayReadWorldArticle } from '../../../server/utils/world-article-visibility'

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
const worldbuilder = principal('acct-wb', { [WORLD_ID]: ['world.read', 'world.entity.edit'] })
const playerA = principal('acct-a', { [WORLD_ID]: ['world.read'] })
const playerB = principal('acct-b', { [WORLD_ID]: ['world.read'] })

function articleOverrideBlocks(audience: unknown) {
  return [{ block_key: 'article_override', data: { audience } }]
}

describe('mayReadWorldArticle', () => {
  it('is always readable for a catalogue / character-sheet entity type, regardless of audience', () => {
    for (const type of ['species', 'class', 'item', 'spell', 'feat', 'background', 'enemy', 'character', 'npc', 'pc']) {
      expect(mayReadWorldArticle(playerA, WORLD_ID, type, articleOverrideBlocks({ mode: 'gm-only' }))).toBe(true)
    }
  })

  it('Owner/GM always reads a world-article-eligible entity, regardless of audience', () => {
    expect(mayReadWorldArticle(gm, WORLD_ID, 'location', articleOverrideBlocks({ mode: 'gm-only' }))).toBe(true)
  })

  it('a Worldbuilder (world.entity.edit, not Owner/GM) cannot read a GM-only article -- the bypass is Owner/GM only', () => {
    expect(mayReadWorldArticle(worldbuilder, WORLD_ID, 'location', articleOverrideBlocks({ mode: 'gm-only' }))).toBe(false)
  })

  it('a Worldbuilder reads a world-revealed or specific-players article they are included in, same as any other member', () => {
    expect(mayReadWorldArticle(worldbuilder, WORLD_ID, 'location', articleOverrideBlocks({ mode: 'world' }))).toBe(true)
    const blocks = articleOverrideBlocks({ mode: 'specific-players', accountIds: ['acct-wb'] })
    expect(mayReadWorldArticle(worldbuilder, WORLD_ID, 'location', blocks)).toBe(true)
  })

  it('defaults to GM-only when no article_override block exists at all', () => {
    expect(mayReadWorldArticle(playerA, WORLD_ID, 'location', [])).toBe(false)
    expect(mayReadWorldArticle(playerA, WORLD_ID, 'location', null)).toBe(false)
  })

  it('a Player cannot read a GM-only article', () => {
    expect(mayReadWorldArticle(playerA, WORLD_ID, 'location', articleOverrideBlocks({ mode: 'gm-only' }))).toBe(false)
  })

  it('every World member reads a world-revealed article', () => {
    expect(mayReadWorldArticle(playerA, WORLD_ID, 'location', articleOverrideBlocks({ mode: 'world' }))).toBe(true)
    expect(mayReadWorldArticle(playerB, WORLD_ID, 'location', articleOverrideBlocks({ mode: 'world' }))).toBe(true)
  })

  it('only the included players read a specific-players article', () => {
    const blocks = articleOverrideBlocks({ mode: 'specific-players', accountIds: ['acct-a'] })
    expect(mayReadWorldArticle(playerA, WORLD_ID, 'location', blocks)).toBe(true)
    expect(mayReadWorldArticle(playerB, WORLD_ID, 'location', blocks)).toBe(false)
  })

  it('an unauthenticated reader (null principal) never reads a non-world article', () => {
    expect(mayReadWorldArticle(null, WORLD_ID, 'location', articleOverrideBlocks({ mode: 'gm-only' }))).toBe(false)
    expect(mayReadWorldArticle(null, WORLD_ID, 'location', articleOverrideBlocks({ mode: 'world' }))).toBe(true)
  })
})
