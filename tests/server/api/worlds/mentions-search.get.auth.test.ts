// World Read Authorization pass. GET /api/worlds/:id/mentions/search
// previously called neither `requireCapability` nor read
// `event.context.principal` -- see entities.get.auth.test.ts's own header
// for the shared rationale and the globalThis-shim technique this file
// reuses identically.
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

const { default: handler } = await import('../../../../server/api/worlds/[id]/mentions/search.get')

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

describe('GET /api/worlds/:id/mentions/search -- authorization boundary', () => {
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
    expect(result).toMatchObject({ mentions: [] })
    expect(directusServiceRequestMock).toHaveBeenCalled()
  })
})

describe('GET /api/worlds/:id/mentions/search -- per-record visibility', () => {
  it('a private entity owned by someone else never appears in mentions for a Player', async () => {
    const player = principal({ [WORLD_ID]: ['world.read'] })
    directusServiceRequestMock
      .mockResolvedValueOnce({ data: [{ id: 1, title: 'Secret Note', slug: 'secret-note', entity_type: 'location', visibility: 'private', owner_account_id: 'acct-someone-else' }] }) // entities
      .mockResolvedValueOnce({ data: [] }) // eras

    const result: any = await handler(event(player))
    expect(result.mentions.find((m: any) => m.title === 'Secret Note')).toBeUndefined()
  })

  it('a private timeline never appears in mentions for a Player, included for Owner/GM', async () => {
    const player = principal({ [WORLD_ID]: ['world.read'] })
    directusServiceRequestMock
      .mockResolvedValueOnce({ data: [] }) // entities
      .mockResolvedValueOnce({ data: [{ id: 't1', name: 'Secret History', slug: 'w5-secret-history', visibility: 'private' }] }) // eras

    const playerResult: any = await handler(event(player))
    expect(playerResult.mentions.find((m: any) => m.title === 'Secret History')).toBeUndefined()

    const gm = principal({ [WORLD_ID]: ['world.read', 'world.character.edit_any'] })
    directusServiceRequestMock
      .mockResolvedValueOnce({ data: [] }) // entities
      .mockResolvedValueOnce({ data: [{ id: 't1', name: 'Secret History', slug: 'w5-secret-history', visibility: 'private' }] }) // eras
      .mockResolvedValueOnce({ data: [] }) // events (era IS readable now, so this query runs)

    const gmResult: any = await handler(event(gm))
    expect(gmResult.mentions.find((m: any) => m.title === 'Secret History')).toBeDefined()
  })
})
