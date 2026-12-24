// GM-only map/overlay visibility policy (server/utils/map-visibility.ts).
//
// This module is the single gate behind every map-content read path --
// the map list, a map's layers/overlays, its pins, its tiles, and its
// artwork on both generic asset routes -- so the cases that matter are
// the ones where "hidden" must win and the ones where it must NOT:
//
//   * a hidden map/layer is reported 404, never 403, and never leaks
//     through a sibling route that happens to know an id;
//   * a file shared with something the viewer CAN read (a pin on a
//     visible map, a visible article) keeps rendering -- blocking it
//     would blank legitimate artwork, the regression that made the
//     pin/media-usage branches necessary;
//   * media-usage.ts's own `map-image`/`image-overlay`/`map-pin`
//     surfaces hardcode `protected: false` (written before maps had any
//     visibility concept), so this module must never trust them;
//   * an unverifiable answer fails closed, but a CONFIRMED readable
//     reference still wins over an unrelated surface outage.
//
// `directusServiceRequest` and `media-usage` are mocked per this repo's
// established convention (see content-presentation-assets.test.ts).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Principal, WorldCapability } from '../../../server/utils/authorization'
import {
  buildMapReadableVisibilityFilter,
  classifyMapOwnedAsset,
  isLayerReadable,
  isPinReadable,
  requireMapEditWriteAccess,
  requireMapReadAccess,
  requireMapVisibilityWriteAccess,
  type MapVisibilityInfo
} from '../../../server/utils/map-visibility'

// Stack storage is part of every layer read. These tests are about the
// authorization rules, not storage, so a working in-memory store (a successful
// read that finds no stack row => legacy default stack) stands in. Storage
// FAILURE is covered by maps-layer-stack.failclosed.test.ts.
import { __setMapLayerStackStoreForTesting, createInMemoryMapLayerStackStore } from '../../../server/utils/map-layer-stack-atomic'
beforeEach(() => { __setMapLayerStackStoreForTesting(createInMemoryMapLayerStackStore()) })


const { directusServiceRequestMock } = vi.hoisted(() => ({ directusServiceRequestMock: vi.fn() }))
vi.mock('../../../server/utils/directus', () => ({ directusServiceRequest: directusServiceRequestMock }))

const { checkFileUsageMock } = vi.hoisted(() => ({ checkFileUsageMock: vi.fn() }))
vi.mock('../../../server/utils/media-usage', () => ({
  checkFileUsage: checkFileUsageMock,
  withUsageScanAdmission: (run: () => unknown) => run()
}))

const WORLD_ID = '7'
const OTHER_WORLD_ID = '9'

function principal(accountId: string, worldCaps: Record<string, WorldCapability[]>): Principal {
  return {
    accountId,
    accountLookupKeys: [accountId],
    platformCapabilities: new Set(),
    worldCapabilities: new Map(Object.entries(worldCaps).map(([world, caps]) => [world, new Set(caps)]))
  }
}

// `world.character.edit_any` is what isWorldOwnerOrGM keys on -- held by
// exactly {owner, gm}, never by a Player or a Worldbuilder.
const gm = principal('acct-gm', { [WORLD_ID]: ['world.read', 'world.character.edit_any'] })
const player = principal('acct-player', { [WORLD_ID]: ['world.read'] })
// Worldbuilder: may EDIT maps/scenes but is deliberately NOT a
// visibility bypass, same as world.entity.edit for entities.
const worldbuilder = principal('acct-wb', { [WORLD_ID]: ['world.read', 'world.map.edit', 'world.scene.edit'] })

function mapInfo(overrides: Partial<MapVisibilityInfo> = {}): MapVisibilityInfo {
  return {
    id: 'map-1',
    worldId: WORLD_ID,
    visibility: null,
    layerVisibility: null,
    pinDefaultVisibility: null,
    ...overrides
  }
}

beforeEach(() => {
  directusServiceRequestMock.mockReset()
  checkFileUsageMock.mockReset()
})

describe('isLayerReadable', () => {
  it('a layer with no override inherits the map -- every existing map stays exactly as visible as today', () => {
    expect(isLayerReadable(player, mapInfo({ visibility: null }), 'pins')).toBe(true)
  })

  it('a GM-only layer override hides that layer alone, on a map the Player can otherwise read', () => {
    const info = mapInfo({ visibility: null, layerVisibility: { 'gm-notes': 'private' } })
    expect(isLayerReadable(player, info, 'gm-notes')).toBe(false)
    expect(isLayerReadable(player, info, 'pins')).toBe(true)
  })

  it('Owner/GM reads every layer, override or not', () => {
    const info = mapInfo({ visibility: 'private', layerVisibility: { 'gm-notes': 'private' } })
    expect(isLayerReadable(gm, info, 'gm-notes')).toBe(true)
  })

  it('map-editing capability is not a visibility bypass', () => {
    const info = mapInfo({ layerVisibility: { 'gm-notes': 'private' } })
    expect(isLayerReadable(worldbuilder, info, 'gm-notes')).toBe(false)
  })

  it('an unrecognized visibility value fails closed for an ordinary reader, never for a GM', () => {
    const info = mapInfo({ visibility: 'nonsense-value' })
    expect(isLayerReadable(player, info, 'pins')).toBe(false)
    expect(isLayerReadable(gm, info, 'pins')).toBe(true)
  })
})

