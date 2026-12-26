import { describe, expect, it } from 'vitest'
import {
  applyVisibleReorder,
  buildDefaultStack,
  checkLayerDeletable,
  classifyAudienceChange,
  clampOpacity,
  fallbackLayerFor,
  materializeMembers,
  moveObjectInStack,
  normalizeLayerName,
  resolvePlacements,
  type StackLayer
} from '~/lib/eldra/map-layer-stack'

function layer(layerId: string, contentType: StackLayer['contentType'], members: string[] = [], extra: Partial<StackLayer> = {}): StackLayer {
  return { layerId, name: layerId, contentType, locked: false, opacity: 1, members, ...extra }
}

describe('default stack', () => {
  it('uses the legacy bucket ids bottom->top so existing layer_id/visibility keys keep meaning', () => {
    const stack = buildDefaultStack()
    expect(stack.map((l) => l.layerId)).toEqual(['image-overlays', 'roads', 'pins', 'effects', 'tokens', 'labels'])
    expect(stack.every((l) => l.members.length === 0 && l.opacity === 1 && !l.locked)).toBe(true)
  })
})

describe('names and opacity', () => {
  it('normalizes names and rejects empty/non-string', () => {
    expect(normalizeLayerName('  Hurricane \n Season ')).toBe('Hurricane Season')
    expect(normalizeLayerName('   ')).toBeNull()
    expect(normalizeLayerName(5)).toBeNull()
    expect(normalizeLayerName('x'.repeat(200))!.length).toBe(60)
  })
  it('clamps opacity', () => {
    expect(clampOpacity(2)).toBe(1)
    expect(clampOpacity(-1)).toBe(0)
    expect(clampOpacity('abc', 0.5)).toBe(0.5)
    expect(clampOpacity(0.25)).toBe(0.25)
  })
})

describe('resolvePlacements', () => {
  it('places an unnormalized map (no members) by hint then topmost layer of type, ordered by createdAt', () => {
    const layers = buildDefaultStack()
    const r = resolvePlacements(layers, [
      { id: 'r2', contentType: 'roads', hintLayerId: 'roads', createdAt: '2024-02-01' },
      { id: 'r1', contentType: 'roads', hintLayerId: 'roads', createdAt: '2024-01-01' },
      { id: 'p1', contentType: 'pins' },
      { id: 'o1', contentType: 'image-overlays', hintLayerId: 'image-overlays' }
    ])
    expect(r.byLayer.get('roads')).toEqual(['r1', 'r2'])
    expect(r.byLayer.get('pins')).toEqual(['p1'])
    expect(r.byObject.get('o1')).toEqual({ layerId: 'image-overlays', index: 0 })
  })

  it('members win over hints, keep explicit order, then append unlisted', () => {
    const layers = [layer('roads', 'roads', ['b', 'a']), layer('roads2', 'roads', [])]
    const r = resolvePlacements(layers, [
      { id: 'a', contentType: 'roads', hintLayerId: 'roads2' },
      { id: 'b', contentType: 'roads' },
      { id: 'c', contentType: 'roads', hintLayerId: 'roads2' }
    ])
    expect(r.byLayer.get('roads')).toEqual(['b', 'a'])
    expect(r.byLayer.get('roads2')).toEqual(['c'])
  })

  it('never duplicates an object named by two layers (lowest layer wins) and ignores ghosts/type mismatches', () => {
    const layers = [layer('l1', 'roads', ['a', 'ghost']), layer('l2', 'roads', ['a']), layer('pins', 'pins', ['a'])]
    const r = resolvePlacements(layers, [{ id: 'a', contentType: 'roads' }])
    expect(r.byLayer.get('l1')).toEqual(['a'])
    expect(r.byLayer.get('l2')).toEqual([])
    expect(r.byLayer.get('pins')).toEqual([])
    expect([...r.byObject.keys()]).toEqual(['a'])
  })

  it('a deleted hint layer falls back to the topmost layer of the type', () => {
    const layers = [layer('r-bottom', 'roads'), layer('r-top', 'roads')]
    expect(fallbackLayerFor(layers, 'roads', 'gone')!.layerId).toBe('r-top')
    expect(fallbackLayerFor(layers, 'pins', null)).toBeNull()
  })

  it('materializeMembers is idempotent for resolved membership', () => {
    const layers = buildDefaultStack()
    const objects = [{ id: 'r1', contentType: 'roads' as const, hintLayerId: 'roads' }]
    const once = materializeMembers(layers, resolvePlacements(layers, objects))
    const twice = materializeMembers(once, resolvePlacements(once, objects))
    expect(twice).toEqual(once)
  })
})

describe('applyVisibleReorder', () => {
  it('moves visible layers into their own slots without moving hidden ones', () => {
    const full = ['a', 'H1', 'b', 'c', 'H2']
    expect(applyVisibleReorder(full, ['a', 'b', 'c'], ['c', 'a', 'b'])).toEqual(['c', 'H1', 'a', 'b', 'H2'])
  })
  it('rejects stale/foreign/duplicate pictures', () => {
    const full = ['a', 'b']
    expect(applyVisibleReorder(full, ['a', 'b'], ['a'])).toBeNull()
    expect(applyVisibleReorder(full, ['a', 'b'], ['a', 'x'])).toBeNull()
    expect(applyVisibleReorder(full, ['a', 'b'], ['a', 'a'])).toBeNull()
  })
})

