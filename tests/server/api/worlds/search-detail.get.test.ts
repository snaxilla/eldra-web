// GET /api/worlds/:id/search/detail -- catalogue result detail
// resolution. Covers: World Read Authorization (independent recheck, not
// inherited from a prior search response), bounded single-entry
// resolution for both catalogue-entity and catalogue-enemy shapes, and
// 404-not-found for an id that no longer resolves (a World whose binding
// changed between the search response and this request).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import type { Principal, WorldCapability } from '../../../../server/utils/authorization'

const { getCatalogueBackedEntityRowsMock, getCatalogueBackedEnemyRowsMock } = vi.hoisted(() => ({
  getCatalogueBackedEntityRowsMock: vi.fn(),
  getCatalogueBackedEnemyRowsMock: vi.fn()
}))

vi.mock('../../../../server/utils/catalogue-entity-bridge', () => ({
  getCatalogueBackedEntityRows: getCatalogueBackedEntityRowsMock,
  getCatalogueBackedEnemyRows: getCatalogueBackedEnemyRowsMock
}))

vi.hoisted(() => Object.assign(globalThis as any, {
  defineEventHandler: (handler: any) => handler,
  getRouterParam: (event: any, name: string) => event?.context?.params?.[name],
  getQuery: (event: any) => event?.context?.query || {},
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const { default: handler } = await import('../../../../server/api/worlds/[id]/search/detail.get')

const WORLD_ID = '5'

function principal(worldCaps: Record<string, WorldCapability[]>): Principal {
  return {
    accountId: 'acct-1',
    accountLookupKeys: ['acct-1'],
    platformCapabilities: new Set(),
    worldCapabilities: new Map(Object.entries(worldCaps).map(([world, caps]) => [world, new Set(caps)]))
  }
}

function event(p: Principal | null, query: Record<string, any> = {}): H3Event {
  return {
    context: { params: { id: WORLD_ID }, query, principal: p },
    node: { req: {}, res: {} }
  } as unknown as H3Event
}

beforeEach(() => {
  getCatalogueBackedEntityRowsMock.mockReset().mockResolvedValue([])
  getCatalogueBackedEnemyRowsMock.mockReset().mockResolvedValue([])
})

describe('GET /api/worlds/:id/search/detail', () => {
  it('unauthenticated caller: 401, no catalogue resolution attempted', async () => {
    await expect(handler(event(null, { entityType: 'spell', packageId: 'phb', slug: 'fireball' })))
      .rejects.toMatchObject({ statusCode: 401 })
    expect(getCatalogueBackedEntityRowsMock).not.toHaveBeenCalled()
  })

  it('authenticated, but not a member of THIS World: 403 -- recheck is independent of any earlier search response', async () => {
    const p = principal({ '999': ['world.read'] })
    await expect(handler(event(p, { entityType: 'spell', packageId: 'phb', slug: 'fireball' })))
      .rejects.toMatchObject({ statusCode: 403 })
    expect(getCatalogueBackedEntityRowsMock).not.toHaveBeenCalled()
  })

  it('missing entityType/packageId/slug: 400', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    await expect(handler(event(p, { entityType: 'spell' }))).rejects.toMatchObject({ statusCode: 400 })
  })

  it('resolves a catalogue spell, scoped to only the requested entityType', async () => {
    getCatalogueBackedEntityRowsMock.mockResolvedValue([
      {
        id: 'catalogue:phb:fireball', title: 'Fireball', slug: 'fireball', entity_type: 'spell',
        packageId: 'phb', customized: false, effectiveImageOverride: undefined,
        blocks: [{ block_key: 'spell_core', blockKey: 'spell_core', data: { description: 'A bright streak.' } }]
      }
    ])
    const p = principal({ [WORLD_ID]: ['world.read'] })

    const result = await handler(event(p, { entityType: 'spell', packageId: 'phb', slug: 'fireball' }))

    expect(getCatalogueBackedEntityRowsMock).toHaveBeenCalledWith(WORLD_ID, ['spell'])
    expect(result).toMatchObject({ title: 'Fireball', entityType: 'spell', resolved: true })
    expect(String(result.summary)).toContain('bright streak')
  })

  // Context-details pass: a search-selected catalogue item must carry
  // the SAME mechanics lines (Type/Rarity/Damage/Weight/Value/Source) the
  // Items collection page already computes via these exact three
  // functions for this exact row shape (entities.get.ts's list route) --
  // reused here, never reimplemented.
  it('resolves a catalogue item with mechanics lines (Type/Rarity/Damage/Weight/Value/Source), matching the collection page', async () => {
    getCatalogueBackedEntityRowsMock.mockResolvedValue([
      {
        id: 'catalogue:phb:longsword', title: 'Longsword', slug: 'longsword-phb', entity_type: 'item',
        packageId: 'phb', customized: false, effectiveImageOverride: undefined,
        blocks: [{
          block_key: 'item_core', blockKey: 'item_core',
          data: { item_type: 'M', rarity: '', damage: '1d8', damage_type: 'slashing', weight: '3 lb.', value: '15 gp' }
        }]
      }
    ])
    const p = principal({ [WORLD_ID]: ['world.read'] })

    const result = await handler(event(p, { entityType: 'item', packageId: 'phb', slug: 'longsword-phb' }))

    expect(result.displayType).toBe('Melee Weapon')
    expect(result.collectionFacet).toBe('Melee Weapon')
    expect(result.collectionMetaLines).toEqual([
      'Type: Melee Weapon',
      'Damage: 1d8 Slashing',
      'Weight: 3 lb.',
      'Value: 15 gp',
      'Source: PHB'
    ])
  })

  it('resolves a catalogue enemy via the enemy-specific bridge, not the generic one', async () => {
    getCatalogueBackedEnemyRowsMock.mockResolvedValue([
      { id: 'catalogue:mm:goblin', title: 'Goblin', slug: 'goblin', packageId: 'mm', summary: 'A small, vicious humanoid.', imageUrl: '/api/5etools-img/goblin.webp', blocks: [] }
    ])
    const p = principal({ [WORLD_ID]: ['world.read'] })

    const result = await handler(event(p, { entityType: 'enemy', packageId: 'mm', slug: 'goblin' }))

    expect(getCatalogueBackedEntityRowsMock).not.toHaveBeenCalled()
    expect(result).toMatchObject({ title: 'Goblin', entityType: 'enemy', summary: 'A small, vicious humanoid.', imageUrl: '/api/5etools-img/goblin.webp' })
  })

  it('404s when the ref no longer resolves (e.g. the World unbound the pack since the search response was issued)', async () => {
    getCatalogueBackedEntityRowsMock.mockResolvedValue([])
    const p = principal({ [WORLD_ID]: ['world.read'] })

    await expect(handler(event(p, { entityType: 'spell', packageId: 'phb', slug: 'fireball' })))
      .rejects.toMatchObject({ statusCode: 404 })
  })

  it('404s for an unrecognized entityType rather than guessing a resolution path', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    await expect(handler(event(p, { entityType: 'unknown-type', packageId: 'phb', slug: 'x' })))
      .rejects.toMatchObject({ statusCode: 404 })
  })
})
