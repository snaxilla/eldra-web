// The World Map's one Measure tool: a personal two-point ruler, with the map's
// scale configured from inside the same tool. All geometry is canonical map
// coordinates (see app/lib/eldra/map-scale.ts); nothing here is persisted except
// a saved SCALE, which goes through PUT /api/worlds/:id/maps/:mapId/scale. The
// ruler and any unfinished calibration are local component state: not stored,
// not broadcast, not part of the scene, and gone when the tool closes, the map
// changes or the page is left.
//
// `measureMode` is the ONLY thing that makes the map swallow plain clicks, and it
// is true only while a point really is being picked. Closing the tool (Close,
// Escape, another tool, another map, leaving the page) releases it completely.
import { computed, onMounted, onScopeDispose, ref, watch, type Ref } from 'vue'
import {
  addMeasurePoint, buildMeasureRender, calibrationClick, cancelCalibration, idleCalibration, idleMeasure,
  isCalibrationPicking, measureReadout, repickCalibration, startCalibration, startMeasure,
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
  // A map-edit capability: may set the scale. The endpoint still decides.
  canEditScale: Ref<boolean>
  reloadMaps: () => Promise<void>
  // Called before the tool opens, so the page can drop whatever else owns the
  // map's clicks (a placement, a build tool, an open menu).
  prepare: () => void
  // A menu/dialog is open and owns Escape.
  overlayOpen: () => boolean
}

function errorMessage(error: unknown, fallback: string): string {
  const e = error as { data?: { statusMessage?: string, message?: string }, statusMessage?: string, message?: string }
  return e?.data?.statusMessage || e?.data?.message || e?.statusMessage || e?.message || fallback
}

