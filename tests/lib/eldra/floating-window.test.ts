import { describe, expect, it } from 'vitest'
import {
  clampFoldedWindowRect,
  clampWindowRect,
  defaultWindowRect,
  nudgeWindowRect,
  parseStoredPlacement,
  placementStorageKey,
  windowIdentity
} from '../../../app/lib/eldra/floating-window'

const viewport = { width: 1280, height: 800 }

describe('clampWindowRect', () => {
  it('leaves a window already inside the viewport alone', () => {
    expect(clampWindowRect({ x: 100, y: 100, width: 420, height: 500 }, viewport)).toEqual({ x: 100, y: 100, width: 420, height: 500 })
  })
  it('pulls a window back from every edge', () => {
    expect(clampWindowRect({ x: -500, y: -500, width: 420, height: 500 }, viewport)).toMatchObject({ x: 8, y: 8 })
    expect(clampWindowRect({ x: 5000, y: 5000, width: 420, height: 500 }, viewport)).toMatchObject({ x: 1280 - 420 - 8, y: 800 - 500 - 8 })
  })
  it('enforces the minimum size, and never exceeds the viewport', () => {
    expect(clampWindowRect({ x: 0, y: 0, width: 10, height: 10 }, viewport)).toMatchObject({ width: 320, height: 240 })
    expect(clampWindowRect({ x: 0, y: 0, width: 9000, height: 9000 }, viewport)).toMatchObject({ width: 1264, height: 784 })
  })
  it('shrinks to a tiny viewport rather than overflowing it', () => {
    const rect = clampWindowRect({ x: 50, y: 50, width: 420, height: 500 }, { width: 300, height: 400 })
    expect(rect.x + rect.width).toBeLessThanOrEqual(300)
    expect(rect.y + rect.height).toBeLessThanOrEqual(400)
  })
  it('repairs non-finite values', () => {
    const rect = clampWindowRect({ x: NaN, y: Infinity, width: NaN, height: NaN }, viewport)
    for (const value of Object.values(rect)) expect(Number.isFinite(value)).toBe(true)
  })
})

describe('defaultWindowRect', () => {
  it('cascades successive windows and stays inside the viewport', () => {
    const a = defaultWindowRect(0, viewport)
    const b = defaultWindowRect(1, viewport)
    expect(b.x).toBeLessThan(a.x)
    expect(b.y).toBeGreaterThan(a.y)
    for (let i = 0; i < 12; i++) {
      const rect = defaultWindowRect(i, viewport)
      expect(rect.x).toBeGreaterThanOrEqual(8)
      expect(rect.x + rect.width).toBeLessThanOrEqual(1272)
    }
  })
})

describe('nudgeWindowRect', () => {
  const rect = { x: 100, y: 100, width: 400, height: 400 }
  it('moves with arrows and resizes with Shift', () => {
    expect(nudgeWindowRect(rect, 'ArrowRight', false, viewport)).toMatchObject({ x: 116, width: 400 })
    expect(nudgeWindowRect(rect, 'ArrowDown', true, viewport)).toMatchObject({ y: 100, height: 416 })
    expect(nudgeWindowRect(rect, 'ArrowLeft', true, viewport)).toMatchObject({ width: 384 })
  })
  it('cannot be nudged out of the viewport', () => {
    expect(nudgeWindowRect({ x: 8, y: 8, width: 400, height: 400 }, 'ArrowLeft', false, viewport).x).toBe(8)
  })
})

describe('placement storage', () => {
  it('is scoped by account, world and window', () => {
    expect(placementStorageKey('acc-1', '7', 'enemy-statblock:abc')).not.toBe(placementStorageKey('acc-2', '7', 'enemy-statblock:abc'))
    expect(placementStorageKey('acc-1', '7', 'x')).not.toBe(placementStorageKey('acc-1', '8', 'x'))
  })
  it('only reads well-formed geometry', () => {
    expect(parseStoredPlacement('{"x":1,"y":2,"width":300,"height":300,"minimized":true}')).toEqual({ x: 1, y: 2, width: 300, height: 300, minimized: true })
    expect(parseStoredPlacement('{"x":"1"}')).toBeNull()
    expect(parseStoredPlacement('nope')).toBeNull()
    expect(parseStoredPlacement(null)).toBeNull()
  })
  it('builds a stable identity', () => {
    expect(windowIdentity('enemy-statblock', 't1')).toBe('enemy-statblock:t1')
  })
})

describe('clampFoldedWindowRect', () => {
  const shortLandscape = { width: 844, height: 390 }
  it('lets a minimized window move down a screen shorter than the window', () => {
    const rect = clampFoldedWindowRect({ x: 400, y: 250, width: 420, height: 560 }, shortLandscape)
    expect(rect.y).toBe(250)
    // The restored size is kept (only clamped to the viewport as usual).
    expect(rect.height).toBe(clampWindowRect({ x: 400, y: 250, width: 420, height: 560 }, shortLandscape).height)
  })
  it('still keeps the title bar on screen', () => {
    expect(clampFoldedWindowRect({ x: 400, y: 9999, width: 420, height: 560 }, shortLandscape).y).toBe(390 - 40 - 8)
    expect(clampFoldedWindowRect({ x: 400, y: -50, width: 420, height: 560 }, shortLandscape).y).toBe(8)
  })
})
