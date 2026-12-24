// Per-map scale and distance math. Pure (no DOM, no Leaflet, no Directus), so
// the calibration rules, conversions and display are unit-testable and shared by
// the client (ruler, calibration panel) and the server (save validation).
//
// COORDINATES. A "map unit" is one canonical map coordinate: one pixel of the
// map's ORIGINAL image, x to the right and y downward -- the same space pins,
// roads, labels, tokens and overlays are authored in (WorldMapLeaflet's
// `coordsFromLatLng` / `mapPointFor` convert between it and Leaflet). It is
// identical for tiled and untiled maps: a tiled map's tile pyramid is a
// rendering detail, `tile_original_width/height` are those same pixels. So
// distance never depends on zoom, pan, window size or tiling.
//
// SCALE. Stored as ONE unit-agnostic number, `metersPerUnit` (metres in the
// real world per one map unit), plus the unit the calibrator used
// (`displayUnit`, display preference only) and the canonical extent the map had
// when it was calibrated (`extentWidth`/`extentHeight`, so a replaced image of a
// different size is detected instead of silently mis-measuring).
//
// MODEL. A flat image measured with ONE uniform planar scale: straight-line
// Euclidean distance, no terrain, elevation or geographic/spherical distance,
// and no per-region distortion.

export const MAP_SCALE_UNITS = ['ft', 'm', 'km', 'mi'] as const
export type MapScaleUnit = (typeof MAP_SCALE_UNITS)[number]

// Exact definitions: 1 ft = 0.3048 m, 1 mi = 1609.344 m (5280 ft).
export const METERS_PER_UNIT: Record<MapScaleUnit, number> = {
  ft: 0.3048,
  m: 1,
  km: 1000,
  mi: 1609.344
}

export const MAP_SCALE_UNIT_LABELS: Record<MapScaleUnit, string> = {
  ft: 'feet',
  m: 'metres',
  km: 'kilometres',
  mi: 'miles'
}

export type MapPoint = { x: number, y: number }
export type MapExtent = { width: number, height: number }

export type MapScale = {
  metersPerUnit: number
  displayUnit: MapScaleUnit
  extentWidth: number
  extentHeight: number
}

// Two calibration points closer than this (in map units) are "the same point".
export const MIN_CALIBRATION_SEPARATION = 1
// A map's current extent may drift this far (relative) from the calibrated one
// (rounding between untiled natural size and tile metadata) before the saved
// scale is treated as belonging to a different image.
export const EXTENT_TOLERANCE = 0.005
// Sanity bounds for metres per map unit (1 µm ... 10,000 km per pixel).
export const MIN_METERS_PER_UNIT = 1e-6
export const MAX_METERS_PER_UNIT = 1e7

