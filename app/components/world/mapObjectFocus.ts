// Map object focusing -- pure math (no Leaflet, no DOM), extracted from
// WorldMapLeaflet.client.vue so it is unit-testable, following the sibling
// pure-module pattern of worldMapViewport.ts.
//
// WHAT "FOCUS" MEANS. Clicking an object row in the Layers panel must bring
// that object into the part of the map the viewer can actually see:
//   - points (pins, labels): centered on their rendered anchor at a
//     readable zoom -- never blindly the maximum zoom;
//   - extents (roads, image overlays): fitted with padding;
// in both cases centered within the USABLE workspace, i.e. the map area not
// covered by floating panels (sidebar, Layers panel, editors, the selected
// pin card), not the full container.
//
// Everything here works in CRS.Simple, where 1 map unit = 2^zoom screen
// pixels, so zoom <-> pixels conversions are exact.

export type FocusInsets = { left: number; right: number }

// A panel's horizontal extent, in the SAME coordinate space as the
// container's left edge (typically viewport pixels).
export type PanelExtent = { left: number; right: number }

// Share of the zoom range below which a point focus zooms in. 0.5 is "native
// resolution" on an untiled map (-5..5) and half of the tile pyramid on a
// tiled one -- readable, and far from the maximum.
export const POINT_FOCUS_MIN_ZOOM_FRACTION = 0.5

// An extent focus never zooms in past this share of the range, so a tiny road
// or overlay is not blown up to the maximum zoom.
export const EXTENT_FOCUS_MAX_ZOOM_FRACTION = 0.8

// Breathing room around a fitted extent, in screen pixels.
export const FOCUS_PADDING_PX = 48

// Extra room the focus allows beyond the ordinary panel insets so an object
// at the very edge of the map can still sit inside the usable workspace
// rather than flush against a panel.
export const FOCUS_EDGE_MARGIN_PX = 64

// Below this much usable width the workspace is considered too cramped to
// honor every panel; the widest obstruction is ignored instead.
export const MIN_USABLE_WIDTH_PX = 240