describe('isPinReadable', () => {
  it('a pin with no visibility of its own inherits the map -- every existing pin stays exactly as visible as today', () => {
    expect(isPinReadable(player, mapInfo({ visibility: null }), null)).toBe(true)
  })

  it('a GM-only pin is hidden on an otherwise player-readable map', () => {
    expect(isPinReadable(player, mapInfo({ visibility: null }), 'private')).toBe(false)
  })

  it('Owner/GM reads every pin regardless of either value', () => {
    expect(isPinReadable(gm, mapInfo({ visibility: 'private' }), 'private')).toBe(true)
  })

  it('map-editing capability is not a visibility bypass for a pin either', () => {
    expect(isPinReadable(worldbuilder, mapInfo({ visibility: null }), 'private')).toBe(false)
  })

  // This task's own explicit requirement: "An unreadable map stays
  // unreadable regardless of its pin settings." Unlike isLayerReadable's
  // `override ?? mapInfo.visibility` shape (where an override REPLACES
  // the map's own value for that decision), a pin explicitly marked
  // 'world' must NOT become readable just because the map itself is
  // 'private' -- both facts are checked independently and ANDed.
  it('a pin explicitly marked \'world\' does NOT widen access past a HIDDEN map', () => {
    expect(isPinReadable(player, mapInfo({ visibility: 'private' }), 'world')).toBe(false)
  })

  it('an unrecognized pin visibility value fails closed for an ordinary reader, never for a GM', () => {
    expect(isPinReadable(player, mapInfo({ visibility: null }), 'nonsense-value')).toBe(false)
    expect(isPinReadable(gm, mapInfo({ visibility: null }), 'nonsense-value')).toBe(true)
  })

  // Selective pin reveals pass -- "Specific Players" audience.
  describe('specific-players audience', () => {
    const otherPlayer = principal('acct-other-player', { [WORLD_ID]: ['world.read'] })

    it('a pin set to specific-players is readable by a listed account', () => {
      const info = mapInfo({ visibility: null })
      expect(isPinReadable(player, info, 'specific', ['acct-player'])).toBe(true)
    })

    it('the SAME pin is NOT readable by a World member not on the list', () => {
      const info = mapInfo({ visibility: null })
      expect(isPinReadable(otherPlayer, info, 'specific', ['acct-player'])).toBe(false)
    })

    it('Owner/GM reads a specific-players pin regardless of the list', () => {
      const info = mapInfo({ visibility: null })
      expect(isPinReadable(gm, info, 'specific', ['acct-player'])).toBe(true)
    })

    it('map-editing capability (Worldbuilder) is still not a bypass for specific-players', () => {
      const info = mapInfo({ visibility: null })
      expect(isPinReadable(worldbuilder, info, 'specific', ['acct-player'])).toBe(false)
    })

    // This task's own explicit requirement, generalized: a targeted pin
    // reveal must never grant access to a HIDDEN map, even to a listed
    // account.
    it('a specific-players pin does NOT widen access past a HIDDEN map', () => {
      const info = mapInfo({ visibility: 'private' })
      expect(isPinReadable(player, info, 'specific', ['acct-player'])).toBe(false)
    })

    it('an empty specific-players list hides the pin from every ordinary reader', () => {
      const info = mapInfo({ visibility: null })
      expect(isPinReadable(player, info, 'specific', [])).toBe(false)
    })

    it('a pin with no audience of its own inherits a map-level \'private\' default, same as before -- specific-players is purely additive', () => {
      const info = mapInfo({ visibility: null, pinDefaultVisibility: 'private' })
      expect(isPinReadable(player, info, null, null)).toBe(false)
    })
  })
})

