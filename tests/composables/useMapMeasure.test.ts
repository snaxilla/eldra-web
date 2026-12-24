// The Measure tool must hold the map's plain clicks ONLY while a point is really
// being picked, and let go completely on every way out. (Regression: a measuring
// tool that kept intercepting clicks made pins/tokens/roads unselectable.)
import { describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import { useMapMeasure } from '../../app/composables/useMapMeasure'
import type { MapScale } from '../../app/lib/eldra/map-scale'

vi.stubGlobal('$fetch', vi.fn())

const SCALE: MapScale = { metersPerUnit: 0.3048, displayUnit: 'ft', extentWidth: 1000, extentHeight: 800 }
const EXTENT = { width: 1000, height: 800 }

function setup(over: { scale?: MapScale | null, canEdit?: boolean } = {}) {
  const mapId = ref('map-1')
  const scale = ref<MapScale | null>(over.scale === undefined ? SCALE : over.scale)
  const canEdit = ref(over.canEdit ?? true)
  const prepare = vi.fn()
  const scope = effectScope()
  const m = scope.run(() => useMapMeasure({
    mapId, worldId: ref('w'), scale, extent: ref(EXTENT), canEditScale: canEdit,
    reloadMaps: async () => {}, prepare, overlayOpen: () => false
  }))!
  return { m, mapId, scale, canEdit, prepare, scope }
}

describe('map click ownership (measureMode)', () => {
  it('is false when the tool was never opened', () => {
    expect(setup().m.measureMode.value).toBe(false)
  })

  it('opening with a scale owns the clicks; Close releases them and clears the ruler', () => {
    const { m } = setup()
    m.openTool()
    expect(m.measureMode.value).toBe(true)
    m.addPoint({ x: 10, y: 10 }); m.addPoint({ x: 110, y: 10 })
    expect(m.ruler.value.phase).toBe('finished')
    m.closeTool()
    expect(m.measureMode.value).toBe(false)
    expect(m.ruler.value).toEqual({ phase: 'idle', points: [] })
    expect(m.renderModel.value).toBeNull()
  })

  it('opening with NO scale does not swallow clicks (the panel only offers setup)', () => {
    const { m } = setup({ scale: null })
    m.openTool()
    expect(m.open.value).toBe(true)
    expect(m.measureMode.value).toBe(false)
  })

  it('calibration picks own the clicks, the distance form does not, and finishing leaves nothing behind', async () => {
    const { m } = setup({ scale: null })
    m.openTool(); m.startScaleFlow()
    expect(m.measureMode.value).toBe(true)
    m.addPoint({ x: 0, y: 0 }); m.addPoint({ x: 300, y: 400 })
    expect(m.calibration.value.phase).toBe('entering')
    expect(m.measureMode.value).toBe(false)
    m.cancelScaleFlow()
    expect(m.calibration.value.phase).toBe('idle')
    expect(m.measureMode.value).toBe(false)
  })

  it('cancelling a scale change returns to measure-ready and keeps the saved scale', () => {
    const { m, scale } = setup()
    m.openTool(); m.startScaleFlow()
    expect(m.ruler.value.phase).toBe('idle')
    m.cancelScaleFlow()
    expect(m.ruler.value.phase).toBe('picking')
    expect(m.measureMode.value).toBe(true)
    expect(scale.value).toEqual(SCALE)
  })

  it('switching map closes the tool completely', async () => {
    const { m, mapId } = setup()
    m.openTool(); m.addPoint({ x: 1, y: 1 })
    mapId.value = 'map-2'
    await Promise.resolve()
    expect(m.open.value).toBe(false)
    expect(m.measureMode.value).toBe(false)
    expect(m.ruler.value.phase).toBe('idle')
  })

  it('leaving the page (scope disposed) releases the tool', () => {
    const { m, scope } = setup()
    m.openTool()
    scope.stop()
    expect(m.measureMode.value).toBe(false)
  })

  it('toggleTool opens then closes', () => {
    const { m } = setup()
    m.toggleTool(); expect(m.open.value).toBe(true)
    m.toggleTool(); expect(m.open.value).toBe(false); expect(m.measureMode.value).toBe(false)
  })
})

describe('two-point measurement through the tool', () => {
  it('right-click start uses the clicked point as A when a scale exists, then B finishes, then a click starts fresh', () => {
    const { m } = setup()
    m.openTool({ x: 100, y: 100 })
    expect(m.ruler.value).toEqual({ phase: 'drafting', points: [{ x: 100, y: 100 }] })
    m.setHover({ x: 100, y: 500 })
    expect(m.distanceReadout.value).toBe('400 ft')
    m.addPoint({ x: 100, y: 500 })
    expect(m.ruler.value.phase).toBe('finished')
    expect(m.distanceReadout.value).toBe('400 ft')
    m.addPoint({ x: 300, y: 300 })
    expect(m.ruler.value).toEqual({ phase: 'drafting', points: [{ x: 300, y: 300 }] })
  })

  it('right-click without a scale opens the setup offer instead of a ruler', () => {
    const { m } = setup({ scale: null })
    m.openTool({ x: 100, y: 100 })
    expect(m.ruler.value.phase).toBe('idle')
    expect(m.distanceReadout.value).toBe('')
  })

  it('never produces map units or raw pixels: no usable scale means no distance text at all', () => {
    const { m } = setup({ scale: null })
    m.openTool(); m.setHover({ x: 5, y: 5 })
    expect(m.distanceReadout.value).toBe('')
  })

  it('a scale appearing while the panel is open makes it ready to measure', async () => {
    const { m, scale } = setup({ scale: null })
    m.openTool()
    scale.value = SCALE
    await Promise.resolve()
    expect(m.ruler.value.phase).toBe('picking')
    expect(m.measureMode.value).toBe(true)
  })

  it('a changed scale re-labels the same points without moving them', () => {
    const { m, scale } = setup()
    m.openTool({ x: 0, y: 0 }); m.addPoint({ x: 600, y: 800 })
    expect(m.distanceReadout.value).toBe('1,000 ft')
    const points = JSON.stringify(m.ruler.value.points)
    scale.value = { ...SCALE, metersPerUnit: 0.6096 }
    expect(m.distanceReadout.value).toBe('2,000 ft')
    expect(JSON.stringify(m.ruler.value.points)).toBe(points)
  })
})

describe('who may set the scale', () => {
  it('a viewer without map-edit cannot start the setup flow', () => {
    const { m } = setup({ scale: null, canEdit: false })
    m.openTool(); m.startScaleFlow()
    expect(m.calibration.value.phase).toBe('idle')
  })
})
