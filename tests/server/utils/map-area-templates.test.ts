/* eslint-disable @typescript-eslint/no-explicit-any -- in-memory fakes for the Directus-backed modules */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildDefaultStack } from '../../../app/lib/eldra/map-layer-stack'
import type { MapScale } from '../../../app/lib/eldra/map-scale'

const WORLD = '7'
const MAP = 'map-1'
const feetScale: MapScale = { metersPerUnit: 0.3048, displayUnit: 'ft', extentWidth: 2400, extentHeight: 1600 }
const ft = (n: number) => n * 0.3048

// ---- fakes ------------------------------------------------------------------
type Row = { layerId: string, object: any }
let store: Row[] = []
let stack: { layers: any[], persisted: boolean, revision: number }
let scaleRecord: { scale: MapScale | null, authoritativeExtent: { width: number, height: number } | null }
let hiddenFromPlayers = new Set<string>()
const appended: string[] = []

vi.mock('../../../server/utils/scene-layer-objects', () => ({
  listLayerObjects: async () => store.map((row) => ({ layerId: row.layerId, object: structuredClone(row.object) })),
  getLayerObject: async (_map: string, id: string) => {
    const row = store.find((entry) => entry.object.objectId === id)
    return row ? { layerId: row.layerId, object: structuredClone(row.object) } : null
  },
  createLayerObject: async (_map: string, layerId: string, object: any) => { store.push({ layerId, object: structuredClone(object) }); return structuredClone(object) },
  updateLayerObject: async (_map: string, id: string, patch: any) => {
    const row = store.find((entry) => entry.object.objectId === id)
    if (!row) throw Object.assign(new Error('Layer object not found'), { statusCode: 404 })
    row.object = { ...row.object, ...structuredClone(patch), objectId: id }
    return structuredClone(row.object)
  },
  deleteLayerObject: async (_map: string, id: string) => { store = store.filter((entry) => entry.object.objectId !== id) }
}))
vi.mock('../../../server/utils/map-scale', () => ({ loadRecord: async () => scaleRecord }))
vi.mock('../../../server/utils/record-visibility', () => ({ isWorldOwnerOrGM: (principal: any) => principal?.role === 'gm' }))
vi.mock('../../../server/utils/map-visibility', () => ({
  requireMapReadAccess: async () => ({ id: MAP, worldId: WORLD, visibility: null, layerVisibility: null, pinDefaultVisibility: null }),
  isLayerReadable: (principal: any, _info: any, layerId: string) => principal?.role === 'gm' || !hiddenFromPlayers.has(layerId),
  isLayerReadableByPlayers: (_info: any, layerId: string) => !hiddenFromPlayers.has(layerId),
  requireMapSceneWriteAccess: async () => ({})
}))
vi.mock('../../../server/utils/map-layer-stack', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/utils/map-layer-stack')>()),
  loadMapLayerStack: async () => stack,
  appendObjectToLayer: async (_map: string, input: { objectId: string }) => { appended.push(input.objectId) }
}))

const { createAreaTemplate, listAreaTemplates, removeAreaTemplate, updateAreaTemplate, MAX_AREA_TEMPLATES_PER_PLAYER_PER_MAP } =
  await import('../../../server/utils/map-area-templates')

const gm = { accountId: 'gm-1', role: 'gm' } as any
const ann = { accountId: 'ann', role: 'player' } as any
const bob = { accountId: 'bob', role: 'player' } as any
const circle = (extra: Record<string, unknown> = {}) => ({ shape: 'circle', x: 500, y: 400, radiusMeters: ft(20), labelText: 'Fireball', ...extra })

async function status(promise: Promise<unknown>) {
  try { await promise; return 200 } catch (error) { return (error as { statusCode?: number }).statusCode ?? 500 }
}

beforeEach(() => {
  store = []
  appended.length = 0
  hiddenFromPlayers = new Set()
  stack = { layers: buildDefaultStack(), persisted: false, revision: 0 }
  scaleRecord = { scale: feetScale, authoritativeExtent: { width: 2400, height: 1600 } }
})

describe('area template storage and views', () => {
  it('stores real-world metres once, as a canonical scene object, and returns a creator-free view', async () => {
    const { template } = await createAreaTemplate(ann, WORLD, MAP, circle())
    const row = store[0]!
    expect(row.object.objectType).toBe('area-template')
    expect(row.object.geometry).toEqual({ type: 'point', coordinates: { x: 500, y: 400 } })
    expect(row.object.properties).toMatchObject({ shape: 'circle', radiusMeters: ft(20), displayUnit: 'ft', visibility: 'world', createdByAccountId: 'ann' })
    expect(row.layerId).toBe('effects')
    expect(template).toMatchObject({ shape: 'circle', radiusMeters: ft(20), label: 'Fireball', mine: true, canManage: true, layerId: 'effects' })
    expect(JSON.stringify(template)).not.toContain('createdBy')
    expect(JSON.stringify(template)).not.toContain('ann')
  })

  it('a rectangle keeps width and height in metres', async () => {
    const { template } = await createAreaTemplate(gm, WORLD, MAP, { shape: 'rectangle', x: 10, y: 10, widthMeters: ft(30), heightMeters: ft(10) })
    expect(template).toMatchObject({ shape: 'rectangle', widthMeters: ft(30), heightMeters: ft(10) })
    expect(template.radiusMeters).toBeUndefined()
  })
})

