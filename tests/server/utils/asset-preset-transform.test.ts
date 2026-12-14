// Map Card Thumbnail pass -- unit coverage for fetchPresetAsset, the
// shared Directus-transform-then-sharp-fallback policy extracted out of
// server/api/assets/[id].get.ts so server/api/worlds/[id]/maps/[mapId]/
// asset/[fileId].get.ts can reuse it instead of duplicating it. Network
// (Directus) is mocked, same convention as
// tests/server/utils/map-data-visibility.test.ts; the fallback path still
// exercises real sharp against a real tiny PNG (same convention as
// media-thumbnails.test.ts) rather than mocking image processing itself.
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import sharp from 'sharp'
import {
  fetchPresetAsset,
  isIllegalAssetTransformation,
  THUMBNAIL_PRESETS
} from '../../../server/utils/asset-preset-transform'
import {
  resetMediaThumbnailsStateForTesting,
  setMediaThumbnailLimitsForTesting,
  THUMBNAIL_CONTENT_TYPE
} from '../../../server/utils/media-thumbnails'

const fetchMock = vi.fn()

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  resetMediaThumbnailsStateForTesting()
})

afterEach(() => {
  resetMediaThumbnailsStateForTesting()
})

async function tinyPngBuffer(): Promise<Buffer> {
  return sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 1, g: 2, b: 3 } } }).png().toBuffer()
}

function illegalTransformBody() {
  return {
    errors: [
      {
        message: 'Invalid query parameters',
        extensions: { code: 'ILLEGAL_ASSET_TRANSFORMATION', invalidTransformations: ['width', 'height'] }
      }
    ]
  }
}

describe('THUMBNAIL_PRESETS', () => {
  it('defines exactly card and pin-icon', () => {
    expect(Object.keys(THUMBNAIL_PRESETS)).toEqual(['card', 'pin-icon'])
  })
})

describe('isIllegalAssetTransformation', () => {
  it('recognizes the exact Directus oversized-dimension error shape', () => {
    expect(isIllegalAssetTransformation(illegalTransformBody())).toBe(true)
  })

  it('does not match a different error code', () => {
    expect(
      isIllegalAssetTransformation({
        errors: [{ extensions: { code: 'INVALID_QUERY', invalidTransformations: ['width'] } }]
      })
    ).toBe(false)
  })

  it('does not match ILLEGAL_ASSET_TRANSFORMATION naming an unrelated field', () => {
    expect(
      isIllegalAssetTransformation({
        errors: [{ extensions: { code: 'ILLEGAL_ASSET_TRANSFORMATION', invalidTransformations: ['fit'] } }]
      })
    ).toBe(false)
  })

  it('handles non-object/malformed input', () => {
    expect(isIllegalAssetTransformation(null)).toBe(false)
    expect(isIllegalAssetTransformation('plain text')).toBe(false)
    expect(isIllegalAssetTransformation({ errors: 'not-an-array' })).toBe(false)
  })
})

describe('fetchPresetAsset', () => {
  const baseUrl = 'https://directus.example.internal'
  const authHeaders = { Authorization: 'Bearer test-token', Accept: '*/*' }

  it('rejects an unknown preset without making any request', async () => {
    await expect(
      fetchPresetAsset({ baseUrl, authHeaders, fileId: 'file-1', presetKey: 'does-not-exist' })
    ).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('returns the Directus transform response directly when it succeeds', async () => {
    const fakeResponse = { ok: true, headers: new Headers({ 'content-type': 'image/webp' }), body: 'stream-marker' }
    fetchMock.mockResolvedValueOnce(fakeResponse)

    const result = await fetchPresetAsset({ baseUrl, authHeaders, fileId: 'file-1', presetKey: 'card' })

    expect(result).toEqual({ kind: 'transform', response: fakeResponse })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toContain('/assets/file-1?width=640&height=640&fit=inside&format=webp&quality=78')
    expect(init.headers).toEqual(authHeaders)
  })

  it('falls back to sharp generation when Directus reports an oversized source, fetching the plain original', async () => {
    const original = await tinyPngBuffer()

    fetchMock
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        text: async () => JSON.stringify(illegalTransformBody())
      })
      .mockResolvedValueOnce({
        ok: true,
        body: new Response(original).body
      })

    const result = await fetchPresetAsset({ baseUrl, authHeaders, fileId: 'file-oversized', presetKey: 'card' })

    expect(result.kind).toBe('fallback')
    if (result.kind === 'fallback') {
      expect(result.contentType).toBe(THUMBNAIL_CONTENT_TYPE)
      expect(result.buffer.length).toBeGreaterThan(0)
      const meta = await sharp(result.buffer).metadata()
      expect(meta.format).toBe('webp')
    }

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const [fallbackUrl] = fetchMock.mock.calls[1]
    expect(String(fallbackUrl)).toBe(`${baseUrl}/assets/file-oversized`)
  })

  it('propagates any OTHER transform failure as-is, never falling back to the original', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ errors: [{ extensions: { code: 'INVALID_QUERY' } }] })
    })

    await expect(
      fetchPresetAsset({ baseUrl, authHeaders, fileId: 'file-2', presetKey: 'card' })
    ).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('maps a failure fetching the original during fallback to that failure\'s own status code', async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        text: async () => JSON.stringify(illegalTransformBody())
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        text: async () => 'not found'
      })

    await expect(
      fetchPresetAsset({ baseUrl, authHeaders, fileId: 'file-missing', presetKey: 'card' })
    ).rejects.toMatchObject({ statusCode: 404 })
  })

  // Custom Marker Artwork pass -- the SAME fileId, falling back for BOTH
  // presets, must not have one preset's cached bytes leak into the
  // other's response. Regression guard for the exact bug a shared,
  // preset-unaware cache key would reintroduce.
  it('caches card and pin-icon fallback derivatives of the same fileId independently, each at its own preset size', async () => {
    const original = await tinyPngBuffer()

    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 400, text: async () => JSON.stringify(illegalTransformBody()) })
      .mockResolvedValueOnce({ ok: true, body: new Response(original).body })
      .mockResolvedValueOnce({ ok: false, status: 400, text: async () => JSON.stringify(illegalTransformBody()) })
      .mockResolvedValueOnce({ ok: true, body: new Response(original).body })

    const cardResult = await fetchPresetAsset({ baseUrl, authHeaders, fileId: 'file-shared', presetKey: 'card' })
    const pinIconResult = await fetchPresetAsset({ baseUrl, authHeaders, fileId: 'file-shared', presetKey: 'pin-icon' })

    expect(cardResult.kind).toBe('fallback')
    expect(pinIconResult.kind).toBe('fallback')
    // Both fetched the original independently -- neither served the
    // other's cached buffer back for a different preset.
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('maps thumbnail-generation overload to a 503, never hanging or falling back to the original', async () => {
    setMediaThumbnailLimitsForTesting({ maxConcurrentGenerations: 0, maxQueuedWaiters: 0 })

    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 400,
      text: async () => JSON.stringify(illegalTransformBody())
    })

    await expect(
      fetchPresetAsset({ baseUrl, authHeaders, fileId: 'file-overloaded', presetKey: 'card' })
    ).rejects.toMatchObject({ statusCode: 503 })
  })
})
