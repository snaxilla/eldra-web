// Player World Map pass -- pins now carry their OWN `visibility` ('world'
// | 'private' | null), separate from map-pins-visibility.test.ts's own
// concern (a pin's LINKED ENTITY visibility). These tests cover
// `listPinsForMap`'s new filtering (via `isPinReadable`, unit-tested on
// its own in map-visibility.test.ts) and `setPinVisibility`'s PATCH shape.
// Mocks global `fetch` directly, matching this repo's established
// convention for files using a local `dxFetch` helper.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Principal, WorldCapability } from '../../../server/utils/authorization'
import type { MapVisibilityInfo } from '../../../server/utils/map-visibility'

const fetchMock = vi.fn()

vi.hoisted(() => Object.assign(globalThis as any, {
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

function principal(accountId: string, worldCaps: Record<string, WorldCapability[]>): Principal {
  return {
    accountId,
    accountLookupKeys: [accountId],
    platformCapabilities: new Set(),
    worldCapabilities: new Map(Object.entries(worldCaps).map(([world, caps]) => [world, new Set(caps)]))
  }
}

const WORLD_ID = '5'
const MAP_INFO: MapVisibilityInfo = { id: 'map-1', worldId: WORLD_ID, visibility: null, layerVisibility: null, pinDefaultVisibility: null }

function jsonResponse(data: any) {
  return { ok: true, status: 200, text: async () => JSON.stringify({ data }) }
}

function fakeResponse(body: unknown) {
  return { ok: true, text: async () => JSON.stringify(body) }
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  process.env.DIRECTUS_URL = 'https://directus.example.internal'
  process.env.DIRECTUS_TOKEN = 'test-service-token'
})

const { listPinsForMap, setPinVisibility } = await import('../../../server/utils/map-pins')

describe('listPinsForMap -- a pin\'s own visibility', () => {
  function mockPins(pins: Array<Record<string, unknown>>) {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/items/map_pins?')) return jsonResponse(pins)
      return jsonResponse([])
    })
  }

  it('a GM-only pin is filtered out of the result entirely for an ordinary Player', async () => {
    mockPins([
      { id: '1', map_id: 'map-1', title: 'Secret Lair', visibility: 'private' },
      { id: '2', map_id: 'map-1', title: 'Village', visibility: null }
    ])
    const player = principal('acct-1', { [WORLD_ID]: ['world.read'] })

    const result = await listPinsForMap('map-1', player, MAP_INFO)

    expect(result.map((p) => p.id)).toEqual(['2'])
  })

  it('Owner/GM receives every pin, hidden or not, each with its own visibility value', async () => {
    mockPins([
      { id: '1', map_id: 'map-1', title: 'Secret Lair', visibility: 'private' },
      { id: '2', map_id: 'map-1', title: 'Village', visibility: null }
    ])
    const gm = principal('acct-gm', { [WORLD_ID]: ['world.read', 'world.character.edit_any'] })

    const result = await listPinsForMap('map-1', gm, MAP_INFO)

    expect(result.map((p) => p.id)).toEqual(['1', '2'])
    expect(result.find((p) => p.id === '1')?.visibility).toBe('private')
    expect(result.find((p) => p.id === '2')?.visibility).toBeNull()
  })

  it('a pin with no visibility value at all (every pin before this pass) stays readable by any World member', async () => {
    mockPins([{ id: '1', map_id: 'map-1', title: 'Village' }])
    const player = principal('acct-1', { [WORLD_ID]: ['world.read'] })

    const result = await listPinsForMap('map-1', player, MAP_INFO)

    expect(result).toHaveLength(1)
    expect(result[0].visibility).toBeNull()
  })

  it('a pin on a HIDDEN map is withheld from a Player even if the pin\'s own field says \'world\'', async () => {
    mockPins([{ id: '1', map_id: 'map-1', title: 'Village', visibility: 'world' }])
    const player = principal('acct-1', { [WORLD_ID]: ['world.read'] })
    const hiddenMapInfo: MapVisibilityInfo = { id: 'map-1', worldId: WORLD_ID, visibility: 'private', layerVisibility: null, pinDefaultVisibility: null }

    const result = await listPinsForMap('map-1', player, hiddenMapInfo)

    expect(result).toHaveLength(0)
  })

  // Closeout pass: the map-level "default pins to GM Only" control
  // (maps.pin_default_visibility). A pin's own explicit value always
  // wins (tested above, unchanged by this); these cover what a pin with
  // NO value of its own now falls back to.
  it('with a map default of \'private\', a pin with no visibility of its own is hidden from a Player', async () => {
    mockPins([{ id: '1', map_id: 'map-1', title: 'Village', visibility: null }])
    const player = principal('acct-1', { [WORLD_ID]: ['world.read'] })
    const defaultPrivateMapInfo: MapVisibilityInfo = {
      id: 'map-1',
      worldId: WORLD_ID,
      visibility: null,
      layerVisibility: null,
      pinDefaultVisibility: 'private'
    }

    const result = await listPinsForMap('map-1', player, defaultPrivateMapInfo)

    expect(result).toHaveLength(0)
  })

  it('with a map default of \'private\', a pin explicitly set to \'world\' stays visible to a Player', async () => {
    mockPins([{ id: '1', map_id: 'map-1', title: 'Revealed Pin', visibility: 'world' }])
    const player = principal('acct-1', { [WORLD_ID]: ['world.read'] })
    const defaultPrivateMapInfo: MapVisibilityInfo = {
      id: 'map-1',
      worldId: WORLD_ID,
      visibility: null,
      layerVisibility: null,
      pinDefaultVisibility: 'private'
    }

    const result = await listPinsForMap('map-1', player, defaultPrivateMapInfo)

    expect(result.map((p) => p.id)).toEqual(['1'])
  })

  it('a map default of \'private\' never hides pins from Owner/GM', async () => {
    mockPins([{ id: '1', map_id: 'map-1', title: 'Village', visibility: null }])
    const gm = principal('acct-gm', { [WORLD_ID]: ['world.read', 'world.character.edit_any'] })
    const defaultPrivateMapInfo: MapVisibilityInfo = {
      id: 'map-1',
      worldId: WORLD_ID,
      visibility: null,
      layerVisibility: null,
      pinDefaultVisibility: 'private'
    }

    const result = await listPinsForMap('map-1', gm, defaultPrivateMapInfo)

    expect(result.map((p) => p.id)).toEqual(['1'])
  })
})

describe('setPinVisibility', () => {
  it('PATCHes only the visibility field', async () => {
    fetchMock.mockResolvedValueOnce(fakeResponse({ data: { visibility: 'private' } }))

    const result = await setPinVisibility('pin-1', 'private')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('https://directus.example.internal/items/map_pins/pin-1')
    expect(init.method).toBe('PATCH')
    expect(JSON.parse(init.body)).toEqual({ visibility: 'private' })
    expect(result).toEqual({ visibility: 'private' })
  })

  it('falls back to the requested value if Directus echoes nothing usable', async () => {
    fetchMock.mockResolvedValueOnce(fakeResponse({ data: {} }))
    const result = await setPinVisibility('pin-1', 'world')
    expect(result).toEqual({ visibility: 'world' })
  })

  it('a null visibility clears the pin\'s own override back to map inheritance', async () => {
    fetchMock.mockResolvedValueOnce(fakeResponse({ data: { visibility: null } }))
    const result = await setPinVisibility('pin-1', null)
    const [, init] = fetchMock.mock.calls[0]
    expect(JSON.parse(init.body)).toEqual({ visibility: null })
    expect(result).toEqual({ visibility: null })
  })
})
