// READ-VISIBILITY POLICY pass, Round F follow-up correction. POST
// /api/map-pins already derives the owning World from the map and gates
// on `world.map.edit` (preserved, unchanged, and re-verified here) --
// these tests cover the NEW requirement that `principal` is forwarded to
// `createPin` so a newly-linked entity this caller cannot read is
// rejected, and the response never previews one they may not see. The
// real rejection/filtering logic itself is covered directly (with a real
// Worldbuilder-vs-GM capability set, not mocked) in
// tests/server/utils/map-pins-visibility.test.ts; this file is the
// missing route-wiring half -- `createPin` is mocked here so these tests
// stay about routing (capability/cross-World checks, principal
// forwarding), not about re-proving the helper's own policy.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import type { Principal, WorldCapability } from '../../../../server/utils/authorization'

const { directusServiceRequestMock } = vi.hoisted(() => ({
  directusServiceRequestMock: vi.fn()
}))

vi.mock('../../../../server/utils/directus', () => ({
  directusServiceRequest: directusServiceRequestMock
}))

const { createPinMock } = vi.hoisted(() => ({
  createPinMock: vi.fn()
}))

vi.mock('../../../../server/utils/map-pins', () => ({
  createPin: createPinMock
}))

vi.hoisted(() => Object.assign(globalThis as any, {
  defineEventHandler: (handler: any) => handler,
  readBody: (event: any) => Promise.resolve(event?.context?.body || {}),
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const { default: handler } = await import('../../../../server/api/map-pins/index.post')

const WORLD_ID = '5'
const MAP_ID = 'map-1'

function principal(worldCaps: Record<string, WorldCapability[]>): Principal {
  return {
    accountId: 'acct-1',
    accountLookupKeys: ['acct-1'],
    platformCapabilities: new Set(),
    worldCapabilities: new Map(Object.entries(worldCaps).map(([world, caps]) => [world, new Set(caps)]))
  }
}

function event(p: Principal | null, body: any = { mapId: MAP_ID, x: 0, y: 0 }): H3Event {
  return { context: { body, principal: p } } as unknown as H3Event
}

beforeEach(() => {
  directusServiceRequestMock.mockReset()
  createPinMock.mockReset().mockResolvedValue({ id: '1' })
})

describe('POST /api/map-pins -- authorization boundary preserved, principal forwarded', () => {
  it('unauthenticated caller: 401, createPin never called', async () => {
    await expect(handler(event(null))).rejects.toMatchObject({ statusCode: 401 })
    expect(createPinMock).not.toHaveBeenCalled()
  })

  it('map does not exist: 404, createPin never called', async () => {
    const p = principal({ [WORLD_ID]: ['world.map.edit'] })
    directusServiceRequestMock.mockResolvedValueOnce({ data: null })
    await expect(handler(event(p))).rejects.toMatchObject({ statusCode: 404 })
    expect(createPinMock).not.toHaveBeenCalled()
  })

  it('authenticated, but lacking world.map.edit in the map\'s own World: 403, createPin never called', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] }) // a member, but no edit capability
    directusServiceRequestMock.mockResolvedValueOnce({ data: { id: MAP_ID, world: Number(WORLD_ID) } })
    await expect(handler(event(p))).rejects.toMatchObject({ statusCode: 403 })
    expect(createPinMock).not.toHaveBeenCalled()
  })

  it('member of a DIFFERENT World holding world.map.edit only there: 403 (cross-World check preserved)', async () => {
    const p = principal({ '999': ['world.map.edit'] })
    directusServiceRequestMock.mockResolvedValueOnce({ data: { id: MAP_ID, world: Number(WORLD_ID) } })
    await expect(handler(event(p))).rejects.toMatchObject({ statusCode: 403 })
    expect(createPinMock).not.toHaveBeenCalled()
  })

  it('authorized Worldbuilder: request proceeds, principal forwarded to createPin', async () => {
    const p = principal({ [WORLD_ID]: ['world.map.edit'] })
    directusServiceRequestMock.mockResolvedValueOnce({ data: { id: MAP_ID, world: Number(WORLD_ID) } })

    await handler(event(p, { mapId: MAP_ID, x: 1, y: 2, entityId: 42 }))

    expect(createPinMock).toHaveBeenCalledWith(
      expect.objectContaining({ mapId: MAP_ID, entityId: 42 }),
      p,
      WORLD_ID
    )
  })

  // Custom Pin Artwork Sizing pass -- shape-only here (an object passes
  // through, anything else becomes null); finite/bounded validation
  // happens inside createPin's own normalizeArtworkAdjustment, covered
  // separately in tests/server/utils/map-pins*.
  it('passes an object artworkAdjustment through to createPin', async () => {
    const p = principal({ [WORLD_ID]: ['world.map.edit'] })
    directusServiceRequestMock.mockResolvedValueOnce({ data: { id: MAP_ID, world: Number(WORLD_ID) } })

    await handler(event(p, { mapId: MAP_ID, x: 1, y: 2, artworkAdjustment: { zoom: 150, offsetX: 0, offsetY: 0, trim: true } }))

    expect(createPinMock).toHaveBeenCalledWith(
      expect.objectContaining({ artworkAdjustment: { zoom: 150, offsetX: 0, offsetY: 0, trim: true } }),
      p,
      WORLD_ID
    )
  })

  it('normalizes a non-object artworkAdjustment (and a missing one) to null', async () => {
    const p = principal({ [WORLD_ID]: ['world.map.edit'] })
    directusServiceRequestMock.mockResolvedValueOnce({ data: { id: MAP_ID, world: Number(WORLD_ID) } })

    await handler(event(p, { mapId: MAP_ID, x: 1, y: 2, artworkAdjustment: 'nope' }))

    expect(createPinMock).toHaveBeenCalledWith(expect.objectContaining({ artworkAdjustment: null }), p, WORLD_ID)
  })

  it('createPin\'s own rejection (unreadable linked entity) propagates through the route unchanged', async () => {
    const p = principal({ [WORLD_ID]: ['world.map.edit'] })
    directusServiceRequestMock.mockResolvedValueOnce({ data: { id: MAP_ID, world: Number(WORLD_ID) } })
    createPinMock.mockRejectedValueOnce(Object.assign(new Error('Entity not found in this world'), { statusCode: 404 }))

    await expect(handler(event(p, { mapId: MAP_ID, x: 0, y: 0, entityId: 999 })))
      .rejects.toMatchObject({ statusCode: 404 })
  })
})
