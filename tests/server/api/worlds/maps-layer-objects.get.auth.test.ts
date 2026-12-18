// World Read Authorization pass. GET /api/worlds/:id/maps/:mapId/layer-objects
// previously read neither the World id route param (present, simply
// unused) nor `event.context.principal` -- ANY authenticated account could
// request ANY mapId's layer objects regardless of which World it belonged
// to. This file covers both the new membership check and the new
// map-belongs-to-this-World check.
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

const { listLayerObjectsMock } = vi.hoisted(() => ({
  listLayerObjectsMock: vi.fn()
}))

vi.mock('../../../../server/utils/scene-layer-objects', () => ({
  listLayerObjects: listLayerObjectsMock
}))

vi.hoisted(() => Object.assign(globalThis as any, {
  defineEventHandler: (handler: any) => handler,
  getRouterParam: (event: any, name: string) => event?.context?.params?.[name],
  getQuery: (event: any) => event?.context?.query || {},
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const { default: handler } = await import('../../../../server/api/worlds/[id]/maps/[mapId]/layer-objects/index.get')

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

function event(p: Principal | null, worldId: string = WORLD_ID, mapId: string = MAP_ID): H3Event {
  return { context: { params: { id: worldId, mapId }, query: {}, principal: p } } as unknown as H3Event
}

// Narrow local shape for this route's response, just precise enough for
// what these tests read -- avoids `any` for the handler's return value
// without needing the full, stricter LayerObject type (these mock rows
// are deliberately partial fixtures).
type LayerObjectsGetResult = {
  objects: Array<{ object: { objectId: string; properties?: { text?: string } } }>
  layerVisibility: Record<string, unknown> | null
}

beforeEach(() => {
  directusServiceRequestMock.mockReset()
  listLayerObjectsMock.mockReset().mockResolvedValue([])
})

describe('GET /api/worlds/:id/maps/:mapId/layer-objects -- authorization boundary', () => {
  it('unauthenticated caller: 401, no backend read attempted', async () => {
    await expect(handler(event(null))).rejects.toMatchObject({ statusCode: 401 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
    expect(listLayerObjectsMock).not.toHaveBeenCalled()
  })

  it('authenticated nonmember: 403, no backend read attempted', async () => {
    const p = principal({})
    await expect(handler(event(p))).rejects.toMatchObject({ statusCode: 403 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('member of a DIFFERENT World only: 403 for this World', async () => {
    const p = principal({ '999': ['world.read'] })
    await expect(handler(event(p, WORLD_ID))).rejects.toMatchObject({ statusCode: 403 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('World A route with a World B map id: 404, never returns World B layer objects', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    directusServiceRequestMock.mockResolvedValueOnce({ data: [{ id: MAP_ID, world: 999 }] })
    await expect(handler(event(p, WORLD_ID))).rejects.toMatchObject({ statusCode: 404 })
    expect(listLayerObjectsMock).not.toHaveBeenCalled()
  })

  it('authorized member, map genuinely in this World: request proceeds, existing response shape intact', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    directusServiceRequestMock.mockResolvedValueOnce({ data: [{ id: MAP_ID, world: Number(WORLD_ID) }] })

    const result = await handler(event(p, WORLD_ID))
    // GM Visibility Controls pass: an ordinary World.read-only member
    // (not Owner/GM) never receives the raw layer_visibility override
    // map -- see this route's own comment on why.
    expect(result).toEqual({ objects: [], layerVisibility: null })
    expect(listLayerObjectsMock).toHaveBeenCalledWith(MAP_ID)
  })

  it('rewrites image-overlay artwork URLs with the OBJECT\'s own id, not the shared Scene-layer bucket id', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    directusServiceRequestMock.mockResolvedValueOnce({ data: [{ id: MAP_ID, world: Number(WORLD_ID) }] })
    listLayerObjectsMock.mockResolvedValueOnce([
      {
        layerId: 'image-overlays',
        object: {
          objectId: 'overlay-obj-1',
          objectType: 'image-overlay',
          properties: { imageFileId: 'file-123' }
        }
      }
    ])

    const result = await handler(event(p, WORLD_ID))
    const imageUrl = (result as any).objects[0].object.properties.imageUrl
    expect(imageUrl).toBe(`/api/worlds/${WORLD_ID}/maps/${MAP_ID}/asset/file-123?layerId=overlay-obj-1`)
  })

  it('Owner/GM DOES receive the raw layer_visibility override map, for the layer editor to read current state from', async () => {
    const p = principal({ [WORLD_ID]: ['world.read', 'world.character.edit_any'] })
    directusServiceRequestMock.mockResolvedValueOnce({
      data: [{ id: MAP_ID, world: Number(WORLD_ID), layer_visibility: { 'overlay-obj-1': 'private' } }]
    })

    const result = await handler(event(p, WORLD_ID))
    expect(result).toEqual({ objects: [], layerVisibility: { 'overlay-obj-1': 'private' } })
  })

  // Text/Labels layer pass. This route's own per-object visibility filter
  // (isLayerReadable, keyed by each object's OWN objectId) is ALREADY
  // type-agnostic -- it was written for Image Overlays/Roads with no
  // per-type branch at all, so a 'label' object flows through the exact
  // same code path with zero route changes. These two tests pin that
  // down explicitly for Labels specifically, rather than leaving it as
  // an inference from the image-overlay/road cases above -- this is the
  // one GET route that can return a label's full text/coordinates/
  // styling, so it is the one audited here per this feature's own
  // "audit every endpoint that can return these objects" requirement.
  it('a label with a private override is excluded from a non-GM member\'s response -- no text/coordinates/style leak to an unauthorized reader', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    directusServiceRequestMock.mockResolvedValueOnce({
      data: [{ id: MAP_ID, world: Number(WORLD_ID), layer_visibility: { 'label-hidden-1': 'private' } }]
    })
    listLayerObjectsMock.mockResolvedValueOnce([
      {
        layerId: 'labels',
        object: {
          objectId: 'label-hidden-1',
          objectType: 'label',
          properties: { text: 'The Lich\'s Secret Vault' },
          geometry: { type: 'point', coordinates: { x: 1, y: 2 } },
          style: {}
        }
      },
      {
        layerId: 'labels',
        object: {
          objectId: 'label-visible-1',
          objectType: 'label',
          properties: { text: 'The Whispering Woods' },
          geometry: { type: 'point', coordinates: { x: 3, y: 4 } },
          style: {}
        }
      }
    ])

    const result = await handler(event(p, WORLD_ID)) as LayerObjectsGetResult
    const returnedIds = result.objects.map((entry) => entry.object.objectId)
    expect(returnedIds).toEqual(['label-visible-1'])
    expect(JSON.stringify(result)).not.toContain('Lich')
    // A non-GM member never receives the raw override map either -- see
    // the Owner/GM-only test above.
    expect(result.layerVisibility).toBeNull()
  })

  it('the SAME hidden label IS returned to the Owner/GM, with its full payload intact', async () => {
    const p = principal({ [WORLD_ID]: ['world.read', 'world.character.edit_any'] })
    directusServiceRequestMock.mockResolvedValueOnce({
      data: [{ id: MAP_ID, world: Number(WORLD_ID), layer_visibility: { 'label-hidden-1': 'private' } }]
    })
    listLayerObjectsMock.mockResolvedValueOnce([
      {
        layerId: 'labels',
        object: {
          objectId: 'label-hidden-1',
          objectType: 'label',
          properties: { text: 'The Lich\'s Secret Vault' },
          geometry: { type: 'point', coordinates: { x: 1, y: 2 } },
          style: {}
        }
      }
    ])

    const result = await handler(event(p, WORLD_ID)) as LayerObjectsGetResult
    expect(result.objects).toHaveLength(1)
    expect(result.objects[0].object.properties.text).toBe('The Lich\'s Secret Vault')
  })
})

// Shared Text layer visibility pass. `layer_visibility` is a generic
// `Record<string, visibility>` -- `layer-visibility.post.ts` already lets
// a GM set ANY string key, including the shared Scene-layer BUCKET id
// ('labels'/'image-overlays'/'roads'), not only an individual object's
// own objectId. This route's own filter previously only ever checked the
// per-object key (see the "GM Visibility Controls pass" comment above),
// so a bucket-level override was silently never enforced for ANY object
// type -- a personal client-side layer-hide toggle and a per-object
// override are NOT the same thing as a shared/GM layer-level visibility
// setting, and the latter had no read-side effect at all until this pass.
// Fixed generically (same filter serves image-overlay/road/label alike),
// verified here specifically for Labels per this feature's own "hidden
// Text layer reveals nothing" requirement.
describe('GET /api/worlds/:id/maps/:mapId/layer-objects -- shared Text layer visibility (layer_visibility bucket key)', () => {
  const HIDDEN_LABEL_TEXT = 'The Lich\'s Hidden Sanctum'

  function mockHiddenLabelsLayer() {
    listLayerObjectsMock.mockResolvedValueOnce([
      {
        layerId: 'labels',
        object: {
          objectId: 'label-bucket-1',
          objectType: 'label',
          properties: { text: HIDDEN_LABEL_TEXT },
          geometry: { type: 'point', coordinates: { x: 5, y: 6 } },
          style: {}
        }
      }
    ])
  }

  it('a Player gets no label text/coordinates/identifying payload when the whole Text layer is hidden via the bucket key, even though the label has no override of its own', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    directusServiceRequestMock.mockResolvedValueOnce({
      data: [{ id: MAP_ID, world: Number(WORLD_ID), layer_visibility: { labels: 'private' } }]
    })
    mockHiddenLabelsLayer()

    const result = await handler(event(p, WORLD_ID)) as LayerObjectsGetResult
    expect(result.objects).toHaveLength(0)
    expect(JSON.stringify(result)).not.toContain('Lich')
    expect(JSON.stringify(result)).not.toContain('label-bucket-1')
  })

  it('direct/generic reads cannot bypass the layer gate by narrowing the query to ?layerId=labels', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    directusServiceRequestMock.mockResolvedValueOnce({
      data: [{ id: MAP_ID, world: Number(WORLD_ID), layer_visibility: { labels: 'private' } }]
    })
    mockHiddenLabelsLayer()

    // The `?layerId=` query param only narrows the RESOLVED layer the
    // response is filtered to -- it is not itself a security control, and
    // explicitly requesting the hidden layer must not surface anything the
    // broader request above wouldn't.
    const scopedEvent = event(p, WORLD_ID)
    ;(scopedEvent as unknown as { context: { query: Record<string, string> } }).context.query = { layerId: 'labels' }

    const result = await handler(scopedEvent) as LayerObjectsGetResult
    expect(result.objects).toHaveLength(0)
  })

  it('Owner/GM retains access to the same hidden Text layer', async () => {
    const p = principal({ [WORLD_ID]: ['world.read', 'world.character.edit_any'] })
    directusServiceRequestMock.mockResolvedValueOnce({
      data: [{ id: MAP_ID, world: Number(WORLD_ID), layer_visibility: { labels: 'private' } }]
    })
    mockHiddenLabelsLayer()

    const result = await handler(event(p, WORLD_ID)) as LayerObjectsGetResult
    expect(result.objects).toHaveLength(1)
    expect(result.objects[0].object.properties.text).toBe(HIDDEN_LABEL_TEXT)
  })

  it('revealing the layer (override cleared) makes the SAME label readable again to a Player', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    directusServiceRequestMock.mockResolvedValueOnce({
      data: [{ id: MAP_ID, world: Number(WORLD_ID), layer_visibility: {} }]
    })
    mockHiddenLabelsLayer()

    const result = await handler(event(p, WORLD_ID)) as LayerObjectsGetResult
    expect(result.objects).toHaveLength(1)
    expect(result.objects[0].object.properties.text).toBe(HIDDEN_LABEL_TEXT)
  })

  it('an individual label\'s own "world" override does not punch through a hidden Text layer bucket (AND semantics, matching pin-vs-map precedent)', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    directusServiceRequestMock.mockResolvedValueOnce({
      data: [{ id: MAP_ID, world: Number(WORLD_ID), layer_visibility: { labels: 'private', 'label-bucket-1': 'world' } }]
    })
    mockHiddenLabelsLayer()

    const result = await handler(event(p, WORLD_ID)) as LayerObjectsGetResult
    expect(result.objects).toHaveLength(0)
  })
})
