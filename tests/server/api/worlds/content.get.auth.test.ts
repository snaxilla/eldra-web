// READ-VISIBILITY POLICY pass. GET /api/worlds/:id/content previously
// called neither `requireCapability` nor read `event.context.principal`
// at all (its own header comment cited this as a deliberate "reading is
// not gated" precedent -- itself a gap, not a design; see
// entities.get.ts's own corrected header). Catalogue content has no
// visibility/ownership concept to filter (world-wide-search-trace-and-plan.md
// §2.2/§6) -- `world.read` is the complete gate here.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Principal, WorldCapability } from '../../../../server/utils/authorization'

const { resolveWorldContentMock, summarizeWorldContentMock } = vi.hoisted(() => ({
  resolveWorldContentMock: vi.fn(),
  summarizeWorldContentMock: vi.fn()
}))

vi.mock('../../../../server/utils/world-content-runtime', () => ({
  resolveWorldContent: resolveWorldContentMock,
  summarizeWorldContent: summarizeWorldContentMock
}))

vi.hoisted(() => Object.assign(globalThis as any, {
  defineEventHandler: (handler: any) => handler,
  getRouterParam: (event: any, name: string) => event?.context?.params?.[name],
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const { default: handler } = await import('../../../../server/api/worlds/[id]/content.get')

const WORLD_ID = '5'

function principal(worldCaps: Record<string, WorldCapability[]>): Principal {
  return {
    accountId: 'acct-1',
    accountLookupKeys: ['acct-1'],
    platformCapabilities: new Set(),
    worldCapabilities: new Map(Object.entries(worldCaps).map(([world, caps]) => [world, new Set(caps)]))
  }
}

function event(p: Principal | null, worldId: string = WORLD_ID) {
  return { context: { params: { id: worldId }, principal: p } } as any
}

beforeEach(() => {
  resolveWorldContentMock.mockReset().mockResolvedValue({ worldId: WORLD_ID, packs: [], entries: [], byEntityType: {} })
  summarizeWorldContentMock.mockReset().mockReturnValue({ worldId: WORLD_ID, packs: [], totalEntries: 0, byEntityType: {} })
})

describe('GET /api/worlds/:id/content -- authorization boundary', () => {
  it('unauthenticated caller: 401, no backend resolution attempted', async () => {
    await expect(handler(event(null))).rejects.toMatchObject({ statusCode: 401 })
    expect(resolveWorldContentMock).not.toHaveBeenCalled()
  })

  it('authenticated nonmember: 403, no backend resolution attempted', async () => {
    const p = principal({})
    await expect(handler(event(p))).rejects.toMatchObject({ statusCode: 403 })
    expect(resolveWorldContentMock).not.toHaveBeenCalled()
  })

  it('member of a DIFFERENT World only: 403 for this World', async () => {
    const p = principal({ '999': ['world.read'] })
    await expect(handler(event(p, WORLD_ID))).rejects.toMatchObject({ statusCode: 403 })
    expect(resolveWorldContentMock).not.toHaveBeenCalled()
  })

  it('authorized member: request proceeds, existing response shape intact', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    const result = await handler(event(p))
    expect(resolveWorldContentMock).toHaveBeenCalledWith(WORLD_ID)
    expect(result).toEqual({ worldId: WORLD_ID, packs: [], totalEntries: 0, byEntityType: {} })
  })
})
