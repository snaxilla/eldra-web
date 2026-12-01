// READ-VISIBILITY POLICY pass, Round F boundary-review correction. Item 2
// explicitly asked for a test of "the endpoint wiring AND the filtering
// helper -- not only the helper with a manually supplied principal."
// catalogue.get.auth.test.ts already covers wiring (principal forwarded)
// but MOCKS homebrew-spell-catalogue.ts entirely, so it cannot catch a
// regression inside the real filtering logic itself when driven through
// the actual route. This file is the missing half: the REAL route handler
// and the REAL homebrew-spell-catalogue module, with only the two genuine
// I/O boundaries mocked (directusServiceRequest, world-content-runtime's
// resolveWorldContent) -- the same mocking shape
// tests/server/utils/homebrew-spell-catalogue.test.ts itself uses.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Principal, WorldCapability } from '../../../../server/utils/authorization'

const { resolveWorldContentMock, directusServiceRequestMock } = vi.hoisted(() => ({
  resolveWorldContentMock: vi.fn(),
  directusServiceRequestMock: vi.fn()
}))

vi.mock('../../../../server/utils/world-content-runtime', async () => {
  const actual = await vi.importActual<typeof import('../../../../server/utils/world-content-runtime')>(
    '../../../../server/utils/world-content-runtime'
  )
  return {
    ...actual,
    resolveWorldContent: resolveWorldContentMock
  }
})

vi.mock('../../../../server/utils/directus', () => ({
  directusServiceRequest: directusServiceRequestMock
}))

vi.hoisted(() => Object.assign(globalThis as any, {
  defineEventHandler: (handler: any) => handler,
  getRouterParam: (event: any, name: string) => event?.context?.params?.[name],
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const { default: handler } = await import('../../../../server/api/worlds/[id]/catalogue.get')

const WORLD_ID = '5'

function principal(accountId: string, worldCaps: Record<string, WorldCapability[]>): Principal {
  return {
    accountId,
    accountLookupKeys: [accountId],
    platformCapabilities: new Set(),
    worldCapabilities: new Map(Object.entries(worldCaps).map(([world, caps]) => [world, new Set(caps)]))
  }
}

function event(p: Principal | null, worldId: string = WORLD_ID) {
  return { context: { params: { id: worldId }, principal: p } } as any
}

function homebrewRow(overrides: Partial<{
  id: number
  title: string
  slug: string
  world_id: number
  entity_type: string
  system_key: string
  visibility: string | null
  owner_account_id: string | null
}> = {}) {
  return {
    id: 90,
    title: 'A Private Homebrew Spell',
    slug: 'a-private-homebrew-spell',
    world_id: 5,
    entity_type: 'spell',
    system_key: 'dnd5e',
    visibility: 'private',
    owner_account_id: 'acct-someone-else',
    ...overrides
  }
}

function mockEntitiesStore(rows: any[]) {
  directusServiceRequestMock.mockImplementation(async (path: string, options: any = {}) => {
    if (path === '/items/entities' && (options.method || 'GET') === 'GET') {
      const and: any[] = options.query?.filter?._and || []
      const worldFilter = and.find((f: any) => f.world_id)
      const typeFilter = and.find((f: any) => f.entity_type)
      const worldId = worldFilter?.world_id?._eq
      const entityType = typeFilter?.entity_type?._eq

      return {
        data: rows.filter((row) =>
          String(row.world_id) === String(worldId) && row.entity_type === entityType
        )
      }
    }

    return { data: [] }
  })
}

beforeEach(() => {
  resolveWorldContentMock.mockReset().mockResolvedValue({ worldId: WORLD_ID, packs: [], entries: [], byEntityType: {} })
  directusServiceRequestMock.mockReset()
})

describe('GET /api/worlds/:id/catalogue -- real end-to-end visibility filtering (not mocked away)', () => {
  it('a private Homebrew spell owned by someone else never reaches an ordinary Player, through the real route and the real filtering module', async () => {
    mockEntitiesStore([homebrewRow()])
    const player = principal('acct-1', { [WORLD_ID]: ['world.read', 'world.character.edit_own'] })

    const result: any = await handler(event(player))

    expect(result.spells).toEqual([])
  })

  it('the SAME private Homebrew spell IS returned to the World Owner/GM, through the real route and the real filtering module', async () => {
    mockEntitiesStore([homebrewRow()])
    const gm = principal('acct-gm', { [WORLD_ID]: ['world.read', 'world.character.edit_any'] })

    const result: any = await handler(event(gm))

    expect(result.spells).toHaveLength(1)
    expect(result.spells[0].title).toBe('A Private Homebrew Spell')
  })

  it('a world-visible Homebrew spell reaches every member, including Observer, through the real route', async () => {
    mockEntitiesStore([homebrewRow({ visibility: 'world', owner_account_id: null })])
    const observer = principal('acct-1', { [WORLD_ID]: ['world.read'] })

    const result: any = await handler(event(observer))

    expect(result.spells).toHaveLength(1)
  })
})
