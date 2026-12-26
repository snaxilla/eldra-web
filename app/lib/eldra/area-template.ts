// Quick Overlays / Area Templates -- pure model shared by the server
// (server/utils/map-area-templates.ts) and the World Map page/renderer.
// See .github/docs/architecture/area-templates.md.
//
// An area template is a shared, translucent circle or rectangle placed on a map
// to show a spell or other effect. It is NOT a token and NOT an uploaded image
// overlay, and it enforces nothing (no targeting, damage, cost or rules).
//
// REAL-WORLD SIZE IS THE SOURCE OF TRUTH. A template stores its size in METRES
// (`radiusMeters`, or `widthMeters` x `heightMeters`) and its centre in canonical
// map coordinates (original-image pixels, x right / y down -- the space the Measure
// tool and every other map object use). Its footprint in map units is always
// DERIVED: metres / scale.metersPerUnit. So when a map is recalibrated, every
// template's footprint is rescaled consistently and still reads the same real size
// -- no per-template rewrite, nothing stored in map units to go stale. The unit a
// template was authored in (`displayUnit`) is a display preference only.
//
// "Radius" is the distance from the centre to the edge; diameter is twice that.
// A circle's size is ALWAYS stored and edited as a radius.
import {
  MAP_SCALE_UNITS, formatNumber, fromMeters, isMapExtent, isMapScaleUnit, toMeters,
  type MapExtent, type MapPoint, type MapScale, type MapScaleUnit
} from './map-scale'

export const AREA_TEMPLATE_OBJECT_TYPE = 'area-template'
export const AREA_TEMPLATE_SCHEMA_VERSION = '1'
export const AREA_TEMPLATE_SHAPES = ['circle', 'rectangle'] as const
export type AreaTemplateShape = (typeof AREA_TEMPLATE_SHAPES)[number]
export type AreaTemplateVisibility = 'world' | 'private'

export const MAX_AREA_LABEL_LENGTH = 60
export const DEFAULT_AREA_COLOR = '#ff7a3d'
export const DEFAULT_AREA_FILL_OPACITY = 0.3
export const MAX_AREA_FILL_OPACITY = 0.85
// A footprint smaller than this many map units (a few pixels) cannot be seen or
// grabbed; larger than this many times the map's longest side is not "an area on
// the map". Checked against the DERIVED footprint, so it follows the scale.
export const MIN_FOOTPRINT_UNITS = 4
export const MAX_FOOTPRINT_EXTENTS = 2

export type AreaTemplateGeometryInput = {
  shape: AreaTemplateShape
  x: number
  y: number
  radiusMeters?: number
  widthMeters?: number
  heightMeters?: number
}

export type AreaTemplateStyleInput = {
  labelText: string
  displayUnit: MapScaleUnit
  color: string
  fillOpacity: number
}

// What the server returns for one template a viewer may read. No creator id and
// no row/owner detail: a viewer is only told whether it is theirs and whether
// they may manage it.
export type AreaTemplateView = {
  id: string
  layerId: string
  order: number
  shape: AreaTemplateShape
  label: string
  x: number
  y: number
  radiusMeters?: number
  widthMeters?: number
  heightMeters?: number
  displayUnit: MapScaleUnit
  color: string
  fillOpacity: number
  visibility: AreaTemplateVisibility
  mine: boolean
  canManage: boolean
  // The layer holding it is locked: it cannot be changed until unlocked.
  locked: boolean
}

export function isAreaTemplateShape(value: unknown): value is AreaTemplateShape {
  return typeof value === 'string' && (AREA_TEMPLATE_SHAPES as readonly string[]).includes(value)
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

export function normalizeAreaLabel(value: unknown): string {
  if (typeof value !== 'string') return ''
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_AREA_LABEL_LENGTH)
}

export function normalizeAreaColor(value: unknown): string | null {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.trim()) ? value.trim().toLowerCase() : null
}

export function clampFillOpacity(value: unknown, fallback = DEFAULT_AREA_FILL_OPACITY): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(MAX_AREA_FILL_OPACITY, Math.max(0, n))
}

// ---- footprint (derived, never stored) ------------------------------------------------

export type Footprint =
  | { shape: 'circle', radius: number }
  | { shape: 'rectangle', width: number, height: number }

// A usable scale is a precondition of every size. null = no scale to size against.
export function footprintOf(
  template: Pick<AreaTemplateGeometryInput, 'shape' | 'radiusMeters' | 'widthMeters' | 'heightMeters'>,
  scale: MapScale | null | undefined
): Footprint | null {
  if (!scale) return null
  if (template.shape === 'circle') {
    if (!finite(template.radiusMeters) || template.radiusMeters <= 0) return null
    return { shape: 'circle', radius: template.radiusMeters / scale.metersPerUnit }
  }
  if (!finite(template.widthMeters) || !finite(template.heightMeters) || template.widthMeters <= 0 || template.heightMeters <= 0) return null
  return { shape: 'rectangle', width: template.widthMeters / scale.metersPerUnit, height: template.heightMeters / scale.metersPerUnit }
}

