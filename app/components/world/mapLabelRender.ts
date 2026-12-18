// Pure Text/Labels rendering logic -- extracted out of
// WorldMapLeaflet.client.vue (following this directory's own established
// pure-logic-sibling-module pattern: worldMapViewport.ts,
// authoredD20Orientation.ts) so the actual rendered-size conversion and
// halo markup can be unit-tested directly against real code, not only the
// underlying zoom-fraction math reimplemented in a test file.
//
// Text/Labels rendering-bugs fix, corrected (second pass) -- the first
// pass's fix (a [0.5, 2] clamp on the scale factor) was REJECTED: clamping
// the factor stops genuine map-proportional growth, which is not the
// intended behavior -- a Label must keep doubling in size for every +1
// Leaflet zoom step across the ENTIRE supported range, unbounded, exactly
// like map imagery/tiles do. There is no min/max here anymore.
//
// Two confirmed, demonstrated defects, fixed without any clamp:
//
// 1. Oversized text was never really about the scale factor being too
//    large in the abstract -- it was about using the WRONG reference zoom.
//    resolveLabelScaleFactor previously reused Pins' pinReferenceZoom,
//    which maps every map's own zoom fraction onto a FIXED, hardcoded
//    10-unit-wide (-5..5) span (correct for Pins, whose narrow clamp
//    absorbs the distortion; never right for Labels, which have no such
//    clamp). That stretches a tiled map's own, often much-narrower zoom
//    span (e.g. the 0..7 default, 7 levels) onto 10 reference-zoom units'
//    worth of scaling, an 8x excess over what that map's own real zoom
//    range should produce. It is also, independently, exactly the kind of
//    "normalize against configured zoom bounds" this fix was told NOT to
//    repeat.
// 2. nativeResolutionZoomFor/labelReferenceZoom below replace that with
//    each map CONVENTION's own actual, fixed, documented coordinate-to-
//    screen-scale fact -- never minZoom/maxZoom, never the viewport-fit
//    (cover-zoom) bounds, which change with container/image size and so
//    cannot be a stable reference:
//      - Untiled: an image is shown at native resolution (1 map-coordinate
//        unit = 1 source-image pixel) at zoom 0 -- Leaflet's CRS.Simple
//        defines scale(zoom) = 2^zoom, and CRS.Simple's own basis point is
//        zoom 0 meaning exactly "1 unit = 1px". renderMap()'s own untiled
//        bounds (`L.latLngBounds([0,0],[height,width])`, using the image's
//        raw pixel dimensions with no scale division at all) are built on
//        exactly this fact, so zoom 0 is untiled's own actual, documented
//        "native resolution" point -- not a number borrowed from Pins.
//      - Tiled: renderMap()'s own tiled bounds divide the tile pyramid's
//        native pixel dimensions by `mapCoordinateScale()` (= 2^tileMaxZoom)
//        to get map-coordinate width/height -- i.e. THIS map's own bounds
//        construction defines "1 map-coordinate unit = 1 native source
//        pixel" at zoom = tileMaxZoom, not zoom 0 (zoom 0 on a tiled map
//        is the opposite extreme: the entire multi-thousand-pixel source
//        image compressed into a tiny handful of CSS pixels). tileMaxZoom
//        is a fixed, per-map CONFIGURATION value (set once, when that
//        map's tile pyramid was generated) -- not a runtime, viewport- or
//        container-size-dependent quantity like cover-fit zoom is, so
//        anchoring here does not reintroduce the "normalize against
//        changing viewport-fit bounds" problem.
//    This is "tiled and untiled maps use their actual coordinate
//    conventions": each convention's own bounds-construction already
//    defines where "1 map unit = 1 native pixel" sits: zoom 0 for untiled,
//    zoom tileMaxZoom for tiled -- labelReferenceZoom uses THAT fact
//    directly, nothing borrowed from Pins' own, unrelated, narrowly-clamped
//    convention.
// 3. Broken halo (halo width 2 appearing as large displaced/overlapping
//    copies of the text): the previous labelHaloTextShadow stacked 12 full
//    offset copies of the glyph in a ring at the (already scaled) halo
//    radius -- a technique that only reads as a continuous outline while
//    the offset stays small relative to the glyph's own stroke width. Once
//    the shared scaleFactor multiplied the radius past a modest size, the
//    12 copies visibly separated into discrete duplicate images -- exactly
//    the reported defect. This is UNCHANGED from the first pass and is
//    kept as-is per this round's own instruction ("keep the halo
//    implementation and lint cleanup"): labelHaloStyle replaces the ring
//    with a true per-glyph outline (-webkit-text-stroke + paint-order),
//    which has no radius-dependent breakdown at any width.
//
// 4. Saved Labels could not be re-selected after placement: makeLabelHtml's
//    rendered content div set `pointer-events: none` UNCONDITIONALLY. The
//    Leaflet marker wrapping it was correctly gated on the `interactive`
//    option (see WorldMapLeaflet.client.vue's renderLabels -- `interactive:
//    props.labelInteractive !== false`, and the `marker.on('click', ...)`
//    handler attached only in that same case), which does add Leaflet's own
//    `leaflet-interactive` class (CSS `pointer-events: auto`) to the marker's
//    icon container -- but that class lives on the OUTER container, while
//    the actual visible, clickable-looking text is an inline-styled child
//    div inside the divIcon's `html`. An element's own `pointer-events: none`
//    is not overridden by an ancestor's `auto`; it unconditionally removes
//    that element (and its children) from hit-testing. Since the marker's
//    own icon container is sized `iconSize: [0, 0]` (the content's visible
//    box comes entirely from the absolutely-positioned child, by design --
//    see makeLabelHtml's own comment on why), there was no painted area left
//    for a click to land on at all: the child refused every click via CSS,
//    and the zero-size ancestor had no area of its own to catch one either.
//    Fixed by threading the SAME `interactive` boolean the caller already
//    uses to gate the Leaflet marker into makeLabelHtml, so the rendered
//    content's own `pointer-events` can never drift out of sync with
//    whether the marker itself is interactive.
//
// Authored units (MAP_LABEL_FONT_SIZE_MIN/MAX/DEFAULT etc., in
// app/lib/eldra/map-label.ts) are UNCHANGED by this fix and remain
// "sensibly calibrated" for the untiled convention specifically: zoom 0
// was ALREADY this app's reference point before the Map Starting View /
// Pin Scaling pass ever introduced Pins' stretched-frame machinery (the
// original `ZOOM_SCALE_REFERENCE = 0` in WorldMapLeaflet.client.vue), and
// the untiled convention's own cover-fit zoom typically sits close to 0
// (the trace doc's own measured example: -0.75) -- so a settlement name
// authored at the existing default (20px) still renders close to its
// authored size at a typical untiled opening view, with zero numeric
// change for every existing saved untiled-map Label. See this module's
// own test file for the documented tiled-map calibration caveat this
// does NOT (and, per this fix's own instructions, must not) paper over
// with a clamp.
import { cssFontFamilyFor, normalizeMapLabelStyle, type MapLabelStyle } from '~/lib/eldra/map-label'
import type { LayerObject } from '~/lib/eldra/scene'

