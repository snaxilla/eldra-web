// GM Visibility Controls pass -- unit coverage for the two new
// persistence functions in server/utils/map-data.ts. Authorization is
// out of scope here (that's requireMapVisibilityWriteAccess's own job,
// covered by tests/server/utils/map-visibility.test.ts); these tests are
// about the PATCH shape and the layer_visibility merge semantics only.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setMapLayerVisibility, setMapVisibility } from '../../../server/utils/map-data'

const fetchMock = vi.fn()

function fakeResponse(body: unknown) {
  return { ok: true, text: async () => JSON.stringify(body) }
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  process.env.DIRECTUS_URL = 'https://directus.example.internal'
  process.env.DIRECTUS_TOKEN = 'test-service-token'
})

describe('setMapVisibility', () => {
  it('PATCHes only the visibility field', async () => {
    fetchMock.mockResolvedValueOnce(fakeResponse({ data: { visibility: 'private' } }))

    const result = await setMapVisibility('map-1', 'private')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('https://directus.example.internal/items/maps/map-1')
    expect(init.method).toBe('PATCH')
    expect(JSON.parse(init.body)).toEqual({ visibility: 'private' })
    expect(result).toEqual({ visibility: 'private' })
  })

  it('falls back to the requested value if Directus echoes nothing usable', async () => {
    fetchMock.mockResolvedValueOnce(fakeResponse({ data: {} }))
    const result = await setMapVisibility('map-1', 'world')
    expect(result).toEqual({ visibility: 'world' })
  })
})

describe('setMapLayerVisibility', () => {
  it('sets an override for the given objectId, preserving any other existing overrides', async () => {
    fetchMock.mockResolvedValueOnce(fakeResponse({ data: { layer_visibility: { 'overlay-1': 'private', 'overlay-2': 'world' } } }))

    const result = await setMapLayerVisibility('map-1', 'overlay-1', 'private', { 'overlay-2': 'world' })

    const [, init] = fetchMock.mock.calls[0]
    expect(JSON.parse(init.body)).toEqual({ layer_visibility: { 'overlay-2': 'world', 'overlay-1': 'private' } })
    expect(result).toEqual({ layerVisibility: { 'overlay-1': 'private', 'overlay-2': 'world' } })
  })

  it('a null visibility clears the override, going back to map inheritance', async () => {
    fetchMock.mockResolvedValueOnce(fakeResponse({ data: { layer_visibility: { 'overlay-2': 'world' } } }))

    const result = await setMapLayerVisibility('map-1', 'overlay-1', null, { 'overlay-1': 'private', 'overlay-2': 'world' })

    const [, init] = fetchMock.mock.calls[0]
    expect(JSON.parse(init.body)).toEqual({ layer_visibility: { 'overlay-2': 'world' } })
    expect(result).toEqual({ layerVisibility: { 'overlay-2': 'world' } })
  })

  it('starts from an empty override map when the map has none yet', async () => {
    fetchMock.mockResolvedValueOnce(fakeResponse({ data: { layer_visibility: { 'overlay-1': 'private' } } }))

    await setMapLayerVisibility('map-1', 'overlay-1', 'private', null)

    const [, init] = fetchMock.mock.calls[0]
    expect(JSON.parse(init.body)).toEqual({ layer_visibility: { 'overlay-1': 'private' } })
  })

  it('never mutates the caller\'s currentLayerVisibility object', async () => {
    fetchMock.mockResolvedValueOnce(fakeResponse({ data: {} }))
    const current = { 'overlay-2': 'world' }

    await setMapLayerVisibility('map-1', 'overlay-1', 'private', current)

    expect(current).toEqual({ 'overlay-2': 'world' })
  })
})
