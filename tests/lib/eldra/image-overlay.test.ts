import { describe, expect, it } from 'vitest'
import {
  initialOverlayRect,
  isValidOverlayGeometry,
  overlayGeometryFromRect,
  overlayRectFromGeometry,
  resizeOverlayRect,
  scaleOverlayRectAboutCenter,
  translateOverlayRect
} from '~/lib/eldra/image-overlay'

const extent = { width: 4000, height: 2000 }

describe('overlay geometry', () => {
  it('reads the legacy map-wide placeholder as the full map (identical placement) and rejects it without an extent', () => {
    const legacy = { type: 'bounds', coordinates: { anchor: 'map' } }
    expect(overlayRectFromGeometry(legacy, extent)).toEqual({ x: 0, y: 0, width: 4000, height: 2000 })
    expect(overlayRectFromGeometry(legacy, null)).toBeNull()
    expect(isValidOverlayGeometry(legacy)).toBe(true)
  })

  it('round-trips an explicit rect and preserves rotation verbatim', () => {
    const rect = { x: 10, y: 20, width: 300, height: 150 }
    const geometry = overlayGeometryFromRect(rect, { rotation: 30 })
    expect(geometry.rotation).toBe(30)
    expect(overlayRectFromGeometry(geometry, extent)).toEqual(rect)
    expect(isValidOverlayGeometry(geometry)).toBe(true)
  })

  it('rejects malformed or degenerate geometry', () => {
    expect(overlayRectFromGeometry({ type: 'rect', coordinates: { x: 0, y: 0, width: 0, height: 5 } }, extent)).toBeNull()
    expect(isValidOverlayGeometry({ type: 'rect', coordinates: { x: NaN, y: 0, width: 5, height: 5 } })).toBe(false)
    expect(isValidOverlayGeometry({ type: 'point', coordinates: {} })).toBe(false)
    expect(isValidOverlayGeometry(null)).toBe(false)
  })

  it('translation never resizes', () => {
    const rect = { x: 10, y: 10, width: 200, height: 100 }
    expect(translateOverlayRect(rect, 5, -5)).toEqual({ x: 15, y: 5, width: 200, height: 100 })
  })

  it('resize keeps aspect by default and respects the minimum size', () => {
    const rect = { x: 0, y: 0, width: 200, height: 100 }
    expect(resizeOverlayRect(rect, { width: 400 })).toEqual({ x: 0, y: 0, width: 400, height: 200 })
    expect(resizeOverlayRect(rect, { height: 50 })).toEqual({ x: 0, y: 0, width: 100, height: 50 })
    expect(resizeOverlayRect(rect, { width: 400, height: 10 }, false)).toEqual({ x: 0, y: 0, width: 400, height: 10 })
    const tiny = resizeOverlayRect(rect, { width: 1 })
    expect(tiny.width / tiny.height).toBeCloseTo(2)
    expect(tiny.height).toBeGreaterThanOrEqual(8)
  })

  it('scales about the centre', () => {
    const rect = { x: 100, y: 100, width: 200, height: 100 }
    expect(scaleOverlayRectAboutCenter(rect, 2)).toEqual({ x: 0, y: 50, width: 400, height: 200 })
  })

  it('initial placement fits inside the map, preserves aspect, is centred and staggers siblings', () => {
    const first = initialOverlayRect({ width: 1000, height: 500 }, extent)
    expect(first.width / first.height).toBeCloseTo(2)
    expect(first.width).toBeLessThanOrEqual(extent.width * 0.5 + 1e-9)
    expect(first.height).toBeLessThanOrEqual(extent.height * 0.5 + 1e-9)
    expect(first.x + first.width / 2).toBeCloseTo(extent.width / 2)
    const second = initialOverlayRect({ width: 1000, height: 500 }, extent, { index: 1 })
    expect(second.x).toBeGreaterThan(first.x)
    expect(initialOverlayRect(null, extent).width).toBeGreaterThan(0)
  })
})
