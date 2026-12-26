import { beforeEach, describe, expect, it } from 'vitest'
import {
  __setMapLayerStackStoreForTesting,
  createInMemoryMapLayerStackStore
} from '../../../server/utils/map-layer-stack-atomic'
import {
  appendObjectToLayer,
  assertCreatableIn,
  createLayer,
  deleteLayer,
  loadMapLayerStack,
  moveObject,
  reorderLayers,
  updateLayerProperties,
  type ObjectCatalog,
  type StackViewer
} from '../../../server/utils/map-layer-stack'
import type { LayerContentType, PlacementObject } from '../../../app/lib/eldra/map-layer-stack'

const MAP = '11111111-1111-1111-1111-111111111111'

function makeCatalog(initial: Record<string, PlacementObject[]> = {}) {
  const objects: Record<string, PlacementObject[]> = {
    pins: [], 'image-overlays': [], roads: [], labels: [], ...initial
  }
  const removed: string[] = []
  const catalog: ObjectCatalog = {
    async list(_mapId, type) { return objects[type]!.map((o) => ({ ...o })) },
    async remove(_mapId, type, id) {
      removed.push(id)
      objects[type] = objects[type]!.filter((o) => o.id !== id)
    }
  }
  return { catalog, removed, objects }
}

// GM: sees everything and may reveal. `hidden` layers are private (GM-only).
function viewerFor(role: 'gm' | 'builder', hidden: string[] = []): StackViewer {
  const isHidden = (id: string) => hidden.includes(id)
  return {
    canRevealContent: role === 'gm',
    canSeeLayer: (id) => role === 'gm' || !isHidden(id),
    isLayerReadableByPlayers: (id) => !isHidden(id)
  }
}

let store: ReturnType<typeof createInMemoryMapLayerStackStore>
beforeEach(() => {
  store = createInMemoryMapLayerStackStore()
  __setMapLayerStackStoreForTesting(store)
})

describe('read path', () => {
  it('a map that never used the editor renders the default stack and writes nothing', async () => {
    const stack = await loadMapLayerStack(MAP)
    expect(stack.persisted).toBe(false)
    expect(stack.revision).toBe(0)
    expect(stack.layers.map((l) => l.layerId)).toEqual(['image-overlays', 'roads', 'pins', 'effects', 'tokens', 'labels'])
    expect(store.snapshot(MAP)).toBeNull()
  })
})

describe('create / rename / opacity / lock', () => {
  it('creates multiple layers of the same type with stable, distinct ids and bumps the revision', async () => {
    const { catalog } = makeCatalog()
    const a = await createLayer(MAP, { name: 'Hurricane', contentType: 'image-overlays' }, catalog)
    const b = await createLayer(MAP, { name: 'Clouds', contentType: 'image-overlays' }, catalog)
    expect(a.result).not.toBe(b.result)
    expect(b.stack.layers.filter((l) => l.contentType === 'image-overlays')).toHaveLength(3)
    expect(b.stack.revision).toBe(2)
    expect(b.stack.layers.at(-1)!.layerId).toBe(b.result) // new layers land on top
  })

  it('rejects empty names and unsupported content types', async () => {
    const { catalog } = makeCatalog()
    await expect(createLayer(MAP, { name: '  ', contentType: 'roads' }, catalog)).rejects.toMatchObject({ statusCode: 400 })
    await expect(createLayer(MAP, { name: 'X', contentType: 'regions' }, catalog)).rejects.toMatchObject({ statusCode: 400 })
  })

  it('property edits change only the named fields and never the revision (no spurious conflicts)', async () => {
    const { catalog } = makeCatalog()
    const created = await createLayer(MAP, { name: 'A', contentType: 'roads' }, catalog)
    const id = created.result!
    const before = created.stack.revision
    await updateLayerProperties(MAP, id, { name: 'Renamed' })
    const after = await updateLayerProperties(MAP, id, { opacity: 0.4, locked: true })
    const layer = after.stack.layers.find((l) => l.layerId === id)!
    expect(layer).toMatchObject({ name: 'Renamed', opacity: 0.4, locked: true })
    expect(after.stack.revision).toBe(before)
    await expect(updateLayerProperties(MAP, id, { opacity: 'x' })).rejects.toMatchObject({ statusCode: 400 })
    await expect(updateLayerProperties(MAP, 'nope', { name: 'q' })).rejects.toMatchObject({ statusCode: 404 })
    expect((await updateLayerProperties(MAP, id, { opacity: 7 })).stack.layers.find((l) => l.layerId === id)!.opacity).toBe(1)
  })
})

