// Map Card Thumbnail pass -- unit coverage for GET
// /api/worlds/:id/maps/:mapId/asset/:fileId's new `?preset=card` branch.
// No test previously existed for this route at all.
//
// `requireMapReadAccess`/`isLayerReadable` (map-visibility.ts) and
// `fetchPresetAsset` (asset-preset-transform.ts) are mocked at their own
// module boundaries -- their own policies are covered exhaustively by
// tests/server/utils/map-visibility.test.ts and
// tests/server/utils/asset-preset-transform.test.ts respectively. These
// tests are about THIS route's own wiring: that authorization always
// runs before any preset/asset fetch, that the preset branch never
// bypasses it, and that the existing non-preset path is untouched.
import type { H3Event } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requireMapReadAccessMock, isLayerReadableMock, getMapImageFileIdMock, indexOverlayPlacementsMock } = vi.hoisted(() => ({
  requireMapReadAccessMock: vi.fn(),
  // The asset route's chain check (map -> resolved stack layer -> object key).
  isLayerReadableMock: vi.fn(),
  getMapImageFileIdMock: vi.fn(),
  indexOverlayPlacementsMock: vi.fn()
}))

vi.mock('../../../../../../../../server/utils/map-visibility', () => ({
  requireMapReadAccess: requireMapReadAccessMock,
  isOverlayArtworkReadable: isLayerReadableMock,
  getMapImageFileId: getMapImageFileIdMock
}))

// The stack/overlay placement index has its own coverage; here it is the
// seam that says which overlays exist on the map and which layer each
// resolves to.
vi.mock('../../../../../../../../server/utils/map-overlay-placement', () => ({
  indexOverlayPlacements: indexOverlayPlacementsMock,
  overlayFileId: (entry: { object: { properties?: { imageFileId?: string } } }) => String(entry.object.properties?.imageFileId || '')
}))

const { fetchPresetAssetMock } = vi.hoisted(() => ({
  fetchPresetAssetMock: vi.fn()
}))

vi.mock('../../../../../../../../server/utils/asset-preset-transform', async () => {
  const actual = await vi.importActual<typeof import('../../../../../../../../server/utils/asset-preset-transform')>(
    '../../../../../../../../server/utils/asset-preset-transform'
  )
  return { ...actual, fetchPresetAsset: fetchPresetAssetMock }
})

const fetchMock = vi.fn()

const { default: handler } = await import(
  '../../../../../../../../server/api/worlds/[id]/maps/[mapId]/asset/[fileId].get'
)

function fakeEvent(
  params: { worldId: string; mapId: string; fileId: string },
  query: Record<string, string> = {},
  requestHeaders: Record<string, string> = {}
) {
  const setHeaders: Record<string, string> = {}
  const search = new URLSearchParams(query).toString()
  const path = `/api/worlds/${params.worldId}/maps/${params.mapId}/asset/${params.fileId}${search ? `?${search}` : ''}`
  const res = {
    statusCode: 200,
    setHeader: (name: string, value: string) => {
      setHeaders[String(name).toLowerCase()] = String(value)
    },
    getHeader: (name: string) => setHeaders[String(name).toLowerCase()],
    removeHeader: () => {},
    getHeaderNames: () => Object.keys(setHeaders)
  }
  const event = {
    context: { params: { id: params.worldId, mapId: params.mapId, fileId: params.fileId }, principal: null },
    path,
    node: {
      req: { headers: requestHeaders, method: 'GET', url: path },
      res
    }
  } as unknown as H3Event
  return { event, setHeaders }
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  requireMapReadAccessMock.mockReset().mockResolvedValue({ id: 'map-1', visibility: 'world' })
  isLayerReadableMock.mockReset().mockReturnValue(true)
  // The map's own background is the file under test unless a case says otherwise.
  getMapImageFileIdMock.mockReset().mockResolvedValue('file-huge')
  indexOverlayPlacementsMock.mockReset().mockResolvedValue({
    overlays: [{ layerId: 'image-overlays', object: { objectId: 'layer-1', properties: { imageFileId: 'file-huge' } } }],
    layerIdByObjectId: new Map([['layer-1', 'custom-layer-a']])
  })
  fetchPresetAssetMock.mockReset()
  process.env.DIRECTUS_URL = 'https://directus.example.internal'
  process.env.DIRECTUS_TOKEN = 'test-service-token'
})

const IDS = { worldId: 'world-1', mapId: 'map-1', fileId: 'file-huge' }

describe('GET /api/worlds/:id/maps/:mapId/asset/:fileId -- authorization always runs first', () => {
  it('a read-access denial never reaches fetchPresetAsset, even with ?preset=card', async () => {
    requireMapReadAccessMock.mockRejectedValueOnce(
      Object.assign(new Error('Map not found'), { statusCode: 404 })
    )

    const { event } = fakeEvent(IDS, { preset: 'card' })
    await expect(handler(event)).rejects.toMatchObject({ statusCode: 404 })
    expect(fetchPresetAssetMock).not.toHaveBeenCalled()
  })

  it('an unreadable layer (layerId given) never reaches fetchPresetAsset either', async () => {
    isLayerReadableMock.mockReturnValueOnce(false)

    const { event } = fakeEvent(IDS, { preset: 'card', layerId: 'layer-1' })
    await expect(handler(event)).rejects.toMatchObject({ statusCode: 404 })
    expect(fetchPresetAssetMock).not.toHaveBeenCalled()
  })
})