describe('moveObjectInStack', () => {
  const stack = [layer('r1', 'roads', ['a', 'b']), layer('r2', 'roads', ['c']), layer('pins', 'pins', ['p'])]
  it('reorders within a layer', () => {
    const res = moveObjectInStack(stack, 'a', 'roads', 'r1', 1)
    expect(res.ok && res.layers[0]!.members).toEqual(['b', 'a'])
  })
  it('reparents between compatible layers at an index', () => {
    const res = moveObjectInStack(stack, 'a', 'roads', 'r2', 0)
    expect(res.ok && res.layers.map((l) => l.members)).toEqual([['b'], ['a', 'c'], ['p']])
  })
  it('rejects incompatible types, missing layers/objects, and locked reparenting', () => {
    expect(moveObjectInStack(stack, 'a', 'roads', 'pins', 0)).toEqual({ ok: false, reason: 'incompatible-type' })
    expect(moveObjectInStack(stack, 'a', 'roads', 'nope', 0)).toEqual({ ok: false, reason: 'layer-not-found' })
    expect(moveObjectInStack(stack, 'zz', 'roads', 'r1', 0)).toEqual({ ok: false, reason: 'object-not-found' })
    const locked = [layer('r1', 'roads', ['a'], { locked: true }), layer('r2', 'roads')]
    expect(moveObjectInStack(locked, 'a', 'roads', 'r2', 0)).toEqual({ ok: false, reason: 'locked' })
    expect(moveObjectInStack(locked, 'a', 'roads', 'r1', 0).ok).toBe(true) // same-layer reorder is not a reparent
  })
  it('does not mutate its input', () => {
    const before = JSON.stringify(stack)
    moveObjectInStack(stack, 'a', 'roads', 'r2', 0)
    expect(JSON.stringify(stack)).toBe(before)
  })
})

describe('checkLayerDeletable / audience change', () => {
  it('keeps a usable destination for every content type', () => {
    const stack = [layer('r1', 'roads'), layer('r2', 'roads'), layer('pins', 'pins')]
    expect(checkLayerDeletable(stack, 'r1')).toEqual({ ok: true })
    expect(checkLayerDeletable(stack, 'pins')).toEqual({ ok: false, reason: 'last-of-type' })
    expect(checkLayerDeletable(stack, 'x')).toEqual({ ok: false, reason: 'not-found' })
  })
  it('classifies reveal vs narrow', () => {
    expect(classifyAudienceChange(false, true)).toBe('broadens')
    expect(classifyAudienceChange(true, false)).toBe('narrows')
    expect(classifyAudienceChange(true, true)).toBe('same')
    expect(classifyAudienceChange(false, false)).toBe('same')
  })
})

describe('resolveDestinationLayer', () => {
  const layers = [
    { layerId: 'r1', name: 'Rivers', contentType: 'roads' as const, locked: false },
    { layerId: 'p1', name: 'Pins', contentType: 'pins' as const, locked: false },
    { layerId: 'r2', name: 'Highways', contentType: 'roads' as const, locked: false }
  ]

  it('defaults to the topmost layer of the type', async () => {
    const { resolveDestinationLayer } = await import('../../../app/lib/eldra/map-layer-stack')
    const result = resolveDestinationLayer(layers, 'roads')
    expect(result.ok && result.layer.layerId).toBe('r2')
  })

  it('honours a remembered choice of the right type, ignores one of the wrong type or a stale id', async () => {
    const { resolveDestinationLayer } = await import('../../../app/lib/eldra/map-layer-stack')
    const chosen = resolveDestinationLayer(layers, 'roads', 'r1')
    expect(chosen.ok && chosen.layer.layerId).toBe('r1')
    const wrongType = resolveDestinationLayer(layers, 'roads', 'p1')
    expect(wrongType.ok && wrongType.layer.layerId).toBe('r2')
    const stale = resolveDestinationLayer(layers, 'roads', 'gone')
    expect(stale.ok && stale.layer.layerId).toBe('r2')
  })

  it('reports a locked destination instead of silently using another layer', async () => {
    const { resolveDestinationLayer } = await import('../../../app/lib/eldra/map-layer-stack')
    const locked = layers.map((l) => (l.layerId === 'r2' ? { ...l, locked: true } : l))
    const result = resolveDestinationLayer(locked, 'roads')
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toBe('locked')
      expect(result.layer?.layerId).toBe('r2')
      expect(result.message).toContain('Highways')
    }
  })

  it('reports when there is no layer of the type', async () => {
    const { resolveDestinationLayer } = await import('../../../app/lib/eldra/map-layer-stack')
    const result = resolveDestinationLayer(layers.filter((l) => l.contentType !== 'roads'), 'roads')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('no-layer')
  })
})

describe('panel order helpers', () => {
  it('shiftInOrder swaps neighbours and is a no-op at the ends / for unknown ids', async () => {
    const { shiftInOrder } = await import('../../../app/lib/eldra/map-layer-stack')
    expect(shiftInOrder(['a', 'b', 'c'], 'b', 1)).toEqual(['a', 'c', 'b'])
    expect(shiftInOrder(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c'])
    const ids = ['a', 'b']
    expect(shiftInOrder(ids, 'a', -1)).toBe(ids)
    expect(shiftInOrder(ids, 'b', 1)).toBe(ids)
    expect(shiftInOrder(ids, 'zzz', 1)).toBe(ids)
  })

  it('moveToTarget drops an item onto another position', async () => {
    const { moveToTarget } = await import('../../../app/lib/eldra/map-layer-stack')
    expect(moveToTarget(['a', 'b', 'c', 'd'], 'a', 'c')).toEqual(['b', 'c', 'a', 'd'])
    expect(moveToTarget(['a', 'b', 'c', 'd'], 'd', 'a')).toEqual(['d', 'a', 'b', 'c'])
    const ids = ['a', 'b']
    expect(moveToTarget(ids, 'a', 'a')).toBe(ids)
  })
})