describe('ordering and stale-write rejection', () => {
  it('reorders layers and bumps the revision; a stale revision is rejected with nothing written', async () => {
    const { catalog } = makeCatalog()
    const created = await createLayer(MAP, { name: 'Top', contentType: 'roads' }, catalog)
    const order = created.stack.layers.map((l) => l.layerId)
    const reversed = [...order].reverse()

    const ok = await reorderLayers(MAP, { order: reversed, expectedRevision: created.stack.revision }, viewerFor('gm'))
    expect(ok.stack.layers.map((l) => l.layerId)).toEqual(reversed)
    expect(ok.stack.revision).toBe(created.stack.revision + 1)

    await expect(
      reorderLayers(MAP, { order: order, expectedRevision: created.stack.revision }, viewerFor('gm'))
    ).rejects.toMatchObject({ statusCode: 409, data: { code: 'stack-stale' } })
    expect(store.snapshot(MAP)!.layers.map((l) => l.layerId)).toEqual(reversed)
  })

  it('a reorder does not overwrite a concurrent rename/opacity (only positions are written)', async () => {
    const { catalog } = makeCatalog()
    const created = await createLayer(MAP, { name: 'Roads2', contentType: 'roads' }, catalog)
    const id = created.result!
    await updateLayerProperties(MAP, id, { name: 'Renamed by B', opacity: 0.3 })
    const order = created.stack.layers.map((l) => l.layerId).reverse()
    const res = await reorderLayers(MAP, { order, expectedRevision: created.stack.revision }, viewerFor('gm'))
    expect(res.stack.layers.find((l) => l.layerId === id)).toMatchObject({ name: 'Renamed by B', opacity: 0.3 })
  })

  it('two simultaneous reorders from the same revision: exactly one wins, the other is stale', async () => {
    const { catalog } = makeCatalog()
    const created = await createLayer(MAP, { name: 'X', contentType: 'roads' }, catalog)
    const rev = created.stack.revision
    const ids = created.stack.layers.map((l) => l.layerId)
    const a = reorderLayers(MAP, { order: [...ids].reverse(), expectedRevision: rev }, viewerFor('gm'))
    const b = reorderLayers(MAP, { order: [ids[1]!, ids[0]!, ...ids.slice(2)], expectedRevision: rev }, viewerFor('gm'))
    const results = await Promise.allSettled([a, b])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
    expect(rejected.reason).toMatchObject({ statusCode: 409 })
  })

  it('a viewer who cannot see some layers reorders only theirs; hidden layers keep their relative slots', async () => {
    const { catalog } = makeCatalog()
    const created = await createLayer(MAP, { name: 'Secret', contentType: 'roads' }, catalog)
    const secret = created.result!
    const full = created.stack.layers.map((l) => l.layerId)
    const builder = viewerFor('builder', [secret])
    const visible = full.filter((id) => id !== secret)
    const res = await reorderLayers(MAP, { order: [...visible].reverse(), expectedRevision: created.stack.revision }, builder)
    const ids = res.stack.layers.map((l) => l.layerId)
    expect(ids.indexOf(secret)).toBe(full.indexOf(secret))
    // A picture that names a hidden layer (or omits a visible one) is rejected.
    await expect(
      reorderLayers(MAP, { order: full, expectedRevision: res.stack.revision }, builder)
    ).rejects.toMatchObject({ statusCode: 409 })
  })
})