describe('GET /api/worlds/:id/maps/:mapId/asset/:fileId -- the file must belong to the map and be readable through map -> layer -> object', () => {
  it('a bare request for a file that is NOT this map\'s background is refused (no more "any file id via any readable map")', async () => {
    getMapImageFileIdMock.mockResolvedValueOnce('some-other-file')
    const { event } = fakeEvent(IDS)
    await expect(handler(event)).rejects.toMatchObject({ statusCode: 404 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('an overlay key paired with a DIFFERENT file id is refused', async () => {
    const { event } = fakeEvent({ ...IDS, fileId: 'file-secret' }, { layerId: 'layer-1' })
    await expect(handler(event)).rejects.toMatchObject({ statusCode: 404 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('an overlay key that does not exist on this map is refused', async () => {
    const { event } = fakeEvent(IDS, { layerId: 'ghost' })
    await expect(handler(event)).rejects.toMatchObject({ statusCode: 404 })
  })

  it('asks the readability chain about the overlay\'s RESOLVED stack layer plus its own key', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true, status: 200, headers: { get: () => null }, body: 'bytes'
    })
    const { event } = fakeEvent(IDS, { layerId: 'layer-1' })
    await handler(event)
    expect(isLayerReadableMock).toHaveBeenCalledWith(null, expect.anything(), 'custom-layer-a', 'layer-1')
  })

  it('a refusal is marked no-store so revealing the layer later is not blocked by a cached 404', async () => {
    isLayerReadableMock.mockReturnValueOnce(false)
    const { event, setHeaders } = fakeEvent(IDS, { layerId: 'layer-1' })
    await expect(handler(event)).rejects.toMatchObject({ statusCode: 404 })
    expect(setHeaders['cache-control']).toBe('no-store')
  })
})

describe('GET /api/worlds/:id/maps/:mapId/asset/:fileId?preset=card', () => {
  it('delegates to fetchPresetAsset with the authorized fileId and passes through a Directus-transform result', async () => {
    const headerValues: Record<string, string> = { 'content-type': 'image/webp', 'content-length': '9000' }
    const fakeResponse = { headers: { get: (k: string) => headerValues[k] ?? null }, body: 'stream-marker' }
    fetchPresetAssetMock.mockResolvedValueOnce({ kind: 'transform', response: fakeResponse })

    const { event, setHeaders } = fakeEvent(IDS, { preset: 'card' })
    const result = await handler(event)

    expect(fetchPresetAssetMock).toHaveBeenCalledTimes(1)
    expect(fetchPresetAssetMock.mock.calls[0][0]).toMatchObject({ fileId: 'file-huge', presetKey: 'card' })
    expect(setHeaders['content-type']).toBe('image/webp')
    expect(setHeaders['cache-control']).toBe('private, no-cache, must-revalidate')
    expect(setHeaders.etag).toBe('"file-huge-card"')
    expect(result).toBe('stream-marker')
  })

  it('serves a generated fallback buffer with its own content-type/length', async () => {
    const buffer = Buffer.from('fake-webp-bytes')
    fetchPresetAssetMock.mockResolvedValueOnce({ kind: 'fallback', buffer, contentType: 'image/webp' })

    const { event, setHeaders } = fakeEvent(IDS, { preset: 'card' })
    const result = await handler(event)

    expect(setHeaders['content-type']).toBe('image/webp')
    expect(setHeaders['content-length']).toBe(String(buffer.length))
    expect(setHeaders['cache-control']).toBe('private, no-cache, must-revalidate')
    expect(result).toBe(buffer)
  })

  it('propagates a fetchPresetAsset failure as-is -- never a silent original fallback', async () => {
    fetchPresetAssetMock.mockRejectedValueOnce(Object.assign(new Error('overloaded'), { statusCode: 503 }))

    const { event } = fakeEvent(IDS, { preset: 'card' })
    await expect(handler(event)).rejects.toMatchObject({ statusCode: 503 })
  })

  it('a matching If-None-Match (including the preset suffix) is a clean 304, never calling fetchPresetAsset', async () => {
    const { event, setHeaders } = fakeEvent(IDS, { preset: 'card' }, { 'if-none-match': '"file-huge-card"' })
    const result = await handler(event)

    expect(fetchPresetAssetMock).not.toHaveBeenCalled()
    expect(setHeaders['cache-control']).toBe('private, no-cache, must-revalidate')
    expect(setHeaders.etag).toBe('"file-huge-card"')
    expect(result).toBeNull()
  })

  it('the plain-original ETag does NOT satisfy the preset request -- different bytes need their own validator', async () => {
    fetchPresetAssetMock.mockResolvedValueOnce({ kind: 'fallback', buffer: Buffer.from('x'), contentType: 'image/webp' })

    const { event } = fakeEvent(IDS, { preset: 'card' }, { 'if-none-match': '"file-huge"' })
    await handler(event)

    expect(fetchPresetAssetMock).toHaveBeenCalledTimes(1)
  })

  it('an unrecognized preset value falls through to the existing plain-original path, never calling fetchPresetAsset', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === 'content-type' ? 'image/png' : null) },
      body: 'stream-placeholder'
    })

    const { event } = fakeEvent(IDS, { preset: 'nonsense' })
    await handler(event)

    expect(fetchPresetAssetMock).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('GET /api/worlds/:id/maps/:mapId/asset/:fileId -- no preset (every pre-existing caller)', () => {
  it('proxies the bare original, unchanged -- never calls fetchPresetAsset', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === 'content-type' ? 'image/png' : k === 'content-length' ? '12345' : null) },
      body: 'stream-placeholder'
    })

    const { event, setHeaders } = fakeEvent(IDS)
    const result = await handler(event)

    expect(fetchPresetAssetMock).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://directus.example.internal/assets/file-huge')
    expect(setHeaders['content-type']).toBe('image/png')
    expect(setHeaders['cache-control']).toBe('private, no-cache, must-revalidate')
    expect(result).toBe('stream-placeholder')
  })
})
