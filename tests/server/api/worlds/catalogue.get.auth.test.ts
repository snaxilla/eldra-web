// READ-VISIBILITY POLICY pass. GET /api/worlds/:id/catalogue previously
// called neither `requireCapability` nor read `event.context.principal`
// at all -- same gap, same fix. Also now passes `principal` through to
// `getWorldGameplayCatalogueWithHomebrewSpells` so its additive Homebrew
// -spell merge is visibility-filtered (covered directly in
// homebrew-spell-catalogue.test.ts; this file covers the route's own
// authorization boundary and that the principal is actually forwarded).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Principal, WorldCapability } from '../../../../server/utils/authorization'

const { getWorldGameplayCatalogueWithHomebrewSpellsMock } = vi.hoisted(() => ({
  getWorldGameplayCatalogueWithHomebrewSpellsMock: vi.fn()
}))

vi.mock('../../../../server/utils/homebrew-spell-catalogue', () => ({
  getWorldGameplayCatalogueWithHomebrewSpells: getWorldGameplayCatalogueWithHomebrewSpellsMock
}))

vi.hoisted(() => Object.assign(globalThis as any, {
  defineEventHandler: (handler: any) => handler,
  getRouterParam: (event: any, name: string) => event?.context?.params?.[name],
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const { default: handler } = await import('../../../../server/api/worlds/[id]/catalogue.get')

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
  getWorldGameplayCatalogueWithHomebrewSpellsMock.mockReset().mockResolvedValue({ spells: [], items: [] })
})

describe('GET /api/worlds/:id/catalogue -- authorization boundary', () => {
  it('unauthenticated caller: 401, no backend resolution attempted', async () => {
    await expect(handler(event(null))).rejects.toMatchObject({ statusCode: 401 })
    expect(getWorldGameplayCatalogueWithHomebrewSpellsMock).not.toHaveBeenCalled()
  })

  it('authenticated nonmember: 403, no backend resolution attempted', async () => {
    const p = principal({})
    await expect(handler(event(p))).rejects.toMatchObject({ statusCode: 403 })
    expect(getWorldGameplayCatalogueWithHomebrewSpellsMock).not.toHaveBeenCalled()
  })

  it('authorized member: request proceeds, principal forwarded for the Homebrew-spell visibility filter', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    const result = await handler(event(p))
    expect(getWorldGameplayCatalogueWithHomebrewSpellsMock).toHaveBeenCalledWith(WORLD_ID, p)
    expect(result).toEqual({ spells: [], items: [] })
  })
})
