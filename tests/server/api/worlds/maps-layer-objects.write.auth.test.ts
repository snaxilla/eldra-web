// Text/Labels layer pass. Covers the write side of
// /api/worlds/:id/maps/:mapId/layer-objects: the pre-existing
// cross-World write gap (requireMapSceneWriteAccess, added alongside
// Labels but closing the gap for every object type), the new realtime
// broadcast on every successful write, and server-side validation for
// the 'label' object type specifically (image-overlay/road stay
// unvalidated, by design -- see map-label-validation.ts's own header).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import type { Principal, WorldCapability } from '../../../../server/utils/authorization'

// Stack storage is part of every layer read. These tests are about the
// authorization rules, not storage, so a working in-memory store (a successful
// read that finds no stack row => legacy default stack) stands in. Storage
// FAILURE is covered by maps-layer-stack.failclosed.test.ts.
import { __setMapLayerStackStoreForTesting, createInMemoryMapLayerStackStore } from '../../../../server/utils/map-layer-stack-atomic'
beforeEach(() => { __setMapLayerStackStoreForTesting(createInMemoryMapLayerStackStore()) })


const { directusServiceRequestMock } = vi.hoisted(() => ({
  directusServiceRequestMock: vi.fn()
}))

vi.mock('../../../../server/utils/directus', () => ({
  directusServiceRequest: directusServiceRequestMock
}))

const { createLayerObjectMock, updateLayerObjectMock, deleteLayerObjectMock, getLayerObjectMock } = vi.hoisted(() => ({
  createLayerObjectMock: vi.fn(),
  updateLayerObjectMock: vi.fn(),
  deleteLayerObjectMock: vi.fn(),
  getLayerObjectMock: vi.fn()
}))

