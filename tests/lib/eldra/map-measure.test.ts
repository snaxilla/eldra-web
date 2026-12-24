import { describe, expect, it } from 'vitest'
import {
  addMeasurePoint, buildMeasureRender, calibrationClick, cancelCalibration, cancelMeasure,
  idleCalibration, idleMeasure, isCalibrationPicking, isMeasureActive, measureReadout, repickCalibration,
  startCalibration, startMeasure, type MeasureState
} from '../../../app/lib/eldra/map-measure'
import type { MapScale } from '../../../app/lib/eldra/map-scale'

const P = (x: number, y: number) => ({ x, y })

describe('two-point ruler', () => {
  it('toolbar start waits for point A; right-click start has the clicked point as A', () => {
    expect(startMeasure(null)).toEqual({ phase: 'picking', points: [] })
    expect(startMeasure(P(5, 6))).toEqual({ phase: 'drafting', points: [P(5, 6)] })
  })
  it('click A, click B finishes with exactly two points (no Done step, no waypoint accumulation)', () => {
    let s: MeasureState = startMeasure(null)
    s = addMeasurePoint(s, P(0, 0)); expect(s).toEqual({ phase: 'drafting', points: [P(0, 0)] })
    s = addMeasurePoint(s, P(3, 4)); expect(s).toEqual({ phase: 'finished', points: [P(0, 0), P(3, 4)] })
  })
  it('the next click after a finished measurement starts a fresh one', () => {
    let s = addMeasurePoint(startMeasure(P(0, 0)), P(3, 4))
    s = addMeasurePoint(s, P(10, 10)); expect(s).toEqual({ phase: 'drafting', points: [P(10, 10)] })
    s = addMeasurePoint(s, P(10, 20)); expect(s).toEqual({ phase: 'finished', points: [P(10, 10), P(10, 20)] })
  })
  it('a finished or drafting ruler still counts as the tool being on (it owns the map clicks)', () => {
    expect(isMeasureActive(startMeasure(null))).toBe(true)
    expect(isMeasureActive(addMeasurePoint(startMeasure(P(0, 0)), P(3, 4)))).toBe(true)
    expect(isMeasureActive(idleMeasure())).toBe(false)
  })
  it('ignores a duplicate click on A, non-finite points, and clicks while idle', () => {
    const s = startMeasure(P(10, 10))
    expect(addMeasurePoint(s, P(10, 10.1))).toBe(s)
    expect(addMeasurePoint(s, P(Number.NaN, 1))).toBe(s)
    expect(addMeasurePoint(idleMeasure(), P(1, 1)).phase).toBe('idle')
  })
  it('exiting clears the ruler completely', () => {
    expect(cancelMeasure()).toEqual(idleMeasure())
  })
})

describe('readout', () => {
  const scale: MapScale = { metersPerUnit: 0.3048, displayUnit: 'ft', extentWidth: 100, extentHeight: 100 }
  it('uses the saved scale and updates without moving points', () => {
    const pts = [P(0, 0), P(3, 4)]
    expect(measureReadout(pts, scale).total).toBe('5 ft')
    expect(measureReadout(pts, { ...scale, metersPerUnit: 0.6096 }).total).toBe('10 ft')
    expect(pts[1]).toEqual(P(3, 4))
  })
  it('never shows map units or pixels: without a scale there is nothing to display', () => {
    expect(measureReadout([P(0, 0), P(3, 4)], null).total).toBe('—')
    expect(measureReadout([P(0, 0), P(3, 4)], { state: 'none' }).total).not.toMatch(/unit|px|pixel/i)
  })
})

describe('render model', () => {
  const scale: MapScale = { metersPerUnit: 0.3048, displayUnit: 'ft', extentWidth: 100, extentHeight: 100 }
  it('drops a preview that sits on A (no zero-length line or label)', () => {
    const m = buildMeasureRender('ruler', [P(0, 0)], P(0, 0.1), scale)!
    expect(m.preview).toBeNull(); expect(m.totalLabel).toBeNull(); expect(m.segmentLabels).toEqual([])
  })
  it('labels the previewed or finished distance once, in real units, and copies points', () => {
    const pts = [P(0, 0)]
    const m = buildMeasureRender('ruler', pts, P(3, 4), scale)!
    expect(m.totalLabel).toBe('5 ft'); expect(m.segmentLabels).toEqual([])
    pts[0]!.x = 99; expect(m.points[0]).toEqual(P(0, 0))
    expect(buildMeasureRender('ruler', [], P(1, 1), scale)).toBeNull()
  })
  it('a calibration pick shows no distance label (there is no real distance yet)', () => {
    const m = buildMeasureRender('calibration', [P(0, 0)], P(300, 400), null)!
    expect(m.totalLabel).toBeNull(); expect(m.segmentLabels).toEqual([])
  })
})

describe('calibration pick flow', () => {
  it('picks A then B then asks for the distance', () => {
    let s = startCalibration(); expect(isCalibrationPicking(s)).toBe(true)
    s = calibrationClick(s, P(10, 10)); expect(s.phase).toBe('picking-b')
    s = calibrationClick(s, P(110, 10)); expect(s).toMatchObject({ phase: 'entering', a: P(10, 10), b: P(110, 10) })
    expect(isCalibrationPicking(s)).toBe(false)
  })
  it('refuses a coincident second point with an explanation and stays on B', () => {
    const s = calibrationClick(calibrationClick(startCalibration(), P(10, 10)), P(10.2, 10))
    expect(s.phase).toBe('picking-b'); expect(s.notice).toMatch(/same spot/)
  })
  it('ignores clicks when not picking; re-pick and cancel reset', () => {
    const idle = idleCalibration(); expect(calibrationClick(idle, P(1, 1))).toBe(idle)
    const entering = calibrationClick(calibrationClick(startCalibration(), P(0, 0)), P(50, 0))
    expect(calibrationClick(entering, P(5, 5))).toBe(entering)
    expect(repickCalibration()).toEqual(startCalibration()); expect(cancelCalibration()).toEqual(idle)
  })
})
