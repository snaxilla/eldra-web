// World Read Authorization pass. GET /api/worlds/:id/entities previously
// called neither `requireCapability` nor read `event.context.principal` at
// all -- any authenticated Eldra account, member or not, could list any
// World's full entity roster. These tests cover the security boundary this
// pass adds; the route's own data-shaping logic is exercised by
// entities.get.test.ts's existing coverage of buildCollectionTextFields.
//
// No explicit h3 imports exist in the source file (it uses Nitro's bare
// auto-imported identifiers) -- shimmed onto globalThis here, the same
// established pattern as entities.get.test.ts's own vi.hoisted block.
// Unqualified identifier lookups fall through to globalThis regardless of
// whether the source module itself declares an import, so this works
// without changing the source file's own import style.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import type { Principal, WorldCapability } from '../../../../server/utils/authorization'

const { directusServiceRequestMock } = vi.hoisted(() => ({
  directusServiceRequestMock: vi.fn()
}))

vi.mock('../../../../server/utils/directus', () => ({
  directusServiceRequest: directusServiceRequestMock
}))

const { getCatalogueBackedEntityRowsMock } = vi.hoisted(() => ({
  getCatalogueBackedEntityRowsMock: vi.fn()
}))

vi.mock('../../../../server/utils/catalogue-entity-bridge', () => ({
  getCatalogueBackedEntityRows: getCatalogueBackedEntityRowsMock,
  catalogueTemplateId: (packageId: string, slug: string) => `catalogue:${packageId}:${slug}`
}))

