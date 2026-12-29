// The Map inspector summary route. Mechanical access is the sheet's own READ
// policy, applied before anything is assembled; a denied character answers the
// same 404 as a missing one.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import type { Principal, WorldCapability } from '../../../server/utils/authorization'

const m = vi.hoisted(() => ({ visibility: vi.fn(), summary: vi.fn() }))

vi.mock('../../../server/utils/character-assembly', () => ({ fetchCharacterVisibilityRecord: m.visibility }))
vi.mock('../../../server/utils/entity-factory', () => ({ dxFetch: vi.fn() }))
vi.mock('../../../server/utils/character-map-summary', () => ({ getCharacterMapSummary: m.summary }))
vi.hoisted(() => Object.assign(globalThis as Record<string, unknown>, {
  defineEventHandler: (handler: unknown) => handler,
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const { default: handler } = await import('../../../server/api/worlds/[id]/characters/[characterId]/summary.get')

const principal = (accountId: string, caps: WorldCapability[] = ['world.read']): Principal => ({
  accountId,
  accountLookupKeys: [accountId],
  platformCapabilities: new Set(),
  worldCapabilities: new Map([['5', new Set(caps)]])
})
const event = (p: Principal | null) => ({ context: { principal: p, params: { id: '5', characterId: '9' } }, node: {} }) as unknown as H3Event
vi.mock('h3', async (importOriginal) => ({
  ...(await importOriginal<typeof import('h3')>()),
  getRouterParam: (e: { context: { params: Record<string, string> } }, name: string) => e.context.params[name]
}))

const record = (over: Record<string, unknown> = {}) => ({ worldId: '5', visibility: 'private', ownerAccountId: 'owner', entityType: 'pc', ...over })

beforeEach(() => {
  m.visibility.mockReset().mockResolvedValue(record())
  m.summary.mockReset().mockResolvedValue({ available: true, summary: { name: 'Yani' } })
})

describe('GET .../characters/:id/summary', () => {
  it('serves the owning Player', async () => {
    await expect(handler(event(principal('owner')))).resolves.toMatchObject({ available: true })
    expect(m.summary).toHaveBeenCalledWith('5', '9')
  })

  it('serves the GM (Owner/GM)', async () => {
    await expect(handler(event(principal('gm', ['world.read', 'world.character.edit_any'])))).resolves.toMatchObject({ available: true })
  })

  it('an unrelated Player gets a 404 for a private character and nothing is assembled', async () => {
    await expect(handler(event(principal('stranger')))).rejects.toMatchObject({ statusCode: 404 })
    expect(m.summary).not.toHaveBeenCalled()
  })

  it('a non-member is refused before the character is even looked up', async () => {
    await expect(handler(event(principal('outsider', [])))).rejects.toBeTruthy()
    expect(m.summary).not.toHaveBeenCalled()
  })

  it('no session is a 401', async () => {
    await expect(handler(event(null))).rejects.toMatchObject({ statusCode: 401 })
  })

  it('a character in another World is a 404', async () => {
    m.visibility.mockResolvedValue(null)
    await expect(handler(event(principal('owner')))).rejects.toMatchObject({ statusCode: 404 })
  })

  it('a persistence outage is a 503, never a 404 (an outage is not a deletion)', async () => {
    m.summary.mockResolvedValue({ available: false, reason: 'resource-persistence-unavailable' })
    await expect(handler(event(principal('owner')))).rejects.toMatchObject({ statusCode: 503 })
  })

  it('"not found" from the assembly is a 404', async () => {
    m.summary.mockResolvedValue({ available: false, reason: 'character-not-found' })
    await expect(handler(event(principal('owner')))).rejects.toMatchObject({ statusCode: 404 })
  })
})
