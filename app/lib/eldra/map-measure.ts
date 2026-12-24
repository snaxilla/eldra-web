// The personal ruler and the scale-calibration pick flow, as pure state
// machines (no DOM, no Leaflet, no network) so every transition is unit-tested.
// Nothing here is persisted or broadcast: a ruler is the viewer's own scratch
// geometry, in canonical map coordinates (see map-scale.ts), never screen pixels.
import { distanceBetween, MIN_CALIBRATION_SEPARATION, formatLength, pathLength, segmentLengths, type MapPoint, type MapScale, type ScaleStatus } from './map-scale'

// ---- ruler -----------------------------------------------------------------------
//   idle      no ruler
//   picking   the Measure tool is active, waiting for the first click
//   drafting  start set; clicks add waypoints, movement previews the next segment
//   finished  Done pressed; the ruler stays on the map and the tool is released
export type MeasurePhase = 'idle' | 'picking' | 'drafting' | 'finished'
export type MeasureState = { phase: MeasurePhase, points: MapPoint[] }

// A click this close to the previous waypoint is the same click (a duplicated
// event), not a zero-length segment.
const SAME_POINT = 0.25

export const idleMeasure = (): MeasureState => ({ phase: 'idle', points: [] })

export function isMeasureActive(state: MeasureState): boolean {
  return state.phase === 'picking' || state.phase === 'drafting'
}

// From the toolbar (no point: the viewer chooses the start) or from a
// right-click (starts at the clicked coordinate). Replaces any earlier ruler.
export function startMeasure(from: MapPoint | null): MeasureState {
  return from ? { phase: 'drafting', points: [{ x: from.x, y: from.y }] } : { phase: 'picking', points: [] }
}

export function addMeasurePoint(state: MeasureState, point: MapPoint): MeasureState {
  if (!isMeasureActive(state)) return state
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return state
  const last = state.points[state.points.length - 1]
  if (last && distanceBetween(last, point) < SAME_POINT) return state
  return { phase: 'drafting', points: [...state.points, { x: point.x, y: point.y }] }
}

// Removes the last waypoint; removing the start returns to choosing a start.
export function undoMeasurePoint(state: MeasureState): MeasureState {
  if (state.phase !== 'drafting') return state
  const points = state.points.slice(0, -1)
  return { phase: points.length ? 'drafting' : 'picking', points }
}

export function canFinishMeasure(state: MeasureState): boolean {
  return state.phase === 'drafting' && state.points.length >= 2
}

export function finishMeasure(state: MeasureState): MeasureState {
  return canFinishMeasure(state) ? { phase: 'finished', points: state.points } : state
}

// Escape: abandons an unfinished ruler. A finished one is removed only by an
// explicit Clear.
export function cancelMeasure(state: MeasureState): MeasureState {
  return isMeasureActive(state) ? idleMeasure() : state
}

export const clearMeasure = idleMeasure

export type MeasureKeyContext = {
  key: string
  // The event target is a text field / select / contenteditable.
  typing: boolean
  // The event target is a control that handles Enter/Space itself (button, link, menu item).
  onControl: boolean
  // A menu or dialog already handled this key.
  handled: boolean
}

export type MeasureKeyAction = 'finish' | 'undo' | 'cancel' | null

// Only while the ruler tool is active, never while typing, and never taking a
// key a focused control or an open menu/dialog already owns.
export function measureKeyAction(state: MeasureState, ctx: MeasureKeyContext): MeasureKeyAction {
  if (!isMeasureActive(state) || ctx.typing || ctx.handled) return null
  if (ctx.key === 'Escape') return 'cancel'
  if (ctx.key === 'Enter') return !ctx.onControl && canFinishMeasure(state) ? 'finish' : null
  if (ctx.key === 'Backspace' || ctx.key === 'Delete') return state.phase === 'drafting' ? 'undo' : null
  return null
}

export type MeasureReadout = { segments: string[], total: string, segmentLengths: number[], totalLength: number }

// Distances for a point list (the live preview point included by the caller).
export function measureReadout(points: readonly MapPoint[], status: ScaleStatus | MapScale | null): MeasureReadout {
  const lengths = segmentLengths(points)
  const totalLength = pathLength(points)
  return {
    segments: lengths.map((length) => formatLength(length, status)),
    total: formatLength(totalLength, status),
    segmentLengths: lengths,
    totalLength
  }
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
  // Where the pointer is now: previews the segment that the next click would add.
  preview: MapPoint | null
  // One label per segment of [...points, preview], and the running total.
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
  // A preview sitting on the last waypoint (the pointer has not moved since the
  // click) is not a segment: no zero-length line or "0" label.
  const last = points[points.length - 1]!
  const livePreview = preview && distanceBetween(last, preview) >= SAME_POINT ? preview : null
  const path = livePreview ? [...points, livePreview] : [...points]
  const readout = measureReadout(path, status)
  return {
    kind,
    points: points.map((p) => ({ x: p.x, y: p.y })),
    preview: livePreview ? { x: livePreview.x, y: livePreview.y } : null,
    segmentLabels: readout.segments,
    totalLabel: path.length >= 2 ? readout.total : null
  }
}
