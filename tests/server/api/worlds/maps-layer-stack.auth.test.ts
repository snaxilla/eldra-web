/* eslint-disable @typescript-eslint/no-explicit-any -- test doubles for untyped h3 globals and loosely typed responses */
// Layer-stack routes: authorization, audience and hidden-metadata behavior.
// The stack itself runs on the in-memory store (same contract as Postgres,
// proven against real Postgres in tests/integration/map-layer-stack-atomic.*);
// only the map lookup is mocked so the REAL visibility rules
// (isLayerReadable / isLayerReadableByPlayers / mayReadRecord) are what these
// tests exercise.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import type { Principal, WorldCapability } from '../../../../server/utils/authorization'

const { mapInfoRef } = vi.hoisted(() => ({
  mapInfoRef: { current: null as any }
}))

vi.mock('../../../../server/utils/map-visibility', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../server/utils/map-visibility')>()
  return {
    ...actual,
    requireMapReadAccess: vi.fn(async (principal: Principal | null) => {
      if (!principal) throw Object.assign(new Error('Authentication required'), { statusCode: 401 })
      return mapInfoRef.current
    }),
    requireMapSceneWriteAccess: vi.fn(async (principal: Principal | null, worldId: string) => {
      if (!principal) throw Object.assign(new Error('Authentication required'), { statusCode: 401 })
      const { requireCapability } = await import('../../../../server/utils/authorization')
      requireCapability(principal, 'world.scene.edit', { kind: 'world', worldId: String(worldId) })
      return mapInfoRef.current
    })
  }
})

vi.mock('../../../../server/utils/map-realtime-bridge', () => ({
  broadcastMapVisibilityChanged: vi.fn()
}))

vi.mock('../../../../server/utils/map-layer-stack-objects', () => ({
  defaultObjectCatalog: {
    async list() { return [] },
    async remove() {}
  }
}))