export function isMapScaleUnit(value: unknown): value is MapScaleUnit {
  return typeof value === 'string' && (MAP_SCALE_UNITS as readonly string[]).includes(value)
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function isMapPoint(value: unknown): value is MapPoint {
  return Boolean(value) && typeof value === 'object' && finite((value as MapPoint).x) && finite((value as MapPoint).y)
}

export function isMapExtent(value: unknown): value is MapExtent {
  return Boolean(value) && typeof value === 'object'
    && finite((value as MapExtent).width) && (value as MapExtent).width > 0
    && finite((value as MapExtent).height) && (value as MapExtent).height > 0
}

// ---- distance ---------------------------------------------------------------

export function distanceBetween(a: MapPoint, b: MapPoint): number {
  return Math.hypot(b.x - a.x, b.y - a.y)
}

// Length of each straight segment of a polyline, in map units.
export function segmentLengths(points: readonly MapPoint[]): number[] {
  const lengths: number[] = []
  for (let index = 1; index < points.length; index += 1) {
    lengths.push(distanceBetween(points[index - 1]!, points[index]!))
  }
  return lengths
}

// Total path length: the plain sum of segment lengths.
export function pathLength(points: readonly MapPoint[]): number {
  return segmentLengths(points).reduce((sum, length) => sum + length, 0)
}

// ---- conversion ---------------------------------------------------------------

export function toMeters(value: number, unit: MapScaleUnit): number {
  return value * METERS_PER_UNIT[unit]
}

export function fromMeters(meters: number, unit: MapScaleUnit): number {
  return meters / METERS_PER_UNIT[unit]
}

export function convertLength(value: number, from: MapScaleUnit, to: MapScaleUnit): number {
  return fromMeters(toMeters(value, from), to)
}

// A length in map units -> the given real unit (default: the saved display unit).
export function mapUnitsToReal(length: number, scale: MapScale, unit: MapScaleUnit = scale.displayUnit): number {
  return fromMeters(length * scale.metersPerUnit, unit)
}

// ---- calibration ----------------------------------------------------------------

export type CalibrationInput = {
  pointA: unknown
  pointB: unknown
  distance: unknown
  unit: unknown
  extent: unknown
}

export type CalibrationResult =
  | { ok: true, scale: MapScale, separation: number }
  | { ok: false, reason: string }

// Turns "these two points are this far apart" into a scale. Never throws; every
// unusable input is a typed `reason` the UI shows as-is. Points must lie on the
// map (within the extent), so a stale pick from another image is refused.
export function calibrateScale(input: CalibrationInput): CalibrationResult {
  if (!isMapExtent(input.extent)) return { ok: false, reason: 'The map size is not known yet.' }
  const { pointA, pointB } = input
  if (!isMapPoint(pointA) || !isMapPoint(pointB)) return { ok: false, reason: 'Pick two points on the map.' }
  const extent = input.extent
  for (const point of [pointA, pointB]) {
    if (point.x < -0.5 || point.y < -0.5 || point.x > extent.width + 0.5 || point.y > extent.height + 0.5) {
      return { ok: false, reason: 'Both points must be on the map.' }
    }
  }
  if (!isMapScaleUnit(input.unit)) return { ok: false, reason: 'Choose feet, metres, kilometres or miles.' }
  if (!finite(input.distance)) return { ok: false, reason: 'Enter the real distance as a number.' }
  if (input.distance <= 0) return { ok: false, reason: 'The real distance must be greater than zero.' }

  const separation = distanceBetween(pointA, pointB)
  if (!finite(separation) || separation < MIN_CALIBRATION_SEPARATION) {
    return { ok: false, reason: 'The two points are too close together. Pick points further apart.' }
  }

  const metersPerUnit = toMeters(input.distance, input.unit) / separation
  if (!finite(metersPerUnit) || metersPerUnit < MIN_METERS_PER_UNIT || metersPerUnit > MAX_METERS_PER_UNIT) {
    return { ok: false, reason: 'That distance and unit give an unusable scale. Check the distance.' }
  }

  return {
    ok: true,
    separation,
    scale: { metersPerUnit, displayUnit: input.unit, extentWidth: extent.width, extentHeight: extent.height }
  }
}

// Plain-number input from a text field: digits with an optional decimal part.
// No exponent, sign, separators or words -- "1e3" or "12 ft" is an error, not a guess.
export function parseDistanceInput(text: string): number | null {
  const trimmed = String(text ?? '').trim()
  if (!/^(\d+(\.\d+)?|\.\d+)$/.test(trimmed)) return null
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : null
}

// ---- stored shape -------------------------------------------------------------------

// What a `maps` row carries (snake_case, as Directus returns it). All four
// fields null/absent = no scale (every map that predates this feature).
export function parseStoredScale(row: Record<string, unknown> | null | undefined): MapScale | null {
  if (!row) return null
  const metersPerUnit = Number(row.scale_meters_per_unit)
  const extentWidth = Number(row.scale_extent_width)
  const extentHeight = Number(row.scale_extent_height)
  const displayUnit = row.scale_display_unit
  if (row.scale_meters_per_unit === null || row.scale_meters_per_unit === undefined) return null
  if (!finite(metersPerUnit) || metersPerUnit < MIN_METERS_PER_UNIT || metersPerUnit > MAX_METERS_PER_UNIT) return null
  if (!isMapScaleUnit(displayUnit)) return null
  if (!isMapExtent({ width: extentWidth, height: extentHeight })) return null
  return { metersPerUnit, displayUnit, extentWidth, extentHeight }
}

export function storedScaleFields(scale: MapScale | null): Record<string, number | string | null> {
  return scale
    ? {
        scale_meters_per_unit: scale.metersPerUnit,
        scale_display_unit: scale.displayUnit,
        scale_extent_width: scale.extentWidth,
        scale_extent_height: scale.extentHeight
      }
    : { scale_meters_per_unit: null, scale_display_unit: null, scale_extent_width: null, scale_extent_height: null }
}

// ---- is the saved scale usable for THIS image? -------------------------------------------

export type ScaleStatus =
  | { state: 'none' }
  | { state: 'ok', scale: MapScale }
  | { state: 'stale', scale: MapScale, reason: string }

export function extentsMatch(a: MapExtent, b: MapExtent): boolean {
  return Math.abs(a.width - b.width) / a.width <= EXTENT_TOLERANCE
    && Math.abs(a.height - b.height) / a.height <= EXTENT_TOLERANCE
}

// `extent` is the map's current canonical size (null while unknown: trusted).
export function resolveScaleStatus(scale: MapScale | null | undefined, extent: MapExtent | null | undefined): ScaleStatus {
  if (!scale) return { state: 'none' }
  if (extent && isMapExtent(extent) && !extentsMatch({ width: scale.extentWidth, height: scale.extentHeight }, extent)) {
    return {
      state: 'stale',
      scale,
      reason: 'The map image changed size since the scale was set. Set the scale again.'
    }
  }
  return { state: 'ok', scale }
}

// ---- display ----------------------------------------------------------------------------------

// Sensible precision for a length: more decimals for small numbers, none for
// large; trailing zeros dropped; thousands grouped. Rounds for DISPLAY only.
export function formatNumber(value: number): string {
  if (!finite(value)) return '—'
  const magnitude = Math.abs(value)
  const decimals = magnitude >= 100 ? 0 : magnitude >= 10 ? 1 : magnitude >= 1 ? 2 : 3
  const rounded = Number(value.toFixed(decimals))
  return rounded.toLocaleString('en-US', { maximumFractionDigits: decimals, useGrouping: true })
}

const UNIT_SUFFIX: Record<MapScaleUnit, string> = { ft: 'ft', m: 'm', km: 'km', mi: 'mi' }

// "1,250 ft" with a usable scale, otherwise "840 map units" -- never an
// invented real unit.
export function formatLength(lengthMapUnits: number, status: ScaleStatus | MapScale | null | undefined): string {
  const scale = status && 'metersPerUnit' in status ? status : status?.state === 'ok' ? status.scale : null
  if (!scale) return `${formatNumber(lengthMapUnits)} map units`
  return `${formatNumber(mapUnitsToReal(lengthMapUnits, scale))} ${UNIT_SUFFIX[scale.displayUnit]}`
}

// "1 map unit = 0.2222 ft" (an exact, unrounded value is what is stored).
export function describeScale(scale: MapScale): string {
  const perUnit = mapUnitsToReal(1, scale)
  const decimals = perUnit >= 10 ? 2 : perUnit >= 1 ? 3 : perUnit >= 0.01 ? 4 : 6
  return `1 map unit = ${Number(perUnit.toFixed(decimals))} ${UNIT_SUFFIX[scale.displayUnit]}`
}

export const SCALE_NOT_SET_LABEL = 'Map scale not set'
export const SCALE_MODEL_NOTE = 'A flat map image is measured with one uniform planar scale: straight-line distance across the picture. It is not terrain, elevation or globe (geographic) distance.'