// damping is always exactly 1 -- this is what makes a Label's rendered
// size genuinely map-relative ("printed on the map"): `2^(zoom*1)` is
// EXACTLY how Leaflet's CRS.Simple scales screen pixels per zoom level, so
// a Label scales at the SAME rate the underlying map image/tiles do, with
// NO ceiling or floor -- "a +1 Leaflet zoom step doubles rendered font
// size, halo, and spacing across the supported range" is this function's
// entire contract, unconditionally.
export const LABEL_ZOOM_TUNING = {
  damping: 1,
}

// Each map convention's own, fixed, documented "1 map-coordinate unit = 1
// native source pixel" zoom -- see this module's own header for why these
// two numbers (0 for untiled, tileMaxZoom for tiled) are each convention's
// OWN actual coordinate-to-screen-scale fact, derived from how
// WorldMapLeaflet.client.vue's renderMap() already builds that map type's
// bounds, not a number borrowed from an unrelated convention or from the
// live viewport.
export function nativeResolutionZoomFor(isTiled: boolean, tileMaxZoom: number): number {
  return isTiled && Number.isFinite(tileMaxZoom) ? tileMaxZoom : 0
}

// The reference zoom a Label's scale factor is measured from: the given
// zoom's own distance (in real Leaflet zoom units -- never a remapped
// fraction) to this map's own nativeResolutionZoom. 0 exactly at native
// resolution (an unscaled Label renders at its authored size there);
// positive when zoomed in past it, negative when zoomed out from it.
export function labelReferenceZoom(zoom: number, nativeResolutionZoom: number): number {
  if (!Number.isFinite(zoom) || !Number.isFinite(nativeResolutionZoom)) return 0
  return zoom - nativeResolutionZoom
}

