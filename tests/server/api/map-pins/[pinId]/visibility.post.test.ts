// POST /api/map-pins/:pinId/visibility -- Player World Map pass. The GM
// pin visibility control. Mirrors
// tests/server/api/map-pins/[pinId]/index.patch.test.ts's own routing
// shape (pin -> map -> World, via sequential directusServiceRequest
// calls), but exercises the REAL `requireMapVisibilityWriteAccess` (not
// mocked) so the Owner/GM-only write-authority boundary -- deliberately
// narrower than index.patch.ts's own `world.map.edit` gate, see this
// route's own header -- is genuinely proven, not just assumed.
// `setPinVisibility`/`broadcastMapVisibilityChanged` are mocked so this
// file stays about routing/authorization, matching index.patch.test.ts's
// own convention of mocking `updatePin`.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import type { Principal, WorldCapability } from '../../../../../server/utils/authorization'

const { directusServiceRequestMock } = vi.hoisted(() => ({
  directusServiceRequestMock: vi.fn()
}))

vi.mock('../../../../../server/utils/directus', () => ({
  directusServiceRequest: directusServiceRequestMock
}))

const { setPinVisibilityMock } = vi.hoisted(() => ({
  setPinVisibilityMock: vi.fn()
}))

vi.mock('../../../../../server/utils/map-pins', () => ({
  setPinVisibility: setPinVisibilityMock
}))

const { broadcastMapVisibilityChangedMock } = vi.hoisted(() => ({
  broadcastMapVisibilityChangedMock: vi.fn()
}))

vi.mock('../../../../../server/utils/map-realtime-bridge', () => ({
  broadcastMapVisibilityChanged: broadcastMapVisibilityChangedMock
}))

vi.hoisted(() => Object.assign(globalThis as any, {
  defineEventHandler: (handler: any) => handler,
  getRouterParam: (event: any, name: string) => event?.context?.params?.[name],
  readBody: (event: any) => Promise.resolve(event?.context?.body || {}),
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const { default: handler } = await import('../../../../../server/api/map-pins/[pinId]/visibility.post')

const WORLD_ID = '5'
const MAP_ID = 'map-1'
const PIN_ID = 'pin-1'

function principal(worldCaps: Record<string, WorldCapability[]>): Principal {
  return {
    accountId: 'acct-1',
    accountLookupKeys: ['acct-1'],
    platformCapabilities: new Set(),
    worldCapabilities: new Map(Object.entries(worldCaps).map(([world, caps]) => [world, new Set(caps)]))
  }
}

function event(p: Principal | null, body: any = {}): H3Event {
  return { context: { params: { pinId: PIN_ID }, body, principal: p } } as unknown as H3Event
}

// Queues the three directusServiceRequest calls this route's own
// happy-path makes, in order: pin lookup, this route's own map lookup
// (for worldId), then requireMapVisibilityWriteAccess's internal
// loadMapVisibilityInfo (a DIFFERENT query shape -- filter-based, `data`
// as an array -- see map-visibility.ts's own `loadMapVisibilityInfo`).
function mockHappyPathLookups(mapOverrides: Record<string, unknown> = {}) {
  directusServiceRequestMock
    .mockResolvedValueOnce({ data: { id: PIN_ID, map_id: MAP_ID } })
    .mockResolvedValueOnce({ data: { id: MAP_ID, world: Number(WORLD_ID) } })
    .mockResolvedValueOnce({ data: [{ id: MAP_ID, world: Number(WORLD_ID), visibility: null, layer_visibility: null, ...mapOverrides }] })
}

beforeEach(() => {
  directusServiceRequestMock.mockReset()
  setPinVisibilityMock.mockReset().mockResolvedValue({ visibility: 'private' })
  broadcastMapVisibilityChangedMock.mockReset()
})

describe('POST /api/map-pins/:pinId/visibility', () => {
  it('missing pinId: 400', async () => {
    await expect(handler({ context: { params: {}, body: {}, principal: principal({}) } } as unknown as H3Event))
      .rejects.toMatchObject({ statusCode: 400 })
    expect(setPinVisibilityMock).not.toHaveBeenCalled()
  })

  it('pin does not exist: 404, nothing written', async () => {
    directusServiceRequestMock.mockResolvedValueOnce({ data: null })
    const p = principal({ [WORLD_ID]: ['world.character.edit_any'] })
    await expect(handler(event(p, { visibility: 'private' }))).rejects.toMatchObject({ statusCode: 404 })
    expect(setPinVisibilityMock).not.toHaveBeenCalled()
  })

  it('a Player (world.read only): 403 before any write, delegated entirely to requireMapVisibilityWriteAccess', async () => {
    mockHappyPathLookups()
    const p = principal({ [WORLD_ID]: ['world.read'] })
    await expect(handler(event(p, { visibility: 'private' }))).rejects.toMatchObject({ statusCode: 403 })
    expect(setPinVisibilityMock).not.toHaveBeenCalled()
    expect(broadcastMapVisibilityChangedMock).not.toHaveBeenCalled()
  })

  it('a Worldbuilder (world.map.edit, NOT world.character.edit_any): 403 -- narrower gate than the ordinary pin PATCH route uses', async () => {
    mockHappyPathLookups()
    const p = principal({ [WORLD_ID]: ['world.map.edit', 'world.scene.edit', 'world.read'] })
    await expect(handler(event(p, { visibility: 'private' }))).rejects.toMatchObject({ statusCode: 403 })
    expect(setPinVisibilityMock).not.toHaveBeenCalled()
  })

  it('rejects an invalid visibility value', async () => {
    mockHappyPathLookups()
    const p = principal({ [WORLD_ID]: ['world.character.edit_any'] })
    await expect(handler(event(p, { visibility: 'nonsense' }))).rejects.toMatchObject({ statusCode: 400 })
    expect(setPinVisibilityMock).not.toHaveBeenCalled()
  })

  it('Owner/GM sets the pin to GM-only, broadcasts a pins-scope signal, and reports the result', async () => {
    mockHappyPathLookups()
    const p = principal({ [WORLD_ID]: ['world.character.edit_any'] })

    const result = await handler(event(p, { visibility: 'private' }))

    expect(setPinVisibilityMock).toHaveBeenCalledWith(PIN_ID, 'private')
    expect(broadcastMapVisibilityChangedMock).toHaveBeenCalledWith(WORLD_ID, 'pins')
    expect(result).toEqual({ success: true, pinId: PIN_ID, visibility: 'private' })
  })

  it('a World A session cannot write visibility on a pin belonging to a World B map', async () => {
    directusServiceRequestMock
      .mockResolvedValueOnce({ data: { id: PIN_ID, map_id: MAP_ID } })
      .mockResolvedValueOnce({ data: { id: MAP_ID, world: 999 } })
    const p = principal({ [WORLD_ID]: ['world.character.edit_any'] })
    await expect(handler(event(p, { visibility: 'private' }))).rejects.toMatchObject({ statusCode: 403 })
    expect(setPinVisibilityMock).not.toHaveBeenCalled()
  })
})
