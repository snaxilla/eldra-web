// GM Visibility Controls pass. POST /api/worlds/:id/maps/:mapId/layer-visibility
// sets or clears ONE individual overlay/road's own visibility override,
// keyed by its objectId (never the shared Scene-layer bucket id -- see
// server/utils/map-visibility.ts's header). Gated the same as
// visibility.post.ts and for the identical reason (mocked wholesale
// here; its own policy is covered by map-visibility.test.ts).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'

const { requireMapVisibilityWriteAccessMock } = vi.hoisted(() => ({
  requireMapVisibilityWriteAccessMock: vi.fn()
}))

vi.mock('../../../../server/utils/map-visibility', () => ({
  requireMapVisibilityWriteAccess: requireMapVisibilityWriteAccessMock
}))

const { setMapLayerVisibilityMock } = vi.hoisted(() => ({
  setMapLayerVisibilityMock: vi.fn()
}))

vi.mock('../../../../server/utils/map-data', () => ({
  setMapLayerVisibility: setMapLayerVisibilityMock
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

const { default: handler } = await import('../../../../server/api/worlds/[id]/maps/[mapId]/layer-visibility.post')

const WORLD_ID = '5'
const MAP_ID = 'map-1'
const OBJECT_ID = 'overlay-obj-1'

function event(worldId: string | undefined, mapId: string | undefined, body: unknown): H3Event {
  return { context: { params: { id: worldId, mapId }, principal: { accountId: 'acct-gm' }, body } } as unknown as H3Event
}

const EXISTING_MAP_INFO = { id: MAP_ID, worldId: WORLD_ID, visibility: 'world', layerVisibility: { 'other-obj': 'private' } }

beforeEach(() => {
  requireMapVisibilityWriteAccessMock.mockReset().mockResolvedValue(EXISTING_MAP_INFO)
  setMapLayerVisibilityMock.mockReset().mockImplementation(
    async (_mapId: string, objectId: string, visibility: string | null, current: Record<string, unknown> | null) => {
      const source = current || {}
      const next =
        visibility === null
          ? Object.fromEntries(Object.entries(source).filter(([key]) => key !== objectId))
          : { ...source, [objectId]: visibility }
      return { layerVisibility: next }
    }
  )
  broadcastMapVisibilityChangedMock.mockReset()
})

describe('POST /api/worlds/:id/maps/:mapId/layer-visibility', () => {
  it('missing world id or map id: 400, no write attempted', async () => {
    await expect(
      handler(event(undefined, MAP_ID, { objectId: OBJECT_ID, visibility: 'private' }))
    ).rejects.toMatchObject({ statusCode: 400 })
    expect(requireMapVisibilityWriteAccessMock).not.toHaveBeenCalled()
  })

  it('delegates the authorization decision entirely to requireMapVisibilityWriteAccess', async () => {
    requireMapVisibilityWriteAccessMock.mockRejectedValueOnce(Object.assign(new Error('Missing capability'), { statusCode: 403 }))
    await expect(
      handler(event(WORLD_ID, MAP_ID, { objectId: OBJECT_ID, visibility: 'private' }))
    ).rejects.toMatchObject({ statusCode: 403 })
    expect(setMapLayerVisibilityMock).not.toHaveBeenCalled()
  })

  it('requires a non-empty objectId', async () => {
    await expect(handler(event(WORLD_ID, MAP_ID, { visibility: 'private' }))).rejects.toMatchObject({ statusCode: 400 })
    expect(setMapLayerVisibilityMock).not.toHaveBeenCalled()
  })

  it("rejects a visibility value that is not 'world'/'private'/null", async () => {
    await expect(
      handler(event(WORLD_ID, MAP_ID, { objectId: OBJECT_ID, visibility: 'public' }))
    ).rejects.toMatchObject({ statusCode: 400 })
    expect(setMapLayerVisibilityMock).not.toHaveBeenCalled()
  })

  it('sets an override keyed by the object\'s own id, merged against the map\'s current overrides, and broadcasts a layer-objects-scope signal', async () => {
    const result = await handler(event(WORLD_ID, MAP_ID, { objectId: OBJECT_ID, visibility: 'private' }))
    expect(setMapLayerVisibilityMock).toHaveBeenCalledWith(MAP_ID, OBJECT_ID, 'private', EXISTING_MAP_INFO.layerVisibility)
    expect(broadcastMapVisibilityChangedMock).toHaveBeenCalledWith(WORLD_ID, 'layer-objects')
    expect(result).toEqual({
      success: true,
      mapId: MAP_ID,
      objectId: OBJECT_ID,
      layerVisibility: { 'other-obj': 'private', [OBJECT_ID]: 'private' }
    })
  })

  it('a rejected authorization check never broadcasts', async () => {
    requireMapVisibilityWriteAccessMock.mockRejectedValueOnce(Object.assign(new Error('Missing capability'), { statusCode: 403 }))
    await expect(
      handler(event(WORLD_ID, MAP_ID, { objectId: OBJECT_ID, visibility: 'private' }))
    ).rejects.toMatchObject({ statusCode: 403 })
    expect(broadcastMapVisibilityChangedMock).not.toHaveBeenCalled()
  })

  it('a missing visibility (undefined) clears the override -- inherits the map again', async () => {
    requireMapVisibilityWriteAccessMock.mockResolvedValueOnce({
      ...EXISTING_MAP_INFO,
      layerVisibility: { [OBJECT_ID]: 'private', 'other-obj': 'private' }
    })

    const result = await handler(event(WORLD_ID, MAP_ID, { objectId: OBJECT_ID }))

    expect(setMapLayerVisibilityMock).toHaveBeenCalledWith(MAP_ID, OBJECT_ID, null, { [OBJECT_ID]: 'private', 'other-obj': 'private' })
    expect(result.layerVisibility).toEqual({ 'other-obj': 'private' })
  })

  it('an explicit null visibility also clears the override', async () => {
    await handler(event(WORLD_ID, MAP_ID, { objectId: OBJECT_ID, visibility: null }))
    expect(setMapLayerVisibilityMock).toHaveBeenCalledWith(MAP_ID, OBJECT_ID, null, EXISTING_MAP_INFO.layerVisibility)
  })

  it('a different object\'s existing override is untouched by this object\'s own write', async () => {
    const result = await handler(event(WORLD_ID, MAP_ID, { objectId: OBJECT_ID, visibility: 'world' }))
    expect((result.layerVisibility as Record<string, unknown>)['other-obj']).toBe('private')
  })

  // Shared Text layer visibility pass. This route already accepts ANY
  // string as `objectId` -- it is just a key into the generic
  // `layer_visibility` JSON blob, with no validation that it corresponds
  // to a real object. That means a GM can ALREADY hide/reveal the whole
  // shared Scene-layer bucket ('labels'/'image-overlays'/'roads') through
  // this exact, pre-existing route, with no new write-side code -- the
  // read side (layer-objects/index.get.ts) simply never consulted that
  // key until this pass. Confirms the write + invalidation half of "wire
  // the new layer into the existing mechanism" needed no changes at all.
  it('setting the shared "labels" bucket key hides the whole Text layer and still broadcasts the existing invalidation signal', async () => {
    const result = await handler(event(WORLD_ID, MAP_ID, { objectId: 'labels', visibility: 'private' }))
    expect(setMapLayerVisibilityMock).toHaveBeenCalledWith(MAP_ID, 'labels', 'private', EXISTING_MAP_INFO.layerVisibility)
    expect(broadcastMapVisibilityChangedMock).toHaveBeenCalledWith(WORLD_ID, 'layer-objects')
    expect(result.layerVisibility).toEqual({ 'other-obj': 'private', labels: 'private' })
  })
})