// ONE scale factor, reused for every zoom-dependent facet of a Label's
// rendered appearance (font size, halo width, letter spacing) -- never a
// separate formula per metric, so they cannot drift out of proportion with
// each other as the map zooms. Deliberately unbounded -- see this module's
// own header for why a clamp here was rejected.
export function resolveLabelScaleFactor(zoom: number, nativeResolutionZoom: number): number {
  const referenceZoom = labelReferenceZoom(zoom, nativeResolutionZoom)
  return Math.pow(2, referenceZoom * LABEL_ZOOM_TUNING.damping)
}

// Labels are plain text, never interpreted as HTML/SVG by any renderer --
// L.divIcon's `html` option is always raw innerHTML, so user-authored text
// is escaped here BEFORE it is interpolated into that string. Line breaks
// are real `\n` characters in the stored properties.text (see
// app/lib/eldra/map-label.ts's validateMapLabelText); this is the one place
// a line break becomes a literal `<br>` -- always AFTER escaping, never by
// trusting raw text as markup.
export function escapeLabelHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function labelHtmlLines(text: string): string {
  return String(text ?? '')
    .split('\n')
    .map((line) => escapeLabelHtml(line))
    .join('<br>')
}

// A clean, true per-glyph outline -- `-webkit-text-stroke` draws the stroke
// in the glyph's own vector outline, so it never degrades at any width,
// unlike the stacked-text-shadow "ring" approximation this replaces (see
// this module's own header). `paint-order: stroke fill` paints the stroke
// BEHIND the fill so a wide halo doesn't thin out/cover the text's own fill
// color -- the standard pairing for this technique. Returns '' (no
// declarations) when there is no halo, so callers can splice it directly
// into a `;`-joined declaration list without an empty/invalid entry.
export function labelHaloStyle(haloColor: string | null, haloWidthPx: number): string {
  if (!haloColor || !(haloWidthPx > 0)) return ''
  return `-webkit-text-stroke: ${haloWidthPx}px ${haloColor}; paint-order: stroke fill`
}

export type LabelRenderMetrics = {
  fontSizePx: number
  letterSpacingPx: number
  haloWidthPx: number
}

export function resolveLabelRenderMetrics(style: MapLabelStyle, scaleFactor: number): LabelRenderMetrics {
  return {
    fontSizePx: style.fontSize * scaleFactor,
    letterSpacingPx: style.letterSpacing * scaleFactor,
    haloWidthPx: style.haloWidth * scaleFactor
  }
}

export function makeLabelHtml(labelObject: LayerObject, selected: boolean, scaleFactor: number, interactive: boolean): string {
  const style = normalizeMapLabelStyle(labelObject.style)
  const text = String(labelObject.properties?.text || '')
  const { fontSizePx, letterSpacingPx, haloWidthPx } = resolveLabelRenderMetrics(style, scaleFactor)

  const css = [
    `font-family: ${cssFontFamilyFor(style.fontFamily)}`,
    `font-size: ${fontSizePx}px`,
    `font-weight: ${style.bold ? 700 : 400}`,
    `font-style: ${style.italic ? 'italic' : 'normal'}`,
    `color: ${style.color}`,
    `text-align: ${style.align}`,
    `letter-spacing: ${letterSpacingPx}px`,
    `opacity: ${style.opacity}`,
    labelHaloStyle(style.haloColor, haloWidthPx),
    'white-space: pre',
    'line-height: 1.25',
    // Must track the SAME `interactive` flag the caller uses to gate the
    // Leaflet marker itself -- see this module's header, defect #4. A
    // hardcoded 'none' here silently defeats the marker's own interactive
    // click handler regardless of mode.
    interactive ? 'pointer-events: auto; cursor: pointer' : 'pointer-events: none',
    'user-select: none',
  ].filter(Boolean).join('; ')

  // Position/anchor via a pure CSS transform (translate to center the box
  // on the marker's lat/lng point, THEN rotate) rather than Leaflet's own
  // iconSize/iconAnchor pixel math -- a text label has no fixed authoring
  // size to measure in advance (unlike a pin's fixed glyph), and rotating
  // around the label's own center (= the anchored map point) is what makes
  // "selection bounds/handles follow the rendered label, including
  // rotation" and "drag calculations remain correct at different zoom
  // levels" both true for free: the anchor point never moves, only this
  // transform's rotate() term, which is a pure visual angle independent of
  // zoom/pixel size.
  const transform = `translate(-50%, -50%) rotate(${Number(style.rotation) || 0}deg)`
  const selectionOutline = selected ? 'outline: 1px dashed #f5e7bd; outline-offset: 4px;' : ''

  return `
    <div style="position: absolute; left: 0; top: 0; transform: ${transform}; ${css} ${selectionOutline}">
      ${labelHtmlLines(text)}
    </div>
  `
}