const finitePositive = (value: unknown) => {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

// The horizontal strips covered by panels. `base` is the always-present
// inset (the World sidebar, any editor already counted by the page);
// `panels` are the floating panels measured at focus time. Panels in the
// left half of the container obscure from the left, the rest from the
// right. A panel spanning most of the container is ignored (it is not a
// side panel). If the result leaves too little usable width, the right-hand
// obstruction is dropped first, then the measured left one, falling back to
// `base` -- an unusable "workspace" is worse than a slightly covered pin.
export function resolveObscuredInsets(input: {
  containerLeft: number
  containerWidth: number
  base: FocusInsets
  panels: PanelExtent[]
}): FocusInsets {
  const width = finitePositive(input.containerWidth)
  const base = { left: finitePositive(input.base.left), right: finitePositive(input.base.right) }
  if (!width) return base

  let left = base.left
  let right = base.right
  const middle = input.containerLeft + width / 2

  for (const panel of input.panels) {
    const panelLeft = Number(panel.left)
    const panelRight = Number(panel.right)
    if (!Number.isFinite(panelLeft) || !Number.isFinite(panelRight) || panelRight <= panelLeft) continue
    if (panelRight - panelLeft > width * 0.6) continue
    if (panelRight <= input.containerLeft || panelLeft >= input.containerLeft + width) continue

    if ((panelLeft + panelRight) / 2 < middle) {
      left = Math.max(left, panelRight - input.containerLeft)
    } else {
      right = Math.max(right, input.containerLeft + width - panelLeft)
    }
  }

  if (width - left - right >= MIN_USABLE_WIDTH_PX) return { left, right }
  if (width - left - base.right >= MIN_USABLE_WIDTH_PX) return { left, right: base.right }
  if (width - base.left - base.right >= MIN_USABLE_WIDTH_PX) return base
  return { left: 0, right: 0 }
}

// Pixel shift that places a point at the middle of the usable workspace
// instead of the middle of the container (same convention as the renderer's
// visibleCenter: positive = the view center sits left of the target).
export function workspaceShiftPx(insets: FocusInsets): number {
  return (finitePositive(insets.left) - finitePositive(insets.right)) / 2
}

// Zoom for a point focus: keep the current zoom when it is already at least
// "readable" (the configured share of the range), otherwise zoom in to that
// share. Never exceeds the map's maximum zoom, never zooms OUT.
export function pointFocusZoom(input: {
  currentZoom: number
  minZoom: number
  maxZoom: number
  minFraction?: number
}): number {
  const { currentZoom, minZoom, maxZoom } = input
  if (!Number.isFinite(currentZoom)) return Number.isFinite(minZoom) ? minZoom : 0
  if (!Number.isFinite(minZoom) || !Number.isFinite(maxZoom) || maxZoom <= minZoom) return currentZoom

  const fraction = input.minFraction ?? POINT_FOCUS_MIN_ZOOM_FRACTION
  const readable = minZoom + (maxZoom - minZoom) * fraction
  return Math.min(maxZoom, Math.max(currentZoom, readable))
}

// Zoom at which an extent (in map units) fits the usable workspace with
// padding, clamped to the map's zoom range and to a sensible maximum
// magnification. A zero-width or zero-height extent (a perfectly straight
// road) is constrained only by its other axis; a fully degenerate extent
// falls back to the point policy at the current zoom.
export function extentFocusZoom(input: {
  extentWidth: number
  extentHeight: number
  containerWidth: number
  containerHeight: number
  insets: FocusInsets
  currentZoom: number
  minZoom: number
  maxZoom: number
  paddingPx?: number
  maxFraction?: number
}): number {
  const { minZoom, maxZoom, currentZoom } = input
  if (!Number.isFinite(minZoom) || !Number.isFinite(maxZoom) || maxZoom <= minZoom) {
    return Number.isFinite(currentZoom) ? currentZoom : 0
  }

  const padding = input.paddingPx ?? FOCUS_PADDING_PX
  const availableWidth = Math.max(1, finitePositive(input.containerWidth) - finitePositive(input.insets.left) - finitePositive(input.insets.right) - padding * 2)
  const availableHeight = Math.max(1, finitePositive(input.containerHeight) - padding * 2)
  const width = finitePositive(input.extentWidth)
  const height = finitePositive(input.extentHeight)

  const ratios: number[] = []
  if (width > 0) ratios.push(availableWidth / width)
  if (height > 0) ratios.push(availableHeight / height)
  if (!ratios.length) return pointFocusZoom({ currentZoom, minZoom, maxZoom })

  const zoom = Math.log2(Math.min(...ratios))
  const cap = minZoom + (maxZoom - minZoom) * (input.maxFraction ?? EXTENT_FOCUS_MAX_ZOOM_FRACTION)
  return Math.max(minZoom, Math.min(zoom, cap, maxZoom))
}

// How far the ordinary maxBounds padding must grow so the focused center is
// attainable: the obscured insets plus the edge margin, per side. Given the
// container size, the padding also covers a target ON a map edge: the view's
// edge then has to travel up to one container width/height past the map edge
// to bring that target to the middle of the usable workspace. The extra
// padding exists only while the focus override is active (see the renderer's
// focusPaddingOverride, dropped when the user pans or zooms).
export function focusBoundsPaddingPx(
  insets: FocusInsets,
  container?: { width: number; height: number }
): FocusInsets & { vertical?: number } {
  const reachX = container ? finitePositive(container.width) : 0
  const reachY = container ? finitePositive(container.height) : 0
  const padding: FocusInsets & { vertical?: number } = {
    left: finitePositive(insets.left) + FOCUS_EDGE_MARGIN_PX + reachX,
    right: finitePositive(insets.right) + FOCUS_EDGE_MARGIN_PX + reachX
  }
  if (reachY) padding.vertical = reachY + FOCUS_EDGE_MARGIN_PX
  return padding
}
