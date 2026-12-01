// World Read Authorization pass. GET /api/worlds/:id/timelines previously
// called neither `requireCapability` nor read `event.context.principal` --
// see entities.get.auth.test.ts's own header for the shared rationale and
// the globalThis-shim technique this file reuses identically.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import type { Principal, WorldCapability } from '../../../../server/utils/authorization'

const { directusServiceRequestMock } = vi.hoisted(() => ({
  directusServiceRequestMock: vi.fn()
}))

vi.mock('../../../../server/utils/directus', () => ({
  directusServiceRequest: directusServiceRequestMock
}))

vi.hoisted(() => Object.assign(globalThis as any, {
  defineEventHandler: (handler: any) => handler,
  getRouterParam: (event: any, name: string) => event?.context?.params?.[name],
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const { default: handler } = await import('../../../../server/api/worlds/[id]/timelines/index.get')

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
  return { context: { params: { id: worldId }, principal: p } } as unknown as H3Event
}

beforeEach(() => {
  directusServiceRequestMock.mockReset().mockResolvedValue({ data: [] })
})

describe('GET /api/worlds/:id/timelines -- authorization boundary', () => {
  it('unauthenticated caller: 401, no backend read attempted', async () => {
    await expect(handler(event(null))).rejects.toMatchObject({ statusCode: 401 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('authenticated nonmember: 403, no backend read attempted', async () => {
    const p = principal({})
    await expect(handler(event(p))).rejects.toMatchObject({ statusCode: 403 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('member of a DIFFERENT World only: 403 for this World', async () => {
    const p = principal({ '999': ['world.read'] })
    await expect(handler(event(p, WORLD_ID))).rejects.toMatchObject({ statusCode: 403 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('authorized member: request proceeds, existing response shape intact', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    const result = await handler(event(p))
    expect(result).toMatchObject({ timelines: [] })
    expect(directusServiceRequestMock).toHaveBeenCalled()
  })
})

describe('GET /api/worlds/:id/timelines -- per-record visibility', () => {
  it('a private timeline (eras have no ownership concept -- Owner/GM only) is excluded for a Player', async () => {
    const player = principal({ [WORLD_ID]: ['world.read'] })
    directusServiceRequestMock.mockResolvedValueOnce({
      data: [{ id: 't1', name: 'Secret History', slug: 'w5-secret-history', visibility: 'private' }]
    })

    const result: any = await handler(event(player))
    expect(result.timelines).toHaveLength(0)
  })

  it('the same private timeline IS included for Owner/GM', async () => {
    const gm = principal({ [WORLD_ID]: ['world.read', 'world.character.edit_any'] })
    directusServiceRequestMock.mockResolvedValueOnce({
      data: [{ id: 't1', name: 'Secret History', slug: 'w5-secret-history', visibility: 'private' }]
    })

    const result: any = await handler(event(gm))
    expect(result.timelines).toHaveLength(1)
    expect(result.timelines[0].title).toBe('Secret History')
  })

  it('a timeline with no own ownership field cannot be made readable by world.entity.edit alone', async () => {
    const worldbuilder = principal({ [WORLD_ID]: ['world.read', 'world.entity.edit'] })
    directusServiceRequestMock.mockResolvedValueOnce({
      data: [{ id: 't1', name: 'Secret History', slug: 'w5-secret-history', visibility: 'private' }]
    })

    const result: any = await handler(event(worldbuilder))
    expect(result.timelines).toHaveLength(0)
  })
})
