// GET /api/worlds/:id/search -- World Read Authorization + min-query-length
// floor. Mirrors tests/server/api/map-tiles.get.auth.test.ts's own
// convention for this route shape.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import type { Principal, WorldCapability } from '../../../../server/utils/authorization'

const { searchWorldMock } = vi.hoisted(() => ({
  searchWorldMock: vi.fn()
}))

vi.mock('../../../../server/utils/world-search', () => ({
  searchWorld: searchWorldMock
}))

vi.hoisted(() => Object.assign(globalThis as any, {
  defineEventHandler: (handler: any) => handler,
  getRouterParam: (event: any, name: string) => event?.context?.params?.[name],
  getQuery: (event: any) => event?.context?.query || {},
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const { default: handler } = await import('../../../../server/api/worlds/[id]/search.get')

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
  searchWorldMock.mockReset().mockResolvedValue({ query: 'fire', results: [], partialFailures: [] })
})

describe('GET /api/worlds/:id/search', () => {
  it('unauthenticated caller: 401, searchWorld never called', async () => {
    await expect(handler(event(null, { q: 'fire' }))).rejects.toMatchObject({ statusCode: 401 })
    expect(searchWorldMock).not.toHaveBeenCalled()
  })

  it('authenticated, but not a member of THIS World: 403, searchWorld never called', async () => {
    const p = principal({ '999': ['world.read'] })
    await expect(handler(event(p, { q: 'fire' }))).rejects.toMatchObject({ statusCode: 403 })
    expect(searchWorldMock).not.toHaveBeenCalled()
  })

  it('a query under 2 characters returns an empty result set WITHOUT calling searchWorld', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    const result = await handler(event(p, { q: 'f' }))
    expect(result).toEqual({ query: 'f', results: [], partialFailures: [] })
    expect(searchWorldMock).not.toHaveBeenCalled()
  })

  it('an empty/missing query returns an empty result set WITHOUT calling searchWorld', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    const result = await handler(event(p, {}))
    expect(result).toEqual({ query: '', results: [], partialFailures: [] })
    expect(searchWorldMock).not.toHaveBeenCalled()
  })

  it('an authorized member with a valid query reaches searchWorld', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    await handler(event(p, { q: 'fireball' }))
    expect(searchWorldMock).toHaveBeenCalledWith(WORLD_ID, p, 'fireball')
  })
})
