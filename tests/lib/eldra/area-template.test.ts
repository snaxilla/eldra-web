import { describe, expect, it } from 'vitest'
import {
  circleOutline, defaultAreaSizeMeters, describeAreaSize, footprintOf, mayManageAreaTemplate, mayReadAreaTemplate,
  moveCentre, niceNumber, rectangleCorners, resizeCircleRadius, resizeRectFromHandle, validateAreaGeometry, validateAreaStyle
} from '../../../app/lib/eldra/area-template'
import { formatLength, mapUnitsToReal, METERS_PER_UNIT, type MapScale } from '../../../app/lib/eldra/map-scale'

// 1 map unit = 1 ft; a 2400 x 1600 map.
const feetScale: MapScale = { metersPerUnit: 0.3048, displayUnit: 'ft', extentWidth: 2400, extentHeight: 1600 }
const ft = (n: number) => n * METERS_PER_UNIT.ft

describe('footprint is derived from real-world size and the scale', () => {
  it('a 20 ft radius is 20 map units on a 1 ft/unit map', () => {
    expect(footprintOf({ shape: 'circle', radiusMeters: ft(20) }, feetScale)).toEqual({ shape: 'circle', radius: expect.closeTo(20, 9) })
  })

  it('recalibrating rescales every footprint and keeps the real size', () => {
    const half = { ...feetScale, metersPerUnit: 0.1524 } // twice as many units per foot
    const template = { shape: 'circle' as const, radiusMeters: ft(20) }
    expect((footprintOf(template, feetScale) as { radius: number }).radius).toBeCloseTo(20)
    expect((footprintOf(template, half) as { radius: number }).radius).toBeCloseTo(40)
    // The stored size never changed; it reads the same in the new scale.
    expect(mapUnitsToReal((footprintOf(template, half) as { radius: number }).radius, half, 'ft')).toBeCloseTo(20)
  })

  it('has no footprint without a scale or without a positive size', () => {
    expect(footprintOf({ shape: 'circle', radiusMeters: 5 }, null)).toBeNull()
    expect(footprintOf({ shape: 'circle', radiusMeters: 0 }, feetScale)).toBeNull()
    expect(footprintOf({ shape: 'rectangle', widthMeters: 5 }, feetScale)).toBeNull()
  })
})

describe('agrees with Measure', () => {
  it('a circle edge and a rectangle edge read the same real length as the ruler', () => {
    const circle = footprintOf({ shape: 'circle', radiusMeters: ft(25) }, feetScale) as { radius: number }
    const rect = footprintOf({ shape: 'rectangle', widthMeters: ft(30), heightMeters: ft(15) }, feetScale) as { width: number, height: number }
    // Measure labels a path of map-unit length L with formatLength(L, scale).
    expect(formatLength(circle.radius, feetScale)).toBe('25 ft')
    expect(formatLength(circle.radius * 2, feetScale)).toBe('50 ft')
    expect(formatLength(rect.width, feetScale)).toBe('30 ft')
    expect(formatLength(rect.height, feetScale)).toBe('15 ft')
  })

  it('outline points really are one radius from the centre (and corners one half-edge apart)', () => {
    const centre = { x: 500, y: 400 }
    for (const point of circleOutline(centre, 50)) expect(Math.hypot(point.x - 500, point.y - 400)).toBeCloseTo(50, 9)
    const [nw, ne, se] = rectangleCorners(centre, 60, 30)
    expect(Math.hypot(ne!.x - nw!.x, ne!.y - nw!.y)).toBeCloseTo(60)
    expect(Math.hypot(se!.x - ne!.x, se!.y - ne!.y)).toBeCloseTo(30)
  })

  it('names radius and diameter distinctly, in the chosen unit', () => {
    expect(describeAreaSize('circle', { radiusMeters: ft(20) }, 'ft')).toBe('Radius 20 ft · Diameter 40 ft')
    expect(describeAreaSize('rectangle', { widthMeters: ft(30), heightMeters: ft(20) }, 'ft')).toBe('30 ft × 20 ft')
    expect(describeAreaSize('circle', { radiusMeters: 10 }, 'm')).toBe('Radius 10 m · Diameter 20 m')
  })
})