describe('scale and validation are enforced by the server', () => {
  it('refuses with "scale required" when the map has no scale, and when it is stale', async () => {
    scaleRecord = { scale: null, authoritativeExtent: { width: 2400, height: 1600 } }
    await expect(createAreaTemplate(ann, WORLD, MAP, circle())).rejects.toMatchObject({ statusCode: 409, data: { reason: 'scale-required' } })
    scaleRecord = { scale: feetScale, authoritativeExtent: { width: 4800, height: 3200 } }
    await expect(createAreaTemplate(ann, WORLD, MAP, circle())).rejects.toMatchObject({ statusCode: 409, data: { reason: 'scale-stale' } })
    expect(store).toHaveLength(0)
  })

  it('refuses bad sizes, positions, colours and units with 400 and writes nothing', async () => {
    for (const bad of [{ radiusMeters: 0 }, { radiusMeters: -1 }, { radiusMeters: 'big' }, { x: -5 }, { color: 'red' }, { displayUnit: 'parsec' }, { shape: 'cone' }, { visibility: 'gm' }]) {
      expect(await status(createAreaTemplate(ann, WORLD, MAP, circle(bad))), JSON.stringify(bad)).toBe(400)
    }
    expect(store).toHaveLength(0)
  })

  it('a client-supplied extent or creator is never trusted', async () => {
    await createAreaTemplate(ann, WORLD, MAP, circle({ extent: { width: 1, height: 1 }, createdByAccountId: 'gm-1' }))
    expect(store[0]!.object.properties.createdByAccountId).toBe('ann')
  })
})

describe('who may see and change what', () => {
  it('a Player manages their own overlay but cannot change or remove another Player\'s', async () => {
    const { template } = await createAreaTemplate(ann, WORLD, MAP, circle())
    expect(await status(updateAreaTemplate(ann, WORLD, MAP, template.id, { x: 600 }))).toBe(200)
    expect(await status(updateAreaTemplate(bob, WORLD, MAP, template.id, { x: 700 }))).toBe(403)
    expect(await status(removeAreaTemplate(bob, WORLD, MAP, template.id))).toBe(403)
    expect(store[0]!.object.geometry.coordinates.x).toBe(600)
    // Bob sees it (shared) but is told he cannot manage it.
    const seen = (await listAreaTemplates(bob, WORLD, MAP))[0]!
    expect(seen).toMatchObject({ mine: false, canManage: false })
    expect(await status(removeAreaTemplate(ann, WORLD, MAP, template.id))).toBe(200)
    expect(store).toHaveLength(0)
  })

  it('the GM manages every overlay, and ownership never changes hands', async () => {
    const { template } = await createAreaTemplate(ann, WORLD, MAP, circle())
    expect(await status(updateAreaTemplate(gm, WORLD, MAP, template.id, { radiusMeters: ft(40), labelText: 'Bigger' }))).toBe(200)
    expect(store[0]!.object.properties.createdByAccountId).toBe('ann')
    expect(store[0]!.object.name).toBe('Bigger')
    expect(await status(removeAreaTemplate(gm, WORLD, MAP, template.id))).toBe(200)
  })

  it('a private overlay is invisible to other Players: not listed, and 404 (not 403) to touch', async () => {
    const { template } = await createAreaTemplate(ann, WORLD, MAP, circle({ visibility: 'private', labelText: 'Secret trap' }))
    expect(await listAreaTemplates(bob, WORLD, MAP)).toEqual([])
    expect(await status(updateAreaTemplate(bob, WORLD, MAP, template.id, { x: 1 }))).toBe(404)
    expect(await status(removeAreaTemplate(bob, WORLD, MAP, template.id))).toBe(404)
    expect(await status(updateAreaTemplate(bob, WORLD, MAP, 'does-not-exist', { x: 1 }))).toBe(404)
    // The creator and the GM still see it.
    expect(await listAreaTemplates(ann, WORLD, MAP)).toHaveLength(1)
    expect(await listAreaTemplates(gm, WORLD, MAP)).toHaveLength(1)
  })

  it('hiding and revealing is the creator\'s or the GM\'s; a Player cannot reveal someone else\'s', async () => {
    const { template } = await createAreaTemplate(gm, WORLD, MAP, circle({ visibility: 'private' }))
    expect(await status(updateAreaTemplate(ann, WORLD, MAP, template.id, { visibility: 'world' }))).toBe(404)
    await updateAreaTemplate(gm, WORLD, MAP, template.id, { visibility: 'world' })
    expect(await listAreaTemplates(ann, WORLD, MAP)).toHaveLength(1)
    await updateAreaTemplate(gm, WORLD, MAP, template.id, { visibility: 'private' })
    expect(await listAreaTemplates(ann, WORLD, MAP)).toEqual([])
  })

  it('a layer hidden from Players hides its overlays from them, even their own', async () => {
    const { template } = await createAreaTemplate(ann, WORLD, MAP, circle())
    hiddenFromPlayers.add('effects')
    expect(await listAreaTemplates(ann, WORLD, MAP)).toEqual([])
    expect(await status(removeAreaTemplate(ann, WORLD, MAP, template.id))).toBe(404)
    expect(await listAreaTemplates(gm, WORLD, MAP)).toHaveLength(1)
  })

  it('a locked layer refuses placement and every change', async () => {
    const { template } = await createAreaTemplate(ann, WORLD, MAP, circle())
    stack.layers = stack.layers.map((layer) => layer.layerId === 'effects' ? { ...layer, locked: true } : layer)
    expect(await status(createAreaTemplate(ann, WORLD, MAP, circle()))).toBe(409)
    expect(await status(updateAreaTemplate(ann, WORLD, MAP, template.id, { x: 5 }))).toBe(409)
    expect(await status(removeAreaTemplate(ann, WORLD, MAP, template.id))).toBe(409)
    expect((await listAreaTemplates(ann, WORLD, MAP))[0]).toMatchObject({ locked: true })
  })

  it('only the GM may choose the destination layer', async () => {
    stack.layers = [...stack.layers, { layerId: 'fx-2', name: 'Weather', contentType: 'effects', locked: false, opacity: 1, members: [] }]
    const byGm = await createAreaTemplate(gm, WORLD, MAP, circle({ layerId: 'effects' }))
    expect(byGm.template.layerId).toBe('effects')
    // A Player's own choice is ignored: they get the topmost layer they can see.
    const byPlayer = await createAreaTemplate(ann, WORLD, MAP, circle({ layerId: 'effects' }))
    expect(byPlayer.template.layerId).toBe('fx-2')
    // A layer of the wrong type is refused for the GM too.
    expect(await status(createAreaTemplate(gm, WORLD, MAP, circle({ layerId: 'tokens' })))).toBe(400)
  })

  it('bounds how many a Player can place', async () => {
    for (let i = 0; i < MAX_AREA_TEMPLATES_PER_PLAYER_PER_MAP; i += 1) await createAreaTemplate(ann, WORLD, MAP, circle())
    expect(await status(createAreaTemplate(ann, WORLD, MAP, circle()))).toBe(409)
    expect(await status(createAreaTemplate(bob, WORLD, MAP, circle()))).toBe(200)
  })
})

