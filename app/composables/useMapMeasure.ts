// The World Map's personal ruler and per-map scale calibration, as one
// page-level composable. All geometry is canonical map coordinates (see
// app/lib/eldra/map-scale.ts); nothing here is persisted except a saved SCALE,
// which goes through PUT/DELETE /api/worlds/:id/maps/:mapId/scale. Ruler paths and
// unfinished calibration picks are local component state: not stored, not
// broadcast, not part of the scene, and gone when the page or the map goes.
import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import {
  addMeasurePoint, buildMeasureRender, calibrationClick, cancelCalibration, cancelMeasure, canFinishMeasure,
  clearMeasure, finishMeasure, idleCalibration, idleMeasure, isCalibrationPicking, isMeasureActive, measureKeyAction,
  measureReadout, repickCalibration, startCalibration, startMeasure, undoMeasurePoint,
  type CalibrationState, type MeasureRenderModel, type MeasureState
} from '~/lib/eldra/map-measure'
import {
  calibrateScale, parseDistanceInput, resolveScaleStatus, type MapExtent, type MapPoint, type MapScale, type MapScaleUnit
} from '~/lib/eldra/map-scale'

export type MapMeasureOptions = {
  mapId: Ref<string>
  worldId: Ref<string>
  scale: Ref<MapScale | null>
  extent: Ref<MapExtent | null>
  // Build mode + a map-edit capability: may calibrate. The endpoint still decides.
  canEditScale: Ref<boolean>
  reloadMaps: () => Promise<void>
  // Called before a measuring tool starts, so the page can drop whatever else
  // owns the map's clicks (a placement, a build tool, an open menu).
  prepare: () => void
  // A menu/dialog is open and owns Escape/Enter.
  overlayOpen: () => boolean
}

function errorMessage(error: unknown, fallback: string): string {
  const e = error as { data?: { statusMessage?: string, message?: string }, statusMessage?: string, message?: string }
  return e?.data?.statusMessage || e?.data?.message || e?.statusMessage || e?.message || fallback
}

function isTypingElement(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null
  return Boolean(element && typeof element.closest === 'function' && element.closest('input, textarea, select, [contenteditable="true"]'))
}

function isControlElement(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null
  return Boolean(element && typeof element.closest === 'function' && element.closest('button, a[href], [role="button"], [role="menuitem"], summary'))
}

