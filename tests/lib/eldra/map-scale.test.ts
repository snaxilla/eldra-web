import { describe, expect, it } from 'vitest'
import {
  calibrateScale, convertLength, describeMapWidth, distanceBetween, formatLength, formatNumber, mapUnitsToReal,
  parseDistanceInput, parseStoredScale, pathLength, resolveScaleStatus, segmentLengths, storedScaleFields,
  type MapScale
} from '../../../app/lib/eldra/map-scale'

const extent = { width: 4096, height: 3072 }
const calibrate = (over: Record<string, unknown> = {}) => calibrateScale({
  pointA: { x: 100, y: 100 }, pointB: { x: 700, y: 900 }, distance: 500, unit: 'ft', extent, ...over
})

describe('distance math', () => {
  it('is straight-line Euclidean in map units', () => {
    expect(distanceBetween({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5)
    expect(distanceBetween({ x: 10, y: 10 }, { x: 10, y: 10 })).toBe(0)
  })
  it('sums segment lengths for a multi-point path', () => {
    const pts = [{ x: 0, y: 0 }, { x: 3, y: 4 }, { x: 3, y: 10 }, { x: 0, y: 10 }]
    expect(segmentLengths(pts)).toEqual([5, 6, 3])
    expect(pathLength(pts)).toBe(14)
    expect(pathLength([{ x: 1, y: 1 }])).toBe(0)
  })
})

describe('unit conversions', () => {
  it('uses exact ft/mi definitions', () => {
    expect(convertLength(1, 'ft', 'm')).toBeCloseTo(0.3048, 12)
    expect(convertLength(1, 'mi', 'ft')).toBeCloseTo(5280, 9)
    expect(convertLength(1, 'km', 'm')).toBe(1000)
    expect(convertLength(1, 'mi', 'km')).toBeCloseTo(1.609344, 12)
    expect(convertLength(convertLength(37.5, 'ft', 'km'), 'km', 'ft')).toBeCloseTo(37.5, 9)
  })
  it('the same real distance gives the same scale whatever unit it was typed in', () => {
    const a = calibrate({ distance: 1000, unit: 'm' })
    const b = calibrate({ distance: 1, unit: 'km' })
    const c = calibrate({ distance: 1000 / 0.3048, unit: 'ft' })
    for (const r of [a, b, c]) expect(r.ok).toBe(true)
    if (a.ok && b.ok && c.ok) {
      expect(b.scale.metersPerUnit).toBeCloseTo(a.scale.metersPerUnit, 12)
      expect(c.scale.metersPerUnit).toBeCloseTo(a.scale.metersPerUnit, 9)
    }
  })
})

describe('calibration', () => {
  it('makes the calibrated pair measure back to the entered distance', () => {
    const r = calibrate()
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const sep = distanceBetween({ x: 100, y: 100 }, { x: 700, y: 900 })
    expect(sep).toBe(1000)
    expect(mapUnitsToReal(sep, r.scale)).toBeCloseTo(500, 9)
    expect(mapUnitsToReal(sep, r.scale, 'm')).toBeCloseTo(152.4, 9)
    expect(r.scale).toMatchObject({ displayUnit: 'ft', extentWidth: 4096, extentHeight: 3072 })
  })
  it('does not depend on direction or on which point is first', () => {
    const r1 = calibrate(); const r2 = calibrate({ pointA: { x: 700, y: 900 }, pointB: { x: 100, y: 100 } })
    expect(r1.ok && r2.ok && r1.scale.metersPerUnit === r2.scale.metersPerUnit).toBe(true)
  })
  it.each([
    ['coincident points', { pointB: { x: 100, y: 100 } }],
    ['sub-unit separation', { pointB: { x: 100.4, y: 100 } }],
    ['zero distance', { distance: 0 }],
    ['negative distance', { distance: -5 }],
    ['NaN distance', { distance: Number.NaN }],
    ['Infinity distance', { distance: Infinity }],
    ['string distance', { distance: '500' }],
    ['unknown unit', { unit: 'furlong' }],
    ['non-finite point', { pointA: { x: Number.NaN, y: 1 } }],
    ['missing point', { pointB: null }],
    ['point off the map', { pointB: { x: 9999, y: 10 } }],
    ['unusable extent', { extent: { width: 0, height: 100 } }],
    ['absurd scale', { distance: 1e30 }]
  ])('rejects %s', (_label, over) => {
    const r = calibrate(over as Record<string, unknown>)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason.length).toBeGreaterThan(5)
  })
  it('parses plain numeric input only', () => {
    expect(parseDistanceInput(' 120 ')).toBe(120)
    expect(parseDistanceInput('0.5')).toBe(0.5)
    expect(parseDistanceInput('.5')).toBe(0.5)
    for (const bad of ['', 'abc', '-3', '1e3', '12 ft', '1,000', 'Infinity', 'NaN', '1.']) expect(parseDistanceInput(bad)).toBeNull()
  })
})

describe('stored shape and staleness', () => {
  const scale: MapScale = { metersPerUnit: 0.3048, displayUnit: 'ft', extentWidth: 4096, extentHeight: 3072 }
  it('round-trips through the row fields; a row without a scale is "none"', () => {
    expect(parseStoredScale(storedScaleFields(scale))).toEqual(scale)
    expect(parseStoredScale(storedScaleFields(null))).toBeNull()
    expect(parseStoredScale({})).toBeNull()
    expect(parseStoredScale(null)).toBeNull()
  })
  it('accepts a decimal delivered as a string, refuses corrupt rows', () => {
    expect(parseStoredScale({ ...storedScaleFields(scale), scale_meters_per_unit: '0.3048' })?.metersPerUnit).toBe(0.3048)
    expect(parseStoredScale({ ...storedScaleFields(scale), scale_meters_per_unit: 0 })).toBeNull()
    expect(parseStoredScale({ ...storedScaleFields(scale), scale_display_unit: 'parsec' })).toBeNull()
    expect(parseStoredScale({ ...storedScaleFields(scale), scale_extent_width: 0 })).toBeNull()
  })
  it('flags a scale whose image changed size, tolerates rounding', () => {
    expect(resolveScaleStatus(null, extent).state).toBe('none')
    expect(resolveScaleStatus(scale, extent).state).toBe('ok')
    expect(resolveScaleStatus(scale, { width: 4097, height: 3072 }).state).toBe('ok')
    expect(resolveScaleStatus(scale, { width: 8192, height: 6144 }).state).toBe('stale')
    expect(resolveScaleStatus(scale, null).state).toBe('ok')
  })
})

describe('display', () => {
  const scale: MapScale = { metersPerUnit: 0.3048, displayUnit: 'ft', extentWidth: 1000, extentHeight: 1000 }
  it('shows nothing meaningless without a usable scale: no map units, pixels or invented real unit', () => {
    for (const status of [null, resolveScaleStatus(null, extent), resolveScaleStatus(scale, { width: 2000, height: 2000 })]) {
      const text = formatLength(840, status)
      expect(text).toBe('—')
      expect(text).not.toMatch(/unit|px|pixel|ft|km|mi|\bm\b/i)
    }
  })
  it('uses the saved unit and rounds only for display', () => {
    expect(formatLength(1000, scale)).toBe('1,000 ft')
    expect(formatLength(33, scale)).toBe('33 ft')
    expect(formatLength(3.3, scale)).toBe('3.3 ft')
    expect(formatNumber(0.012345)).toBe('0.012')
    expect(formatNumber(1234.5)).toBe('1,235')
    expect(formatNumber(Number.NaN)).toBe('—')
    expect(describeMapWidth({ ...scale, metersPerUnit: 0.3048 })).toBe('1,000 ft')
    expect(describeMapWidth({ ...scale, metersPerUnit: 0.3048 })).not.toMatch(/map unit/i)
  })
  it('a changed scale changes displayed distance without changing the geometry', () => {
    const pts = [{ x: 0, y: 0 }, { x: 600, y: 800 }]
    const len = pathLength(pts)
    expect(formatLength(len, scale)).toBe('1,000 ft')
    expect(formatLength(len, { ...scale, metersPerUnit: 0.6096 })).toBe('2,000 ft')
    expect(pathLength(pts)).toBe(len)
  })
})