describe('requireMapReadAccess', () => {
  function mockMapRow(row: Record<string, unknown> | null) {
    directusServiceRequestMock.mockResolvedValue({ data: row ? [row] : [] })
  }

  it('rejects an unauthenticated caller before any lookup', async () => {
    await expect(requireMapReadAccess(null, 'map-1')).rejects.toMatchObject({ statusCode: 401 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('reports a GM-only map as 404, never 403 -- probing an id cannot distinguish absent from hidden', async () => {
    mockMapRow({ id: 'map-1', world: WORLD_ID, visibility: 'private' })
    await expect(requireMapReadAccess(player, 'map-1')).rejects.toMatchObject({
      statusCode: 404,
      statusMessage: 'Map not found'
    })
  })

  it('lets Owner/GM through and returns the map info for layer filtering', async () => {
    mockMapRow({ id: 'map-1', world: WORLD_ID, visibility: 'private', layer_visibility: { 'gm-notes': 'private' } })
    await expect(requireMapReadAccess(gm, 'map-1')).resolves.toEqual({
      id: 'map-1',
      worldId: WORLD_ID,
      visibility: 'private',
      layerVisibility: { 'gm-notes': 'private' },
      pinDefaultVisibility: null
    })
  })

  it('a map with no visibility set is readable by any World member', async () => {
    mockMapRow({ id: 'map-1', world: WORLD_ID, visibility: null })
    await expect(requireMapReadAccess(player, 'map-1')).resolves.toMatchObject({ worldId: WORLD_ID })
  })

  it('a nonexistent map is 404', async () => {
    mockMapRow(null)
    await expect(requireMapReadAccess(player, 'missing')).rejects.toMatchObject({ statusCode: 404 })
  })

  it('a World A session cannot reach a World B map by id, and the mismatch is not disclosed', async () => {
    mockMapRow({ id: 'map-1', world: OTHER_WORLD_ID, visibility: null })
    await expect(requireMapReadAccess(player, 'map-1', WORLD_ID)).rejects.toMatchObject({
      statusCode: 404,
      statusMessage: 'Map not found'
    })
  })

  it('denies a caller with no membership in the map\'s own World', async () => {
    mockMapRow({ id: 'map-1', world: OTHER_WORLD_ID, visibility: null })
    await expect(requireMapReadAccess(player, 'map-1')).rejects.toMatchObject({ statusCode: 403 })
  })

  // When the route carries its own World id, an unauthorized caller must
  // be turned away before they can cause any backend read -- otherwise
  // an unauthenticated-for-this-World request still costs a lookup, and
  // the status code would depend on whether the map happens to exist.
  it('rejects a nonmember with 403 before any lookup when the route names the World', async () => {
    const stranger = principal('acct-stranger', { [OTHER_WORLD_ID]: ['world.read'] })
    await expect(requireMapReadAccess(stranger, 'map-1', WORLD_ID)).rejects.toMatchObject({ statusCode: 403 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('still checks the map\'s own World after the lookup, so a route id cannot grant access', async () => {
    mockMapRow({ id: 'map-1', world: OTHER_WORLD_ID, visibility: null })
    await expect(requireMapReadAccess(player, 'map-1', WORLD_ID)).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('requireMapVisibilityWriteAccess', () => {
  function mockMapRow(row: Record<string, unknown> | null) {
    directusServiceRequestMock.mockResolvedValue({ data: row ? [row] : [] })
  }

  it('rejects an unauthenticated caller before any lookup', async () => {
    await expect(requireMapVisibilityWriteAccess(null, WORLD_ID, 'map-1')).rejects.toMatchObject({ statusCode: 401 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('rejects a Player before any lookup -- world.read alone is not write authority', async () => {
    await expect(requireMapVisibilityWriteAccess(player, WORLD_ID, 'map-1')).rejects.toMatchObject({ statusCode: 403 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  // The write-side twin of the read policy's own "map-editing capability
  // is not a visibility bypass" rule: Worldbuilder holds
  // world.map.edit/world.scene.edit but must not be able to grant itself
  // (or everyone else) read access by simply flipping a hidden map's
  // visibility to 'world'.
  it('rejects a Worldbuilder before any lookup, despite world.map.edit/world.scene.edit', async () => {
    await expect(requireMapVisibilityWriteAccess(worldbuilder, WORLD_ID, 'map-1')).rejects.toMatchObject({ statusCode: 403 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('rejects a nonmember of a DIFFERENT World before any lookup', async () => {
    await expect(requireMapVisibilityWriteAccess(gm, OTHER_WORLD_ID, 'map-1')).rejects.toMatchObject({ statusCode: 403 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('lets Owner/GM through and returns the current map info to merge overrides against', async () => {
    mockMapRow({ id: 'map-1', world: WORLD_ID, visibility: 'private', layer_visibility: { 'overlay-obj-1': 'world' } })
    await expect(requireMapVisibilityWriteAccess(gm, WORLD_ID, 'map-1')).resolves.toEqual({
      id: 'map-1',
      worldId: WORLD_ID,
      visibility: 'private',
      layerVisibility: { 'overlay-obj-1': 'world' },
      pinDefaultVisibility: null
    })
  })

  it('a nonexistent map is 404', async () => {
    mockMapRow(null)
    await expect(requireMapVisibilityWriteAccess(gm, WORLD_ID, 'missing')).rejects.toMatchObject({ statusCode: 404 })
  })

  it('a World A GM cannot write visibility on a World B map by id', async () => {
    mockMapRow({ id: 'map-1', world: OTHER_WORLD_ID, visibility: null })
    await expect(requireMapVisibilityWriteAccess(gm, WORLD_ID, 'map-1')).rejects.toMatchObject({ statusCode: 404 })
  })

  // Unlike requireMapReadAccess, a hidden map's own visibility is
  // irrelevant here -- holding Owner/GM write authority already implies
  // read-everything, so there is no separate mayReadRecord check to pass.
  it('Owner/GM can write visibility on a map that is already hidden', async () => {
    mockMapRow({ id: 'map-1', world: WORLD_ID, visibility: 'private' })
    await expect(requireMapVisibilityWriteAccess(gm, WORLD_ID, 'map-1')).resolves.toMatchObject({ visibility: 'private' })
  })
})

describe('requireMapEditWriteAccess (map configuration, e.g. scale)', () => {
  const mapEditor = principal('acct-gm2', { [WORLD_ID]: ['world.read', 'world.map.edit'] })
  const mockRow = (row: Record<string, unknown> | null) => directusServiceRequestMock.mockResolvedValue({ data: row ? [row] : [] })

  it('rejects an unauthenticated caller and a Player before any lookup', async () => {
    directusServiceRequestMock.mockReset()
    await expect(requireMapEditWriteAccess(null, WORLD_ID, 'map-1')).rejects.toMatchObject({ statusCode: 401 })
    await expect(requireMapEditWriteAccess(player, WORLD_ID, 'map-1')).rejects.toMatchObject({ statusCode: 403 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('follows the existing map-edit policy: a Worldbuilder (world.map.edit) is allowed, even on a hidden map', async () => {
    mockRow({ id: 'map-1', world: WORLD_ID, visibility: 'private' })
    await expect(requireMapEditWriteAccess(worldbuilder, WORLD_ID, 'map-1')).resolves.toMatchObject({ id: 'map-1', worldId: WORLD_ID })
    await expect(requireMapEditWriteAccess(mapEditor, WORLD_ID, 'map-1')).resolves.toMatchObject({ id: 'map-1' })
  })

  it('a nonmember of the World is refused before any lookup', async () => {
    directusServiceRequestMock.mockReset()
    await expect(requireMapEditWriteAccess(mapEditor, OTHER_WORLD_ID, 'map-1')).rejects.toMatchObject({ statusCode: 403 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('a missing map, or a map of another World, is 404', async () => {
    mockRow(null)
    await expect(requireMapEditWriteAccess(mapEditor, WORLD_ID, 'missing')).rejects.toMatchObject({ statusCode: 404 })
    mockRow({ id: 'map-1', world: OTHER_WORLD_ID })
    await expect(requireMapEditWriteAccess(mapEditor, WORLD_ID, 'map-1')).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('buildMapReadableVisibilityFilter', () => {
  it('Owner/GM gets no filter at all -- they read every map in the World', () => {
    expect(buildMapReadableVisibilityFilter(gm, WORLD_ID)).toBeNull()
  })

  it('an ordinary reader is bounded to world/public plus legacy-unset rows', () => {
    expect(buildMapReadableVisibilityFilter(player, WORLD_ID)).toEqual({
      _or: [
        { visibility: { _in: ['world', 'public'] } },
        { visibility: { _null: true } },
        { visibility: { _empty: true } }
      ]
    })
  })

  // Regression guard: `{ _eq: '' }` is rejected outright by Directus
  // ("You can't filter for an empty string in _eq. Use _empty"), which
  // turns the whole query into a 400 and silently degrades the search
  // source that issued it.
  it('uses _empty for the legacy empty-string case, never _eq ""', () => {
    const filter = JSON.stringify(buildMapReadableVisibilityFilter(player, WORLD_ID))
    expect(filter).toContain('_empty')
    expect(filter).not.toContain('"_eq":""')
  })

  it('an absent principal matches nothing rather than everything', () => {
    const filter = buildMapReadableVisibilityFilter(null, WORLD_ID)
    expect(filter).not.toBeNull()
    expect(filter).not.toEqual({})
  })
})

describe('classifyMapOwnedAsset', () => {
  // Dispatches on the shape each lookup in map-visibility.ts actually
  // issues, so a changed query cannot silently keep passing.
  function mockDirectus(options: {
    mapsByImageFile?: Array<Record<string, unknown>>
    overlays?: Array<Record<string, unknown>>
    pins?: Array<Record<string, unknown>>
    mapsById?: Record<string, Record<string, unknown>>
    // Custom Marker Artwork pass -- a World's Marker Style catalog rows
    // and the pins that select one of those styles by id (`icon`),
    // distinct from `pins` above (which is matched by `image`, the
    // pin's own DIRECT artwork).
    markerStyleSettings?: Array<Record<string, unknown>>
    pinsByMarkerStyle?: Array<Record<string, unknown>>
  }) {
    directusServiceRequestMock.mockImplementation(async (path: string, init: any) => {
      const filter = init?.query?.filter ?? {}

      if (path === '/items/maps' && filter.image_file) {
        return { data: options.mapsByImageFile ?? [] }
      }
      if (path === '/items/maps' && filter.id) {
        const row = options.mapsById?.[String(filter.id._eq)]
        return { data: row ? [row] : [] }
      }
      if (path === '/items/scene_layer_objects') {
        // Both the file-owner scan (filter: object_type) and the per-map
        // placement index (filter: map_id) read this collection.
        const rows = (options.overlays ?? []).map((row) => ({ object_type: 'image-overlay', ...row }))
        return { data: filter.map_id ? rows.filter((row) => row.map_id === filter.map_id._eq) : rows }
      }
      if (path === '/items/map_pins' && filter.icon) {
        return { data: options.pinsByMarkerStyle ?? [] }
      }
      if (path === '/items/map_pins') {
        return { data: options.pins ?? [] }
      }
      if (path === '/items/world_map_pin_settings') {
        return { data: options.markerStyleSettings ?? [] }
      }
      throw new Error(`unexpected Directus call: ${path} ${JSON.stringify(init?.query ?? {})}`)
    })
  }

  it('a file no map or overlay uses is not map-owned, and costs no usage scan', async () => {
    mockDirectus({})
    await expect(classifyMapOwnedAsset(player, 'portrait-file')).resolves.toEqual({
      mapOwned: false,
      hidden: false
    })
    // Portraits and every other non-map asset must keep their existing
    // cache behavior AND pay none of the scan cost.
    expect(checkFileUsageMock).not.toHaveBeenCalled()
  })

  it('a file used by a readable map is map-owned but not hidden', async () => {
    mockDirectus({ mapsByImageFile: [{ world: WORLD_ID, visibility: null }] })
    await expect(classifyMapOwnedAsset(player, 'visible-map-bg')).resolves.toEqual({
      mapOwned: true,
      hidden: false
    })
    expect(checkFileUsageMock).not.toHaveBeenCalled()
  })

  it('a file used ONLY by a hidden map is hidden', async () => {
    mockDirectus({ mapsByImageFile: [{ world: WORLD_ID, visibility: 'private' }] })
    checkFileUsageMock.mockResolvedValue({ status: 'none', places: [] })
    await expect(classifyMapOwnedAsset(player, 'gm-map-bg')).resolves.toEqual({
      mapOwned: true,
      hidden: true
    })
  })

  it('the same file is still served to Owner/GM', async () => {
    mockDirectus({ mapsByImageFile: [{ world: WORLD_ID, visibility: 'private' }] })
    await expect(classifyMapOwnedAsset(gm, 'gm-map-bg')).resolves.toEqual({
      mapOwned: true,
      hidden: false
    })
  })

  it('a file on a hidden individual overlay (object-id override) of an otherwise-readable map is hidden', async () => {
    mockDirectus({
      overlays: [{ map_id: 'map-1', layer_id: 'image-overlays', object_id: 'overlay-obj-1', properties: { imageFileId: 'overlay-file' } }],
      mapsById: { 'map-1': { id: 'map-1', world: WORLD_ID, visibility: null, layer_visibility: { 'overlay-obj-1': 'private' } } }
    })
    checkFileUsageMock.mockResolvedValue({ status: 'none', places: [] })
    await expect(classifyMapOwnedAsset(player, 'overlay-file')).resolves.toEqual({
      mapOwned: true,
      hidden: true
    })
  })

  it('a file on a REVEALED individual overlay is not hidden, even while a DIFFERENT overlay object-id on the same map is hidden', async () => {
    mockDirectus({
      overlays: [{ map_id: 'map-1', layer_id: 'image-overlays', object_id: 'overlay-obj-2', properties: { imageFileId: 'overlay-file' } }],
      mapsById: { 'map-1': { id: 'map-1', world: WORLD_ID, visibility: null, layer_visibility: { 'overlay-obj-1': 'private' } } }
    })
    await expect(classifyMapOwnedAsset(player, 'overlay-file')).resolves.toEqual({
      mapOwned: true,
      hidden: false
    })
  })

  it('hiding the LAYER an overlay resolves to hides its artwork (legacy overlays resolve to their bucket layer)', async () => {
    // Authored layer stack: an overlay's layer is where the stack places it
    // (here, with no stack stored, the default layer named by its creation
    // hint). Hiding that layer must hide the artwork even though the
    // overlay's own key has no override -- the old object-key-only check
    // left it servable through the generic asset routes.
    mockDirectus({
      overlays: [{ map_id: 'map-1', layer_id: 'image-overlays', object_id: 'overlay-obj-1', properties: { imageFileId: 'overlay-file' } }],
      mapsById: { 'map-1': { id: 'map-1', world: WORLD_ID, visibility: null, layer_visibility: { 'image-overlays': 'private' } } }
    })
    checkFileUsageMock.mockResolvedValue({ status: 'none', places: [] })
    await expect(classifyMapOwnedAsset(player, 'overlay-file')).resolves.toEqual({
      mapOwned: true,
      hidden: true
    })
  })

  it('a hidden layer that does NOT contain the overlay does not hide it', async () => {
    mockDirectus({
      overlays: [{ map_id: 'map-1', layer_id: 'image-overlays', object_id: 'overlay-obj-1', properties: { imageFileId: 'overlay-file' } }],
      mapsById: { 'map-1': { id: 'map-1', world: WORLD_ID, visibility: null, layer_visibility: { roads: 'private' } } }
    })
    await expect(classifyMapOwnedAsset(player, 'overlay-file')).resolves.toEqual({
      mapOwned: true,
      hidden: false
    })
  })

  it('finds EVERY overlay holding the file across multiple pages and multiple overlays on one map', async () => {
    const filler = Array.from({ length: 500 }, (_, i) => ({ map_id: 'map-9', layer_id: 'image-overlays', object_id: `x-${i}`, properties: { imageFileId: 'other' } }))
    const calls: number[] = []
    directusServiceRequestMock.mockImplementation(async (path: string, init: any) => {
      const filter = init?.query?.filter ?? {}
      if (path === '/items/maps' && filter.image_file) return { data: [] }
      if (path === '/items/maps' && filter.id) return { data: [{ id: 'map-1', world: WORLD_ID, visibility: null, layer_visibility: { 'overlay-hidden': 'private' } }] }
      if (path === '/items/scene_layer_objects' && filter.map_id) {
        return { data: [
          { object_type: 'image-overlay', map_id: 'map-1', layer_id: 'image-overlays', object_id: 'overlay-hidden', properties: { imageFileId: 'shared' } },
          { object_type: 'image-overlay', map_id: 'map-1', layer_id: 'image-overlays', object_id: 'overlay-ok', properties: { imageFileId: 'shared' } }
        ] }
      }
      if (path === '/items/scene_layer_objects') {
        const page = Number(init.query.page)
        calls.push(page)
        if (page === 1) return { data: filler }
        return { data: [
          { map_id: 'map-1', object_id: 'overlay-hidden', properties: { imageFileId: 'shared' } },
          { map_id: 'map-1', object_id: 'overlay-ok', properties: { imageFileId: 'shared' } }
        ] }
      }
      if (path === '/items/map_pins') return { data: [] }
      if (path === '/items/world_map_pin_settings') return { data: [] }
      throw new Error(`unexpected ${path}`)
    })
    // The owner on page 2 is only reachable if pagination continues; one
    // of the two overlays is readable, so the shared file is servable.
    await expect(classifyMapOwnedAsset(player, 'shared')).resolves.toEqual({ mapOwned: true, hidden: false })
    expect(calls).toEqual([1, 2])
  })

  it('a pin on a map the viewer CAN read keeps a hidden map\'s shared file renderable', async () => {
    mockDirectus({
      mapsByImageFile: [{ world: WORLD_ID, visibility: 'private' }],
      pins: [{ map_id: 'visible-map' }],
      mapsById: { 'visible-map': { id: 'visible-map', world: WORLD_ID, visibility: null } }
    })
    await expect(classifyMapOwnedAsset(player, 'shared-file')).resolves.toEqual({
      mapOwned: true,
      hidden: false
    })
    // Resolved from the pin's own map -- never from media-usage, whose
    // map-pin surface would have claimed readable either way.
    expect(checkFileUsageMock).not.toHaveBeenCalled()
  })

  it('a pin on a HIDDEN map does not unblock the file', async () => {
    mockDirectus({
      mapsByImageFile: [{ world: WORLD_ID, visibility: 'private' }],
      pins: [{ map_id: 'gm-map' }],
      mapsById: { 'gm-map': { id: 'gm-map', world: WORLD_ID, visibility: 'private' } }
    })
    checkFileUsageMock.mockResolvedValue({ status: 'none', places: [] })
    await expect(classifyMapOwnedAsset(player, 'shared-file')).resolves.toEqual({
      mapOwned: true,
      hidden: true
    })
  })

  // Player World Map pass -- pins now carry their own `visibility`
  // ('world' | 'private' | null), checked via `isPinReadable` alongside
  // the pin's map. These three cover the new dimension this added: a
  // GM-only PIN (not map) hiding "pin-only artwork" on an otherwise fully
  // readable map, and the invariant that a pin's own visibility can only
  // ever narrow, never widen, past its map's.
  it('a GM-only pin on an otherwise-readable map does not unblock the file for a Player', async () => {
    mockDirectus({
      mapsByImageFile: [{ world: WORLD_ID, visibility: 'private' }],
      pins: [{ map_id: 'visible-map', visibility: 'private' }],
      mapsById: { 'visible-map': { id: 'visible-map', world: WORLD_ID, visibility: null } }
    })
    checkFileUsageMock.mockResolvedValue({ status: 'none', places: [] })
    await expect(classifyMapOwnedAsset(player, 'pin-only-artwork')).resolves.toEqual({
      mapOwned: true,
      hidden: true
    })
  })

  it('the SAME GM-only pin still unblocks the file for Owner/GM', async () => {
    mockDirectus({
      mapsByImageFile: [{ world: WORLD_ID, visibility: 'private' }],
      pins: [{ map_id: 'visible-map', visibility: 'private' }],
      mapsById: { 'visible-map': { id: 'visible-map', world: WORLD_ID, visibility: null } }
    })
    await expect(classifyMapOwnedAsset(gm, 'pin-only-artwork')).resolves.toEqual({
      mapOwned: true,
      hidden: false
    })
  })

  // A file that is a pin's OWN standalone image -- never also a map
  // background or overlay image -- used to skip this whole function: the
  // early-return guard above only checked `mapOwners`/`overlayOwners`,
  // fetched BEFORE `pinOwners` existed, so a truly pin-only file always
  // took the "not map-owned" exit and was served unconditionally
  // regardless of the pin's own visibility. This is the actual
  // "pin-only artwork" case (the test above still has a map-image owner
  // too, so it never reached that early return).
  it('a file used ONLY by a GM-only pin (no map/overlay reference at all) is hidden from a Player', async () => {
    mockDirectus({
      pins: [{ map_id: 'visible-map', visibility: 'private' }],
      mapsById: { 'visible-map': { id: 'visible-map', world: WORLD_ID, visibility: null } }
    })
    checkFileUsageMock.mockResolvedValue({ status: 'none', places: [] })
    await expect(classifyMapOwnedAsset(player, 'truly-pin-only-artwork')).resolves.toEqual({
      mapOwned: true,
      hidden: true
    })
  })

  it('the same truly-pin-only file is served to Owner/GM', async () => {
    mockDirectus({
      pins: [{ map_id: 'visible-map', visibility: 'private' }],
      mapsById: { 'visible-map': { id: 'visible-map', world: WORLD_ID, visibility: null } }
    })
    await expect(classifyMapOwnedAsset(gm, 'truly-pin-only-artwork')).resolves.toEqual({
      mapOwned: true,
      hidden: false
    })
  })

  it('a truly-pin-only file is visible to a Player once the pin is revealed', async () => {
    mockDirectus({
      pins: [{ map_id: 'visible-map', visibility: 'world' }],
      mapsById: { 'visible-map': { id: 'visible-map', world: WORLD_ID, visibility: null } }
    })
    await expect(classifyMapOwnedAsset(player, 'truly-pin-only-artwork')).resolves.toEqual({
      mapOwned: true,
      hidden: false
    })
  })

  // Selective pin reveals pass -- "Specific Players" pin-only artwork,
  // via BOTH generic asset routes (/api/assets/:id and
  // /api/asset-proxy/:id both call classifyMapOwnedAsset, so this is the
  // one shared enforcement point for each).
  describe('specific-players pin-only artwork', () => {
    const otherPlayer = principal('acct-other-player', { [WORLD_ID]: ['world.read'] })

    it('a file used ONLY by a specific-players pin is served to the listed account', async () => {
      mockDirectus({
        pins: [{ map_id: 'visible-map', visibility: 'specific', visibility_account_ids: ['acct-player'] }],
        mapsById: { 'visible-map': { id: 'visible-map', world: WORLD_ID, visibility: null } }
      })
      await expect(classifyMapOwnedAsset(player, 'specific-pin-artwork')).resolves.toEqual({
        mapOwned: true,
        hidden: false
      })
    })

    it('the SAME file is withheld from a World member not on the list', async () => {
      mockDirectus({
        pins: [{ map_id: 'visible-map', visibility: 'specific', visibility_account_ids: ['acct-player'] }],
        mapsById: { 'visible-map': { id: 'visible-map', world: WORLD_ID, visibility: null } }
      })
      checkFileUsageMock.mockResolvedValue({ status: 'none', places: [] })
      await expect(classifyMapOwnedAsset(otherPlayer, 'specific-pin-artwork')).resolves.toEqual({
        mapOwned: true,
        hidden: true
      })
    })

    it('Owner/GM is served the file regardless of the roster', async () => {
      mockDirectus({
        pins: [{ map_id: 'visible-map', visibility: 'specific', visibility_account_ids: ['acct-player'] }],
        mapsById: { 'visible-map': { id: 'visible-map', world: WORLD_ID, visibility: null } }
      })
      await expect(classifyMapOwnedAsset(gm, 'specific-pin-artwork')).resolves.toEqual({
        mapOwned: true,
        hidden: false
      })
    })

    it('a specific-players pin does NOT unblock the file when its own map is HIDDEN, even for a listed account', async () => {
      mockDirectus({
        pins: [{ map_id: 'gm-map', visibility: 'specific', visibility_account_ids: ['acct-player'] }],
        mapsById: { 'gm-map': { id: 'gm-map', world: WORLD_ID, visibility: 'private' } }
      })
      checkFileUsageMock.mockResolvedValue({ status: 'none', places: [] })
      await expect(classifyMapOwnedAsset(player, 'specific-pin-artwork')).resolves.toEqual({
        mapOwned: true,
        hidden: true
      })
    })
  })

  it('a pin explicitly marked \'world\' does NOT unblock the file when its own map is HIDDEN -- a pin\'s visibility narrows, never widens, past its map\'s', async () => {
    mockDirectus({
      mapsByImageFile: [{ world: WORLD_ID, visibility: 'private' }],
      pins: [{ map_id: 'gm-map', visibility: 'world' }],
      mapsById: { 'gm-map': { id: 'gm-map', world: WORLD_ID, visibility: 'private' } }
    })
    checkFileUsageMock.mockResolvedValue({ status: 'none', places: [] })
    await expect(classifyMapOwnedAsset(player, 'shared-file')).resolves.toEqual({
      mapOwned: true,
      hidden: true
    })
  })

  it('a readable article keeps a hidden map\'s shared file renderable', async () => {
    mockDirectus({ mapsByImageFile: [{ world: WORLD_ID, visibility: 'private' }] })
    checkFileUsageMock.mockResolvedValue({
      status: 'in-use',
      places: [{ surface: 'entity-block', recordId: 'b1', label: 'Article', protected: false, kind: 'current' }]
    })
    await expect(classifyMapOwnedAsset(player, 'shared-file')).resolves.toEqual({
      mapOwned: true,
      hidden: false
    })
  })

  it('an article the viewer cannot read does not unblock the file', async () => {
    mockDirectus({ mapsByImageFile: [{ world: WORLD_ID, visibility: 'private' }] })
    checkFileUsageMock.mockResolvedValue({
      status: 'in-use',
      places: [{ surface: 'entity-block', recordId: 'b1', label: 'Protected reference', protected: true, kind: 'current' }]
    })
    await expect(classifyMapOwnedAsset(player, 'shared-file')).resolves.toMatchObject({ hidden: true })
  })

  // media-usage.ts reports these three surfaces with a hardcoded
  // `protected: false`; trusting that would let a hidden map's own
  // overlay/pin/background "prove" itself readable.
  it('never trusts media-usage\'s own map-owned surfaces as evidence of readability', async () => {
    mockDirectus({ mapsByImageFile: [{ world: WORLD_ID, visibility: 'private' }] })
    checkFileUsageMock.mockResolvedValue({
      status: 'in-use',
      places: [
        { surface: 'map-image', recordId: 'm1', label: 'Map', protected: false, kind: 'current' },
        { surface: 'image-overlay', recordId: 'o1', label: 'Overlay', protected: false, kind: 'current' },
        { surface: 'map-pin', recordId: 'p1', label: 'Pin', protected: false, kind: 'current' }
      ]
    })
    await expect(classifyMapOwnedAsset(player, 'shared-file')).resolves.toMatchObject({ hidden: true })
  })

  it('a history-only reference is not a live readable reference', async () => {
    mockDirectus({ mapsByImageFile: [{ world: WORLD_ID, visibility: 'private' }] })
    checkFileUsageMock.mockResolvedValue({
      status: 'history-only',
      places: [{ surface: 'content-workspace-history', recordId: 'r1', label: 'History', protected: false, kind: 'history' }]
    })
    await expect(classifyMapOwnedAsset(player, 'shared-file')).resolves.toMatchObject({ hidden: true })
  })

  it('a CONFIRMED readable reference wins over an incomplete scan', async () => {
    mockDirectus({ mapsByImageFile: [{ world: WORLD_ID, visibility: 'private' }] })
    checkFileUsageMock.mockResolvedValue({
      status: 'unknown',
      places: [{ surface: 'entity-image', recordId: 'e1', label: 'Portrait', protected: false, kind: 'current' }]
    })
    await expect(classifyMapOwnedAsset(player, 'shared-file')).resolves.toMatchObject({ hidden: false })
  })

  it('fails closed when the scan cannot confirm anything', async () => {
    mockDirectus({ mapsByImageFile: [{ world: WORLD_ID, visibility: 'private' }] })
    checkFileUsageMock.mockResolvedValue({ status: 'unknown', places: [] })
    await expect(classifyMapOwnedAsset(player, 'shared-file')).resolves.toMatchObject({ hidden: true })
  })

  it('fails closed when the scan itself throws', async () => {
    mockDirectus({ mapsByImageFile: [{ world: WORLD_ID, visibility: 'private' }] })
    checkFileUsageMock.mockRejectedValue(new Error('usage scan busy'))
    await expect(classifyMapOwnedAsset(player, 'shared-file')).resolves.toMatchObject({ hidden: true })
  })

  it('map-editing capability does not unhide a GM-only map\'s artwork', async () => {
    mockDirectus({ mapsByImageFile: [{ world: WORLD_ID, visibility: 'private' }] })
    checkFileUsageMock.mockResolvedValue({ status: 'none', places: [] })
    await expect(classifyMapOwnedAsset(worldbuilder, 'gm-map-bg')).resolves.toMatchObject({ hidden: true })
  })

  it('matches an overlay that stores its file under the legacy `fileId` property name', async () => {
    mockDirectus({
      overlays: [{ map_id: 'map-1', layer_id: 'image-overlays', object_id: 'overlay-obj-1', properties: { fileId: 'overlay-file' } }],
      mapsById: { 'map-1': { id: 'map-1', world: WORLD_ID, visibility: null } }
    })
    await expect(classifyMapOwnedAsset(player, 'overlay-file')).resolves.toEqual({
      mapOwned: true,
      hidden: false
    })
  })

  it('ignores overlays that reference a different file', async () => {
    mockDirectus({
      overlays: [{ map_id: 'map-1', layer_id: 'image-overlays', object_id: 'overlay-obj-1', properties: { imageFileId: 'some-other-file' } }]
    })
    await expect(classifyMapOwnedAsset(player, 'overlay-file')).resolves.toEqual({
      mapOwned: false,
      hidden: false
    })
  })

  // Custom Marker Artwork pass -- a Marker Style's artwork file is never
  // referenced directly by a pin (`map_pins.image`); it is reached
  // indirectly through the pin's own `icon` (the Marker Style's id). See
  // findPinOwnersByMarkerStyleArtwork's own header for the two-step
  // lookup this exercises.
  describe('artwork reached through a Marker Style (not a pin\'s own `image`)', () => {
    it('a file referenced only by a Marker Style, with zero pins using that style yet, is not map-owned', async () => {
      mockDirectus({
        markerStyleSettings: [{ id: 'settings-1', marker_styles: [{ id: 'style-1', label: 'Banner', icon: 'flag', artworkFileId: 'artwork-file' }] }],
        pinsByMarkerStyle: []
      })
      await expect(classifyMapOwnedAsset(player, 'artwork-file')).resolves.toEqual({
        mapOwned: false,
        hidden: false
      })
    })

    it('a pin selecting that Marker Style, on a map the viewer CAN read, makes the artwork readable', async () => {
      mockDirectus({
        markerStyleSettings: [{ id: 'settings-1', marker_styles: [{ id: 'style-1', label: 'Banner', icon: 'flag', artworkFileId: 'artwork-file' }] }],
        pinsByMarkerStyle: [{ map_id: 'visible-map' }],
        mapsById: { 'visible-map': { id: 'visible-map', world: WORLD_ID, visibility: null } }
      })
      await expect(classifyMapOwnedAsset(player, 'artwork-file')).resolves.toEqual({
        mapOwned: true,
        hidden: false
      })
    })

    it('a pin selecting that Marker Style, on a HIDDEN map, does not unblock the artwork for a Player', async () => {
      mockDirectus({
        markerStyleSettings: [{ id: 'settings-1', marker_styles: [{ id: 'style-1', label: 'Banner', icon: 'flag', artworkFileId: 'artwork-file' }] }],
        pinsByMarkerStyle: [{ map_id: 'gm-map' }],
        mapsById: { 'gm-map': { id: 'gm-map', world: WORLD_ID, visibility: 'private' } }
      })
      checkFileUsageMock.mockResolvedValue({ status: 'none', places: [] })
      await expect(classifyMapOwnedAsset(player, 'artwork-file')).resolves.toEqual({
        mapOwned: true,
        hidden: true
      })
    })

    it('the same hidden-map pin still unblocks the artwork for Owner/GM', async () => {
      mockDirectus({
        markerStyleSettings: [{ id: 'settings-1', marker_styles: [{ id: 'style-1', label: 'Banner', icon: 'flag', artworkFileId: 'artwork-file' }] }],
        pinsByMarkerStyle: [{ map_id: 'gm-map' }],
        mapsById: { 'gm-map': { id: 'gm-map', world: WORLD_ID, visibility: 'private' } }
      })
      await expect(classifyMapOwnedAsset(gm, 'artwork-file')).resolves.toEqual({
        mapOwned: true,
        hidden: false
      })
    })

    it('a pin\'s own GM-only visibility on an otherwise-readable map still hides the artwork for a Player', async () => {
      mockDirectus({
        markerStyleSettings: [{ id: 'settings-1', marker_styles: [{ id: 'style-1', label: 'Banner', icon: 'flag', artworkFileId: 'artwork-file' }] }],
        pinsByMarkerStyle: [{ map_id: 'visible-map', visibility: 'private' }],
        mapsById: { 'visible-map': { id: 'visible-map', world: WORLD_ID, visibility: null } }
      })
      checkFileUsageMock.mockResolvedValue({ status: 'none', places: [] })
      await expect(classifyMapOwnedAsset(player, 'artwork-file')).resolves.toEqual({
        mapOwned: true,
        hidden: true
      })
    })

    it('a Marker Style entry referencing a DIFFERENT file is ignored', async () => {
      mockDirectus({
        markerStyleSettings: [{ id: 'settings-1', marker_styles: [{ id: 'style-1', label: 'Banner', icon: 'flag', artworkFileId: 'some-other-file' }] }]
      })
      await expect(classifyMapOwnedAsset(player, 'artwork-file')).resolves.toEqual({
        mapOwned: false,
        hidden: false
      })
    })
  })
})