export function useMapMeasure(options: MapMeasureOptions) {
  // The tool is open (its panel is showing).
  const open = ref(false)
  const ruler = ref<MeasureState>(idleMeasure())
  const hover = ref<MapPoint | null>(null)
  const calibration = ref<CalibrationState>(idleCalibration())
  // The map the current calibration picks belong to: a pick from another map is never saved.
  let calibrationMapId = ''

  const status = computed(() => resolveScaleStatus(options.scale.value, options.extent.value))
  // Only a current scale measures. No scale, or a stale one (the image changed
  // size), needs setting first: distances are never shown in anything but real units.
  const hasUsableScale = computed(() => status.value.state === 'ok')

  // Calibration form.
  const distanceText = ref('')
  const unit = ref<MapScaleUnit>('ft')
  const saving = ref(false)
  const error = ref('')
  const notice = ref('')

  const calibrationPicking = computed(() => isCalibrationPicking(calibration.value))
  const calibrationOpen = computed(() => calibration.value.phase !== 'idle')
  // The map swallows plain clicks only while a point is really being picked:
  // calibration picks, or the ruler with a usable scale. Not while the panel
  // merely shows a message or the distance form.
  const measureMode = computed(() => open.value && (calibrationPicking.value || (hasUsableScale.value && !calibrationOpen.value)))

  // "1,250 ft": the ruler's distance so far (the pointer preview included while drafting).
  const distanceReadout = computed(() => {
    if (!hasUsableScale.value || ruler.value.phase === 'idle' || ruler.value.phase === 'picking') return ''
    const path = ruler.value.phase === 'drafting' && hover.value ? [...ruler.value.points, hover.value] : ruler.value.points
    return path.length >= 2 ? measureReadout(path, status.value).total : ''
  })

  const renderModel = computed<MeasureRenderModel | null>(() => {
    if (!open.value) return null
    if (calibration.value.phase !== 'idle') {
      const { a, b, phase } = calibration.value
      const points = [a, b].filter((p): p is MapPoint => Boolean(p))
      return buildMeasureRender('calibration', points, phase === 'picking-b' ? hover.value : null, null)
    }
    if (ruler.value.phase === 'idle') return null
    const preview = ruler.value.phase === 'drafting' ? hover.value : null
    return buildMeasureRender('ruler', ruler.value.points, preview, status.value)
  })

  // ---- open / close ----
  // `point`: right-click -> Measure starts at the clicked coordinate (only when a
  // scale exists; otherwise the panel opens at "Set a scale").
  function openTool(point: MapPoint | null = null) {
    options.prepare()
    cancelScaleFlow()
    hover.value = null
    notice.value = ''
    open.value = true
    ruler.value = hasUsableScale.value ? startMeasure(point) : idleMeasure()
  }
  // Releases everything: the map's clicks, the ruler, any half-made calibration.
  function closeTool() {
    open.value = false
    ruler.value = idleMeasure()
    hover.value = null
    notice.value = ''
    cancelScaleFlow()
  }
  function toggleTool() { if (open.value) closeTool(); else openTool(null) }

  // ---- map input ----
  function addPoint(point: MapPoint) {
    if (!open.value) return
    if (calibrationPicking.value) {
      calibration.value = calibrationClick(calibration.value, point)
      hover.value = null
      return
    }
    ruler.value = addMeasurePoint(ruler.value, point)
    hover.value = null
  }
  function setHover(point: MapPoint | null) { hover.value = point }

  // ---- scale setup (inside the tool) ----
  function startScaleFlow() {
    if (!open.value || !options.canEditScale.value) return
    ruler.value = idleMeasure()
    hover.value = null
    error.value = ''
    notice.value = ''
    calibrationMapId = options.mapId.value
    unit.value = options.scale.value?.displayUnit ?? unit.value
    distanceText.value = ''
    calibration.value = startCalibration()
  }
  function repick() { error.value = ''; calibration.value = repickCalibration(); hover.value = null }
  // Drops the pick state and returns the panel to "ready to measure" (or to the
  // "set a scale" offer when there is none). The saved scale is never touched.
  function cancelScaleFlow() {
    const wasOpen = calibration.value.phase !== 'idle'
    calibration.value = cancelCalibration()
    calibrationMapId = ''
    error.value = ''
    saving.value = false
    hover.value = null
    if (wasOpen && open.value) ruler.value = hasUsableScale.value ? startMeasure(null) : idleMeasure()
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
      notice.value = 'The map changed. Start again.'
      return
    }
    const distance = parseDistanceInput(distanceText.value)
    if (distance === null) { error.value = 'Enter the distance as a number greater than zero.'; return }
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
      if (mapId === options.mapId.value && open.value) {
        // Guide cleared; the same panel is ready to measure with the new scale.
        cancelScaleFlow()
        notice.value = 'Scale saved.'
      }
    } catch (e) {
      // The previous scale is untouched on the server and in `options.scale`.
      error.value = errorMessage(e, 'Could not save the scale.')
      if ((e as { statusCode?: number })?.statusCode === 409 || (e as { status?: number })?.status === 409) await options.reloadMaps()
    } finally {
      saving.value = false
    }
  }

  // ---- keyboard: Escape exits the tool completely ----
  function onKeydown(event: KeyboardEvent) {
    if (!open.value || event.key !== 'Escape' || event.defaultPrevented || options.overlayOpen()) return
    event.preventDefault()
    closeTool()
  }

  onMounted(() => document.addEventListener('keydown', onKeydown))
  // onScopeDispose: runs when the page unmounts (a component's scope ends with it).
  onScopeDispose(() => {
    if (typeof document !== 'undefined') document.removeEventListener('keydown', onKeydown)
    closeTool()
  })

  // Another map: the tool, its ruler and any half-made calibration do not follow.
  watch(options.mapId, () => closeTool())
  watch(options.canEditScale, (can) => { if (!can) cancelScaleFlow() })
  // A scale appearing (saved here, or by an editor elsewhere) makes the open panel
  // ready to measure; one disappearing or going stale takes the ruler away.
  watch(hasUsableScale, (usable) => {
    if (!open.value || calibrationOpen.value) return
    ruler.value = usable ? startMeasure(null) : idleMeasure()
  })

  return {
    open, ruler, hover, calibration, status, renderModel,
    measureMode, hasUsableScale, calibrationPicking, calibrationOpen,
    distanceReadout,
    distanceText, unit, saving, error, notice, separation,
    openTool, closeTool, toggleTool, addPoint, setHover,
    startScaleFlow, repick, cancelScaleFlow, saveScale
  }
}