export function metersFromUnits(units: number, scale: MapScale): number {
  return units * scale.metersPerUnit
}

// ---- validation (shared by the server and the editor's numeric inputs) -----------------

export type AreaGeometryResult =
  | { ok: true, geometry: AreaTemplateGeometryInput }
  | { ok: false, message: string }

// Validates a size/position against THIS map's scale and extent. Returns the
// normalized geometry or the reason, in words a player can act on.
export function validateAreaGeometry(input: Record<string, unknown>, scale: MapScale | null | undefined, extent: MapExtent | null | undefined): AreaGeometryResult {
  if (!scale) return { ok: false, message: 'Set this map\'s scale first.' }
  if (!isAreaTemplateShape(input.shape)) return { ok: false, message: 'Choose a circle or a rectangle.' }
  const x = Number(input.x)
  const y = Number(input.y)
  if (!finite(x) || !finite(y)) return { ok: false, message: 'The overlay needs a position on the map.' }
  const bounds = extent && isMapExtent(extent) ? extent : { width: scale.extentWidth, height: scale.extentHeight }
  if (x < 0 || y < 0 || x > bounds.width || y > bounds.height) return { ok: false, message: 'The overlay centre must be on the map.' }

  const longest = Math.max(bounds.width, bounds.height)
  const tooSmall = `That is too small to see on this map (under ${formatNumber(fromMeters(MIN_FOOTPRINT_UNITS * scale.metersPerUnit, scale.displayUnit))} ${scale.displayUnit}).`
  const tooBig = 'That is larger than this map allows.'

  if (input.shape === 'circle') {
    const radiusMeters = Number(input.radiusMeters)
    if (!finite(radiusMeters) || radiusMeters <= 0) return { ok: false, message: 'Enter a radius greater than zero.' }
    const units = radiusMeters / scale.metersPerUnit
    if (units < MIN_FOOTPRINT_UNITS / 2) return { ok: false, message: tooSmall }
    if (units > longest * MAX_FOOTPRINT_EXTENTS) return { ok: false, message: tooBig }
    return { ok: true, geometry: { shape: 'circle', x, y, radiusMeters } }
  }

  const widthMeters = Number(input.widthMeters)
  const heightMeters = Number(input.heightMeters)
  if (!finite(widthMeters) || !finite(heightMeters) || widthMeters <= 0 || heightMeters <= 0) {
    return { ok: false, message: 'Enter a width and a height greater than zero.' }
  }
  const w = widthMeters / scale.metersPerUnit
  const h = heightMeters / scale.metersPerUnit
  if (w < MIN_FOOTPRINT_UNITS || h < MIN_FOOTPRINT_UNITS) return { ok: false, message: tooSmall }
  if (w > longest * MAX_FOOTPRINT_EXTENTS || h > longest * MAX_FOOTPRINT_EXTENTS) return { ok: false, message: tooBig }
  return { ok: true, geometry: { shape: 'rectangle', x, y, widthMeters, heightMeters } }
}

export type AreaStyleResult = { ok: true, style: AreaTemplateStyleInput } | { ok: false, message: string }

export function validateAreaStyle(input: Record<string, unknown>, scale: MapScale | null | undefined): AreaStyleResult {
  const color = input.color === undefined ? DEFAULT_AREA_COLOR : normalizeAreaColor(input.color)
  if (!color) return { ok: false, message: 'Choose a valid colour.' }
  const unit = input.displayUnit === undefined ? scale?.displayUnit : input.displayUnit
  if (!isMapScaleUnit(unit)) return { ok: false, message: `Choose a unit: ${MAP_SCALE_UNITS.join(', ')}.` }
  return {
    ok: true,
    style: {
      labelText: normalizeAreaLabel(input.labelText),
      displayUnit: unit,
      color,
      fillOpacity: clampFillOpacity(input.fillOpacity)
    }
  }
}

// ---- permissions (pure; the server calls these with facts it resolved itself) ----------

export type AreaTemplateAccessFacts = {
  // World Owner/GM.
  manager: boolean
  // The viewer created this template.
  mine: boolean
  visibility: AreaTemplateVisibility
  // Whether the viewer may read the layer holding it (its own visibility/audience).
  layerReadable: boolean
}

// Read order: map, then layer, then template. A private template is for its
// creator and the Owner/GM only; anyone else is told nothing about it.
export function mayReadAreaTemplate(facts: AreaTemplateAccessFacts): boolean {
  if (facts.manager) return true
  if (!facts.layerReadable) return false
  return facts.visibility === 'world' || facts.mine
}

// Players manage their OWN templates; the Owner/GM manage all. Creating or
// managing a template grants no Build or layer-management right.
export function mayManageAreaTemplate(facts: AreaTemplateAccessFacts): boolean {
  return mayReadAreaTemplate(facts) && (facts.manager || facts.mine)
}

// ---- display -----------------------------------------------------------------------------