vi.mock('../../../../server/utils/scene-layer-objects', () => ({
  createLayerObject: createLayerObjectMock,
  updateLayerObject: updateLayerObjectMock,
  deleteLayerObject: deleteLayerObjectMock,
  getLayerObject: getLayerObjectMock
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
  readBody: (event: any) => Promise.resolve(event?.context?.body ?? {}),
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const { default: postHandler } = await import('../../../../server/api/worlds/[id]/maps/[mapId]/layer-objects/index.post')
const { default: patchHandler } = await import('../../../../server/api/worlds/[id]/maps/[mapId]/layer-objects/[objectId].patch')
const { default: deleteHandler } = await import('../../../../server/api/worlds/[id]/maps/[mapId]/layer-objects/[objectId].delete')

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

function event(p: Principal | null, body: any, mapId: string = MAP_ID, objectId?: string): H3Event {
  return {
    context: { params: { id: WORLD_ID, mapId, objectId }, principal: p, body }
  } as unknown as H3Event
}

beforeEach(() => {
  directusServiceRequestMock.mockReset()
  createLayerObjectMock.mockReset().mockImplementation(async (_mapId, _layerId, object) => object)
  updateLayerObjectMock.mockReset().mockImplementation(async (_mapId, _objectId, patch) => patch)
  deleteLayerObjectMock.mockReset()
  getLayerObjectMock.mockReset()
  broadcastMapVisibilityChangedMock.mockReset()
})

function mockMapRow(worldId: number | string = Number(WORLD_ID)) {
  directusServiceRequestMock.mockResolvedValueOnce({ data: [{ id: MAP_ID, world: worldId }] })
}

describe('POST /api/worlds/:id/maps/:mapId/layer-objects -- write authorization', () => {
  it('unauthenticated: 401, nothing created', async () => {
    await expect(postHandler(event(null, { layerId: 'labels', object: {} }))).rejects.toMatchObject({ statusCode: 401 })
    expect(createLayerObjectMock).not.toHaveBeenCalled()
  })

  it('authenticated but lacking world.scene.edit: 403, nothing created, no backend read attempted', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    await expect(postHandler(event(p, { layerId: 'labels', object: {} }))).rejects.toMatchObject({ statusCode: 403 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
    expect(createLayerObjectMock).not.toHaveBeenCalled()
  })

  it('holds world.scene.edit in a DIFFERENT World than the target map: 404, nothing created', async () => {
    const p = principal({ [WORLD_ID]: ['world.read', 'world.scene.edit'] })
    mockMapRow(999)
    await expect(postHandler(event(p, { layerId: 'labels', object: { objectId: 'x', objectType: 'pin' } })))
      .rejects.toMatchObject({ statusCode: 404 })
    expect(createLayerObjectMock).not.toHaveBeenCalled()
  })

  it('authorized create broadcasts a layer-objects realtime signal', async () => {
    const p = principal({ [WORLD_ID]: ['world.read', 'world.scene.edit'] })
    mockMapRow()
    await postHandler(event(p, {
      layerId: 'roads',
      object: { objectId: 'road-1', objectType: 'road', properties: {}, style: {} }
    }))
    expect(createLayerObjectMock).toHaveBeenCalledTimes(1)
    expect(broadcastMapVisibilityChangedMock).toHaveBeenCalledWith(WORLD_ID, 'layer-objects')
  })

  it('roads (not yet server-validated) are still created exactly as before', async () => {
    const p = principal({ [WORLD_ID]: ['world.read', 'world.scene.edit'] })
    mockMapRow()
    const road = { objectId: 'road-1', objectType: 'road', properties: { anything: 'goes' }, style: { whatever: 123456 } }
    await postHandler(event(p, { layerId: 'roads', object: road }))
    expect(createLayerObjectMock).toHaveBeenCalledWith(MAP_ID, 'roads', road)
  })

  const FILE = '0f8a6c1e-7d3b-4a52-9c1e-2b6f5a8d9e01'
  const overlay = (extra: Record<string, unknown> = {}) => ({
    objectId: 'overlay-1',
    objectType: 'image-overlay',
    geometry: { type: 'rect', coordinates: { x: 10, y: 20, width: 300, height: 150 } },
    properties: { imageFileId: FILE, imageUrl: 'https://evil.example/x.svg', html: '<script>1</script>' },
    style: { opacity: 7 },
    ...extra
  })

  it('image overlays: only a media FILE REFERENCE persists -- arbitrary URLs/HTML are dropped and opacity is clamped', async () => {
    const p = principal({ [WORLD_ID]: ['world.read', 'world.scene.edit'] })
    mockMapRow()
    await postHandler(event(p, { layerId: 'image-overlays', object: overlay() }))
    const created = createLayerObjectMock.mock.calls[0][2]
    expect(created.properties).toEqual({ imageFileId: FILE })
    expect(created.style.opacity).toBe(1)
    expect(created.geometry.coordinates).toEqual({ x: 10, y: 20, width: 300, height: 150 })
  })

  it('image overlays: a missing/non-uuid file reference or a degenerate rect is a 400, nothing created', async () => {
    const p = principal({ [WORLD_ID]: ['world.read', 'world.scene.edit'] })
    mockMapRow()
    await expect(postHandler(event(p, { layerId: 'image-overlays', object: overlay({ properties: { imageUrl: 'https://x/y.png' } }) }))).rejects.toMatchObject({ statusCode: 400 })
    mockMapRow()
    await expect(postHandler(event(p, { layerId: 'image-overlays', object: overlay({ geometry: { type: 'rect', coordinates: { x: 0, y: 0, width: 0, height: 5 } } }) }))).rejects.toMatchObject({ statusCode: 400 })
    expect(createLayerObjectMock).not.toHaveBeenCalled()
  })

  it('creating into a layer of the wrong type, or a layer that does not exist, is refused -- never silently redirected', async () => {
    const p = principal({ [WORLD_ID]: ['world.read', 'world.scene.edit'] })
    mockMapRow()
    await expect(postHandler(event(p, { layerId: 'roads', object: overlay() }))).rejects.toMatchObject({ statusCode: 400 })
    mockMapRow()
    await expect(postHandler(event(p, { layerId: 'no-such-layer', object: overlay() }))).rejects.toMatchObject({ statusCode: 404 })
    expect(createLayerObjectMock).not.toHaveBeenCalled()
  })

  it('rejects a label with empty text: 400, nothing created', async () => {
    const p = principal({ [WORLD_ID]: ['world.read', 'world.scene.edit'] })
    mockMapRow()
    const badLabel = { objectId: 'label-1', objectType: 'label', geometry: { type: 'point', coordinates: { x: 1, y: 2 } }, properties: { text: '' }, style: {} }
    await expect(postHandler(event(p, { layerId: 'labels', object: badLabel }))).rejects.toMatchObject({ statusCode: 400 })
    expect(createLayerObjectMock).not.toHaveBeenCalled()
  })

  it('a valid label is normalized before being created', async () => {
    const p = principal({ [WORLD_ID]: ['world.read', 'world.scene.edit'] })
    mockMapRow()
    const label = {
      objectId: 'label-1',
      objectType: 'label',
      geometry: { type: 'point', coordinates: { x: 1, y: 2 } },
      properties: { text: 'The Whispering Woods' },
      style: { fontSize: 99999 }
    }
    await postHandler(event(p, { layerId: 'labels', object: label }))
    const created = createLayerObjectMock.mock.calls[0][2]
    expect(created.style.fontSize).toBeLessThanOrEqual(160)
    expect(created.name).toBe('The Whispering Woods')
  })
})

describe('PATCH /api/worlds/:id/maps/:mapId/layer-objects/:objectId -- write authorization', () => {
  function existingLabel() {
    return {
      layerId: 'labels',
      object: {
        objectId: 'label-1',
        objectType: 'label',
        objectSchemaVersion: '1',
        visible: true,
        geometry: { type: 'point', coordinates: { x: 1, y: 2 } },
        properties: { text: 'Old Text' },
        style: {},
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z'
      }
    }
  }

  it('unauthenticated: 401, nothing updated', async () => {
    await expect(patchHandler(event(null, {}, MAP_ID, 'label-1'))).rejects.toMatchObject({ statusCode: 401 })
    expect(updateLayerObjectMock).not.toHaveBeenCalled()
  })

  it('cross-World map id: 404, nothing updated', async () => {
    const p = principal({ [WORLD_ID]: ['world.read', 'world.scene.edit'] })
    mockMapRow(999)
    await expect(patchHandler(event(p, { properties: { text: 'New Text' } }, MAP_ID, 'label-1')))
      .rejects.toMatchObject({ statusCode: 404 })
    expect(updateLayerObjectMock).not.toHaveBeenCalled()
  })

  it('patching a label with an invalid merged result (empty text) is rejected: 400', async () => {
    const p = principal({ [WORLD_ID]: ['world.read', 'world.scene.edit'] })
    mockMapRow()
    getLayerObjectMock.mockResolvedValueOnce(existingLabel())
    await expect(patchHandler(event(p, { properties: { text: '   ' } }, MAP_ID, 'label-1')))
      .rejects.toMatchObject({ statusCode: 400 })
    expect(updateLayerObjectMock).not.toHaveBeenCalled()
  })

  it('a valid label patch is normalized and broadcasts a realtime signal', async () => {
    const p = principal({ [WORLD_ID]: ['world.read', 'world.scene.edit'] })
    mockMapRow()
    getLayerObjectMock.mockResolvedValueOnce(existingLabel())
    await patchHandler(event(p, { properties: { text: 'New Text' } }, MAP_ID, 'label-1'))

    const patch = updateLayerObjectMock.mock.calls[0][2]
    expect(patch.properties.text).toBe('New Text')
    expect(broadcastMapVisibilityChangedMock).toHaveBeenCalledWith(WORLD_ID, 'layer-objects')
  })

  it('non-label patches are applied unvalidated, exactly as before (road regression)', async () => {
    const p = principal({ [WORLD_ID]: ['world.read', 'world.scene.edit'] })
    mockMapRow()
    getLayerObjectMock.mockResolvedValueOnce({
      layerId: 'roads',
      object: { objectId: 'road-1', objectType: 'road', geometry: {}, properties: {}, style: {}, createdAt: '', updatedAt: '', visible: true, objectSchemaVersion: '1' }
    })
    const patch = { style: { anything: 'goes', width: 99999 } }
    await patchHandler(event(p, patch, MAP_ID, 'road-1'))
    expect(updateLayerObjectMock).toHaveBeenCalledWith(MAP_ID, 'road-1', patch)
  })
})

describe('DELETE /api/worlds/:id/maps/:mapId/layer-objects/:objectId -- write authorization', () => {
  it('unauthenticated: 401, nothing deleted', async () => {
    await expect(deleteHandler(event(null, {}, MAP_ID, 'label-1'))).rejects.toMatchObject({ statusCode: 401 })
    expect(deleteLayerObjectMock).not.toHaveBeenCalled()
  })

  it('cross-World map id: 404, nothing deleted', async () => {
    const p = principal({ [WORLD_ID]: ['world.read', 'world.scene.edit'] })
    mockMapRow(999)
    await expect(deleteHandler(event(p, {}, MAP_ID, 'label-1'))).rejects.toMatchObject({ statusCode: 404 })
    expect(deleteLayerObjectMock).not.toHaveBeenCalled()
  })

  it('authorized delete broadcasts a realtime signal', async () => {
    const p = principal({ [WORLD_ID]: ['world.read', 'world.scene.edit'] })
    mockMapRow()
    await deleteHandler(event(p, {}, MAP_ID, 'label-1'))
    expect(deleteLayerObjectMock).toHaveBeenCalledWith(MAP_ID, 'label-1')
    expect(broadcastMapVisibilityChangedMock).toHaveBeenCalledWith(WORLD_ID, 'layer-objects')
  })
})