describe('reparent / reorder objects and the reveal rule', () => {
  const roads: PlacementObject[] = [
    { id: 'a', contentType: 'roads', hintLayerId: 'roads', createdAt: '2024-01-01' },
    { id: 'b', contentType: 'roads', hintLayerId: 'roads', createdAt: '2024-01-02' }
  ]

  it('moves an object to another compatible layer at an index, reconciling legacy (unlisted) members first', async () => {
    const { catalog } = makeCatalog({ roads })
    const created = await createLayer(MAP, { name: 'Trade routes', contentType: 'roads' }, catalog)
    const dest = created.result!
    const res = await moveObject(MAP, { objectId: 'a', contentType: 'roads', toLayerId: dest, index: 0, expectedRevision: created.stack.revision }, viewerFor('gm'), catalog)
    const byId = new Map(res.stack.layers.map((l) => [l.layerId, l.members]))
    expect(byId.get(dest)).toEqual(['a'])
    expect(byId.get('roads')).toEqual(['b'])
    expect(res.result).toEqual({ fromLayerId: 'roads' })
  })

  it('reorders within a layer', async () => {
    const { catalog } = makeCatalog({ roads })
    const rev = (await createLayer(MAP, { name: 'T', contentType: 'pins' }, catalog)).stack.revision
    const res = await moveObject(MAP, { objectId: 'a', contentType: 'roads', toLayerId: 'roads', index: 1, expectedRevision: rev }, viewerFor('gm'), catalog)
    expect(res.stack.layers.find((l) => l.layerId === 'roads')!.members).toEqual(['b', 'a'])
  })

  it('rejects incompatible types, unknown layers, locked layers and stale revisions', async () => {
    const { catalog } = makeCatalog({ roads })
    const created = await createLayer(MAP, { name: 'T', contentType: 'roads' }, catalog)
    const rev = created.stack.revision
    const gm = viewerFor('gm')
    await expect(moveObject(MAP, { objectId: 'a', contentType: 'roads', toLayerId: 'pins', index: 0, expectedRevision: rev }, gm, catalog)).rejects.toMatchObject({ data: { code: 'incompatible-type' } })
    await expect(moveObject(MAP, { objectId: 'a', contentType: 'roads', toLayerId: 'zzz', index: 0, expectedRevision: rev }, gm, catalog)).rejects.toMatchObject({ statusCode: 404 })
    await updateLayerProperties(MAP, created.result!, { locked: true })
    await expect(moveObject(MAP, { objectId: 'a', contentType: 'roads', toLayerId: created.result!, index: 0, expectedRevision: rev }, gm, catalog)).rejects.toMatchObject({ data: { code: 'locked' } })
    await expect(moveObject(MAP, { objectId: 'a', contentType: 'roads', toLayerId: 'roads', index: 0, expectedRevision: rev - 1 }, gm, catalog)).rejects.toMatchObject({ statusCode: 409, data: { code: 'stack-stale' } })
  })

  it('a move that broadens the audience (private layer -> player-visible layer) needs reveal authority; narrowing does not', async () => {
    const { catalog } = makeCatalog({ roads })
    const a = await createLayer(MAP, { name: 'GM only', contentType: 'roads' }, catalog)
    const hiddenId = a.result!
    // 'a' starts in the (player-visible) default roads layer; GM moves it into the hidden layer (narrow).
    const gm = viewerFor('gm', [hiddenId])
    const narrowed = await moveObject(MAP, { objectId: 'a', contentType: 'roads', toLayerId: hiddenId, index: 0, expectedRevision: a.stack.revision }, gm, catalog)
    expect(narrowed.stack.layers.find((l) => l.layerId === hiddenId)!.members).toEqual(['a'])

    // Moving it back out to the visible layer broadens: a Worldbuilder who somehow names it is refused;
    // here the hidden layer is not even visible to them, so it is reported as not found (never disclosed).
    const builder = viewerFor('builder', [hiddenId])
    await expect(moveObject(MAP, { objectId: 'a', contentType: 'roads', toLayerId: 'roads', index: 0, expectedRevision: narrowed.stack.revision }, builder, catalog)).rejects.toMatchObject({ statusCode: 404 })

    // A viewer who CAN see the hidden layer but lacks reveal authority is refused with 403.
    const seesButCannotReveal: StackViewer = { canRevealContent: false, canSeeLayer: () => true, isLayerReadableByPlayers: (id) => id !== hiddenId }
    await expect(moveObject(MAP, { objectId: 'a', contentType: 'roads', toLayerId: 'roads', index: 0, expectedRevision: narrowed.stack.revision }, seesButCannotReveal, catalog)).rejects.toMatchObject({ statusCode: 403, data: { code: 'reveal-forbidden' } })

    const revealed = await moveObject(MAP, { objectId: 'a', contentType: 'roads', toLayerId: 'roads', index: 0, expectedRevision: narrowed.stack.revision }, gm, catalog)
    expect(revealed.stack.layers.find((l) => l.layerId === 'roads')!.members).toContain('a')
  })
})