export function circleOutline(center: MapPoint, radius: number, segments = 96): MapPoint[] {
  const points: MapPoint[] = []
  for (let i = 0; i < segments; i += 1) {
    const angle = (i / segments) * Math.PI * 2
    points.push({ x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius })
  }
  return points
}

export function rectangleCorners(center: MapPoint, width: number, height: number): MapPoint[] {
  const hw = width / 2
  const hh = height / 2
  return [
    { x: center.x - hw, y: center.y - hh },
    { x: center.x + hw, y: center.y - hh },
    { x: center.x + hw, y: center.y + hh },
    { x: center.x - hw, y: center.y + hh }
  ]
}

function amount(meters: number, unit: MapScaleUnit): string {
  return `${formatNumber(fromMeters(meters, unit))} ${unit}`
}

// "Radius 20 ft · Diameter 40 ft" / "30 ft × 20 ft". Real units only.
export function describeAreaSize(
  shape: AreaTemplateShape,
  size: { radiusMeters?: number, widthMeters?: number, heightMeters?: number },
  unit: MapScaleUnit
): string {
  if (shape === 'circle') {
    if (!finite(size.radiusMeters)) return ''
    return `Radius ${amount(size.radiusMeters, unit)} · Diameter ${amount(size.radiusMeters * 2, unit)}`
  }
  if (!finite(size.widthMeters) || !finite(size.heightMeters)) return ''
  return `${amount(size.widthMeters, unit)} × ${amount(size.heightMeters, unit)}`
}

export function areaTitle(label: string, shape: AreaTemplateShape): string {
  return label || (shape === 'circle' ? 'Circle overlay' : 'Rectangle overlay')
}

// ---- gestures (pure geometry; the renderer owns pointer events) -------------------------

// Free movement: no snapping, no restriction other than "stays on the map".
export function moveCentre(base: MapPoint, dx: number, dy: number, extent: MapExtent | null | undefined): MapPoint {
  const x = base.x + dx
  const y = base.y + dy
  if (!extent || !isMapExtent(extent)) return { x, y }
  return { x: Math.min(extent.width, Math.max(0, x)), y: Math.min(extent.height, Math.max(0, y)) }
}

// Dragging the circle's handle sets the radius to the distance from the centre.
export function resizeCircleRadius(center: MapPoint, pointer: MapPoint): number {
  return Math.hypot(pointer.x - center.x, pointer.y - center.y)
}

export type RectHandle = 'nw' | 'ne' | 'se' | 'sw'
const OPPOSITE: Record<RectHandle, RectHandle> = { nw: 'se', ne: 'sw', se: 'nw', sw: 'ne' }

export function rectHandlePoint(center: MapPoint, width: number, height: number, handle: RectHandle): MapPoint {
  const corners = rectangleCorners(center, width, height)
  return corners[{ nw: 0, ne: 1, se: 2, sw: 3 }[handle]]!
}

// Dragging a corner keeps the OPPOSITE corner fixed: the rectangle spans from it
// to the pointer. Sizes are absolute values; the caller validates them.
export function resizeRectFromHandle(base: { center: MapPoint, width: number, height: number }, handle: RectHandle, pointer: MapPoint): { center: MapPoint, width: number, height: number } {
  const anchor = rectHandlePoint(base.center, base.width, base.height, OPPOSITE[handle])
  return {
    center: { x: (anchor.x + pointer.x) / 2, y: (anchor.y + pointer.y) / 2 },
    width: Math.abs(pointer.x - anchor.x),
    height: Math.abs(pointer.y - anchor.y)
  }
}

// Sizes typed in a unit become metres (the stored form).
export function metersFromInput(value: number, unit: MapScaleUnit): number {
  return toMeters(value, unit)
}

// ---- defaults -----------------------------------------------------------------------------

// 1, 2 or 5 x 10^k at or near `value` (so a default reads as a round number).
export function niceNumber(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1
  const exponent = Math.floor(Math.log10(value))
  const base = 10 ** exponent
  const fraction = value / base
  const nice = fraction < 1.5 ? 1 : fraction < 3.5 ? 2 : fraction < 7.5 ? 5 : 10
  return nice * base
}

// A new template starts clearly visible whatever the map's scale: its radius is
// about 6% of the map's shorter side, rounded to a round number in the map's
// display unit. Real metres, derived from the saved scale.
export function defaultAreaSizeMeters(scale: MapScale, extent: MapExtent | null | undefined): { radiusMeters: number, widthMeters: number, heightMeters: number } {
  const bounds = extent && isMapExtent(extent) ? extent : { width: scale.extentWidth, height: scale.extentHeight }
  const shorter = Math.min(bounds.width, bounds.height)
  const radiusInUnit = niceNumber(fromMeters(shorter * 0.06 * scale.metersPerUnit, scale.displayUnit))
  const radiusMeters = toMeters(radiusInUnit, scale.displayUnit)
  return { radiusMeters, widthMeters: radiusMeters * 2, heightMeters: radiusMeters * 2 }
}
