// READ-VISIBILITY POLICY pass. GET /api/map-pins carries no World id in
// its own URL -- tracing confirmed it previously derived no World at all
// (no requireCapability, no principal read, no map-ownership lookup).
// These tests cover the derived-World authorization this pass adds.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import type { Principal, WorldCapability } from '../../../server/utils/authorization'

// Stack storage is part of every layer read. These tests are about the
// authorization rules, not storage, so a working in-memory store (a successful
// read that finds no stack row => legacy default stack) stands in. Storage
// FAILURE is covered by maps-layer-stack.failclosed.test.ts.
import { __setMapLayerStackStoreForTesting, createInMemoryMapLayerStackStore } from '../../../server/utils/map-layer-stack-atomic'
beforeEach(() => { __setMapLayerStackStoreForTesting(createInMemoryMapLayerStackStore()) })


const { directusServiceRequestMock } = vi.hoisted(() => ({
  directusServiceRequestMock: vi.fn()
}))

vi.mock('../../../server/utils/directus', () => ({
  directusServiceRequest: directusServiceRequestMock
}))

const { listPinsForMapMock } = vi.hoisted(() => ({
  listPinsForMapMock: vi.fn()
}))

vi.mock('../../../server/utils/map-pins', () => ({
  listPinsForMap: listPinsForMapMock
}))

vi.hoisted(() => Object.assign(globalThis as any, {
  defineEventHandler: (handler: any) => handler,
  getQuery: (event: any) => event?.context?.query || {},
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const { default: handler } = await import('../../../server/api/map-pins/index.get')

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

function event(p: Principal | null, mapId: string = MAP_ID): H3Event {
  return { context: { query: { mapId }, principal: p } } as unknown as H3Event
}

beforeEach(() => {
  directusServiceRequestMock.mockReset()
  listPinsForMapMock.mockReset().mockResolvedValue([])
})

describe('GET /api/map-pins -- derived-World authorization boundary', () => {
  it('unauthenticated caller: 401, no backend read attempted', async () => {
    await expect(handler(event(null))).rejects.toMatchObject({ statusCode: 401 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
    expect(listPinsForMapMock).not.toHaveBeenCalled()
  })

  it('map does not exist: 404', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    directusServiceRequestMock.mockResolvedValueOnce({ data: [] })
    await expect(handler(event(p))).rejects.toMatchObject({ statusCode: 404 })
    expect(listPinsForMapMock).not.toHaveBeenCalled()
  })

  it('authenticated, but not a member of the map\'s OWN World: 403, pins never read', async () => {
    const p = principal({ '999': ['world.read'] }) // member elsewhere, not of the map's World
    directusServiceRequestMock.mockResolvedValueOnce({ data: [{ id: MAP_ID, world: Number(WORLD_ID) }] })
    await expect(handler(event(p))).rejects.toMatchObject({ statusCode: 403 })
    expect(listPinsForMapMock).not.toHaveBeenCalled()
  })

  it('authorized member of the map\'s World: request proceeds, principal AND the map\'s own MapVisibilityInfo forwarded (for the linked-entity filter and, as of the Player World Map pass, the pin\'s-own-visibility filter)', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    directusServiceRequestMock.mockResolvedValueOnce({ data: [{ id: MAP_ID, world: Number(WORLD_ID) }] })
    await expect(handler(event(p))).resolves.toEqual([])
    expect(listPinsForMapMock).toHaveBeenCalledWith(MAP_ID, p, {
      id: MAP_ID,
      worldId: WORLD_ID,
      visibility: undefined,
      layerVisibility: null,
      pinDefaultVisibility: null
    })
  })
})