vi.hoisted(() => Object.assign(globalThis as any, {
  defineEventHandler: (handler: any) => handler,
  getRouterParam: (event: any, name: string) => event?.context?.params?.[name],
  getQuery: (event: any) => event?.context?.query || {},
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const { default: handler } = await import('../../../../server/api/worlds/[id]/entities.get')

const WORLD_ID = '5'

function principal(worldCaps: Record<string, WorldCapability[]>): Principal {
  return {
    accountId: 'acct-1',
    accountLookupKeys: ['acct-1'],
    platformCapabilities: new Set(),
    worldCapabilities: new Map(Object.entries(worldCaps).map(([world, caps]) => [world, new Set(caps)]))
  }
}

function event(p: Principal | null, worldId: string = WORLD_ID): H3Event {
  return { context: { params: { id: worldId }, query: {}, principal: p } } as unknown as H3Event
}

beforeEach(() => {
  directusServiceRequestMock.mockReset().mockResolvedValue({ data: [] })
  getCatalogueBackedEntityRowsMock.mockReset().mockResolvedValue([])
})

describe('GET /api/worlds/:id/entities -- authorization boundary', () => {
  it('unauthenticated caller: 401, no backend read attempted', async () => {
    await expect(handler(event(null))).rejects.toMatchObject({ statusCode: 401 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
    expect(getCatalogueBackedEntityRowsMock).not.toHaveBeenCalled()
  })

  it('authenticated nonmember (no membership row for this World at all): 403, no backend read attempted', async () => {
    const p = principal({})
    await expect(handler(event(p))).rejects.toMatchObject({ statusCode: 403 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('member of a DIFFERENT World only: 403 for this World, no backend read attempted', async () => {
    const p = principal({ '999': ['world.read'] })
    await expect(handler(event(p, WORLD_ID))).rejects.toMatchObject({ statusCode: 403 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('authorized member (world.read on this World): request proceeds, existing response shape intact', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    const result = await handler(event(p))
    expect(Array.isArray(result)).toBe(true)
    expect(directusServiceRequestMock).toHaveBeenCalled()
  })

  it('every membership role holds world.read -- an Observer is not denied', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] }) // Observer's exact, sole capability
    await expect(handler(event(p))).resolves.toBeDefined()
  })
})

// APPROVED READ-VISIBILITY POLICY pass. Per-record filtering, applied
// BEFORE the blocks read (so a denied row's blocks are never fetched --
// asserted directly below, not just claimed).
describe('GET /api/worlds/:id/entities -- per-record visibility', () => {
  function entityRow(overrides: Partial<{ id: number; visibility: string | null; owner_account_id: string | null }> = {}) {
    return { id: 1, title: 'Row', slug: 'row', world_id: WORLD_ID, entity_type: 'location', visibility: null, owner_account_id: null, ...overrides }
  }

  it('a private record owned by someone else is excluded for an ordinary Player, blocks never fetched for it', async () => {
    const player = principal({ [WORLD_ID]: ['world.read', 'world.character.edit_own'] })
    directusServiceRequestMock.mockResolvedValueOnce({
      data: [entityRow({ id: 1, visibility: 'private', owner_account_id: 'acct-someone-else' })]
    })

    const result: any[] = await handler(event(player))
    expect(result.find((r) => r.id === 1)).toBeUndefined()
    // No entityIds survived the filter, so the block_instances read is
    // never attempted at all.
    expect(directusServiceRequestMock).toHaveBeenCalledTimes(1)
  })

  it('a private, UNOWNED record is excluded for a Player, included for Owner/GM', async () => {
    const player = principal({ [WORLD_ID]: ['world.read'] })
    directusServiceRequestMock
      .mockResolvedValueOnce({ data: [entityRow({ id: 2, visibility: 'private', owner_account_id: null })] })
    const playerResult: any[] = await handler(event(player))
    expect(playerResult.find((r) => r.id === 2)).toBeUndefined()

    const gm = principal({ [WORLD_ID]: ['world.read', 'world.character.edit_any'] })
    directusServiceRequestMock
      .mockResolvedValueOnce({ data: [entityRow({ id: 2, visibility: 'private', owner_account_id: null })] })
      .mockResolvedValueOnce({ data: [] }) // block_instances, since the GM's row DOES survive
    const gmResult: any[] = await handler(event(gm))
    expect(gmResult.find((r) => r.id === 2)).toBeDefined()
  })

  it('world-entity.edit alone grants NO private-record read bypass (Worldbuilder)', async () => {
    const worldbuilder = principal({ [WORLD_ID]: ['world.read', 'world.entity.edit', 'world.entity.create'] })
    directusServiceRequestMock.mockResolvedValueOnce({
      data: [entityRow({ id: 3, visibility: 'private', owner_account_id: 'acct-someone-else' })]
    })

    const result: any[] = await handler(event(worldbuilder))
    expect(result.find((r) => r.id === 3)).toBeUndefined()
  })

  it('a world-visible (or legacy/null) record is readable by any member, including Observer, once its article is explicitly revealed', async () => {
    // GM-only articles by default pass: this entity type (location) is
    // world-article-eligible, so an Observer additionally needs the
    // article's own `data.audience` to be an explicit 'world' reveal --
    // record-visibility alone ('world'/legacy-null) is no longer
    // sufficient on its own. See the companion "is GM-only until
    // explicitly revealed" test below for the new-default case.
    const observer = principal({ [WORLD_ID]: ['world.read'] })
    directusServiceRequestMock
      .mockResolvedValueOnce({ data: [entityRow({ id: 4, visibility: null })] })
      .mockResolvedValueOnce({ data: [{ entity_id: 4, block_key: 'article_override', data: { audience: { mode: 'world' } } }] })

    const result: any[] = await handler(event(observer))
    expect(result.find((r) => r.id === 4)).toBeDefined()
  })

  it('a world-visible location with no explicit article reveal is GM-only by default, excluded for an ordinary member', async () => {
    const observer = principal({ [WORLD_ID]: ['world.read'] })
    directusServiceRequestMock
      .mockResolvedValueOnce({ data: [entityRow({ id: 4, visibility: null })] })
      .mockResolvedValueOnce({ data: [] }) // no article_override block at all -- never explicitly revealed

    const result: any[] = await handler(event(observer))
    expect(result.find((r) => r.id === 4)).toBeUndefined()
  })

  it('a Worldbuilder (world.entity.edit) also does not bypass the GM-only default -- only Owner/GM do', async () => {
    const worldbuilder = principal({ [WORLD_ID]: ['world.read', 'world.entity.edit', 'world.entity.create'] })
    directusServiceRequestMock
      .mockResolvedValueOnce({ data: [entityRow({ id: 4, visibility: null })] })
      .mockResolvedValueOnce({ data: [] }) // no article_override block at all -- never explicitly revealed

    const result: any[] = await handler(event(worldbuilder))
    expect(result.find((r) => r.id === 4)).toBeUndefined()
  })
})