describe('changes and removal', () => {
  it('a move never creates: changing a removed overlay is a 404 and writes nothing', async () => {
    const { template } = await createAreaTemplate(ann, WORLD, MAP, circle())
    await removeAreaTemplate(ann, WORLD, MAP, template.id)
    expect(await status(updateAreaTemplate(ann, WORLD, MAP, template.id, { x: 1 }))).toBe(404)
    expect(store).toHaveLength(0)
  })

  it('a rejected resize leaves the stored size untouched', async () => {
    const { template } = await createAreaTemplate(ann, WORLD, MAP, circle())
    expect(await status(updateAreaTemplate(ann, WORLD, MAP, template.id, { radiusMeters: 0 }))).toBe(400)
    expect(store[0]!.object.properties.radiusMeters).toBe(ft(20))
  })

  it('removing one overlay removes only that overlay', async () => {
    const a = await createAreaTemplate(ann, WORLD, MAP, circle({ labelText: 'A' }))
    await createAreaTemplate(ann, WORLD, MAP, circle({ labelText: 'B' }))
    store.push({ layerId: 'tokens', object: { objectId: 'tok', objectType: 'token', properties: {}, geometry: {}, style: {} } })
    await removeAreaTemplate(ann, WORLD, MAP, a.template.id)
    expect(store.map((row) => row.object.objectId)).toContain('tok')
    expect((await listAreaTemplates(ann, WORLD, MAP)).map((t) => t.label)).toEqual(['B'])
  })

  it('a shape never changes on edit, and recalibration needs no rewrite', async () => {
    const { template } = await createAreaTemplate(ann, WORLD, MAP, circle())
    await updateAreaTemplate(ann, WORLD, MAP, template.id, { shape: 'rectangle', widthMeters: 5, heightMeters: 5 } as any)
    expect(store[0]!.object.properties.shape).toBe('circle')
    // A new scale changes nothing stored: the metres are the truth.
    scaleRecord = { scale: { ...feetScale, metersPerUnit: 0.1524 }, authoritativeExtent: { width: 2400, height: 1600 } }
    expect((await listAreaTemplates(ann, WORLD, MAP))[0]!.radiusMeters).toBe(ft(20))
  })
})