describe('validation', () => {
  const ok = { shape: 'circle', x: 100, y: 100, radiusMeters: ft(20) }

  it('needs a scale and says so', () => {
    const result = validateAreaGeometry(ok, null, null)
    expect(result).toEqual({ ok: false, message: expect.stringMatching(/scale first/i) })
  })

  it('accepts a sound circle and rectangle', () => {
    expect(validateAreaGeometry(ok, feetScale, null).ok).toBe(true)
    expect(validateAreaGeometry({ shape: 'rectangle', x: 1, y: 1, widthMeters: ft(30), heightMeters: ft(10) }, feetScale, null).ok).toBe(true)
  })

  it('refuses zero, negative, non-numeric, microscopic and absurd sizes', () => {
    for (const bad of [0, -3, Number.NaN, 'x', null, ft(0.5), ft(2400 * 5)]) {
      expect(validateAreaGeometry({ ...ok, radiusMeters: bad }, feetScale, null).ok, String(bad)).toBe(false)
    }
    expect(validateAreaGeometry({ shape: 'rectangle', x: 1, y: 1, widthMeters: ft(30), heightMeters: 0 }, feetScale, null).ok).toBe(false)
  })

  it('refuses a centre off the map and an unknown shape', () => {
    expect(validateAreaGeometry({ ...ok, x: -1 }, feetScale, null).ok).toBe(false)
    expect(validateAreaGeometry({ ...ok, y: 1601 }, feetScale, null).ok).toBe(false)
    expect(validateAreaGeometry({ ...ok, shape: 'cone' }, feetScale, null).ok).toBe(false)
  })

  it('validates style: colour, unit, label, opacity clamp', () => {
    const style = validateAreaStyle({ labelText: '  Fire\u0007ball  ', color: '#AABBCC', fillOpacity: 5 }, feetScale)
    expect(style).toEqual({ ok: true, style: { labelText: 'Fire ball', displayUnit: 'ft', color: '#aabbcc', fillOpacity: 0.85 } })
    expect(validateAreaStyle({ color: 'red' }, feetScale).ok).toBe(false)
    expect(validateAreaStyle({ displayUnit: 'parsecs' }, feetScale).ok).toBe(false)
    expect(validateAreaStyle({ labelText: 'x'.repeat(200) }, feetScale)).toMatchObject({ ok: true, style: { labelText: 'x'.repeat(60) } })
  })
})

describe('permissions', () => {
  const base = { manager: false, mine: false, visibility: 'world' as const, layerReadable: true }

  it('a Player reads shared overlays and their own private ones, never another Player\'s private one', () => {
    expect(mayReadAreaTemplate(base)).toBe(true)
    expect(mayReadAreaTemplate({ ...base, visibility: 'private' })).toBe(false)
    expect(mayReadAreaTemplate({ ...base, visibility: 'private', mine: true })).toBe(true)
  })

  it('the Owner/GM read everything; an unreadable layer hides everything from everyone else', () => {
    expect(mayReadAreaTemplate({ ...base, manager: true, visibility: 'private', layerReadable: false })).toBe(true)
    expect(mayReadAreaTemplate({ ...base, mine: true, layerReadable: false })).toBe(false)
  })

  it('managing is the creator or the GM; reading someone else\'s never grants it', () => {
    expect(mayManageAreaTemplate(base)).toBe(false)
    expect(mayManageAreaTemplate({ ...base, mine: true })).toBe(true)
    expect(mayManageAreaTemplate({ ...base, manager: true })).toBe(true)
    expect(mayManageAreaTemplate({ ...base, mine: true, visibility: 'private', layerReadable: false })).toBe(false)
  })
})

describe('gesture geometry', () => {
  it('moves freely, staying on the map', () => {
    expect(moveCentre({ x: 100, y: 100 }, 12.5, -3.25, { width: 2400, height: 1600 })).toEqual({ x: 112.5, y: 96.75 })
    expect(moveCentre({ x: 100, y: 100 }, -500, 9999, { width: 2400, height: 1600 })).toEqual({ x: 0, y: 1600 })
  })

  it('a circle handle sets the radius to the distance from the centre', () => {
    expect(resizeCircleRadius({ x: 10, y: 10 }, { x: 13, y: 14 })).toBe(5)
  })

  it('a corner handle keeps the opposite corner fixed', () => {
    const next = resizeRectFromHandle({ center: { x: 100, y: 100 }, width: 40, height: 20 }, 'se', { x: 200, y: 150 })
    // anchor = nw corner (80, 90)
    expect(next).toEqual({ center: { x: 140, y: 120 }, width: 120, height: 60 })
  })
})

describe('defaults', () => {
  it('rounds to 1, 2 or 5 x 10^k', () => {
    expect([niceNumber(0.9), niceNumber(2.2), niceNumber(4), niceNumber(8), niceNumber(23)]).toEqual([1, 2, 5, 10, 20])
  })

  it('starts visible on any map scale (about 6% of the shorter side)', () => {
    const { radiusMeters } = defaultAreaSizeMeters(feetScale, null)
    const units = radiusMeters / feetScale.metersPerUnit
    expect(units).toBeGreaterThan(50)
    expect(units).toBeLessThan(150)
    const km: MapScale = { metersPerUnit: 5, displayUnit: 'km', extentWidth: 4000, extentHeight: 3000 }
    const kmUnits = defaultAreaSizeMeters(km, null).radiusMeters / km.metersPerUnit
    expect(kmUnits).toBeGreaterThan(100)
  })
})
