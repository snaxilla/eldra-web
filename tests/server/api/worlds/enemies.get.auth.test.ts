// World Read Authorization pass. GET /api/worlds/:id/enemies previously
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

const { getCatalogueBackedEnemyRowsMock } = vi.hoisted(() => ({
  getCatalogueBackedEnemyRowsMock: vi.fn()
}))

vi.mock('../../../../server/utils/catalogue-entity-bridge', () => ({
  getCatalogueBackedEnemyRows: getCatalogueBackedEnemyRowsMock,
  catalogueTemplateId: (packageId: string, slug: string) => `catalogue:${packageId}:${slug}`
}))

vi.hoisted(() => Object.assign(globalThis as any, {
  defineEventHandler: (handler: any) => handler,
  getRouterParam: (event: any, name: string) => event?.context?.params?.[name],
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const { default: handler } = await import('../../../../server/api/worlds/[id]/enemies.get')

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
  getCatalogueBackedEnemyRowsMock.mockReset().mockResolvedValue([])
})

describe('GET /api/worlds/:id/enemies -- authorization boundary', () => {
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
    expect(Array.isArray(result)).toBe(true)
    expect(directusServiceRequestMock).toHaveBeenCalled()
  })
})

describe('GET /api/worlds/:id/enemies -- per-record visibility', () => {
  function entityRow(overrides: Partial<{ id: number; visibility: string | null; owner_account_id: string | null }> = {}) {
    return { id: 1, title: 'Enemy', slug: 'enemy', entity_type: 'enemy', visibility: null, owner_account_id: null, ...overrides }
  }

  it('a private, unowned enemy (a GM-only secret monster) is excluded for a Player -- only the one list call runs, no statblock/actions/profile reads for it', async () => {
    const player = principal({ [WORLD_ID]: ['world.read'] })
    directusServiceRequestMock.mockResolvedValueOnce({
      data: [entityRow({ visibility: 'private', owner_account_id: null })]
    })

    const result: any[] = await handler(event(player))
    expect(result.find((r: any) => r.id === 1)).toBeUndefined()
    expect(directusServiceRequestMock).toHaveBeenCalledTimes(1)
  })

  it('the same private, unowned enemy IS included for Owner/GM', async () => {
    const gm = principal({ [WORLD_ID]: ['world.read', 'world.character.edit_any'] })
    directusServiceRequestMock
      .mockResolvedValueOnce({ data: [entityRow({ visibility: 'private', owner_account_id: null })] })
      .mockResolvedValueOnce({ data: [] }) // statblocks
      .mockResolvedValueOnce({ data: [] }) // actions
      .mockResolvedValueOnce({ data: [] }) // monster_profiles
      .mockResolvedValueOnce({ data: [] }) // block_instances

    const result: any[] = await handler(event(gm))
    expect(result.find((r: any) => r.id === 1)).toBeDefined()
  })
})
