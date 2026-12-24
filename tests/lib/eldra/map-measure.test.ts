import { describe, expect, it } from 'vitest'
import {
  addMeasurePoint, buildMeasureRender, calibrationClick, cancelCalibration, cancelMeasure, canFinishMeasure, clearMeasure, finishMeasure,
  idleCalibration, idleMeasure, isCalibrationPicking, isMeasureActive, measureKeyAction, measureReadout, repickCalibration,
  startCalibration, startMeasure, undoMeasurePoint, type MeasureKeyContext, type MeasureState
} from '../../../app/lib/eldra/map-measure'
import type { MapScale } from '../../../app/lib/eldra/map-scale'

const P = (x: number, y: number) => ({ x, y })

describe('ruler lifecycle', () => {
  it('toolbar start waits for the first click; right-click start has the clicked point', () => {
    expect(startMeasure(null)).toEqual({ phase: 'picking', points: [] })
    expect(startMeasure(P(5, 6))).toEqual({ phase: 'drafting', points: [P(5, 6)] })
  })
  it('first click sets the start, further clicks add waypoints, Done finishes only with 2+ points', () => {
    let s: MeasureState = startMeasure(null)
    s = addMeasurePoint(s, P(0, 0)); expect(s.phase).toBe('drafting'); expect(canFinishMeasure(s)).toBe(false)
    expect(finishMeasure(s)).toBe(s)
    s = addMeasurePoint(s, P(3, 4)); s = addMeasurePoint(s, P(3, 10))
    expect(s.points).toHaveLength(3)
    s = finishMeasure(s); expect(s.phase).toBe('finished')
    expect(isMeasureActive(s)).toBe(false)
  })
  it('ignores duplicate clicks, non-finite points, and clicks once finished or idle', () => {
    let s = startMeasure(P(10, 10))
    expect(addMeasurePoint(s, P(10, 10.1)).points).toHaveLength(1)
    expect(addMeasurePoint(s, P(Number.NaN, 1)).points).toHaveLength(1)
    s = finishMeasure(addMeasurePoint(s, P(20, 20)))
    expect(addMeasurePoint(s, P(99, 99))).toBe(s)
    expect(addMeasurePoint(idleMeasure(), P(1, 1)).phase).toBe('idle')
  })
  it('Backspace removes the last waypoint; removing the start returns to choosing a start', () => {
    let s = addMeasurePoint(addMeasurePoint(startMeasure(P(0, 0)), P(5, 0)), P(5, 5))
    s = undoMeasurePoint(s); expect(s.points).toEqual([P(0, 0), P(5, 0)])
    s = undoMeasurePoint(undoMeasurePoint(s)); expect(s).toEqual({ phase: 'picking', points: [] })
    expect(undoMeasurePoint(s)).toBe(s)
    const done = finishMeasure(addMeasurePoint(startMeasure(P(0, 0)), P(5, 0)))
    expect(undoMeasurePoint(done)).toBe(done)
  })
  it('Escape abandons a draft; a finished ruler needs an explicit Clear', () => {
    const draft = addMeasurePoint(startMeasure(P(0, 0)), P(5, 0))
    expect(cancelMeasure(draft)).toEqual(idleMeasure())
    const done = finishMeasure(draft)
    expect(cancelMeasure(done)).toBe(done)
    expect(clearMeasure()).toEqual(idleMeasure())
  })
  it('starting again replaces an earlier ruler', () => {
    expect(startMeasure(P(1, 1)).points).toEqual([P(1, 1)])
  })
})

describe('keyboard', () => {
  const ctx = (key: string, over: Partial<MeasureKeyContext> = {}): MeasureKeyContext => ({ key, typing: false, onControl: false, handled: false, ...over })
  const drafting = addMeasurePoint(startMeasure(P(0, 0)), P(5, 0))
  it('maps Enter/Backspace/Delete/Escape while the tool is active', () => {
    expect(measureKeyAction(drafting, ctx('Enter'))).toBe('finish')
    expect(measureKeyAction(drafting, ctx('Backspace'))).toBe('undo')
    expect(measureKeyAction(drafting, ctx('Delete'))).toBe('undo')
    expect(measureKeyAction(drafting, ctx('Escape'))).toBe('cancel')
    expect(measureKeyAction(drafting, ctx('a'))).toBeNull()
  })
  it('never acts while typing, on a control that owns the key, or after a menu/dialog handled it', () => {
    for (const key of ['Enter', 'Backspace', 'Delete', 'Escape']) {
      expect(measureKeyAction(drafting, ctx(key, { typing: true }))).toBeNull()
      expect(measureKeyAction(drafting, ctx(key, { handled: true }))).toBeNull()
    }
    expect(measureKeyAction(drafting, ctx('Enter', { onControl: true }))).toBeNull()
  })
  it('is inert when no ruler is being drawn, and Enter needs two points', () => {
    expect(measureKeyAction(idleMeasure(), ctx('Escape'))).toBeNull()
    expect(measureKeyAction(finishMeasure(drafting), ctx('Backspace'))).toBeNull()
    expect(measureKeyAction(startMeasure(P(0, 0)), ctx('Enter'))).toBeNull()
    expect(measureKeyAction(startMeasure(null), ctx('Backspace'))).toBeNull()
  })
})

describe('readout', () => {
  const scale: MapScale = { metersPerUnit: 0.3048, displayUnit: 'ft', extentWidth: 100, extentHeight: 100 }
  const pts = [P(0, 0), P(3, 4), P(3, 10)]
  it('lists segment distances and their sum, in map units when uncalibrated', () => {
    const r = measureReadout(pts, null)
    expect(r.segments).toEqual(['5 map units', '6 map units']); expect(r.total).toBe('11 map units'); expect(r.totalLength).toBe(11)
  })
  it('uses the saved scale and updates without moving points', () => {
    expect(measureReadout(pts, scale).total).toBe('11 ft')
    expect(measureReadout(pts, { ...scale, metersPerUnit: 0.6096 }).total).toBe('22 ft')
    expect(pts[2]).toEqual(P(3, 10))
  })
})

describe('render model', () => {
  it('drops a preview that sits on the last waypoint (no zero-length segment or label)', () => {
    const m = buildMeasureRender('ruler', [P(0, 0)], P(0, 0.1), null)!
    expect(m.preview).toBeNull(); expect(m.totalLabel).toBeNull(); expect(m.segmentLabels).toEqual([])
  })
  it('labels the preview segment and the total, and copies points', () => {
    const pts = [P(0, 0)]
    const m = buildMeasureRender('ruler', pts, P(3, 4), null)!
    expect(m.segmentLabels).toEqual(['5 map units']); expect(m.totalLabel).toBe('5 map units')
    pts[0]!.x = 99; expect(m.points[0]).toEqual(P(0, 0))
    expect(buildMeasureRender('ruler', [], P(1, 1), null)).toBeNull()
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