const bodyRef = vi.hoisted(() => ({ current: {} as any }))
vi.hoisted(() => Object.assign(globalThis as any, {
  defineEventHandler: (handler: any) => handler,
  getRouterParam: (event: any, name: string) => event?.context?.params?.[name],
  readBody: async () => bodyRef.current,
  createError: (input: { statusCode: number; statusMessage?: string; data?: unknown }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const { __setMapLayerStackStoreForTesting, createInMemoryMapLayerStackStore } =
  await import('../../../../server/utils/map-layer-stack-atomic')
const { loadMapLayerStack } = await import('../../../../server/utils/map-layer-stack')
const getStack = (await import('../../../../server/api/worlds/[id]/maps/[mapId]/layer-stack/index.get')).default
const createLayerRoute = (await import('../../../../server/api/worlds/[id]/maps/[mapId]/layer-stack/layers.post')).default
const reorderRoute = (await import('../../../../server/api/worlds/[id]/maps/[mapId]/layer-stack/reorder.post')).default
const patchLayer = (await import('../../../../server/api/worlds/[id]/maps/[mapId]/layer-stack/layers/[layerId].patch')).default

const WORLD = '5'
const MAP = '11111111-1111-4111-8111-111111111111'

function principal(caps: WorldCapability[]): Principal {
  return {
    accountId: 'a',
    accountLookupKeys: ['a'],
    platformCapabilities: new Set(),
    worldCapabilities: new Map([[WORLD, new Set(caps)]])
  } as Principal
}
const GM = principal(['world.read', 'world.scene.edit', 'world.map.edit', 'world.character.edit_any'])
const BUILDER = principal(['world.read', 'world.scene.edit', 'world.map.edit'])
const PLAYER = principal(['world.read'])

function event(p: Principal | null, extra: Record<string, string> = {}): H3Event {
  return { context: { params: { id: WORLD, mapId: MAP, ...extra }, principal: p } } as unknown as H3Event
}

// Map is world-visible by default; the "secret" layer is GM-only.
function setMap(layerVisibility: Record<string, string> | null) {
  mapInfoRef.current = { id: MAP, worldId: WORLD, visibility: 'world', layerVisibility, pinDefaultVisibility: null }
}

beforeEach(() => {
  __setMapLayerStackStoreForTesting(createInMemoryMapLayerStackStore())
  bodyRef.current = {}
  setMap(null)
})

describe('GET layer-stack -- filtering', () => {
  it('unauthenticated: 401', async () => {
    await expect(getStack(event(null))).rejects.toMatchObject({ statusCode: 401 })
  })

  it('a Player never receives a GM-only layer: no id, no name, no audience, no revision', async () => {
    bodyRef.current = { name: 'Secret Fleet', contentType: 'image-overlays' }
    const { layerId } = await createLayerRoute(event(GM))
    setMap({ [layerId]: 'private' })

    const player = await getStack(event(PLAYER)) as any
    const serialized = JSON.stringify(player)
    expect(serialized).not.toContain('Secret Fleet')
    expect(serialized).not.toContain(layerId)
    expect(player.revision).toBeNull()
    expect(player.layers.every((l: any) => !('audience' in l))).toBe(true)

    const gm = await getStack(event(GM)) as any
    expect(gm.layers.find((l: any) => l.layerId === layerId)).toMatchObject({ name: 'Secret Fleet', audience: 'private' })
    expect(typeof gm.revision).toBe('number')
  })

  it('a Worldbuilder sees authoring state (revision) but neither audience nor GM-only layers', async () => {
    bodyRef.current = { name: 'GM Notes', contentType: 'labels' }
    const { layerId } = await createLayerRoute(event(GM))
    setMap({ [layerId]: 'private' })

    const builder = await getStack(event(BUILDER)) as any
    expect(builder.layers.some((l: any) => l.layerId === layerId)).toBe(false)
    expect(builder.layers.every((l: any) => !('audience' in l))).toBe(true)
    expect(typeof builder.revision).toBe('number')
  })
})

describe('layer writes -- who may author, and what the payload can never do', () => {
  it('a Player cannot create, rename or reorder', async () => {
    bodyRef.current = { name: 'x', contentType: 'roads' }
    await expect(createLayerRoute(event(PLAYER))).rejects.toMatchObject({ statusCode: 403 })
    bodyRef.current = { name: 'y' }
    await expect(patchLayer(event(PLAYER, { layerId: 'roads' }))).rejects.toMatchObject({ statusCode: 403 })
    bodyRef.current = { order: ['roads'], expectedRevision: 0 }
    await expect(reorderRoute(event(PLAYER))).rejects.toMatchObject({ statusCode: 403 })
  })

  it('a Worldbuilder may create a layer, but audience fields in the payload are ignored (stack unchanged, no override written)', async () => {
    bodyRef.current = { name: 'Fog', contentType: 'image-overlays', audience: 'private', visibility: 'private', layerVisibility: { x: 'private' } }
    const { layerId } = await createLayerRoute(event(BUILDER))
    const stack = await loadMapLayerStack(MAP)
    const layer = stack.layers.find((l) => l.layerId === layerId)!
    expect(layer).toMatchObject({ name: 'Fog', locked: false, opacity: 1 })
    expect(Object.keys(layer).sort()).toEqual(['contentType', 'layerId', 'locked', 'members', 'name', 'opacity'])
    // The route never touches map visibility state.
    expect(mapInfoRef.current.layerVisibility).toBeNull()
  })

  it('rename/lock/opacity accept only those fields and clamp opacity', async () => {
    bodyRef.current = { name: 'Haze', contentType: 'image-overlays' }
    const { layerId } = await createLayerRoute(event(GM))
    bodyRef.current = { name: '  Heavy Haze ', locked: true, opacity: 7, audience: 'private', members: ['x'] }
    await patchLayer(event(GM, { layerId }))
    const layer = (await loadMapLayerStack(MAP)).layers.find((l) => l.layerId === layerId)!
    expect(layer).toMatchObject({ name: 'Heavy Haze', locked: true, opacity: 1, members: [] })
  })

  it('a stale revision is a 409 stack-stale with nothing written', async () => {
    bodyRef.current = { name: 'A', contentType: 'roads' }
    await createLayerRoute(event(GM))
    const before = await loadMapLayerStack(MAP)
    bodyRef.current = { order: before.layers.map((l) => l.layerId).reverse(), expectedRevision: before.revision - 1 }
    await expect(reorderRoute(event(GM))).rejects.toMatchObject({ statusCode: 409, data: { code: 'stack-stale' } })
    expect((await loadMapLayerStack(MAP)).layers.map((l) => l.layerId)).toEqual(before.layers.map((l) => l.layerId))
  })

  it('a reorder that omits a layer the viewer can see is refused (stale picture), never silently partial', async () => {
    bodyRef.current = { name: 'B', contentType: 'roads' }
    await createLayerRoute(event(GM))
    const before = await loadMapLayerStack(MAP)
    bodyRef.current = { order: before.layers.slice(1).map((l) => l.layerId), expectedRevision: before.revision }
    await expect(reorderRoute(event(GM))).rejects.toMatchObject({ statusCode: 409 })
  })

  it('a Worldbuilder reordering never learns about or disturbs a hidden GM-only layer', async () => {
    bodyRef.current = { name: 'GM Only', contentType: 'image-overlays' }
    const { layerId: secret } = await createLayerRoute(event(GM))
    setMap({ [secret]: 'private' })

    const full = (await loadMapLayerStack(MAP)).layers.map((l) => l.layerId)
    const visible = full.filter((id) => id !== secret)
    const rev = (await loadMapLayerStack(MAP)).revision
    bodyRef.current = { order: [...visible].reverse(), expectedRevision: rev }
    await reorderRoute(event(BUILDER))

    const after = (await loadMapLayerStack(MAP)).layers.map((l) => l.layerId)
    expect(after).toHaveLength(full.length)
    expect(after).toContain(secret)
    expect(after.filter((id) => id !== secret)).toEqual([...visible].reverse())
  })
})
