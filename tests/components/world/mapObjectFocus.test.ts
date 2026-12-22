// Regression coverage for "clicking an object row in Layers must focus its
// map representation".
//
// Confirmed defects (reproduced in a real browser before the fix):
//   1. Selecting a pin from the Layers panel only ran a minimal
//      keep-visible nudge: it left the pin at the nearest edge margin, under
//      the selected-pin card / editor, never zoomed, and did nothing at all
//      for roads, labels and overlays.
//   2. Clicking the ALREADY-selected row did nothing (the watcher keyed on a
//      selection id that had not changed), so the object could never be
//      re-found after panning away.
//   3. The Layers panel was never counted as covering the map.
//
// The math is exercised for real (mapObjectFocus.ts is pure). The renderer
// and page are SFCs that cannot be mounted here (no Vue transform / DOM in
// this repo's Vitest setup), so their wiring is guarded at source level --
// intentionally narrow; the behavioral proof is the real-browser run.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  EXTENT_FOCUS_MAX_ZOOM_FRACTION,
  FOCUS_EDGE_MARGIN_PX,
  extentFocusZoom,
  focusBoundsPaddingPx,
  pointFocusZoom,
  resolveObscuredInsets,
  workspaceShiftPx
} from '../../../app/components/world/mapObjectFocus'

// Where a target ends up on screen (x) when the view is centered with the
// renderer's own rule: view center = target shifted by the workspace shift.
const screenXAfterFocus = (containerWidth: number, insets: { left: number; right: number }) =>
  containerWidth / 2 + workspaceShiftPx(insets)

describe('resolveObscuredInsets', () => {
  const base = { left: 280, right: 0 }

  it('counts the Layers panel and the selected-pin card as covering the map (defect 3)', () => {
    const insets = resolveObscuredInsets({
      containerLeft: 0,
      containerWidth: 1500,
      base,
      panels: [{ left: 308, right: 660 }, { left: 1156, right: 1476 }]
    })
    expect(insets).toEqual({ left: 660, right: 344 })
  })

  it('never reports less than the page-supplied insets', () => {
    const insets = resolveObscuredInsets({ containerLeft: 0, containerWidth: 1500, base: { left: 280, right: 420 }, panels: [{ left: 308, right: 400 }] })
    expect(insets).toEqual({ left: 400, right: 420 })
  })

  it('ignores a panel that is not a side panel, or outside the container', () => {
    expect(resolveObscuredInsets({ containerLeft: 0, containerWidth: 1500, base, panels: [{ left: 100, right: 1400 }] })).toEqual(base)
    expect(resolveObscuredInsets({ containerLeft: 0, containerWidth: 1500, base, panels: [{ left: -400, right: -10 }] })).toEqual(base)
    expect(resolveObscuredInsets({ containerLeft: 0, containerWidth: 1500, base, panels: [{ left: 900, right: 900 }] })).toEqual(base)
  })

  it('measures relative to the container, not the viewport', () => {
    const insets = resolveObscuredInsets({ containerLeft: 100, containerWidth: 1000, base: { left: 0, right: 0 }, panels: [{ left: 110, right: 400 }] })
    expect(insets.left).toBe(300)
  })

  it('drops obstructions when they would leave no usable workspace', () => {
    const cramped = resolveObscuredInsets({
      containerLeft: 0,
      containerWidth: 700,
      base: { left: 0, right: 0 },
      panels: [{ left: 0, right: 330 }, { left: 380, right: 700 }]
    })
    expect(700 - cramped.left - cramped.right).toBeGreaterThanOrEqual(240)
  })
})

describe('pointFocusZoom', () => {
  it('zooms in to a readable level when zoomed out, never to the maximum', () => {
    const zoom = pointFocusZoom({ currentZoom: -4, minZoom: -5, maxZoom: 5 })
    expect(zoom).toBe(0)
    expect(zoom).toBeLessThan(5)
  })

  it('keeps an already-readable zoom and never zooms out', () => {
    expect(pointFocusZoom({ currentZoom: 3, minZoom: -5, maxZoom: 5 })).toBe(3)
  })

  it('respects a tiled map’s own zoom range', () => {
    expect(pointFocusZoom({ currentZoom: 0, minZoom: 0, maxZoom: 7 })).toBe(3.5)
  })

  it('falls back to the current zoom for a degenerate range', () => {
    expect(pointFocusZoom({ currentZoom: 2, minZoom: 1, maxZoom: 1 })).toBe(2)
  })
})