describe('delete policy', () => {
  const roads: PlacementObject[] = [{ id: 'a', contentType: 'roads', hintLayerId: 'roads' }, { id: 'b', contentType: 'roads', hintLayerId: 'roads' }]

  it('deletes an empty custom layer', async () => {
    const { catalog } = makeCatalog()
    const created = await createLayer(MAP, { name: 'Empty', contentType: 'roads' }, catalog)
    const res = await deleteLayer(MAP, { layerId: created.result!, expectedRevision: created.stack.revision }, viewerFor('gm'), catalog)
    expect(res.stack.layers.some((l) => l.layerId === created.result)).toBe(false)
  })

  it('refuses to delete the last layer of a content type', async () => {
    const { catalog } = makeCatalog()
    const created = await createLayer(MAP, { name: 'x', contentType: 'roads' }, catalog)
    await expect(deleteLayer(MAP, { layerId: 'pins', expectedRevision: created.stack.revision }, viewerFor('gm'), catalog)).rejects.toMatchObject({ data: { code: 'last-of-type' } })
  })

  it('a non-empty layer needs an explicit disposition; nothing is deleted without confirming the exact contents', async () => {
    const { catalog, removed } = makeCatalog({ roads })
    const created = await createLayer(MAP, { name: 'Other', contentType: 'roads' }, catalog)
    const rev = created.stack.revision
    await expect(deleteLayer(MAP, { layerId: 'roads', expectedRevision: rev }, viewerFor('gm'), catalog)).rejects.toMatchObject({ data: { code: 'needs-disposition' } })
    await expect(deleteLayer(MAP, { layerId: 'roads', expectedRevision: rev, disposition: { kind: 'delete', confirmObjectIds: ['a'] } }, viewerFor('gm'), catalog)).rejects.toMatchObject({ data: { code: 'contents-changed' } })
    expect(removed).toEqual([])
    expect((await loadMapLayerStack(MAP)).layers.some((l) => l.layerId === 'roads')).toBe(true)
  })

  it('move disposition keeps every object (no orphans, no duplicates)', async () => {
    const { catalog, removed } = makeCatalog({ roads })
    const created = await createLayer(MAP, { name: 'Other', contentType: 'roads' }, catalog)
    const res = await deleteLayer(MAP, { layerId: 'roads', expectedRevision: created.stack.revision, disposition: { kind: 'move', toLayerId: created.result! } }, viewerFor('gm'), catalog)
    expect(res.movedObjectIds.sort()).toEqual(['a', 'b'])
    expect(res.stack.layers.find((l) => l.layerId === created.result)!.members.sort()).toEqual(['a', 'b'])
    expect(removed).toEqual([])
  })

  it('delete disposition removes exactly the confirmed object rows after the stack commit', async () => {
    const { catalog, removed } = makeCatalog({ roads })
    const created = await createLayer(MAP, { name: 'Other', contentType: 'roads' }, catalog)
    const res = await deleteLayer(MAP, { layerId: 'roads', expectedRevision: created.stack.revision, disposition: { kind: 'delete', confirmObjectIds: ['a', 'b'] } }, viewerFor('gm'), catalog)
    expect(res.deletedObjectIds.sort()).toEqual(['a', 'b'])
    expect(removed.sort()).toEqual(['a', 'b'])
    expect(res.failedObjectIds).toEqual([])
  })

  it('a layer deletion racing a reorder/reparent leaves a consistent stack (one wins, no duplicates)', async () => {
    const { catalog } = makeCatalog({ roads })
    const created = await createLayer(MAP, { name: 'Other', contentType: 'roads' }, catalog)
    const rev = created.stack.revision
    const gm = viewerFor('gm')
    const del = deleteLayer(MAP, { layerId: created.result!, expectedRevision: rev }, gm, catalog)
    const move = moveObject(MAP, { objectId: 'a', contentType: 'roads', toLayerId: created.result!, index: 0, expectedRevision: rev }, gm, catalog)
    await Promise.allSettled([del, move])
    const final = await loadMapLayerStack(MAP)
    const named = final.layers.flatMap((l) => l.members)
    expect(new Set(named).size).toBe(named.length)
    // 'a' is either still in the original layer or in the surviving destination, never lost.
    const exists = final.layers.some((l) => l.layerId === created.result)
    if (!exists) expect(final.layers.find((l) => l.layerId === 'roads')!.members).toContain('a')
  })
})

describe('creation into layers', () => {
  it('appends to the destination layer without bumping the structural revision, idempotently', async () => {
    const { catalog } = makeCatalog()
    const created = await createLayer(MAP, { name: 'T', contentType: 'pins' }, catalog)
    const before = created.stack.revision
    await appendObjectToLayer(MAP, { layerId: created.result!, objectId: 'p1', contentType: 'pins' })
    const again = await appendObjectToLayer(MAP, { layerId: created.result!, objectId: 'p1', contentType: 'pins' })
    expect(again.stack.revision).toBe(before)
    expect(again.stack.layers.find((l) => l.layerId === created.result)!.members).toEqual(['p1'])
  })

  it('refuses an incompatible, locked, missing or hidden destination with a clear reason', async () => {
    const { catalog } = makeCatalog()
    const created = await createLayer(MAP, { name: 'T', contentType: 'pins' }, catalog)
    await updateLayerProperties(MAP, created.result!, { locked: true })
    const stack = await loadMapLayerStack(MAP)
    const gm = viewerFor('gm')
    expect(() => assertCreatableIn(stack, created.result!, 'pins', gm)).toThrow(/locked/i)
    expect(() => assertCreatableIn(stack, 'roads', 'pins', gm)).toThrow(/different type/i)
    expect(() => assertCreatableIn(stack, 'nope', 'pins', gm)).toThrow(/not found/i)
    expect(() => assertCreatableIn(stack, 'roads', 'roads', viewerFor('builder', ['roads']))).toThrow(/not found/i)
    expect(assertCreatableIn(stack, 'roads', 'roads', gm).layerId).toBe('roads')
    const _t: LayerContentType = 'roads'; void _t
  })
})