export function useMapMeasure(options: MapMeasureOptions) {
  const ruler = ref<MeasureState>(idleMeasure())
  const hover = ref<MapPoint | null>(null)
  const calibration = ref<CalibrationState>(idleCalibration())
  // The map the current calibration picks belong to: a pick from another map is never saved.
  let calibrationMapId = ''

  const status = computed(() => resolveScaleStatus(options.scale.value, options.extent.value))

  // Calibration form.
  const distanceText = ref('')
  const unit = ref<MapScaleUnit>('ft')
  const saving = ref(false)
  const error = ref('')
  const notice = ref('')

  const rulerActive = computed(() => isMeasureActive(ruler.value))
  const calibrationPicking = computed(() => isCalibrationPicking(calibration.value))
  const calibrationOpen = computed(() => calibration.value.phase !== 'idle')
  // A measuring tool owns plain map clicks while either is picking points.
  const measureMode = computed(() => rulerActive.value || calibrationPicking.value)

  const readout = computed(() => measureReadout(ruler.value.points, status.value))
  const canFinish = computed(() => canFinishMeasure(ruler.value))

  const renderModel = computed<MeasureRenderModel | null>(() => {
    if (calibration.value.phase !== 'idle') {
      const { a, b, phase } = calibration.value
      const points = [a, b].filter((p): p is MapPoint => Boolean(p))
      // Pick lengths are shown in map units: the scale being set does not exist yet.
      return buildMeasureRender('calibration', points, phase === 'picking-b' ? hover.value : null, null)
    }
    if (ruler.value.phase === 'idle') return null
    const preview = ruler.value.phase === 'drafting' ? hover.value : null
    return buildMeasureRender('ruler', ruler.value.points, preview, status.value)
  })

  // ---- ruler ----
  function startRuler(point: MapPoint | null = null) {
    options.prepare()
    cancelScaleFlow()
    hover.value = null
    ruler.value = startMeasure(point)
  }
  function addPoint(point: MapPoint) {
    if (calibrationPicking.value) {
      calibration.value = calibrationClick(calibration.value, point)
      hover.value = null
      return
    }
    ruler.value = addMeasurePoint(ruler.value, point)
  }
  function setHover(point: MapPoint | null) { hover.value = point }
  function finishRuler() { ruler.value = finishMeasure(ruler.value); hover.value = null }
  function undoPoint() { ruler.value = undoMeasurePoint(ruler.value) }
  function cancelRuler() { ruler.value = cancelMeasure(ruler.value); hover.value = null }
  function clearRuler() { ruler.value = clearMeasure(); hover.value = null }

  // ---- scale calibration ----
  function startScaleFlow() {
    if (!options.canEditScale.value) return
    options.prepare()
    clearRuler()
    error.value = ''
    notice.value = ''
    calibrationMapId = options.mapId.value
    unit.value = options.scale.value?.displayUnit ?? unit.value
    distanceText.value = ''
    calibration.value = startCalibration()
  }
  function repick() { error.value = ''; calibration.value = repickCalibration(); hover.value = null }
  function cancelScaleFlow() {
    calibration.value = cancelCalibration()
    calibrationMapId = ''
    error.value = ''
    saving.value = false
  }

  const separation = computed(() => {
    const { a, b } = calibration.value
    return a && b ? Math.hypot(b.x - a.x, b.y - a.y) : 0
  })

  async function saveScale() {
    if (saving.value) return
    const picks = calibration.value
    // Revalidate the context the picks were made in before sending anything.
    if (picks.phase !== 'entering' || !picks.a || !picks.b) return
    if (!options.canEditScale.value || calibrationMapId !== options.mapId.value) {
      cancelScaleFlow()
      notice.value = 'The map changed. Start the calibration again.'
      return
    }
    const distance = parseDistanceInput(distanceText.value)
    if (distance === null) { error.value = 'Enter the real distance as a number greater than zero.'; return }
    const check = calibrateScale({ pointA: picks.a, pointB: picks.b, distance, unit: unit.value, extent: options.extent.value })
    if (!check.ok) { error.value = check.reason; return }

    const mapId = options.mapId.value
    saving.value = true
    error.value = ''
    try {
      await $fetch(`/api/worlds/${options.worldId.value}/maps/${mapId}/scale`, {
        method: 'PUT',
        body: {
          pointA: picks.a, pointB: picks.b, distance, unit: unit.value, extent: options.extent.value,
          expected: options.scale.value?.metersPerUnit ?? null
        }
      })
      await options.reloadMaps()
      if (mapId === options.mapId.value) {
        cancelScaleFlow()
        notice.value = 'Map scale saved.'
      }
    } catch (e) {
      // The previous scale is untouched on the server and in `options.scale`.
      error.value = errorMessage(e, 'Could not save the scale.')
      if ((e as { statusCode?: number })?.statusCode === 409 || (e as { status?: number })?.status === 409) await options.reloadMaps()
    } finally {
      saving.value = false
    }
  }

  async function clearScale() {
    if (saving.value || !options.canEditScale.value || !options.scale.value) return
    const mapId = options.mapId.value
    saving.value = true
    error.value = ''
    try {
      await $fetch(`/api/worlds/${options.worldId.value}/maps/${mapId}/scale`, {
        method: 'DELETE',
        body: { expected: options.scale.value.metersPerUnit }
      })
      await options.reloadMaps()
      notice.value = 'Map scale cleared.'
    } catch (e) {
      error.value = errorMessage(e, 'Could not clear the scale.')
      if ((e as { statusCode?: number })?.statusCode === 409 || (e as { status?: number })?.status === 409) await options.reloadMaps()
    } finally {
      saving.value = false
    }
  }

  // Everything personal goes away together: used when another tool takes over,
  // the map changes, or the page is left.
  function cancelAll() {
    ruler.value = idleMeasure()
    hover.value = null
    cancelScaleFlow()
  }

  // ---- keyboard ----
  function onKeydown(event: KeyboardEvent) {
    const typing = isTypingElement(event.target)
    if (calibrationOpen.value && event.key === 'Escape' && !typing && !event.defaultPrevented && !options.overlayOpen()) {
      event.preventDefault()
      cancelScaleFlow()
      return
    }
    const action = measureKeyAction(ruler.value, {
      key: event.key,
      typing,
      onControl: isControlElement(event.target),
      handled: event.defaultPrevented || options.overlayOpen()
    })
    if (!action) return
    event.preventDefault()
    if (action === 'finish') finishRuler()
    else if (action === 'undo') undoPoint()
    else cancelRuler()
  }

  onMounted(() => document.addEventListener('keydown', onKeydown))
  onBeforeUnmount(() => {
    document.removeEventListener('keydown', onKeydown)
    cancelAll()
  })

  // Another map: the personal ruler and any half-made calibration do not follow.
  watch(options.mapId, () => { cancelAll(); notice.value = '' })
  watch(options.canEditScale, (can) => { if (!can) cancelScaleFlow() })

  return {
    ruler, hover, calibration, status, readout, renderModel,
    measureMode, rulerActive, calibrationPicking, calibrationOpen, canFinish,
    distanceText, unit, saving, error, notice, separation,
    startRuler, addPoint, setHover, finishRuler, undoPoint, cancelRuler, clearRuler,
    startScaleFlow, repick, cancelScaleFlow, saveScale, clearScale, cancelAll
  }
}
