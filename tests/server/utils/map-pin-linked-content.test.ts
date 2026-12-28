// A visible pin does not authorize its linked map: the preview (title, slug, artwork)
// is only produced for a viewer who could read that map directly.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Principal, WorldCapability } from '../../../server/utils/authorization'
import type { MapVisibilityInfo } from '../../../server/utils/map-visibility'

const fetchMock = vi.fn()
const dx = vi.fn()

vi.hoisted(() => Object.assign(globalThis as Record<string, unknown>, {
  createError: (input: { statusCode: number, statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

vi.mock('../../../server/utils/directus', () => ({ directusServiceRequest: (...args: unknown[]) => dx(...args) }))
// The real setter talks to Directus over axios; route it through the same fake.
vi.mock('../../../server/utils/map-data', () => ({
  setMapVisibility: async (mapId: string, visibility: string) => dx(`/items/maps/${mapId}`, { method: 'PATCH', body: { visibility } })
}))

function principal(accountId: string, worldCaps: Record<string, WorldCapability[]>): Principal {
  return {
    accountId, accountLookupKeys: [accountId], platformCapabilities: new Set(),
    worldCapabilities: new Map(Object.entries(worldCaps).map(([world, caps]) => [world, new Set(caps)]))
  }
}

const W = '5'
const player = principal('p1', { [W]: ['world.read'] })
const gm = principal('gm', { [W]: ['world.read', 'world.character.edit_any', 'world.session.run', 'world.map.edit'] })
const MAP_INFO: MapVisibilityInfo = { id: 'map-1', worldId: W, visibility: null, layerVisibility: null, pinDefaultVisibility: null }

const ok = (data: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify({ data }) })

beforeEach(() => {
  fetchMock.mockReset(); dx.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  process.env.DIRECTUS_URL = 'https://directus.example.internal'
  process.env.DIRECTUS_TOKEN = 'test'
})

const { listPinsForMap } = await import('../../../server/utils/map-pins')

describe('a visible pin does not authorize its linked map', () => {
  function serve(map: Record<string, unknown> | null) {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/items/map_pins?')) return ok([{ id: '1', map_id: 'map-1', title: 'Crater', linked_map_id: 'crater', visibility: 'world' }])
      if (url.includes('/items/maps/crater')) return ok(map)
      return ok([])
    })
  }

  it('a Player gets NO id/title/slug/artwork of a GM-only linked map, only that it is restricted', async () => {
    serve({ id: 'crater', world: W, title: 'Secret Crater', slug: 'secret-crater', image: 'file-1', visibility: 'private' })
    const [pin] = await listPinsForMap('map-1', player, MAP_INFO)
    expect(pin!.linkedMap).toBeNull()
    expect(pin!.hasLinkedMap).toBe(false)
    expect(pin!.linkedMapRestricted).toBe(true)
    expect(pin!.linkedMapId).toBeNull()
    expect(JSON.stringify(pin)).not.toMatch(/Secret Crater|secret-crater|file-1/)
  })

  it('a Player gets the preview once the map is visible to Players', async () => {
    serve({ id: 'crater', world: W, title: 'Crater Map Test', slug: 'crater-map-test', visibility: 'world' })
    const [pin] = await listPinsForMap('map-1', player, MAP_INFO)
    expect(pin!.linkedMap).toMatchObject({ id: 'crater', title: 'Crater Map Test', slug: 'crater-map-test' })
    expect(pin!.linkedMapRestricted).toBe(false)
  })

  it('a map from another World is restricted even if it is "visible"', async () => {
    serve({ id: 'crater', world: '99', title: 'Elsewhere', slug: 'x', visibility: 'world' })
    const [pin] = await listPinsForMap('map-1', player, MAP_INFO)
    expect(pin!.linkedMap).toBeNull()
    expect(pin!.linkedMapRestricted).toBe(true)
  })

  it('the GM always gets the preview', async () => {
    serve({ id: 'crater', world: W, title: 'Secret Crater', slug: 'secret-crater', visibility: 'private' })
    const [pin] = await listPinsForMap('map-1', gm, MAP_INFO)
    expect(pin!.linkedMap?.title).toBe('Secret Crater')
  })

  it('a pin with no id link keeps working', async () => {
    fetchMock.mockImplementation(async (url: string) => url.includes('/items/map_pins?')
      ? ok([{ id: '2', map_id: 'map-1', title: 'Old', visibility: 'world' }])
      : ok([]))
    const [pin] = await listPinsForMap('map-1', gm, MAP_INFO)
    expect(pin!.linkedMapRestricted).toBe(false)
  })
})
