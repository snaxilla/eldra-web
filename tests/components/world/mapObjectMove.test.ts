// Tests for app/components/world/mapObjectMove.ts -- the Universal Move
// tool's pure geometry/decision logic (threshold, translation, lock gate,
// overlap hit-testing). These import and exercise the REAL code, not a
// reimplementation, so they prove the actual decisions the renderer will
// make, not just a model of them.
import { describe, expect, it } from 'vitest'
import {
  MOVE_DRAG_THRESHOLD_PX,
  canDragObject,
  distanceBetweenPoints,
  distanceToPolyline,
  distanceToSegment,
  hasExceededDragThreshold,
  hasRemoteAnchorChanged,
  hasRemotePolylineChanged,
  resolveHitDecision,
  sortCandidatesByDistance,
  sortCandidatesByStackOrder,
  translatePosition,
  translatePositions,
  type MoveCandidate
} from '~/components/world/mapObjectMove'

describe('hasExceededDragThreshold -- click vs. drag', () => {
  it('is false for zero movement', () => {
    expect(hasExceededDragThreshold(0, 0)).toBe(false)
  })

  it('is false for movement at or just under the threshold', () => {
    expect(hasExceededDragThreshold(MOVE_DRAG_THRESHOLD_PX, 0)).toBe(false)
    expect(hasExceededDragThreshold(0, MOVE_DRAG_THRESHOLD_PX - 0.01)).toBe(false)
  })

  it('is true once movement exceeds the threshold, diagonal included', () => {
    expect(hasExceededDragThreshold(MOVE_DRAG_THRESHOLD_PX + 1, 0)).toBe(true)
    // 3-4-5 triangle: hypot(3,4) = 5, comfortably past a threshold of 4.
    expect(hasExceededDragThreshold(3, 4, 4)).toBe(true)
  })

  it('supports a custom threshold independent of the exported default', () => {
    expect(hasExceededDragThreshold(10, 0, 20)).toBe(false)
    expect(hasExceededDragThreshold(25, 0, 20)).toBe(true)
  })
})

describe('translatePosition / translatePositions -- map-coordinate translation', () => {
  it('adds the delta to a single point, independent of magnitude or sign', () => {
    expect(translatePosition({ x: 10, y: -5 }, 3, 7)).toEqual({ x: 13, y: 2 })
    expect(translatePosition({ x: 0, y: 0 }, -4.5, 2.25)).toEqual({ x: -4.5, y: 2.25 })
  })

  it('translates every position in a Road by the SAME delta, preserving relative distances', () => {
    const base = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
    ]
    const translated = translatePositions(base, 5, -5)
    expect(translated).toEqual([
      { x: 5, y: -5 },
      { x: 15, y: -5 },
      { x: 15, y: 5 },
    ])

    // Preserving shape means every pairwise distance is unchanged.
    for (let i = 0; i < base.length; i++) {
      for (let j = 0; j < base.length; j++) {
        expect(distanceBetweenPoints(translated[i]!, translated[j]!)).toBeCloseTo(
          distanceBetweenPoints(base[i]!, base[j]!),
          10
        )
      }
    }
  })

  it('drops unresolved (null) vertices rather than translating a bogus position', () => {
    const base = [{ x: 0, y: 0 }, null, { x: 10, y: 10 }]
    expect(translatePositions(base, 1, 1)).toEqual([
      { x: 1, y: 1 },
      { x: 11, y: 11 },
    ])
  })

  it('does not accumulate rounding drift -- repeated application from the SAME base is exact, not incremental', () => {
    const base = { x: 1 / 3, y: 2 / 3 }
    // Simulates re-deriving the preview from a fixed snapshot at many
    // different deltas (as the renderer does on every pointermove), never
    // chaining translatePosition's own output back in as the next call's
    // input -- there is nothing here that COULD compound.
    const a = translatePosition(base, 0.1, 0.1)
    const b = translatePosition(base, 0.1, 0.1)
    expect(a).toEqual(b)
  })
})

describe('canDragObject -- lock gate', () => {
  it('allows dragging when neither the object nor its layer is locked', () => {
    expect(canDragObject({ locked: false }, { locked: false })).toBe(true)
  })

  it('allows dragging when locked is simply absent (Pins -- no locked field at all)', () => {
    expect(canDragObject(null, null)).toBe(true)
    expect(canDragObject(undefined, undefined)).toBe(true)
    expect(canDragObject({}, {})).toBe(true)
  })

  it('blocks dragging when the OBJECT itself is locked, even if its layer is not', () => {
    expect(canDragObject({ locked: true }, { locked: false })).toBe(false)
  })

  it('blocks dragging when the LAYER is locked, even if the object itself is not', () => {
    expect(canDragObject({ locked: false }, { locked: true })).toBe(false)
  })
})

