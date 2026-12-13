// Player World Map pass -- pins now carry their OWN `visibility` ('world'
// | 'private' | null), separate from map-pins-visibility.test.ts's own
// concern (a pin's LINKED ENTITY visibility). These tests cover
// `listPinsForMap`'s new filtering (via `isPinReadable`, unit-tested on
// its own in map-visibility.test.ts) and `setPinAudience`'s PATCH shape.
// Mocks global `fetch` directly, matching this repo's established
// convention for files using a local `dxFetch` helper.
//
// Selective pin reveals pass -- extends this file with "Specific
// Players" coverage (listPinsForMap's filtering AND its own
// accountIds-redaction-for-non-GM rule) and renames setPinVisibility to
// setPinAudience, now covering both the `visibility` and
// `visibility_account_ids` columns in one PATCH.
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

const { listPinsForMap, setPinAudience } = await import('../../../server/utils/map-pins')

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

  // Selective pin reveals pass -- "Specific Players" audience.
  describe('specific-players audience', () => {
    const playerA = principal('acct-player-a', { [WORLD_ID]: ['world.read'] })
    const playerB = principal('acct-player-b', { [WORLD_ID]: ['world.read'] })
    const gm = principal('acct-gm', { [WORLD_ID]: ['world.read', 'world.character.edit_any'] })

    it('a pin revealed to Player A alone is returned to A and withheld entirely from Player B', async () => {
      mockPins([
        { id: '1', map_id: 'map-1', title: 'Hidden Crossing', visibility: 'specific', visibility_account_ids: ['acct-player-a'] }
      ])

      const resultForA = await listPinsForMap('map-1', playerA, MAP_INFO)
      expect(resultForA.map((p) => p.id)).toEqual(['1'])

      const resultForB = await listPinsForMap('map-1', playerB, MAP_INFO)
      expect(resultForB).toHaveLength(0)
    })

    it('Owner/GM receives the pin AND its roster, but an included Player never receives the roster itself', async () => {
      mockPins([
        { id: '1', map_id: 'map-1', title: 'Hidden Crossing', visibility: 'specific', visibility_account_ids: ['acct-player-a'] }
      ])

      const gmResult = await listPinsForMap('map-1', gm, MAP_INFO)
      expect(gmResult[0].visibilityAccountIds).toEqual(['acct-player-a'])

      const playerResult = await listPinsForMap('map-1', playerA, MAP_INFO)
      expect(playerResult[0].visibilityAccountIds).toBeNull()
    })

    it('removing Player A from the roster hides the pin from them again, with no other pin or the map itself affected', async () => {
      mockPins([
        { id: '1', map_id: 'map-1', title: 'Hidden Crossing', visibility: 'specific', visibility_account_ids: [] },
        { id: '2', map_id: 'map-1', title: 'Village', visibility: null }
      ])

      const result = await listPinsForMap('map-1', playerA, MAP_INFO)
      expect(result.map((p) => p.id)).toEqual(['2'])
    })
  })
})

describe('setPinAudience', () => {
  it('PATCHes both the visibility and visibility_account_ids fields together', async () => {
    fetchMock.mockResolvedValueOnce(fakeResponse({ data: { visibility: 'private', visibility_account_ids: null } }))

    const result = await setPinAudience('pin-1', { visibility: 'private', accountIds: null })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('https://directus.example.internal/items/map_pins/pin-1')
    expect(init.method).toBe('PATCH')
    expect(JSON.parse(init.body)).toEqual({ visibility: 'private', visibility_account_ids: null })
    expect(result).toEqual({ visibility: 'private', accountIds: null })
  })

  it('falls back to the requested values if Directus echoes nothing usable', async () => {
    fetchMock.mockResolvedValueOnce(fakeResponse({ data: {} }))
    const result = await setPinAudience('pin-1', { visibility: 'world', accountIds: null })
    expect(result).toEqual({ visibility: 'world', accountIds: null })
  })

  it('a null visibility clears the pin\'s own override back to map inheritance, and clears any stale roster too', async () => {
    fetchMock.mockResolvedValueOnce(fakeResponse({ data: { visibility: null, visibility_account_ids: null } }))
    const result = await setPinAudience('pin-1', { visibility: null, accountIds: null })
    const [, init] = fetchMock.mock.calls[0]
    expect(JSON.parse(init.body)).toEqual({ visibility: null, visibility_account_ids: null })
    expect(result).toEqual({ visibility: null, accountIds: null })
  })

  it('writes a \'specific\' visibility together with its account id roster, and echoes it back', async () => {
    fetchMock.mockResolvedValueOnce(fakeResponse({
      data: { visibility: 'specific', visibility_account_ids: ['acct-player-a'] }
    }))

    const result = await setPinAudience('pin-1', { visibility: 'specific', accountIds: ['acct-player-a'] })

    const [, init] = fetchMock.mock.calls[0]
    expect(JSON.parse(init.body)).toEqual({ visibility: 'specific', visibility_account_ids: ['acct-player-a'] })
    expect(result).toEqual({ visibility: 'specific', accountIds: ['acct-player-a'] })
  })
})
