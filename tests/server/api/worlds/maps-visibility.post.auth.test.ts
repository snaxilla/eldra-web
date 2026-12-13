// GM Visibility Controls pass. POST /api/worlds/:id/maps/:mapId/visibility
// sets the whole map's "Visible to players"/"GM only" state. Gated at
// Owner/GM (requireMapVisibilityWriteAccess), mocked wholesale here --
// its own policy (incl. "Worldbuilder is not enough") is covered by
// tests/server/utils/map-visibility.test.ts; this file is about the
// route's own body validation and wiring.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'

const { requireMapVisibilityWriteAccessMock } = vi.hoisted(() => ({
  requireMapVisibilityWriteAccessMock: vi.fn()
}))

vi.mock('../../../../server/utils/map-visibility', () => ({
  requireMapVisibilityWriteAccess: requireMapVisibilityWriteAccessMock
}))

const { setMapVisibilityMock } = vi.hoisted(() => ({
  setMapVisibilityMock: vi.fn()
}))

vi.mock('../../../../server/utils/map-data', () => ({
  setMapVisibility: setMapVisibilityMock
}))

const { broadcastMapVisibilityChangedMock } = vi.hoisted(() => ({
  broadcastMapVisibilityChangedMock: vi.fn()
}))

vi.mock('../../../../server/utils/map-realtime-bridge', () => ({
  broadcastMapVisibilityChanged: broadcastMapVisibilityChangedMock
}))

vi.hoisted(() => Object.assign(globalThis as any, {
  defineEventHandler: (handler: any) => handler,
  getRouterParam: (event: any, name: string) => event?.context?.params?.[name],
  readBody: (event: any) => Promise.resolve(event?.context?.body),
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const { default: handler } = await import('../../../../server/api/worlds/[id]/maps/[mapId]/visibility.post')

const WORLD_ID = '5'
const MAP_ID = 'map-1'

function event(worldId: string | undefined, mapId: string | undefined, body: unknown): H3Event {
  return { context: { params: { id: worldId, mapId }, principal: { accountId: 'acct-gm' }, body } } as unknown as H3Event
}

beforeEach(() => {
  requireMapVisibilityWriteAccessMock.mockReset().mockResolvedValue({
    id: MAP_ID,
    worldId: WORLD_ID,
    visibility: null,
    layerVisibility: null
  })
  setMapVisibilityMock.mockReset().mockImplementation(async (_mapId: string, visibility: string) => ({ visibility }))
  broadcastMapVisibilityChangedMock.mockReset()
})

describe('POST /api/worlds/:id/maps/:mapId/visibility', () => {
  it('missing world id or map id: 400, no write attempted', async () => {
    await expect(handler(event(undefined, MAP_ID, { visibility: 'private' }))).rejects.toMatchObject({ statusCode: 400 })
    expect(requireMapVisibilityWriteAccessMock).not.toHaveBeenCalled()
  })

  it('delegates the authorization decision entirely to requireMapVisibilityWriteAccess', async () => {
    requireMapVisibilityWriteAccessMock.mockRejectedValueOnce(Object.assign(new Error('Missing capability'), { statusCode: 403 }))
    await expect(handler(event(WORLD_ID, MAP_ID, { visibility: 'private' }))).rejects.toMatchObject({ statusCode: 403 })
    expect(setMapVisibilityMock).not.toHaveBeenCalled()
  })

  it("rejects a value that is not 'world' or 'private' -- no write attempted", async () => {
    await expect(handler(event(WORLD_ID, MAP_ID, { visibility: 'public' }))).rejects.toMatchObject({ statusCode: 400 })
    expect(setMapVisibilityMock).not.toHaveBeenCalled()
  })

  it('rejects a missing visibility value', async () => {
    await expect(handler(event(WORLD_ID, MAP_ID, {}))).rejects.toMatchObject({ statusCode: 400 })
    expect(setMapVisibilityMock).not.toHaveBeenCalled()
  })

  it("writes 'private' (GM only), broadcasts a map-scope live-update signal, and reports it back", async () => {
    const result = await handler(event(WORLD_ID, MAP_ID, { visibility: 'private' }))
    expect(setMapVisibilityMock).toHaveBeenCalledWith(MAP_ID, 'private')
    expect(broadcastMapVisibilityChangedMock).toHaveBeenCalledWith(WORLD_ID, 'map')
    expect(result).toEqual({ success: true, mapId: MAP_ID, visibility: 'private' })
  })

  it('a rejected authorization check never broadcasts', async () => {
    requireMapVisibilityWriteAccessMock.mockRejectedValueOnce(Object.assign(new Error('Missing capability'), { statusCode: 403 }))
    await expect(handler(event(WORLD_ID, MAP_ID, { visibility: 'private' }))).rejects.toMatchObject({ statusCode: 403 })
    expect(broadcastMapVisibilityChangedMock).not.toHaveBeenCalled()
  })

  it("writes 'world' (visible to players) and reports it back", async () => {
    const result = await handler(event(WORLD_ID, MAP_ID, { visibility: 'world' }))
    expect(setMapVisibilityMock).toHaveBeenCalledWith(MAP_ID, 'world')
    expect(result).toEqual({ success: true, mapId: MAP_ID, visibility: 'world' })
  })

  it('passes the route\'s own world id and map id to the authorization gate', async () => {
    await handler(event(WORLD_ID, MAP_ID, { visibility: 'world' }))
    expect(requireMapVisibilityWriteAccessMock).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'acct-gm' }),
      WORLD_ID,
      MAP_ID
    )
  })
})