describe('distanceToSegment / distanceToPolyline -- Road hit-testing', () => {
  it('is zero exactly on the segment, including at its endpoints', () => {
    const a = { x: 0, y: 0 }
    const b = { x: 10, y: 0 }
    expect(distanceToSegment({ x: 5, y: 0 }, a, b)).toBe(0)
    expect(distanceToSegment(a, a, b)).toBe(0)
    expect(distanceToSegment(b, a, b)).toBe(0)
  })

  it('is the perpendicular distance for a point beside the segment', () => {
    expect(distanceToSegment({ x: 5, y: 4 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(4)
  })

  it('clamps to the nearest ENDPOINT distance beyond either end, not the infinite line', () => {
    expect(distanceToSegment({ x: -3, y: 4 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(5)
    expect(distanceToSegment({ x: 13, y: 4 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(5)
  })

  it('handles a degenerate (zero-length) segment as a point distance', () => {
    expect(distanceToSegment({ x: 3, y: 4 }, { x: 0, y: 0 }, { x: 0, y: 0 })).toBe(5)
  })

  it('distanceToPolyline is the minimum over every consecutive segment', () => {
    const positions = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
    ]
    // Closest to the second segment (the vertical leg), not the first.
    expect(distanceToPolyline({ x: 13, y: 5 }, positions)).toBe(3)
  })

  it('is Infinity for fewer than two positions -- nothing to form a line', () => {
    expect(distanceToPolyline({ x: 0, y: 0 }, [])).toBe(Infinity)
    expect(distanceToPolyline({ x: 0, y: 0 }, [{ x: 1, y: 1 }])).toBe(Infinity)
  })
})

describe('resolveHitDecision -- the overlapping-objects policy', () => {
  const pinCandidate: MoveCandidate = { kind: 'pin', objectId: 'pin-1', label: 'Kreshpa (Pin)', distancePx: 3 }
  const labelCandidate: MoveCandidate = { kind: 'label', objectId: 'label-1', label: 'Kreshpa (Label)', distancePx: 8 }
  const roadCandidate: MoveCandidate = { kind: 'road', objectId: 'road-1', label: 'King\'s Road (Road)', distancePx: 6 }

  it('is "none" when nothing was hit -- an ordinary empty-space pointerdown', () => {
    expect(resolveHitDecision([], null)).toEqual({ decision: 'none' })
  })

  it('is "single" when exactly one candidate was hit, regardless of current selection', () => {
    expect(resolveHitDecision([pinCandidate], null)).toEqual({ decision: 'single', candidate: pinCandidate })
    expect(resolveHitDecision([pinCandidate], { kind: 'road', objectId: 'road-1' })).toEqual({
      decision: 'single',
      candidate: pinCandidate,
    })
  })

  it('is "ambiguous" when multiple candidates overlap and none is currently selected', () => {
    const result = resolveHitDecision([labelCandidate, pinCandidate, roadCandidate], null)
    expect(result.decision).toBe('ambiguous')
    if (result.decision === 'ambiguous') {
      // Nearest-first ordering for the chooser UI.
      expect(result.candidates.map((c) => c.objectId)).toEqual(['pin-1', 'road-1', 'label-1'])
    }
  })

  it('is "preferred" (the already-selected one) when multiple candidates overlap, keeping the user on the object they explicitly chose rather than snapping back to the topmost one', () => {
    const result = resolveHitDecision([labelCandidate, pinCandidate, roadCandidate], {
      kind: 'label',
      objectId: 'label-1',
    })
    expect(result).toEqual({ decision: 'preferred', candidate: labelCandidate })
  })

  it('falls back to "ambiguous" if the current selection is not actually among the overlapping candidates', () => {
    const result = resolveHitDecision([labelCandidate, pinCandidate], { kind: 'road', objectId: 'some-other-road' })
    expect(result.decision).toBe('ambiguous')
  })
})

describe('hasRemoteAnchorChanged -- mid-drag remote-conflict detection (Pin/Label)', () => {
  it('is false when the live position still matches the drag-start snapshot', () => {
    expect(hasRemoteAnchorChanged({ x: 10, y: 20 }, { x: 10, y: 20 })).toBe(false)
  })

  it('is true when the live position has moved from the drag-start snapshot -- a concurrent remote edit', () => {
    expect(hasRemoteAnchorChanged({ x: 10, y: 20 }, { x: 11, y: 20 })).toBe(true)
    expect(hasRemoteAnchorChanged({ x: 10, y: 20 }, { x: 10, y: 21 })).toBe(true)
  })

  it('is true when the object has disappeared entirely -- a remote delete', () => {
    expect(hasRemoteAnchorChanged({ x: 10, y: 20 }, null)).toBe(true)
    expect(hasRemoteAnchorChanged({ x: 10, y: 20 }, undefined)).toBe(true)
  })

  it('is true (fail safe) if there was somehow no base snapshot to compare against', () => {
    expect(hasRemoteAnchorChanged(null, { x: 10, y: 20 })).toBe(true)
    expect(hasRemoteAnchorChanged(undefined, undefined)).toBe(true)
  })
})

describe('hasRemotePolylineChanged -- mid-drag remote-conflict detection (Road)', () => {
  const base = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }]

  it('is false when every vertex still matches the drag-start snapshot', () => {
    expect(hasRemotePolylineChanged(base, [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }])).toBe(false)
  })

  it('is true when any single vertex has moved -- someone else edited this Road mid-drag', () => {
    expect(hasRemotePolylineChanged(base, [{ x: 0, y: 0 }, { x: 11, y: 0 }, { x: 10, y: 10 }])).toBe(true)
  })

  it('is true when the vertex count changed -- a vertex was added/removed remotely', () => {
    expect(hasRemotePolylineChanged(base, [{ x: 0, y: 0 }, { x: 10, y: 0 }])).toBe(true)
  })

  it('is true when the Road has disappeared entirely -- a remote delete', () => {
    expect(hasRemotePolylineChanged(base, null)).toBe(true)
  })

  it('is true when a previously-resolved endpoint (nodeRef/junctionRef) can no longer be resolved', () => {
    expect(hasRemotePolylineChanged(base, [{ x: 0, y: 0 }, null, { x: 10, y: 10 }])).toBe(true)
  })
})

describe('sortCandidatesByDistance', () => {
  it('sorts nearest-first without mutating the input array', () => {
    const input: MoveCandidate[] = [
      { kind: 'pin', objectId: 'far', label: 'Far', distancePx: 10 },
      { kind: 'pin', objectId: 'near', label: 'Near', distancePx: 1 },
    ]
    const sorted = sortCandidatesByDistance(input)
    expect(sorted.map((c) => c.objectId)).toEqual(['near', 'far'])
    expect(input.map((c) => c.objectId)).toEqual(['far', 'near'])
  })
})

describe('sortCandidatesByStackOrder -- the chooser follows the real rendered stack', () => {
  it('lists the topmost-rendered object first, regardless of distance or kind', () => {
    const near = { kind: 'pin' as const, objectId: 'p', label: 'P', distancePx: 1, stackRank: 1 }
    const far = { kind: 'overlay' as const, objectId: 'o', label: 'O', distancePx: 30, stackRank: 4 }
    const mid = { kind: 'road' as const, objectId: 'r', label: 'R', distancePx: 10, stackRank: 2 }
    expect(sortCandidatesByStackOrder([near, far, mid]).map((c) => c.objectId)).toEqual(['o', 'r', 'p'])
  })

  it('same rank (same layer) falls back to nearest-first; rank-less candidates sort last', () => {
    const a = { kind: 'pin' as const, objectId: 'a', label: 'A', distancePx: 9, stackRank: 2 }
    const b = { kind: 'pin' as const, objectId: 'b', label: 'B', distancePx: 3, stackRank: 2 }
    const c = { kind: 'pin' as const, objectId: 'c', label: 'C', distancePx: 1 }
    expect(sortCandidatesByStackOrder([c, a, b]).map((x) => x.objectId)).toEqual(['b', 'a', 'c'])
  })

  it('an ambiguous decision is ordered by stack, not distance', () => {
    const low = { kind: 'pin' as const, objectId: 'low', label: 'L', distancePx: 1, stackRank: 0 }
    const high = { kind: 'label' as const, objectId: 'high', label: 'H', distancePx: 20, stackRank: 3 }
    const result = resolveHitDecision([low, high], null)
    expect(result.decision).toBe('ambiguous')
    if (result.decision === 'ambiguous') expect(result.candidates[0]!.objectId).toBe('high')
  })
})

describe('resolveHitDecision -- a selected overlay under other objects', () => {
  const overlay = { kind: 'overlay' as const, objectId: 'ov', label: 'Fog', distancePx: 0, stackRank: 4 }
  const road = { kind: 'road' as const, objectId: 'r', label: 'Road', distancePx: 2, stackRank: 1 }
  const label = { kind: 'label' as const, objectId: 'l', label: 'Label', distancePx: 3, stackRank: 2 }
  const pin = { kind: 'pin' as const, objectId: 'p', label: 'Pin', distancePx: 4, stackRank: 3 }

  it('the selected overlay stays the drag target with a road, label and pin also under the pointer', () => {
    const result = resolveHitDecision([road, label, pin, overlay], { kind: 'overlay', objectId: 'ov' })
    expect(result).toMatchObject({ decision: 'preferred', candidate: { objectId: 'ov' } })
  })

  it('choosing an underlying object (selection becomes it) makes THAT object the drag target', () => {
    for (const chosen of [road, label, pin]) {
      const result = resolveHitDecision([road, label, pin, overlay], { kind: chosen.kind, objectId: chosen.objectId })
      expect(result).toMatchObject({ decision: 'preferred', candidate: { objectId: chosen.objectId } })
    }
  })

  it('with nothing selected the chooser lists the overlay topmost-first', () => {
    const result = resolveHitDecision([road, label, pin, overlay], null)
    expect(result.decision).toBe('ambiguous')
    if (result.decision === 'ambiguous') expect(result.candidates.map((c) => c.objectId)).toEqual(['ov', 'p', 'l', 'r'])
  })
})
