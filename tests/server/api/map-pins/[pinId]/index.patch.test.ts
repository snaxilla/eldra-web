// READ-VISIBILITY POLICY pass, Round F follow-up correction. PATCH
// /api/map-pins/:pinId already derives the owning World from the pin's
// map and gates on `world.map.edit` (preserved, unchanged, re-verified
// here) -- these tests cover the NEW requirement that `principal` is
// forwarded to `updatePin`. The real rejection/filtering logic (new-link
// validation, untouched-link preservation) is covered directly, with a
// real Worldbuilder-vs-GM capability set, in
// tests/server/utils/map-pins-visibility.test.ts; `updatePin` is mocked
// here so this file stays about routing.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import type { Principal, WorldCapability } from '../../../../../server/utils/authorization'

const { directusServiceRequestMock } = vi.hoisted(() => ({
  directusServiceRequestMock: vi.fn()
}))

vi.mock('../../../../../server/utils/directus', () => ({
  directusServiceRequest: directusServiceRequestMock
}))

const { updatePinMock } = vi.hoisted(() => ({
  updatePinMock: vi.fn()
}))

vi.mock('../../../../../server/utils/map-pins', () => ({
  updatePin: updatePinMock
}))

// Universal Move tool -- this route previously had NO realtime broadcast
// at all (only visibility.post.ts did); mocked here (matching that file's
// own convention) so the new call can be asserted directly rather than
// relying on the real in-process bridge being a no-op with zero connected
// clients.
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

const { default: handler } = await import('../../../../../server/api/map-pins/[pinId]/index.patch')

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

beforeEach(() => {
  directusServiceRequestMock.mockReset()
  updatePinMock.mockReset().mockResolvedValue({ id: PIN_ID })
  broadcastMapVisibilityChangedMock.mockReset()
})