describe('extentFocusZoom', () => {
  const view = { containerWidth: 1500, containerHeight: 900, insets: { left: 660, right: 344 }, currentZoom: -2, minZoom: -5, maxZoom: 5 }

  it('fits the extent inside the usable workspace with padding', () => {
    const zoom = extentFocusZoom({ ...view, extentWidth: 500, extentHeight: 300 })
    const pixelsWide = 500 * 2 ** zoom
    const pixelsHigh = 300 * 2 ** zoom
    expect(pixelsWide).toBeLessThanOrEqual(1500 - 660 - 344 - 96 + 0.001)
    expect(pixelsHigh).toBeLessThanOrEqual(900 - 96 + 0.001)
    // ...and uses the space: one axis is (nearly) filled.
    expect(Math.max(pixelsWide / (1500 - 660 - 344 - 96), pixelsHigh / (900 - 96))).toBeGreaterThan(0.99)
  })

  it('zooms OUT to fit an extent larger than the viewport', () => {
    expect(extentFocusZoom({ ...view, currentZoom: 3, extentWidth: 8000, extentHeight: 4000 })).toBeLessThan(0)
  })

  it('does not blow a tiny extent up to the maximum zoom', () => {
    const zoom = extentFocusZoom({ ...view, extentWidth: 2, extentHeight: 2 })
    expect(zoom).toBeLessThanOrEqual(-5 + 10 * EXTENT_FOCUS_MAX_ZOOM_FRACTION)
    expect(zoom).toBeLessThan(5)
  })

  it('handles a perfectly straight road (zero height) using its other axis', () => {
    const zoom = extentFocusZoom({ ...view, extentWidth: 1400, extentHeight: 0 })
    expect(1400 * 2 ** zoom).toBeLessThanOrEqual(1500 - 660 - 344 - 96 + 0.001)
  })

  it('treats a fully degenerate extent as a point', () => {
    expect(extentFocusZoom({ ...view, extentWidth: 0, extentHeight: 0 })).toBe(pointFocusZoom({ currentZoom: -2, minZoom: -5, maxZoom: 5 }))
  })

  it('is clamped to the map’s zoom range', () => {
    expect(extentFocusZoom({ ...view, extentWidth: 1e9, extentHeight: 1e9 })).toBe(-5)
  })
})

describe('centering in the usable workspace', () => {
  it('lands the object mid-workspace, clear of the Layers panel and the card (defect 1)', () => {
    const insets = { left: 660, right: 344 }
    const x = screenXAfterFocus(1500, insets)
    expect(x).toBe((660 + (1500 - 344)) / 2)
    expect(x).toBeGreaterThan(insets.left)
    expect(x).toBeLessThan(1500 - insets.right)
  })

  it('is the plain container center when nothing covers the map', () => {
    expect(screenXAfterFocus(1500, { left: 0, right: 0 })).toBe(750)
  })

  it('pads the bounds beyond the obscured area so an edge object can still be placed inside the workspace', () => {
    expect(focusBoundsPaddingPx({ left: 660, right: 344 })).toEqual({ left: 660 + FOCUS_EDGE_MARGIN_PX, right: 344 + FOCUS_EDGE_MARGIN_PX })
  })

  it('with the container size, also reaches a target on a map edge, vertically too', () => {
    expect(focusBoundsPaddingPx({ left: 660, right: 344 }, { width: 1320, height: 900 })).toEqual({
      left: 660 + FOCUS_EDGE_MARGIN_PX + 1320,
      right: 344 + FOCUS_EDGE_MARGIN_PX + 1320,
      vertical: 900 + FOCUS_EDGE_MARGIN_PX
    })
  })
})

describe('wiring (source guard)', () => {
  const renderer = readFileSync(new URL('../../../app/components/world/WorldMapLeaflet.client.vue', import.meta.url), 'utf8')
  const page = readFileSync(new URL('../../../app/pages/worlds/[id]/index.vue', import.meta.url), 'utf8')

  it('a pin is drawn and focused through the SAME conversion (mapPointFor), with no inline copy', () => {
    expect(renderer).toMatch(/function pinToLatLng\(pin: Pin\) \{\s*return mapPointFor\(/)
    expect(renderer).toMatch(/L\.marker\(pinToLatLng\(pin\)/)
    expect(renderer).not.toMatch(/-\(pin\.y \/ scale\)/)
  })

  it('every object-row click issues a FRESH focus request so a re-click refocuses (defect 2)', () => {
    expect(page).toMatch(/focusRequest\.value = \{[^}]*nonce: \+\+focusNonce \}/)
    expect(page).toMatch(/:focus-request="focusRequest"/)
    // The renderer reacts to the REQUEST object (alongside the selection), not
    // only to the selection id, which does not change on a re-click.
    expect(renderer).toMatch(/\(\) => \[props\.selectedPinId, props\.focusRequest\] as const/)
    expect(renderer).toMatch(/request && request !== previousRequest/)
  })

  it('focus is view-only: it never emits selection or mutates scene data', () => {
    const start = renderer.indexOf('async function focusObject(')
    const end = renderer.indexOf('// Cover-fit starting zoom')
    const body = renderer.slice(start, end)
    expect(body).not.toMatch(/emit\(/)
    expect(body).not.toMatch(/props\.scene\b|\.value\s*=/)
  })
})
