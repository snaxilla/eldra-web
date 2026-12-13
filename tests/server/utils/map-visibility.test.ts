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
  requireMapReadAccess,
  requireMapVisibilityWriteAccess,
  type MapVisibilityInfo
} from '../../../server/utils/map-visibility'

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
      layerVisibility: { 'gm-notes': 'private' }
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
      layerVisibility: { 'overlay-obj-1': 'world' }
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
        return { data: options.overlays ?? [] }
      }
      if (path === '/items/map_pins') {
        return { data: options.pins ?? [] }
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

  it('the shared Scene-layer bucket id is never consulted -- hiding one overlay does not key off \'image-overlays\'', async () => {
    // Regression guard for the exact bug this pass's write-side design
    // decision warns about: if this ever again checked the bucket id
    // instead of the object's own id, a `layer_visibility` override
    // keyed by a bucket id would incorrectly hide every overlay sharing
    // it. Here the override is (incorrectly, hypothetically) keyed by
    // the bucket id itself -- it must be ignored.
    mockDirectus({
      overlays: [{ map_id: 'map-1', layer_id: 'image-overlays', object_id: 'overlay-obj-1', properties: { imageFileId: 'overlay-file' } }],
      mapsById: { 'map-1': { id: 'map-1', world: WORLD_ID, visibility: null, layer_visibility: { 'image-overlays': 'private' } } }
    })
    await expect(classifyMapOwnedAsset(player, 'overlay-file')).resolves.toEqual({
      mapOwned: true,
      hidden: false
    })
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
})
