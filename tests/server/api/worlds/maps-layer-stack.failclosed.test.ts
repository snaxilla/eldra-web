/* eslint-disable @typescript-eslint/no-explicit-any -- test doubles for untyped h3 globals */
// Losing stack persistence must FAIL CLOSED. A persisted private custom layer
// carries restrictions and ordering that the legacy default stack would
// discard, so when stack storage is missing/unreachable no route may fall back
// to defaults and thereby expose the layer's name, objects, coordinates or
// artwork. Only a SUCCESSFUL read that finds no row may use the defaults.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import type { Principal, WorldCapability } from '../../../../server/utils/authorization'

const { mapInfoRef, listLayerObjectsMock } = vi.hoisted(() => ({
  mapInfoRef: { current: null as any },
  listLayerObjectsMock: vi.fn()
}))

vi.mock('../../../../server/utils/map-visibility', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../server/utils/map-visibility')>()
  return {
    ...actual,
    requireMapReadAccess: vi.fn(async (principal: Principal | null) => {
      if (!principal) throw Object.assign(new Error('Authentication required'), { statusCode: 401 })
      return mapInfoRef.current
    })
  }
})
vi.mock('../../../../server/utils/scene-layer-objects', () => ({ listLayerObjects: listLayerObjectsMock }))
vi.mock('../../../../server/utils/map-realtime-bridge', () => ({ broadcastMapVisibilityChanged: vi.fn() }))

vi.hoisted(() => Object.assign(globalThis as any, {
  defineEventHandler: (handler: any) => handler,
  getRouterParam: (event: any, name: string) => event?.context?.params?.[name],
  getQuery: (event: any) => event?.context?.query || {},
  readBody: async () => ({}),
  createError: (input: { statusCode: number; statusMessage?: string; data?: unknown }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const atomic = await import('../../../../server/utils/map-layer-stack-atomic')
const { loadMapLayerStack } = await import('../../../../server/utils/map-layer-stack')
const { indexOverlayPlacements } = await import('../../../../server/utils/map-overlay-placement')
const getStack = (await import('../../../../server/api/worlds/[id]/maps/[mapId]/layer-stack/index.get')).default
const getObjects = (await import('../../../../server/api/worlds/[id]/maps/[mapId]/layer-objects/index.get')).default

const WORLD = '5'
const MAP = '11111111-1111-4111-8111-111111111111'
const SECRET_LAYER = 'secret-fleet-layer'
const SECRET_NAME = 'Secret Fleet'
const SECRET_FILE = '22222222-2222-4222-8222-222222222222'

function principal(caps: WorldCapability[]): Principal {
  return {
    accountId: 'a', accountLookupKeys: ['a'], platformCapabilities: new Set(),
    worldCapabilities: new Map([[WORLD, new Set(caps)]])
  } as Principal
}
const GM = principal(['world.read', 'world.scene.edit', 'world.map.edit', 'world.character.edit_any'])
const PLAYER = principal(['world.read'])
const event = (p: Principal | null): H3Event =>
  ({ context: { params: { id: WORLD, mapId: MAP }, query: {}, principal: p } }) as unknown as H3Event

// A persisted stack whose only overlay layer is GM-private and holds artwork.
async function seedPrivateLayer() {
  const store = atomic.createInMemoryMapLayerStackStore()
  atomic.__setMapLayerStackStoreForTesting(store)
  const seeded = await store.ensure(MAP, [
    { layerId: SECRET_LAYER, name: SECRET_NAME, contentType: 'image-overlays', locked: false, opacity: 1, members: ['ov-1'] },
    { layerId: 'pins', name: 'Pins', contentType: 'pins', locked: false, opacity: 1, members: [] }
  ])
  expect(seeded.ok).toBe(true)
  mapInfoRef.current = {
    id: MAP, worldId: WORLD, visibility: 'world',
    layerVisibility: { [SECRET_LAYER]: 'private' }, pinDefaultVisibility: null
  }
  listLayerObjectsMock.mockResolvedValue([{
    layerId: 'image-overlays',
    object: {
      objectId: 'ov-1', objectType: 'image-overlay', createdAt: '2026-01-01T00:00:00Z',
      geometry: { type: 'rect', coordinates: { x: 1234, y: 5678, width: 10, height: 10 } },
      properties: { imageFileId: SECRET_FILE, label: SECRET_NAME }
    }
  }])
}

const unavailable = (reason: 'persistence-unconfigured' | 'persistence-failure') => {
  const fail = async () => ({ ok: false as const, reason, message: 'ECONNREFUSED 10.0.0.9:5432 secret-detail' })
  return { read: fail, ensure: fail, mutate: fail } as any
}

beforeEach(async () => {
  listLayerObjectsMock.mockReset().mockResolvedValue([])
  await seedPrivateLayer()
})

describe('stack storage lost after a private custom layer was persisted', () => {
  it('sanity: with storage a Player sees nothing of the private layer, the GM sees it', async () => {
    const player = JSON.stringify(await getObjects(event(PLAYER)))
    expect(player).not.toContain('ov-1')
    expect(player).not.toContain(SECRET_FILE)
    const gm = JSON.stringify(await getObjects(event(GM)))
    expect(gm).toContain('ov-1')
  })

  for (const reason of ['persistence-unconfigured', 'persistence-failure'] as const) {
    describe(reason, () => {
      beforeEach(() => atomic.__setMapLayerStackStoreForTesting(unavailable(reason)))

      it('loadMapLayerStack throws a 503, never the default stack', async () => {
        await expect(loadMapLayerStack(MAP)).rejects.toMatchObject({ statusCode: 503 })
      })

      for (const [label, p] of [['Player', PLAYER], ['GM', GM]] as const) {
        it(`${label}: layer-stack GET is a 503 with no layer metadata`, async () => {
          const error: any = await getStack(event(p)).catch((e: unknown) => e)
          expect(error.statusCode).toBe(503)
          const text = JSON.stringify({ message: error.message, data: error.data })
          expect(text).not.toContain(SECRET_NAME)
          expect(text).not.toContain(SECRET_LAYER)
          expect(text).not.toContain('secret-detail')
          expect(text).not.toContain('ECONNREFUSED')
        })

        it(`${label}: layer-objects GET is a 503 with no objects, coordinates or artwork`, async () => {
          const error: any = await getObjects(event(p)).catch((e: unknown) => e)
          expect(error.statusCode).toBe(503)
          const text = JSON.stringify({ message: error.message, data: error.data })
          for (const leak of ['ov-1', '1234', '5678', SECRET_FILE, SECRET_NAME]) expect(text).not.toContain(leak)
        })
      }

      it('asset authorization (overlay placement index) fails closed instead of resolving into default layers', async () => {
        await expect(indexOverlayPlacements(MAP)).rejects.toMatchObject({ statusCode: 503 })
      })
    })
  }

  it('a successful read with NO row for the map still uses the legacy defaults', async () => {
    atomic.__setMapLayerStackStoreForTesting(atomic.createInMemoryMapLayerStackStore())
    const stack = await loadMapLayerStack('99999999-9999-4999-8999-999999999999')
    expect(stack.persisted).toBe(false)
    expect(stack.layers.map((l) => l.layerId)).toEqual(['image-overlays', 'roads', 'pins', 'effects', 'tokens', 'labels'])
  })
})
