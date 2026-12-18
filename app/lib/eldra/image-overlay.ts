// Image Overlay geometry -- pure, renderer-agnostic helpers.
//
// An overlay is an independently identified Scene Graph object. Its
// GEOMETRY is a rectangle in the same map coordinate space Pins/Labels/Roads
// use ({ x, y } as stored; the same space the Move tool's translations
// operate in), described by its minimum-coordinate corner plus a positive
// width/height. Rotation is not supported by the renderer today; the
// geometry carries an optional `rotation` (degrees) that is preserved
// verbatim by every helper here so a future renderer can honour it without
// a data migration.
//
// LEGACY: before independent overlays existed there was exactly one overlay
// per map with the placeholder geometry
// `{ type: 'bounds', coordinates: { anchor: 'map' } }`, meaning "the whole
// base map". overlayRectFromGeometry reads that form as the full map extent,
// so an existing overlay renders with IDENTICAL placement with no data
// rewrite; it only becomes an explicit rect the first time it is moved or
// resized.

export type OverlayRect = { x: number; y: number; width: number; height: number }
export type MapExtent = { width: number; height: number }

export const MIN_OVERLAY_SIZE = 8
export const OVERLAY_GEOMETRY_TYPE = 'rect'

export type OverlayGeometryLike = {
  type?: string
  coordinates?: { x?: unknown; y?: unknown; width?: unknown; height?: unknown; anchor?: unknown } | null
  rotation?: number
  [key: string]: unknown
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function isLegacyMapWideGeometry(geometry: OverlayGeometryLike | null | undefined): boolean {
  return geometry?.type === 'bounds' && geometry?.coordinates?.anchor === 'map'
}

export function overlayRectFromGeometry(
  geometry: OverlayGeometryLike | null | undefined,
  extent: MapExtent | null | undefined
): OverlayRect | null {
  if (isLegacyMapWideGeometry(geometry)) {
    if (!extent || !(extent.width > 0) || !(extent.height > 0)) return null
    return { x: 0, y: 0, width: extent.width, height: extent.height }
  }

  const c = geometry?.coordinates
  if (geometry?.type === OVERLAY_GEOMETRY_TYPE && c && finite(c.x) && finite(c.y) && finite(c.width) && finite(c.height)) {
    if (c.width <= 0 || c.height <= 0) return null
    return { x: c.x, y: c.y, width: c.width, height: c.height }
  }
  return null
}

export function overlayGeometryFromRect(rect: OverlayRect, previous?: OverlayGeometryLike | null): OverlayGeometryLike {
  const geometry: OverlayGeometryLike = {
    type: OVERLAY_GEOMETRY_TYPE,
    coordinates: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
  }
  if (finite(previous?.rotation)) geometry.rotation = previous!.rotation
  return geometry
}

// Translation never changes size (or rotation).
export function translateOverlayRect(rect: OverlayRect, dx: number, dy: number): OverlayRect {
  return { x: rect.x + dx, y: rect.y + dy, width: rect.width, height: rect.height }
}

export function aspectRatioOf(rect: OverlayRect): number {
  return rect.width / rect.height
}

// Resize about the top-left (minimum) corner. With keepAspect (the default
// everywhere in the UI) supplying one dimension derives the other from the
// rect's CURRENT aspect ratio; supplying both with keepAspect uses width.
export function resizeOverlayRect(
  rect: OverlayRect,
  next: { width?: number; height?: number },
  keepAspect = true
): OverlayRect {
  const ratio = aspectRatioOf(rect)
  let width = finite(next.width) ? next.width : rect.width
  let height = finite(next.height) ? next.height : rect.height

  if (keepAspect) {
    if (finite(next.width)) height = width / ratio
    else if (finite(next.height)) width = height * ratio
  }

  if (keepAspect) {
    // Clamp on the SMALLER side so the ratio is never distorted.
    width = Math.max(width, MIN_OVERLAY_SIZE, MIN_OVERLAY_SIZE * ratio)
    height = width / ratio
  } else {
    width = Math.max(MIN_OVERLAY_SIZE, width)
    height = Math.max(MIN_OVERLAY_SIZE, height)
  }
  return { x: rect.x, y: rect.y, width, height }
}

// Uniform scale about the rect's centre (what a "scale %" control means).
export function scaleOverlayRectAboutCenter(rect: OverlayRect, factor: number): OverlayRect {
  if (!finite(factor) || factor <= 0) return rect
  const cx = rect.x + rect.width / 2
  const cy = rect.y + rect.height / 2
  const resized = resizeOverlayRect(rect, { width: rect.width * factor }, true)
  return { x: cx - resized.width / 2, y: cy - resized.height / 2, width: resized.width, height: resized.height }
}

// Sensible initial placement: fit the image (aspect preserved) inside
// `fraction` of the map, centred; successive overlays are nudged so they do
// not land exactly on top of each other.
export function initialOverlayRect(
  natural: { width: number; height: number } | null | undefined,
  extent: MapExtent,
  options: { fraction?: number; index?: number } = {}
): OverlayRect {
  const fraction = options.fraction ?? 0.5
  const ratio = natural && natural.width > 0 && natural.height > 0 ? natural.width / natural.height : 1
  const maxW = extent.width * fraction
  const maxH = extent.height * fraction
  let width = maxW
  let height = width / ratio
  if (height > maxH) {
    height = maxH
    width = height * ratio
  }
  width = Math.max(MIN_OVERLAY_SIZE, width)
  height = Math.max(MIN_OVERLAY_SIZE, height)

  const nudge = (options.index ?? 0) % 8 * Math.min(extent.width, extent.height) * 0.03
  return {
    x: (extent.width - width) / 2 + nudge,
    y: (extent.height - height) / 2 + nudge,
    width,
    height
  }
}

export function fitOverlayRectToExtent(natural: { width: number; height: number } | null | undefined, extent: MapExtent): OverlayRect {
  return initialOverlayRect(natural, extent, { fraction: 1 })
}

// Server-side/structural validation for a persisted overlay geometry. A
// legacy map-wide placeholder is accepted (existing rows); anything else must
// be a finite, positive rect.
export function isValidOverlayGeometry(geometry: OverlayGeometryLike | null | undefined): boolean {
  if (isLegacyMapWideGeometry(geometry)) return true
  const c = geometry?.coordinates
  return geometry?.type === OVERLAY_GEOMETRY_TYPE
    && !!c && finite(c.x) && finite(c.y) && finite(c.width) && finite(c.height)
    && c.width > 0 && c.height > 0
    && (geometry?.rotation === undefined || finite(geometry.rotation))
}
