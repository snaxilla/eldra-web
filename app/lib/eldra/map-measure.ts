// The personal two-point ruler and the scale-calibration pick flow, as pure state
// machines (no DOM, no Leaflet, no network) so every transition is unit-tested.
// Nothing here is persisted or broadcast: a ruler is the viewer's own scratch
// geometry, in canonical map coordinates (see map-scale.ts), never screen pixels.
import { distanceBetween, MIN_CALIBRATION_SEPARATION, formatLength, pathLength, type MapPoint, type MapScale, type ScaleStatus } from './map-scale'

// ---- ruler -----------------------------------------------------------------------
// A simple two-point ruler: click A, move to preview, click B to finish, and the
// next click starts a fresh one.
//   idle      the tool is not measuring
//   picking   waiting for point A
//   drafting  A is set; movement previews the distance to the pointer
//   finished  A and B are set; the distance stays visible until the next click
export type MeasurePhase = 'idle' | 'picking' | 'drafting' | 'finished'
export type MeasureState = { phase: MeasurePhase, points: MapPoint[] }

// A click this close to A is the same click (a duplicated event), not a
// zero-length measurement.
const SAME_POINT = 0.25

export const idleMeasure = (): MeasureState => ({ phase: 'idle', points: [] })

// Anything but idle: the tool owns the map's plain clicks.
export function isMeasureActive(state: MeasureState): boolean {
  return state.phase !== 'idle'
}

// Ready for A (no point: the viewer chooses it) or started at a clicked
// coordinate (right-click -> Measure).
export function startMeasure(from: MapPoint | null): MeasureState {
  return from ? { phase: 'drafting', points: [{ x: from.x, y: from.y }] } : { phase: 'picking', points: [] }
}

export function addMeasurePoint(state: MeasureState, point: MapPoint): MeasureState {
  if (!isMeasureActive(state)) return state
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return state
  const here = { x: point.x, y: point.y }
  if (state.phase === 'drafting') {
    const a = state.points[0]!
    if (distanceBetween(a, here) < SAME_POINT) return state
    return { phase: 'finished', points: [a, here] }
  }
  // picking, or a click after a finished measurement: a fresh measurement from here.
  return { phase: 'drafting', points: [here] }
}

// Exiting the tool (Close, Escape, another tool, another map): nothing is kept.
export const cancelMeasure = idleMeasure

export type MeasureReadout = { total: string, totalLength: number }

// The distance along a point list (the live preview point included by the caller).
export function measureReadout(points: readonly MapPoint[], status: ScaleStatus | MapScale | null): MeasureReadout {
  const totalLength = pathLength(points)
  return { total: formatLength(totalLength, status), totalLength }
}

// ---- calibration pick flow -------------------------------------------------------------
//   picking-a -> picking-b -> entering (distance + unit form) ; Save happens outside
export type CalibrationPhase = 'idle' | 'picking-a' | 'picking-b' | 'entering'
export type CalibrationState = { phase: CalibrationPhase, a: MapPoint | null, b: MapPoint | null, notice: string }

export const idleCalibration = (): CalibrationState => ({ phase: 'idle', a: null, b: null, notice: '' })
export const startCalibration = (): CalibrationState => ({ phase: 'picking-a', a: null, b: null, notice: '' })

export function isCalibrationPicking(state: CalibrationState): boolean {
  return state.phase === 'picking-a' || state.phase === 'picking-b'
}

export function calibrationClick(state: CalibrationState, point: MapPoint): CalibrationState {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return state
  if (state.phase === 'picking-a') return { phase: 'picking-b', a: { x: point.x, y: point.y }, b: null, notice: '' }
  if (state.phase === 'picking-b' && state.a) {
    if (distanceBetween(state.a, point) < MIN_CALIBRATION_SEPARATION) {
      return { ...state, notice: 'That is the same spot. Pick a second point further away.' }
    }
    return { phase: 'entering', a: state.a, b: { x: point.x, y: point.y }, notice: '' }
  }
  return state
}

// Back to picking the two points again (keeps nothing).
export const repickCalibration = startCalibration
export const cancelCalibration = idleCalibration

// What the renderer draws for a ruler or a calibration pick: canonical points
// plus already-formatted labels. The renderer converts points to screen with its
// own coordinate functions; nothing screen-space is ever stored here.
export type MeasureRenderModel = {
  kind: 'ruler' | 'calibration'
  points: MapPoint[]
  // Where the pointer is now: previews the distance a click would measure.
  preview: MapPoint | null
  // The renderer's one distance label (a ruler only; a calibration pick has no
  // real distance yet, so it shows none).
  segmentLabels: string[]
  totalLabel: string | null
}

export function buildMeasureRender(
  kind: MeasureRenderModel['kind'],
  points: readonly MapPoint[],
  preview: MapPoint | null,
  status: ScaleStatus | MapScale | null
): MeasureRenderModel | null {
  if (!points.length) return null
  // A preview sitting on the last point (the pointer has not moved since the
  // click) is not a segment: no zero-length line or "0" label.
  const last = points[points.length - 1]!
  const livePreview = preview && distanceBetween(last, preview) >= SAME_POINT ? preview : null
  const path = livePreview ? [...points, livePreview] : [...points]
  return {
    kind,
    points: points.map((p) => ({ x: p.x, y: p.y })),
    preview: livePreview ? { x: livePreview.x, y: livePreview.y } : null,
    segmentLabels: [],
    totalLabel: kind === 'ruler' && path.length >= 2 ? measureReadout(path, status).total : null
  }
}