describe('PATCH /api/map-pins/:pinId -- authorization boundary preserved, principal forwarded', () => {
  it('unauthenticated caller: 401, updatePin never called', async () => {
    await expect(handler(event(null))).rejects.toMatchObject({ statusCode: 401 })
    expect(updatePinMock).not.toHaveBeenCalled()
  })

  it('pin does not exist: 404, updatePin never called', async () => {
    const p = principal({ [WORLD_ID]: ['world.map.edit'] })
    directusServiceRequestMock.mockResolvedValueOnce({ data: null })
    await expect(handler(event(p))).rejects.toMatchObject({ statusCode: 404 })
    expect(updatePinMock).not.toHaveBeenCalled()
  })

  it('authenticated, but lacking world.map.edit in the pin\'s own World: 403, updatePin never called', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    directusServiceRequestMock
      .mockResolvedValueOnce({ data: { id: PIN_ID, map_id: MAP_ID } })
      .mockResolvedValueOnce({ data: { id: MAP_ID, world: Number(WORLD_ID) } })
    await expect(handler(event(p))).rejects.toMatchObject({ statusCode: 403 })
    expect(updatePinMock).not.toHaveBeenCalled()
  })

  it('member of a DIFFERENT World holding world.map.edit only there: 403 (cross-World check preserved)', async () => {
    const p = principal({ '999': ['world.map.edit'] })
    directusServiceRequestMock
      .mockResolvedValueOnce({ data: { id: PIN_ID, map_id: MAP_ID } })
      .mockResolvedValueOnce({ data: { id: MAP_ID, world: Number(WORLD_ID) } })
    await expect(handler(event(p))).rejects.toMatchObject({ statusCode: 403 })
    expect(updatePinMock).not.toHaveBeenCalled()
  })

  it('authorized Worldbuilder: request proceeds, principal forwarded to updatePin', async () => {
    const p = principal({ [WORLD_ID]: ['world.map.edit'] })
    directusServiceRequestMock
      .mockResolvedValueOnce({ data: { id: PIN_ID, map_id: MAP_ID } })
      .mockResolvedValueOnce({ data: { id: MAP_ID, world: Number(WORLD_ID) } })

    await handler(event(p, { title: 'Renamed Pin' }))

    expect(updatePinMock).toHaveBeenCalledWith(
      PIN_ID,
      expect.objectContaining({ title: 'Renamed Pin' }),
      p,
      WORLD_ID
    )
  })

  // Custom Pin Artwork Sizing pass -- `undefined` (field absent from the
  // body) must stay `undefined` through to updatePin (leave the existing
  // override untouched), never coerced to `null` (which means "clear the
  // override") just because the body didn't mention it.
  it('omitting artworkAdjustment from the body leaves it undefined (untouched), not null', async () => {
    const p = principal({ [WORLD_ID]: ['world.map.edit'] })
    directusServiceRequestMock
      .mockResolvedValueOnce({ data: { id: PIN_ID, map_id: MAP_ID } })
      .mockResolvedValueOnce({ data: { id: MAP_ID, world: Number(WORLD_ID) } })

    await handler(event(p, { title: 'Renamed Pin' }))

    expect(updatePinMock).toHaveBeenCalledWith(
      PIN_ID,
      expect.objectContaining({ artworkAdjustment: undefined }),
      p,
      WORLD_ID
    )
  })

  it('an explicit null artworkAdjustment clears the override', async () => {
    const p = principal({ [WORLD_ID]: ['world.map.edit'] })
    directusServiceRequestMock
      .mockResolvedValueOnce({ data: { id: PIN_ID, map_id: MAP_ID } })
      .mockResolvedValueOnce({ data: { id: MAP_ID, world: Number(WORLD_ID) } })

    await handler(event(p, { artworkAdjustment: null }))

    expect(updatePinMock).toHaveBeenCalledWith(PIN_ID, expect.objectContaining({ artworkAdjustment: null }), p, WORLD_ID)
  })

  it('passes an object artworkAdjustment through to updatePin', async () => {
    const p = principal({ [WORLD_ID]: ['world.map.edit'] })
    directusServiceRequestMock
      .mockResolvedValueOnce({ data: { id: PIN_ID, map_id: MAP_ID } })
      .mockResolvedValueOnce({ data: { id: MAP_ID, world: Number(WORLD_ID) } })

    await handler(event(p, { artworkAdjustment: { zoom: 80, offsetX: -10, offsetY: 10, trim: false } }))

    expect(updatePinMock).toHaveBeenCalledWith(
      PIN_ID,
      expect.objectContaining({ artworkAdjustment: { zoom: 80, offsetX: -10, offsetY: 10, trim: false } }),
      p,
      WORLD_ID
    )
  })

  // Universal Move tool -- a pin move (or any other pin edit) must reach
  // another authorized viewer's own map in realtime, the same way Label/
  // Road moves already do via the layer-objects PATCH route's own
  // broadcast. Scope is 'pins', matching visibility.post.ts's existing,
  // already-wired scope -- the client's resolveMapVisibilityRefetchPlan
  // already knows how to handle it.
  it('a successful update broadcasts a "pins" scope realtime invalidation for this pin\'s World', async () => {
    const p = principal({ [WORLD_ID]: ['world.map.edit'] })
    directusServiceRequestMock
      .mockResolvedValueOnce({ data: { id: PIN_ID, map_id: MAP_ID } })
      .mockResolvedValueOnce({ data: { id: MAP_ID, world: Number(WORLD_ID) } })

    await handler(event(p, { x: 120, y: 80 }))

    expect(broadcastMapVisibilityChangedMock).toHaveBeenCalledWith(WORLD_ID, 'pins')
  })

  it('a failed update never broadcasts', async () => {
    const p = principal({ [WORLD_ID]: ['world.map.edit'] })
    directusServiceRequestMock
      .mockResolvedValueOnce({ data: { id: PIN_ID, map_id: MAP_ID } })
      .mockResolvedValueOnce({ data: { id: MAP_ID, world: Number(WORLD_ID) } })
    updatePinMock.mockRejectedValueOnce(new Error('db error'))

    await expect(handler(event(p, { x: 120, y: 80 }))).rejects.toThrow()
    expect(broadcastMapVisibilityChangedMock).not.toHaveBeenCalled()
  })

  it('updatePin\'s own rejection (unreadable re-linked entity) propagates through the route unchanged', async () => {
    const p = principal({ [WORLD_ID]: ['world.map.edit'] })
    directusServiceRequestMock
      .mockResolvedValueOnce({ data: { id: PIN_ID, map_id: MAP_ID } })
      .mockResolvedValueOnce({ data: { id: MAP_ID, world: Number(WORLD_ID) } })
    updatePinMock.mockRejectedValueOnce(Object.assign(new Error('Entity not found in this world'), { statusCode: 404 }))

    await expect(handler(event(p, { entityId: 999 })))
      .rejects.toMatchObject({ statusCode: 404 })
  })
})
