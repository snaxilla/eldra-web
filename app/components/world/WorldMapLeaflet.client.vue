<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import 'leaflet/dist/leaflet.css'
import type { LayerObject, SceneLayer, SceneModel } from '~/lib/eldra/scene'
import { computeCoverZoom, computeZoomFraction, pinReferenceZoom, shouldRefitOnResize } from './worldMapViewport'
import { versionedTileUrlTemplate } from './mapTileUrlVersion'
import { buildMapPinSvgMarkup } from '~/lib/eldra/map-pin-render'
import type { MapPinArtworkAdjustment } from '~/lib/eldra/map-pin-styles'
import { cssFontFamilyFor, normalizeMapLabelStyle } from '~/lib/eldra/map-label'

type Pin = {
  id: string
  title: string
  x: number
  y: number
  color?: string | null
  pinType?: string | null
  icon?: string | null
  // Custom Marker Artwork pass -- the ONE deliberate, explicitly-requested
  // exception to "never change renderer contracts unless explicitly
  // requested" (CLAUDE.md); see index.vue's own visiblePins comment for
  // why. A Directus file id (never a URL/markup), resolved to a
  // derivative URL by buildMapPinSvgMarkup/buildMapPinArtworkUrl below --
  // this renderer still never learns about Marker Styles or option ids.
  artworkFileId?: string | null
  // Custom Pin Artwork Sizing pass -- same posture as artworkFileId
  // above: the one additional field this renderer contract grows, always
  // already resolved (pin override vs. style default vs. baseline) by
  // the time it reaches here -- see index.vue's own visiblePins comment.
  artworkAdjustment?: MapPinArtworkAdjustment | null
}

// Rendering-quality defaults for every line-based Scene Graph object
// (Roads today; Rivers/Borders/Walls in the future). Rounded caps/joins
// are a native Leaflet polyline option, not a Road-specific concern --
// every polyline this renderer draws for a line-type object should
// spread this in, so cap/join style stays centrally defined once rather
// than repeated (and able to drift) per call site. Purely visual: does
// not touch authored style, persistence, selection, or live preview.
const LINE_RENDER_QUALITY = {
  lineCap: 'round' as const,
  lineJoin: 'round' as const,
}

// Canonical renderer-wide zoom scaling. A renderer concern only -- never
// touches persisted/authoring size, never touches the Scene Graph. Given
// an authoring-time size (marker scale, ...) and a ZOOM ALREADY EXPRESSED
// IN THIS FUNCTION'S OWN REFERENCE FRAME (see pinReferenceZoom in
// worldMapViewport.ts -- never a raw `map.getZoom()` directly; that was
// the Map Starting View / Pin Scaling trace's own root cause, see the
// Pins section below), returns the on-screen size to actually draw at, so
// a point object scales smoothly instead of staying a fixed pixel size
// regardless of zoom. Used by Pins (PIN_ZOOM_TUNING below). Roads use a
// different, dedicated policy (see roadVisualProminence further down) --
// scaledSize()'s floor-based model preserves a minimum of visual
// presence at every zoom level by design, which is correct for a
// point/navigation object but wrong for a supporting-information line
// object that should be allowed to fade almost away. A future line-based
// object type should evaluate which of the two policies actually
// matches its intent rather than assuming scaledSize() is always right.
const ZOOM_SCALE_REFERENCE = 0

function zoomScaleFactor(zoom: number, damping: number) {
  return Math.pow(2, (zoom - ZOOM_SCALE_REFERENCE) * damping)
}

function scaledSize(authoringSize: number, zoom: number, damping: number, min: number, max: number) {
  const scaled = authoringSize * zoomScaleFactor(zoom, damping)
  return Math.max(min, Math.min(max, scaled))
}

// Matches the hardcoded road appearance that existed before per-road
// styling -- a Road with no (or partial) style values must render
// identically to before, with no migration required.
const ROAD_STYLE_DEFAULTS = {
  color: '#d4b072',
  width: 4,
  opacity: 0.9,
  dashPattern: 'solid' as 'solid' | 'dashed' | 'dotted',
}

// Road visibility policy. Continuous attenuation (tried in earlier
// commits) still reads as "a road that's always there, just faint" --
// which still competes with terrain at world scale simply by being
// continuously present. Roads are now gated instead: a genuine local
// editing layer that is not rendered at all below a threshold, fades in
// over a short window, and is fully authored by normal editing scale.
// Pins deliberately do NOT use this -- they keep the always-visible
// point policy (PIN_ZOOM_TUNING below) since a navigation marker must
// stay findable regardless of zoom, which is the opposite goal.
//
// Zoom fraction is computed against the CURRENT map's actual min/max
// zoom (not a fixed absolute zoom number), so this behaves consistently
// whether the underlying map is a small raster image or a large tiled
// one with a completely different zoom range. The actual 0..1 fraction
// math now lives in worldMapViewport.ts's computeZoomFraction -- Pins
// reuse the IDENTICAL function (see PIN_ZOOM_TUNING/renderPins below)
// rather than a second, parallel implementation; this stays a thin
// wrapper that only supplies this component's own live `map` state.
const ROAD_VISIBILITY_HIDDEN_FRACTION = 0.32
const ROAD_VISIBILITY_FULL_FRACTION = 0.5

function roadZoomFraction(zoom: number) {
  if (!map) return 1
  return computeZoomFraction(zoom, map.getMinZoom(), map.getMaxZoom())
}

function smoothstep(t: number) {
  const clamped = Math.max(0, Math.min(1, t))
  return clamped * clamped * (3 - 2 * clamped)
}

// Returns a 0..1 multiplier applied to BOTH authored width and authored
// opacity together -- one prominence value, not two independently-tuned
// channels, so a Road fades in as a single coordinated effect rather
// than, say, becoming full-width before it's fully opaque.
//
// `forceVisible` is for a Road currently being drawn or edited -- a road
// someone is actively working on must stay visible regardless of
// whatever zoom level they happen to be at; the gate is about ambient
// rendering of roads at rest, not about hiding the thing being edited.
function roadVisualProminence(zoom: number, forceVisible: boolean) {
  if (forceVisible) return 1

  const fraction = roadZoomFraction(zoom)

  if (fraction <= ROAD_VISIBILITY_HIDDEN_FRACTION) return 0
  if (fraction >= ROAD_VISIBILITY_FULL_FRACTION) return 1

  const t = (fraction - ROAD_VISIBILITY_HIDDEN_FRACTION) / (ROAD_VISIBILITY_FULL_FRACTION - ROAD_VISIBILITY_HIDDEN_FRACTION)
  return smoothstep(t)
}

// Absolute rendering floors -- not a "stay visible" policy, just what
// keeps a browser from rasterizing a degenerate/glitchy line while a
// Road is fading in/out. Never reached at prominence 0 -- that case
// skips rendering the Road entirely (see renderRoads()).
const ROAD_DISPLAY_WEIGHT_FLOOR = 0.4
const ROAD_DISPLAY_OPACITY_FLOOR = 0.02

// Pins scale conservatively -- a tighter zoomed-in ceiling than Roads so
// they stay stable navigation markers rather than growing into visual
// billboards, but still need enough damping to actually shrink away from
// their base size at continent scale rather than dominating the map; the
// floor stays large enough to remain a comfortable click target.
//
// Map Starting View / Pin Scaling fix: these three numbers are UNCHANGED
// from before this fix (same configured ceiling/floor/damping) -- what
// changed is what ZOOM VALUE they're applied to. Before, `map.getZoom()`
// (an absolute number) was fed straight into zoomScaleFactor, calibrated
// only against the untiled path's own fixed -5..5 range; on a tiled map
// (an unrelated absolute range, commonly 0..7) the cover-fit starting
// zoom already sat past where this saturates at `max`, so pins rendered
// at their ceiling size across nearly a tiled map's entire practical
// range (the reproduced defect, see the trace doc's own §3). renderPins()
// now computes a map-RELATIVE zoom fraction first (computeZoomFraction,
// the SAME function Roads already use) and converts it back into this
// function's own reference frame via pinReferenceZoom -- see that
// function's own header in worldMapViewport.ts for the algebra proving
// this is an EXACT no-op on every existing untiled map (same pixel size
// at every zoom, provably, not just approximately) while finally letting
// a tiled map's own pins shrink across its own real range too.
const PIN_ZOOM_TUNING = {
  damping: 0.5,
  min: 0.35,
  max: 1.15,
}

// Text/Labels layer -- reuses the IDENTICAL map-relative reference-zoom
// machinery the Map Starting View / Pin Scaling fix established for Pins
// (computeZoomFraction + pinReferenceZoom's fixed -5..5 reference frame),
// not a new absolute-zoom formula. `damping` MUST be exactly 1 for this
// to be genuine map-relative ("printed on the map") scaling:
// zoomScaleFactor's own `2^((zoom - 0) * damping)` is EXACTLY how
// Leaflet's CRS.Simple scales screen pixels per zoom level -- one zoom
// level is defined as a factor of 2 -- so damping 1 makes a label's
// rendered size grow/shrink by PRECISELY the same ratio the underlying
// map image/tiles do. An earlier draft of this feature copied Pins' own
// damping (0.92, PIN_ZOOM_TUNING above) by analogy, which is NOT this: it
// is Pins' deliberate UNDER-proportional "stay close to a stable click
// target" compromise, correct for a navigation marker, wrong for
// authored content that is meant to look printed on the map. Confirmed
// drift at 0.92: ~24% undersized at the reference frame's max zoom (+5),
// ~32% oversized at its min zoom (-5), relative to true proportionality --
// see worldMapViewport.test.ts's own proportional-scaling assertions.
//
// min/max here are a defensive floor/ceiling on the raw SCALE FACTOR
// itself (not on any one rendered metric) -- and, with damping exactly 1,
// provably almost never engage: computeZoomFraction already clamps its
// 0..1 input before pinReferenceZoom expands it, so the reference zoom
// fed into zoomScaleFactor is ALREADY bounded to [-5, 5], making the raw
// factor already bounded to [2^-5, 2^5] = [0.03125, 32] by construction,
// with no extra clamping needed for correctness. These bounds sit just
// outside that natural range purely as a safety net against a
// degenerate zoom/minZoom/maxZoom combination reaching this function by
// some path other than the normal map-driven call site below -- they are
// not a shaping curve across ordinary use, unlike the old per-field
// min/max (4px/400px) this replaces, which actively clamped a
// default-sized Label well inside the practical zoom range.
const LABEL_ZOOM_TUNING = {
  damping: 1,
  min: 0.03,
  max: 33,
}

// ONE scale factor, reused for every zoom-dependent facet of a Label's
// rendered appearance (font size, halo width, letter spacing) -- never a
// separate formula per metric, so they cannot drift out of proportion
// with each other as the map zooms (this feature's own explicit
// requirement: a halo/spacing that stayed a fixed pixel width while the
// text itself grew or shrank would look wrong at both ends of the zoom
// range). 1 at the reference frame's own zoom 0, i.e. an unscaled Label
// renders at exactly its authored size there.
function resolveLabelScaleFactor(zoom: number, minZoom: number, maxZoom: number): number {
  const fraction = computeZoomFraction(zoom, minZoom, maxZoom)
  const referenceZoom = pinReferenceZoom(fraction)
  const raw = zoomScaleFactor(referenceZoom, LABEL_ZOOM_TUNING.damping)
  return Math.max(LABEL_ZOOM_TUNING.min, Math.min(LABEL_ZOOM_TUNING.max, raw))
}

// Labels are plain text, never interpreted as HTML/SVG by any renderer
// (this feature's own explicit requirement) -- L.divIcon's `html` option
// is always raw innerHTML, so user-authored text is escaped here BEFORE
// it is interpolated into that string. Line breaks are real `\n`
// characters in the stored properties.text (see
// app/lib/eldra/map-label.ts's validateMapLabelText); this is the one
// place a line break becomes a literal `<br>` -- always AFTER escaping,
// never by trusting raw text as markup.
function escapeLabelHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function labelHtmlLines(text: string): string {
  return String(text ?? '')
    .split('\n')
    .map((line) => escapeLabelHtml(line))
    .join('<br>')
}

function labelHaloTextShadow(haloColor: string | null, haloWidth: number): string {
  if (!haloColor || !(haloWidth > 0)) return 'none'

  // A halo/outline effect for arbitrary-weight text in CSS (no native
  // "text outline" property with reliable cross-browser anti-aliasing):
  // stack text-shadow copies of the glyph in a ring of directions at the
  // authored width, all in the halo color. 12 directions is enough to
  // read as a continuous outline rather than visible facets at the halo
  // widths this feature allows (<= 12 px authored).
  const steps = 12
  const shadows: string[] = []
  for (let i = 0; i < steps; i++) {
    const angle = (i / steps) * Math.PI * 2
    const x = (Math.cos(angle) * haloWidth).toFixed(2)
    const y = (Math.sin(angle) * haloWidth).toFixed(2)
    shadows.push(`${x}px ${y}px 0 ${haloColor}`)
  }
  return shadows.join(', ')
}

function makeLabelHtml(labelObject: LayerObject, selected: boolean, scaleFactor: number): string {
  const style = normalizeMapLabelStyle(labelObject.style)
  const text = String(labelObject.properties?.text || '')

  // Font size, halo width, and letter spacing all multiply by the SAME
  // scaleFactor -- see LABEL_ZOOM_TUNING/resolveLabelScaleFactor's own
  // header for why a single shared factor (not one per metric) is what
  // keeps a Label's whole appearance scaling consistently with the map,
  // rather than only the glyphs themselves.
  const fontSizePx = style.fontSize * scaleFactor
  const letterSpacingPx = style.letterSpacing * scaleFactor
  const haloWidthPx = style.haloWidth * scaleFactor

  const css = [
    `font-family: ${cssFontFamilyFor(style.fontFamily)}`,
    `font-size: ${fontSizePx}px`,
    `font-weight: ${style.bold ? 700 : 400}`,
    `font-style: ${style.italic ? 'italic' : 'normal'}`,
    `color: ${style.color}`,
    `text-align: ${style.align}`,
    `letter-spacing: ${letterSpacingPx}px`,
    `opacity: ${style.opacity}`,
    `text-shadow: ${labelHaloTextShadow(style.haloColor, haloWidthPx)}`,
    'white-space: pre',
    'line-height: 1.25',
    'pointer-events: none',
    'user-select: none',
  ].join('; ')

  // Position/anchor via a pure CSS transform (translate to center the
  // box on the marker's lat/lng point, THEN rotate) rather than Leaflet's
  // own iconSize/iconAnchor pixel math -- a text label has no fixed
  // authoring size to measure in advance (unlike a pin's fixed glyph),
  // and rotating around the label's own center (= the anchored map
  // point) is what makes "selection bounds/handles follow the rendered
  // label, including rotation" and "drag calculations remain correct at
  // different zoom levels" both true for free: the anchor point never
  // moves, only this transform's rotate() term, which is a pure visual
  // angle independent of zoom/pixel size.
  const transform = `translate(-50%, -50%) rotate(${Number(style.rotation) || 0}deg)`
  const selectionOutline = selected ? 'outline: 1px dashed #f5e7bd; outline-offset: 4px;' : ''

  return `
    <div style="position: absolute; left: 0; top: 0; transform: ${transform}; ${css} ${selectionOutline}">
      ${labelHtmlLines(text)}
    </div>
  `
}

function roadDashArray(pattern: unknown): string | undefined {
  if (pattern === 'dashed') return '8 6'
  if (pattern === 'dotted') return '2 6'
  return undefined
}

function resolveRoadStyle(style: any) {
  style = style || {}

  const color = typeof style.color === 'string' && style.color ? style.color : ROAD_STYLE_DEFAULTS.color
  const width = Number.isFinite(Number(style.width)) && Number(style.width) > 0 ? Number(style.width) : ROAD_STYLE_DEFAULTS.width
  const opacity = Number.isFinite(Number(style.opacity)) ? Math.max(0, Math.min(1, Number(style.opacity))) : ROAD_STYLE_DEFAULTS.opacity
  const dashArray = roadDashArray(style.dashPattern ?? ROAD_STYLE_DEFAULTS.dashPattern)

  return { color, width, opacity, dashArray }
}

function roadStyleFor(roadObject: LayerObject) {
  return resolveRoadStyle(roadObject?.style)
}

// Transportation Network: how close (in screen pixels, not map units) a
// click needs to land to a snap target (Pin or another Road's endpoint)
// for a Road endpoint to connect to it. Pixel-based rather than
// map-unit-based so the snap target stays the same physical size on
// screen regardless of zoom level.
const ROAD_SNAP_PIXEL_RADIUS = 20

// A Road endpoint reference -- what a Road's first/last coordinate can be
// instead of raw { x, y }. Transportation Junctions (endpoint) is the
// Phase 2 generalization of endpoint snapping (Phase 1 only supported
// Pins/Transportation Nodes): a Road endpoint may now also reference
// another Road's endpoint directly, forming Road-to-Road connectivity
// with no intersection/splitting logic -- see resolveRoadCoordinateXY.
type RoadJunctionRef = { roadId: string; endpoint: 'start' | 'end' }

type RoadSnapTarget =
  | { kind: 'pin'; pin: Pin }
  | { kind: 'road-endpoint'; roadId: string; endpoint: 'start' | 'end'; x: number; y: number }

const props = defineProps<{
  mapImageUrl: string
  tileEnabled?: boolean
  tilePath?: string | null
  tileMinZoom?: number | null
  tileMaxZoom?: number | null
  tileOriginalWidth?: number | null
  tileOriginalHeight?: number | null
  scene?: SceneModel | null
  layers?: SceneLayer[] | null
  pins: Pin[]
  selectedPinId?: string | null
  selectedRoadId?: string | null
  selectedLabelId?: string | null
  // Live-preview override for the Road currently open in the editor.
  // Read-only from this component's perspective -- never written back,
  // never persisted from here. Only applies to the Road matching
  // selectedRoadId; every other Road always renders its own persisted
  // style, unaffected.
  editingRoadStyle?: { color?: string; width?: number; opacity?: number; dashPattern?: string } | null
  buildMode?: boolean
  roadMode?: boolean
  // Text/Labels layer -- Play mode renders labels display-only
  // (non-interactive, same posture Image Overlays already have): a label
  // must not intercept ordinary map panning/clicks when nobody can edit
  // it. True whenever Build mode is active (any tool), matching Pins'
  // own always-clickable-in-Build precedent -- see WorldMapLeaflet's
  // renderLabels for how this gates the marker's own click handler.
  labelInteractive?: boolean
  // Screen-space pixels covered by floating workspace panels (Theming
  // Phase 3B-1: the full-bleed World Map's glass sidebar on the left, the
  // inspector/editors on the right). Optional; absent/zero keeps the exact
  // previous behavior. Used only to (a) let maxBounds extend that many
  // pixels past the map edge so edge content can be panned out from under
  // a panel, and (b) center the initial view in the visible area. Never
  // affects map coordinates, emitted coords, or scene data.
  viewportInsets?: { left?: number; right?: number } | null
}>()

const emit = defineEmits<{
  (e: 'select-pin', id: string): void
  (e: 'select-road', id: string): void
  (e: 'select-label', id: string): void
  (e: 'map-click', coords: { x: number; y: number; nodeRef?: string | null; junctionRef?: RoadJunctionRef | null }): void
  (e: 'map-double-click', coords: { x: number; y: number; nodeRef?: string | null; junctionRef?: RoadJunctionRef | null }): void
}>()

const rootEl = ref<HTMLDivElement | null>(null)

let L: any = null
let map: any = null
let imageOverlay: any = null
let tileLayer: any = null
let markerLayer: any = null
let overlayLayer: any = null
let roadLayer: any = null
let labelLayer: any = null
let roadRubberBandLine: any = null
let roadDraftLastVertex: any = null
let roadSnapHighlightMarker: any = null
let currentBounds: any = null

// Viewport Fit / Resize fix -- see the trace doc's own §2/§4 for why these
// exist. All plain `let`s here, exactly like `map`/`L`/`currentBounds`
// above: `<script setup>` compiles to this component instance's own
// `setup()` body, so these are fresh per mount, not shared module state --
// switching maps (the parent's own `:key` forces a full remount) already
// resets them for free, with no explicit reset needed here.
//
// True once a genuine USER gesture (wheel zoom, drag, double-click zoom,
// the +/- control) has changed the view -- never set by this component's
// OWN programmatic setView/panBy/setMaxBounds calls (see
// withProgrammaticViewChange). Read by shouldRefitOnResize to decide
// whether a later container resize may still refit to cover, or must
// instead preserve whatever view the user already chose.
let hasUserInteracted = false

// A nesting-safe guard (counter, not a boolean) around every view change
// THIS component itself initiates, so the zoomend/moveend listener below
// can tell "I just did that" apart from "the user just did that" even
// when one internal call (e.g. attemptInitialFit) makes several nested
// programmatic calls (setMaxBounds, then setView) in the same tick.
let programmaticViewDepth = 0

function withProgrammaticViewChange(fn: () => void) {
  programmaticViewDepth++
  try {
    fn()
  } finally {
    programmaticViewDepth--
  }
}

let resizeObserver: ResizeObserver | null = null

const inputLayers = computed(() => {
  if (Array.isArray(props.scene?.layers)) return props.scene?.layers || []
  if (Array.isArray(props.layers)) return props.layers
  return []
})

const resolvedPins = computed<Pin[]>(() => {
  const pinsLayer = inputLayers.value.find((layer) => {
    const id = String(layer?.id || '').trim().toLowerCase()
    const type = String(layer?.type || '').trim().toLowerCase()
    return id === 'pins' || type === 'pins'
  })

  if (!pinsLayer) {
    return props.pins || []
  }

  if (pinsLayer.visible === false) {
    return []
  }

  if (Array.isArray(pinsLayer.objects)) {
    return pinsLayer.objects
      .filter((object) => object?.visible !== false && String(object?.objectType || '').trim().toLowerCase() === 'pin')
      .map((object) => {
        const coordinates = object.geometry?.coordinates
        const x = typeof coordinates?.x === 'number' ? coordinates.x : Number(coordinates?.[0] ?? 0)
        const y = typeof coordinates?.y === 'number' ? coordinates.y : Number(coordinates?.[1] ?? 0)

        return {
          id: String(object.objectId),
          title: String(object.properties?.title || object.name || ''),
          x,
          y,
          color: object.style?.color ?? null,
          pinType: object.properties?.pinType ?? null,
          icon: object.style?.icon ?? null,
          // Custom Marker Artwork pass -- this IS the renderer's actual
          // live input (index.vue's pinLayerObjects/scene.layers watch),
          // not the `props.pins`/`pinsLayer?.data?.pins` fallback
          // branches below, which CLAUDE.md's own Technical Debt section
          // already documents as unreachable from the current caller.
          artworkFileId: object.style?.artworkFileId ?? null,
          artworkAdjustment: object.style?.artworkAdjustment ?? null,
        }
      })
  }

  const candidate = pinsLayer?.data?.pins ?? pinsLayer?.data
  if (!Array.isArray(candidate)) {
    return props.pins || []
  }

  return candidate as Pin[]
})

const resolvedImageOverlays = computed(() => {
  const overlayLayer = inputLayers.value.find((layer) => {
    const id = String(layer?.id || '').trim().toLowerCase()
    const type = String(layer?.type || '').trim().toLowerCase()
    return id === 'image-overlays' || type === 'image-overlays'
  })

  if (!overlayLayer || overlayLayer.visible === false) return []

  if (Array.isArray(overlayLayer.objects)) {
    const objects = overlayLayer.objects.filter((object) => {
      return object?.visible !== false && String(object?.objectType || '').trim().toLowerCase() === 'image-overlay'
    })

    if (objects.length) return objects
  }

  return []
})

const resolvedRoads = computed(() => {
  const roadsLayer = inputLayers.value.find((layer) => {
    const id = String(layer?.id || '').trim().toLowerCase()
    const type = String(layer?.type || '').trim().toLowerCase()
    return id === 'roads' || type === 'roads'
  })

  if (!roadsLayer || roadsLayer.visible === false || !Array.isArray(roadsLayer.objects)) {
    return []
  }

  return roadsLayer.objects.filter((object) => {
    return object?.visible !== false && String(object?.objectType || '').trim().toLowerCase() === 'road'
  })
})

const resolvedLabels = computed<LayerObject[]>(() => {
  const labelsLayer = inputLayers.value.find((layer) => {
    const id = String(layer?.id || '').trim().toLowerCase()
    const type = String(layer?.type || '').trim().toLowerCase()
    return id === 'labels' || type === 'labels'
  })

  if (!labelsLayer || labelsLayer.visible === false || !Array.isArray(labelsLayer.objects)) {
    return []
  }

  return labelsLayer.objects.filter((object) => {
    return object?.visible !== false && String(object?.objectType || '').trim().toLowerCase() === 'label'
  })
})

// Resolves a Pin's current position for a Transportation Network node
// reference. Reads from resolvedPins (the same live Scene Graph pin data
// the renderer already draws Pins from), never from anything cached at
// Road-authoring time -- this is what makes a connected Road endpoint move
// automatically when its Pin moves.
function resolvePinPosition(pinId: string): { x: number; y: number } | null {
  const pin = (resolvedPins.value || []).find((candidate) => String(candidate.id) === String(pinId))
  if (!pin) return null
  return { x: Number(pin.x), y: Number(pin.y) }
}

function pinToLatLng(pin: Pin) {
  const scale = mapCoordinateScale()
  const lat = usingTiles() ? -(pin.y / scale) : pin.y
  const lng = usingTiles() ? pin.x / scale : pin.x
  return L.latLng(lat, lng)
}

// Resolves any Road coordinate entry -- plain { x, y }, a Transportation
// Node reference ({ nodeRef }), or a Transportation Junction reference
// ({ junctionRef }) -- down to a concrete position, always by reading live
// data (resolvedPins / resolvedRoads), never a cached copy. A junctionRef
// resolves by looking up the referenced Road's own start/end coordinate
// and resolving THAT (recursively -- it may itself be a nodeRef, a plain
// coordinate, or another junctionRef one hop further down the chain).
// `visited` guards against a cycle (A's endpoint junctioned to B's
// endpoint junctioned back to A) by tracking which road+endpoint pairs
// have already been walked; a cycle resolves to null (dropped, same as a
// deleted Pin/Road target) rather than infinitely recursing.
function resolveRoadCoordinateXY(coordinate: any, visited: Set<string> = new Set()): { x: number; y: number } | null {
  if (!coordinate) return null

  if (coordinate.nodeRef) {
    return resolvePinPosition(coordinate.nodeRef)
  }

  if (coordinate.junctionRef) {
    const roadId = String(coordinate.junctionRef.roadId || '')
    const endpoint = coordinate.junctionRef.endpoint === 'start' ? 'start' : 'end'
    const key = `${roadId}:${endpoint}`

    if (!roadId || visited.has(key)) return null
    visited.add(key)

    const targetRoad = (resolvedRoads.value || []).find((candidate) => String(candidate.objectId) === roadId)
    if (!targetRoad) return null

    const targetCoordinates = Array.isArray(targetRoad.geometry?.coordinates) ? targetRoad.geometry.coordinates : []
    if (targetCoordinates.length < 2) return null

    const targetCoordinate = endpoint === 'start' ? targetCoordinates[0] : targetCoordinates[targetCoordinates.length - 1]
    return resolveRoadCoordinateXY(targetCoordinate, visited)
  }

  const x = Number(coordinate.x)
  const y = Number(coordinate.y)
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null

  return { x, y }
}

function mapPointFor(position: { x: number; y: number }) {
  const scale = mapCoordinateScale()
  const lat = usingTiles() ? -(position.y / scale) : position.y
  const lng = usingTiles() ? position.x / scale : position.x
  return L.latLng(lat, lng)
}

// Finds the closest snap target -- a Pin (Transportation Node) or another
// Road's endpoint (Transportation Junction) -- within snapping distance of
// a click/hover point, in screen pixels. Used both to decide whether a
// Road endpoint snaps on click, and to drive the hover highlight that
// makes snapping visually obvious before the user commits to a click.
// Draft (in-progress) Roads are never snap targets -- an unfinished Road
// has no stable id to reference yet.
function findNearbySnapTarget(latlng: any): RoadSnapTarget | null {
  if (!L || !map) return null

  const targetPoint = map.latLngToContainerPoint(latlng)
  let closest: { distance: number; target: RoadSnapTarget } | null = null

  for (const pin of resolvedPins.value || []) {
    const distance = targetPoint.distanceTo(map.latLngToContainerPoint(pinToLatLng(pin)))

    if (distance <= ROAD_SNAP_PIXEL_RADIUS && (!closest || distance < closest.distance)) {
      closest = { distance, target: { kind: 'pin', pin } }
    }
  }

  for (const road of resolvedRoads.value || []) {
    if (road?.properties?.isDraft === true) continue

    const coordinates = Array.isArray(road.geometry?.coordinates) ? road.geometry.coordinates : []
    if (coordinates.length < 2) continue

    const endpoints: Array<['start' | 'end', any]> = [
      ['start', coordinates[0]],
      ['end', coordinates[coordinates.length - 1]],
    ]

    for (const [endpoint, coordinate] of endpoints) {
      const resolved = resolveRoadCoordinateXY(coordinate)
      if (!resolved) continue

      const distance = targetPoint.distanceTo(map.latLngToContainerPoint(mapPointFor(resolved)))

      if (distance <= ROAD_SNAP_PIXEL_RADIUS && (!closest || distance < closest.distance)) {
        closest = {
          distance,
          target: { kind: 'road-endpoint', roadId: String(road.objectId || ''), endpoint, x: resolved.x, y: resolved.y },
        }
      }
    }
  }

  return closest?.target || null
}

// Converts a resolved snap target into the map-click/map-double-click
// event payload -- Road position/id for a road-endpoint target so a
// Transportation Junction can be attached, Pin position/id for a pin
// target so a Transportation Node can be attached (Phase 1 behavior,
// unchanged).
function snapTargetToCoords(target: RoadSnapTarget) {
  if (target.kind === 'pin') {
    return { x: Number(target.pin.x), y: Number(target.pin.y), nodeRef: String(target.pin.id) }
  }

  return {
    x: target.x,
    y: target.y,
    junctionRef: { roadId: target.roadId, endpoint: target.endpoint },
  }
}

// Map Pin Configuration pass: the glyph switch that used to live here is
// now app/lib/eldra/map-pin-icon-catalog.ts's MAP_PIN_ICON_CATALOG (the
// first 12 keys copied byte-for-byte, so every existing pin renders
// pixel-identically), and the pin-shape SVG wrapper below is
// app/lib/eldra/map-pin-render.ts's buildMapPinSvgMarkup -- shared with
// the Map Pin Settings editor's own live preview so both draw through the
// same path. `pin.icon`/`pin.color` are still the renderer's own contract
// (glyph key / raw hex string); resolving a pin's stored Marker
// Style/Color option id into those happens upstream, in the World Map
// page's `visiblePins` computed, not here.
function makePinHtml(pin: Pin, selected: boolean, width: number, height: number) {
  const markup = buildMapPinSvgMarkup(pin.color, pin.icon, { selected, artworkFileId: pin.artworkFileId, artworkAdjustment: pin.artworkAdjustment })

  return `
    <div style="
      width: ${width}px;
      height: ${height}px;
      filter: drop-shadow(0 10px 18px rgba(0,0,0,0.35));
      transform: ${selected ? 'scale(1.08)' : 'scale(1)'};
      transition: transform 140ms ease;
    ">
      ${markup.replace('<svg ', `<svg width="${width}" height="${height}" `)}
    </div>
  `
}

function loadImageDimensions(src: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight })
    img.onerror = reject
    img.src = src
  })
}

function usingTiles() {
  return Boolean(
    props.tileEnabled &&
    props.tilePath &&
    props.tileOriginalWidth &&
    props.tileOriginalHeight
  )
}

function tileMaxZoomValue() {
  const value = Number(props.tileMaxZoom)
  return Number.isFinite(value) ? value : 7
}

function mapCoordinateScale() {
  return usingTiles() ? Math.pow(2, tileMaxZoomValue()) : 1
}

async function ensureMap() {
  if (!rootEl.value || map) return

  L = await import('leaflet')

  map = L.map(rootEl.value, {
    crs: L.CRS.Simple,
    // The World Editor's own Build Tool controls occupy the map's
    // top-left corner (see index.vue's build tool palette). Leaflet's
    // default zoom control position is also top-left, which overlapped
    // it -- move the zoom control to a corner the World Editor UI doesn't
    // use instead of fighting Leaflet's default.
    zoomControl: false,
    attributionControl: false,
    minZoom: -5,
    maxZoom: 5,
    zoomSnap: 0.25,
    wheelPxPerZoomLevel: 120,
    zoomAnimation: true,
    fadeAnimation: true,
    markerZoomAnimation: true,
  })

  L.control.zoom({ position: 'bottomleft' }).addTo(map)

  map.on('click', (e: any) => {
    if (!props.buildMode) return
    const { lat, lng } = e.latlng
    const scale = mapCoordinateScale()
    const snapTarget = props.roadMode ? findNearbySnapTarget(e.latlng) : null

    emit('map-click', snapTarget
      ? snapTargetToCoords(snapTarget)
      : {
          x: usingTiles() ? lng * scale : lng,
          y: usingTiles() ? -lat * scale : lat
        })
  })

  map.on('dblclick', (e: any) => {
    if (!props.roadMode) return

    e.originalEvent?.preventDefault?.()
    const { lat, lng } = e.latlng
    const scale = mapCoordinateScale()
    const snapTarget = findNearbySnapTarget(e.latlng)

    emit('map-double-click', snapTarget
      ? snapTargetToCoords(snapTarget)
      : {
          x: usingTiles() ? lng * scale : lng,
          y: usingTiles() ? -lat * scale : lat
        })
  })

  map.on('mousemove', (e: any) => {
    updateRoadRubberBand(e.latlng)
    updateRoadSnapHighlight(e.latlng)
  })

  // Re-derive on-screen size for zoom-scaled objects (roads, pins) when
  // zoom settles -- authoring size never changes, only display size.
  map.on('zoomend', () => {
    renderRoads()
    renderPins()
    renderLabels()
    // Inset padding is constant in screen pixels, so its size in map
    // units changes with zoom.
    if (hasViewportInsets()) applyMaxBounds()
  })

  // Viewport Fit / Resize fix -- the ONE place a genuine user view change
  // (wheel zoom, drag, double-click zoom, the +/- control) is told apart
  // from this component's OWN programmatic setView/panBy/setMaxBounds
  // calls (see withProgrammaticViewChange, every one of which wraps the
  // view change that fires these same two events). `moveend` alone
  // already covers a pure pan with no zoom change; `zoomend` additionally
  // fires when zoom changed -- listening to both (Leaflet accepts a
  // space-separated event list) means a combined zoom+pan correctly
  // marks interaction exactly once effectively (setting an already-true
  // boolean twice is harmless).
  map.on('zoomend moveend', () => {
    if (programmaticViewDepth > 0) return
    hasUserInteracted = true
  })

  markerLayer = L.layerGroup().addTo(map)
}

function clearMap() {
  if (markerLayer) markerLayer.clearLayers()

  if (imageOverlay && map) {
    map.removeLayer(imageOverlay)
    imageOverlay = null
  }

  if (overlayLayer && map) {
    map.removeLayer(overlayLayer)
    overlayLayer = null
  }

  if (roadLayer && map) {
    map.removeLayer(roadLayer)
    roadLayer = null
    roadRubberBandLine = null
    roadDraftLastVertex = null
    roadSnapHighlightMarker = null
  }

  if (labelLayer && map) {
    map.removeLayer(labelLayer)
    labelLayer = null
  }

  if (tileLayer && map) {
    map.removeLayer(tileLayer)
    tileLayer = null
  }
}

function renderRoads() {
  if (!L || !map || !currentBounds) return

  if (!roadLayer) {
    roadLayer = L.layerGroup().addTo(map)
  } else {
    roadLayer.clearLayers()
  }

  // clearLayers() above already removed the rubber-band line and snap
  // highlight from the map; drop the stale references so
  // updateRoadRubberBand()/updateRoadSnapHighlight() recreate them.
  roadRubberBandLine = null
  roadDraftLastVertex = null
  roadSnapHighlightMarker = null

  const currentZoom = map.getZoom()

  for (const roadObject of resolvedRoads.value || []) {
    const coordinates = Array.isArray(roadObject?.geometry?.coordinates)
      ? roadObject.geometry.coordinates
      : []

    const latLngs = coordinates
      .map((coordinate: any) => {
        // Transportation Network endpoint: resolve a nodeRef (Pin) or
        // junctionRef (another Road's endpoint) to its live position
        // instead of stored x/y -- there is none stored for either
        // reference kind (see roadVerticesToPersistedCoordinates in
        // index.vue). If the referenced Pin/Road no longer exists (or a
        // junctionRef cycle is detected), this vertex is dropped rather
        // than rendering a broken/degenerate Road.
        const resolved = resolveRoadCoordinateXY(coordinate)
        return resolved ? mapPointFor(resolved) : null
      })
      .filter(Boolean)

    if (!latLngs.length) continue

    const isDraft = roadObject?.properties?.isDraft === true

    if (isDraft) {
      // Vertex markers for every placed point, including the first --
      // a user should never wonder whether a click was registered.
      for (const point of latLngs) {
        L.circleMarker(point, {
          radius: 4,
          color: '#f5e7bd',
          weight: 2,
          fillColor: '#1a1610',
          fillOpacity: 1,
          interactive: false,
        }).addTo(roadLayer)
      }

      roadDraftLastVertex = latLngs[latLngs.length - 1]
    }

    if (latLngs.length < 2) continue

    const isSelected = String(roadObject?.objectId || '') === String(props.selectedRoadId || '')

    // While this Road is open in the editor, render from the in-progress
    // draft style instead of the persisted one -- live preview. Nothing is
    // written back to roadObject/persistence here; this only changes what
    // gets drawn. Every other Road (isSelected false) is unaffected and
    // always renders its own persisted style.
    const roadStyle = isSelected && props.editingRoadStyle
      ? resolveRoadStyle(props.editingRoadStyle)
      : roadStyleFor(roadObject)

    // Authoring width/opacity are unchanged (still whatever's
    // persisted/being edited). Display values apply a single prominence
    // multiplier to both together -- at editing scale it's 1 (exactly
    // authored); it only ever reduces from there as the view widens.
    // A Road actively being drawn or edited stays visible regardless of
    // zoom (forceVisible) -- the gate only governs roads at rest.
    const prominence = roadVisualProminence(currentZoom, isDraft || isSelected)

    // Below the visibility threshold, a Road is not rendered at all --
    // not drawn faint, not interactive, genuinely absent -- matching
    // "Roads are not rendered" at continent scale.
    if (prominence <= 0) continue

    const displayWeight = Math.max(ROAD_DISPLAY_WEIGHT_FLOOR, roadStyle.width * prominence)
    const displayOpacity = Math.max(ROAD_DISPLAY_OPACITY_FLOOR, roadStyle.opacity * prominence)

    // Selection is indicated with a translucent halo drawn underneath the
    // real line, rather than by overriding color/weight/opacity/dashArray
    // on the line itself -- a selected road (which is every road while its
    // editor is open) must always render its own style, or style changes
    // are invisible until deselected.
    if (isSelected && !isDraft) {
      L.polyline(latLngs, {
        ...LINE_RENDER_QUALITY,
        color: '#f5e7bd',
        weight: displayWeight + 4,
        opacity: 0.35,
        interactive: false,
      }).addTo(roadLayer)
    }

    const polyline = L.polyline(latLngs, {
      ...LINE_RENDER_QUALITY,
      color: roadStyle.color,
      weight: isDraft ? 3 : displayWeight,
      opacity: isDraft ? 0.8 : displayOpacity,
      interactive: !isDraft,
      dashArray: isDraft ? '8 6' : roadStyle.dashArray,
    })

    if (!isDraft) {
      polyline.on('click', (e: any) => {
        e.originalEvent?.stopPropagation?.()
        emit('select-road', String(roadObject?.objectId || ''))
      })
    }

    polyline.addTo(roadLayer)
  }
}

function updateRoadRubberBand(latlng: any) {
  if (!L || !map || !roadLayer) return

  if (!props.roadMode || !roadDraftLastVertex) {
    if (roadRubberBandLine) {
      roadLayer.removeLayer(roadRubberBandLine)
      roadRubberBandLine = null
    }
    return
  }

  if (roadRubberBandLine) {
    roadRubberBandLine.setLatLngs([roadDraftLastVertex, latlng])
  } else {
    roadRubberBandLine = L.polyline([roadDraftLastVertex, latlng], {
      ...LINE_RENDER_QUALITY,
      color: '#d4b072',
      weight: 2,
      opacity: 0.6,
      dashArray: '4 6',
      interactive: false,
    }).addTo(roadLayer)
  }
}

// Transportation Network snapping feedback: while drawing a Road, highlight
// whichever Pin or Road endpoint the cursor is currently close enough to
// snap to, so snapping is visually obvious before the user commits with a
// click. Active for the whole time a Road is being drawn (not just at the
// two endpoints) since findNearbySnapTarget is cheap and index.vue is what
// decides which clicks actually apply the nodeRef/junctionRef.
function updateRoadSnapHighlight(latlng: any) {
  if (!L || !map || !roadLayer) return

  if (!props.roadMode) {
    if (roadSnapHighlightMarker) {
      roadLayer.removeLayer(roadSnapHighlightMarker)
      roadSnapHighlightMarker = null
    }
    return
  }

  const snapTarget = findNearbySnapTarget(latlng)

  if (!snapTarget) {
    if (roadSnapHighlightMarker) {
      roadLayer.removeLayer(roadSnapHighlightMarker)
      roadSnapHighlightMarker = null
    }
    return
  }

  const point = snapTarget.kind === 'pin' ? pinToLatLng(snapTarget.pin) : mapPointFor(snapTarget)

  if (roadSnapHighlightMarker) {
    roadSnapHighlightMarker.setLatLng(point)
  } else {
    roadSnapHighlightMarker = L.circleMarker(point, {
      radius: 14,
      color: '#7dd3fc',
      weight: 2,
      fillColor: '#7dd3fc',
      fillOpacity: 0.15,
      interactive: false,
    }).addTo(roadLayer)
  }
}

function renderImageOverlays() {
  if (!L || !map || !currentBounds) return

  if (!overlayLayer) {
    overlayLayer = L.layerGroup().addTo(map)
  } else {
    overlayLayer.clearLayers()
  }

  for (const overlayObject of resolvedImageOverlays.value || []) {
    const imageUrl = String(overlayObject?.properties?.imageUrl || '').trim()
    if (!imageUrl) continue

    const opacityCandidate = overlayObject?.style?.opacity ?? overlayObject?.properties?.opacity
    const opacity = Number.isFinite(Number(opacityCandidate))
      ? Number(opacityCandidate)
      : 0.65

    L.imageOverlay(imageUrl, currentBounds, {
      opacity,
      interactive: false,
    }).addTo(overlayLayer)
  }
}

function renderPins() {
  if (!L || !map || !markerLayer) return

  markerLayer.clearLayers()

  // Authoring size stays the base 20x28 icon -- only the on-screen scale
  // multiplier is zoom-driven, same scaledSize() helper roads use. The
  // INPUT to that helper is now this map's own relative zoom fraction,
  // re-expressed in the untiled path's original reference frame -- never
  // the raw, map-type-dependent `map.getZoom()` -- see PIN_ZOOM_TUNING's
  // own comment above for why.
  const zoomFraction = computeZoomFraction(map.getZoom(), map.getMinZoom(), map.getMaxZoom())
  const referenceZoom = pinReferenceZoom(zoomFraction)
  const pinScale = scaledSize(1, referenceZoom, PIN_ZOOM_TUNING.damping, PIN_ZOOM_TUNING.min, PIN_ZOOM_TUNING.max)
  const width = 20 * pinScale
  const height = 28 * pinScale

  for (const pin of resolvedPins.value || []) {
    const scale = mapCoordinateScale()
    const lat = usingTiles() ? -(pin.y / scale) : pin.y
    const lng = usingTiles() ? pin.x / scale : pin.x

    const marker = L.marker(L.latLng(lat, lng), {
      icon: L.divIcon({
        className: 'eldra-leaflet-pin',
        html: makePinHtml(pin, pin.id === props.selectedPinId, width, height),
        iconSize: [width, height],
        iconAnchor: [width / 2, height - 1],
        tooltipAnchor: [0, -(height - 4)],
      }),
    })

    marker.on('click', (e: any) => {
      e.originalEvent?.stopPropagation()
      emit('select-pin', pin.id)
    })

    if (pin.title) {
      marker.bindTooltip(pin.title, {
        permanent: false,
        direction: 'top',
        offset: [0, -(height - 4)],
        className: 'eldra-pin-tooltip',
      })
    }

    marker.addTo(markerLayer)
  }
}

function renderLabels() {
  if (!L || !map) return

  if (!labelLayer) {
    labelLayer = L.layerGroup().addTo(map)
  } else {
    labelLayer.clearLayers()
  }

  const zoom = map.getZoom()
  const minZoom = map.getMinZoom()
  const maxZoom = map.getMaxZoom()
  // Same scale factor for every Label at this zoom -- computed once per
  // render pass, not per label, since it depends only on zoom/minZoom/
  // maxZoom, never on an individual Label's own authored style.
  const scaleFactor = resolveLabelScaleFactor(zoom, minZoom, maxZoom)

  for (const labelObject of resolvedLabels.value || []) {
    const coordinates = labelObject.geometry?.coordinates
    const x = Number(coordinates?.x)
    const y = Number(coordinates?.y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue

    const selected = String(labelObject.objectId) === String(props.selectedLabelId || '')

    const marker = L.marker(mapPointFor({ x, y }), {
      icon: L.divIcon({
        className: 'eldra-leaflet-label',
        html: makeLabelHtml(labelObject, selected, scaleFactor),
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      }),
      // Play mode (labelInteractive false): non-interactive, so a Label
      // never intercepts ordinary map panning/clicks for a viewer who
      // cannot edit it -- same posture Image Overlays already use
      // (`interactive: false` in renderImageOverlays).
      interactive: props.labelInteractive !== false,
    })

    if (props.labelInteractive !== false) {
      marker.on('click', (e: any) => {
        e.originalEvent?.stopPropagation()
        emit('select-label', String(labelObject.objectId))
      })
    }

    marker.addTo(labelLayer)
  }
}

function viewportInset(side: 'left' | 'right') {
  const value = Number(props.viewportInsets?.[side] ?? 0)
  return Number.isFinite(value) && value > 0 ? value : 0
}

function hasViewportInsets() {
  return viewportInset('left') > 0 || viewportInset('right') > 0
}

// currentBounds, widened horizontally by the viewport insets converted to
// map units at the current zoom (CRS.Simple: 1 unit = 2^zoom px). With no
// insets this is exactly currentBounds, as before.
function insetMaxBounds(zoom?: number) {
  if (!map || !currentBounds || !hasViewportInsets()) return currentBounds
  const unitsPerPx = 1 / Math.pow(2, zoom ?? map.getZoom())
  const sw = currentBounds.getSouthWest()
  const ne = currentBounds.getNorthEast()
  return L.latLngBounds(
    [sw.lat, sw.lng - viewportInset('left') * unitsPerPx],
    [ne.lat, ne.lng + viewportInset('right') * unitsPerPx]
  )
}

function applyMaxBounds() {
  if (!map || !currentBounds) return
  const bounds = insetMaxBounds()
  // setMaxBounds() corrects the view with an animated pan; under reduced
  // motion, settle it instantly first (inset path only -- no-inset
  // behavior is unchanged). Both of these are THIS component correcting
  // its own padding, never a user's own choice -- wrapped so the
  // zoomend/moveend listener above never mistakes either for user
  // interaction.
  withProgrammaticViewChange(() => {
    if (hasViewportInsets() && prefersReducedMotion()) map.panInsideBounds(bounds, { animate: false })
    map.setMaxBounds(bounds)
  })
}

// The view center that puts `center` in the middle of the area not covered
// by panels. Passed straight to setView (which clamps synchronously to the
// already-padded maxBounds) rather than panning afterwards, so no later
// bounds correction can undo it. Exactly `center` without insets.
function visibleCenter(center: any, zoom: number) {
  if (!map || !hasViewportInsets()) return center
  const shift = (viewportInset('left') - viewportInset('right')) / 2
  if (!shift) return center
  return map.unproject(map.project(center, zoom).subtract([shift, 0]), zoom)
}

// Respects the viewer's Eldra accessibility preference (set on <html> by
// useEldraThemeRoot) and the OS-level setting.
function prefersReducedMotion() {
  if (typeof window === 'undefined') return true
  return document.documentElement.dataset.eldraMotion === 'reduced'
    || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
}

const SELECTED_PIN_VISIBLE_MARGIN = 48

// Theming Phase 3B-2: keep the selected pin inside the area not covered by
// floating panels. Pans only by the distance needed, and not at all when
// the pin is already visible. Only active with viewport insets (the
// full-bleed World Map); otherwise nothing covers the map and behavior is
// unchanged. Never alters pin data or coordinates -- view only.
function ensureSelectedPinVisible() {
  if (!map || !L || !currentBounds || !props.selectedPinId || !hasViewportInsets()) return
  const pin = (resolvedPins.value || []).find((candidate) => String(candidate.id) === String(props.selectedPinId))
  if (!pin) return

  // Panels may have opened in the same tick as the selection: make sure
  // maxBounds already allows panning out from under them.
  applyMaxBounds()

  const point = map.latLngToContainerPoint(pinToLatLng(pin))
  const size = map.getSize()
  const margin = SELECTED_PIN_VISIBLE_MARGIN
  const minX = viewportInset('left') + margin
  const maxX = size.x - viewportInset('right') - margin
  const minY = margin
  const maxY = size.y - margin
  if (minX > maxX || minY > maxY) return

  const dx = point.x < minX ? point.x - minX : point.x > maxX ? point.x - maxX : 0
  const dy = point.y < minY ? point.y - minY : point.y > maxY ? point.y - maxY : 0
  if (!dx && !dy) return

  // An automatic correction to keep the selection visible under a panel,
  // never the user's own deliberate pan -- wrapped for the same reason as
  // applyMaxBounds above.
  withProgrammaticViewChange(() => {
    map.panBy([dx, dy], { animate: !prefersReducedMotion() })
  })
}

// Cover-fit starting zoom -- "fill the viewport, crop the overflow axis"
// (CSS background-size: cover's equivalent), the policy this component
// already used and keeps unchanged (see the trace doc's own §4: a
// contain/"show the whole map, letterboxed" alternative is a different,
// undecided product policy, not a fix to this one). The actual math is
// the pure computeCoverZoom in worldMapViewport.ts, directly
// unit-testable; this stays a thin wrapper supplying this component's own
// live `map`/viewport-inset state.
//
// Viewport Fit / Resize fix: `containerWidth` now subtracts the floating
// sidebar's viewportInsets before computing cover scale -- insetMaxBounds/
// visibleCenter already account for that covered width when panning/
// centering (see those functions' own comments); before this fix,
// getCoverZoom used the FULL, uninset container width, so zoom and
// centering disagreed about what "visible" meant (the trace doc's own
// §2.1 finding -- confirmed, but signed the opposite direction from the
// reported "too far zoomed out" symptom, so this is a consistency fix,
// not a claim that it resolves that symptom on its own).
//
// Returns `null` (never a numeric 0) when the container/image geometry
// isn't usable yet -- the signal attemptInitialFit uses to wait rather
// than apply a meaningless fit.
function getCoverZoom(bounds: any): number | null {
  if (!map) return null

  const size = map.getSize()
  const nw = map.project(bounds.getNorthWest(), 0)
  const se = map.project(bounds.getSouthEast(), 0)

  const imageWidth = Math.abs(se.x - nw.x)
  const imageHeight = Math.abs(se.y - nw.y)
  const containerWidth = size.x - viewportInset('left') - viewportInset('right')

  return computeCoverZoom({
    containerWidth,
    containerHeight: size.y,
    imageWidth,
    imageHeight,
    minZoom: map.getMinZoom(),
    maxZoom: map.getMaxZoom()
  })
}

// Applies a resolved cover-fit zoom -- bounds padding, viscosity, and the
// view itself, all as one programmatic unit (never mistaken for user
// interaction by the zoomend/moveend listener in ensureMap).
function applyFit(zoom: number) {
  if (!map || !currentBounds) return
  const center = currentBounds.getCenter()

  withProgrammaticViewChange(() => {
    // With insets, the padded bounds are computed for the starting zoom up
    // front: applying the un-padded bounds first would start an animated
    // correction that later undoes the visible-area centering. Without
    // insets both calls are exactly what they were before.
    map.setMaxBounds(insetMaxBounds(zoom))
    map.options.maxBoundsViscosity = 1.0
    map.setView(visibleCenter(center, zoom), zoom, { animate: false })
  })
}

// The one place the "still in the initial automatic-fit state" policy
// (shouldRefitOnResize) is actually exercised: computes a FRESH cover
// zoom from whatever the container's CURRENT dimensions are (never a
// stale, closed-over value -- the previous version of this component
// reused a single `startZoom` computed once at mount even after a later
// invalidateSize()) and applies it, but only for as long as the user
// hasn't chosen their own view yet. Safe to call repeatedly: a no-op
// whenever either condition isn't met.
//
// "Initial fitting must wait for valid map geometry and usable
// dimensions": when getCoverZoom can't compute yet (container or image
// not yet sized), this simply does nothing and waits for the next call --
// from renderMap()'s own synchronous attempt, or from the ResizeObserver
// below once the container's real size is observed. No bogus zoom is
// ever applied in the meantime.
function attemptInitialFit() {
  if (!map || !currentBounds || !shouldRefitOnResize(hasUserInteracted)) return
  const zoom = getCoverZoom(currentBounds)
  if (zoom === null) return
  applyFit(zoom)
}

// Container-resize handling -- the renderer's existing lifecycle
// conventions (ResizeObserver set up in onMounted, torn down in
// onBeforeUnmount, exactly like the map instance itself). Deliberately
// cannot feedback-loop: nothing this function (or anything it calls) does
// changes `rootEl`'s own box size -- it is sized by its PARENT (`h-full
// w-full` inside an `absolute inset-0` wrapper), never by its own
// content -- so observing it can never trigger another resize of itself.
function handleContainerResize() {
  if (!map || !currentBounds) return

  withProgrammaticViewChange(() => {
    map.invalidateSize()
  })

  if (shouldRefitOnResize(hasUserInteracted)) {
    attemptInitialFit()
  } else {
    // After a deliberate user pan/zoom: preserve their chosen view as far
    // as the current bounds allow (invalidateSize's own default
    // within-bounds correction above already does this), never reset to
    // cover-fit. Insets may have changed too (e.g. the sidebar collapsing
    // alongside a narrower viewport) -- keep bounds padding in sync
    // without ever touching zoom.
    applyMaxBounds()
  }
}

async function renderMap() {
  if (!props.mapImageUrl && !usingTiles()) return

  await ensureMap()
  if (!L || !map) return

  clearMap()

  const useTiles = usingTiles()
  const maxZoom = tileMaxZoomValue()
  const scale = mapCoordinateScale()


  const dimensions = useTiles
    ? {
        width: Number(props.tileOriginalWidth),
        height: Number(props.tileOriginalHeight)
      }
    : await loadImageDimensions(props.mapImageUrl)

  const mapWidth = useTiles ? dimensions.width / scale : dimensions.width
  const mapHeight = useTiles ? dimensions.height / scale : dimensions.height

  currentBounds = useTiles
    ? L.latLngBounds([-mapHeight, 0], [0, mapWidth])
    : L.latLngBounds([0, 0], [mapHeight, mapWidth])

  if (useTiles) {
    const minZoom = Number.isFinite(Number(props.tileMinZoom)) ? Number(props.tileMinZoom) : 0

    map.setMinZoom(minZoom)
    map.setMaxZoom(maxZoom)
    map.options.zoomSnap = 0.25

    tileLayer = L.tileLayer(versionedTileUrlTemplate(String(props.tilePath)), {
      tileSize: 256,
      minZoom,
      maxZoom,
      maxNativeZoom: maxZoom,
      minNativeZoom: minZoom,
      bounds: currentBounds,
      noWrap: true,
      tms: false,
      attribution: ''
    }).addTo(map)
  } else {
    map.setMinZoom(-5)
    map.setMaxZoom(5)
    map.options.zoomSnap = 0.25

    imageOverlay = L.imageOverlay(props.mapImageUrl, currentBounds).addTo(map)
  }

  renderImageOverlays()
  renderRoads()
  renderLabels()

  // A fresh mount (or map switch -- the parent remounts this component
  // entirely on switch, see index.vue's own `:key`) always starts over in
  // the automatic-fit state; nothing from a previous map's view carries
  // over.
  hasUserInteracted = false

  // Fast path: in the common case the container already has a valid,
  // final size right now (confirmed by direct measurement in this
  // component's own trace doc -- every reproduction there measured a
  // correct container size at this exact point), so apply the fit
  // immediately -- no visible delay, no flash of an unfit view. If the
  // geometry isn't usable yet, this is a no-op and the ResizeObserver
  // below (which also fires once with the container's initial observed
  // size, asynchronously) performs the real first fit once it is.
  attemptInitialFit()

  renderPins()
}

watch(
  () => [viewportInset('left'), viewportInset('right')],
  () => {
    applyMaxBounds()
    // An inspector/editor opening over the selected pin.
    ensureSelectedPinVisible()
  }
)

watch(
  () => [
    props.mapImageUrl,
    props.tileEnabled,
    props.tilePath,
    props.tileMinZoom,
    props.tileMaxZoom,
    props.tileOriginalWidth,
    props.tileOriginalHeight
  ],
  async () => {
    await nextTick()
    await renderMap()
  }
)

watch(
  () => resolvedPins.value,
  () => {
    renderPins()
    // A Pin moving must move every Road endpoint referencing it as a
    // Transportation Node (see resolvePinPosition in renderRoads) --
    // Roads are re-rendered on every Pin change, not just Pin-specific
    // ones, since there's no cheap way to know in advance whether a given
    // Pin is referenced by any Road.
    renderRoads()
  },
  { deep: true }
)

watch(
  () => resolvedImageOverlays.value,
  () => {
    renderImageOverlays()
  },
  { deep: true }
)

watch(
  () => resolvedRoads.value,
  () => {
    renderRoads()
  },
  { deep: true }
)

watch(
  () => resolvedLabels.value,
  () => {
    renderLabels()
  },
  { deep: true }
)

watch(
  () => inputLayers.value,
  () => {
    // Scene graph plumbing: accept scene/layers input for pins, image overlays, roads, and labels.
    renderImageOverlays()
    renderRoads()
    renderPins()
    renderLabels()
  },
  { deep: true }
)

watch(
  () => props.selectedPinId,
  () => {
    renderPins()
    ensureSelectedPinVisible()
  }
)

watch(
  () => props.selectedRoadId,
  () => {
    renderRoads()
  }
)

watch(
  () => props.selectedLabelId,
  () => {
    renderLabels()
  }
)

watch(
  () => props.labelInteractive,
  () => {
    renderLabels()
  }
)

watch(
  () => props.editingRoadStyle,
  () => {
    renderRoads()
  },
  { deep: true }
)

watch(
  () => props.buildMode,
  () => {
    if (!map) return
    map.getContainer().style.cursor = props.buildMode ? 'crosshair' : ''
  }
)

watch(
  () => props.roadMode,
  () => {
    if (!map) return
    if (props.roadMode) {
      map.doubleClickZoom.disable()
      return
    }
    map.doubleClickZoom.enable()

    if (roadRubberBandLine && roadLayer) {
      roadLayer.removeLayer(roadRubberBandLine)
      roadRubberBandLine = null
    }

    if (roadSnapHighlightMarker && roadLayer) {
      roadLayer.removeLayer(roadSnapHighlightMarker)
      roadSnapHighlightMarker = null
    }
  }
)



// Container-resize observation -- set up once per mount (never per
// renderMap() call, so switching maps without a remount, if that ever
// happens, cannot accumulate a second observer on the same element), torn
// down in onBeforeUnmount below. `ResizeObserver` is absent only in
// environments this app doesn't actually ship to (there is no such guard
// anywhere else in this file either); checked defensively anyway so a
// missing global degrades to "no resize correction" rather than throwing.
function setupResizeObserver() {
  const el = rootEl.value
  if (typeof ResizeObserver === 'undefined' || !el) return
  resizeObserver = new ResizeObserver(() => handleContainerResize())
  // This project's own tsconfig includes both the `dom` and `webworker`
  // lib sets together (.nuxt/tsconfig.app.json), which is a known
  // TypeScript combination that produces a structurally-incompatible
  // second `Element` ambient type project-wide -- unrelated to this
  // change, already responsible for a share of this repo's existing
  // typecheck baseline, and out of this task's own scope to fix. The
  // `unknown` cast is a narrow, local escape of that pre-existing
  // conflict, not a loosening of this function's own real DOM-element
  // contract.
  resizeObserver.observe(el as unknown as Element)
}

onMounted(async () => {
  await nextTick()
  setupResizeObserver()
  await renderMap()
})


onBeforeUnmount(() => {
  if (resizeObserver) {
    resizeObserver.disconnect()
    resizeObserver = null
  }
  if (map) {
    map.remove()
    map = null
  }
})
</script>

<template>
  <div class="absolute inset-0 overflow-hidden bg-[#09111a]">
    <div ref="rootEl" class="h-full w-full" />
  </div>
</template>

<style scoped>
:deep(.leaflet-container) {
  width: 100%;
  height: 100%;
  background: #09111a;
  font-family: inherit;
}

:deep(.leaflet-pane),
:deep(.leaflet-top),
:deep(.leaflet-bottom) {
  z-index: 1 !important;
}

:deep(.leaflet-control-container) {
  z-index: 10 !important;
}

:deep(.leaflet-control-zoom) {
  margin-top: 72px !important;
  /* --eldra-map-inset-left: width of the floating workspace sidebar on the
     full-bleed World Map (0 elsewhere) -- keeps zoom clear of it. */
  margin-left: calc(16px + var(--eldra-map-inset-left, 0px)) !important;
  border: 1px solid var(--eldra-border-strong) !important;
  border-radius: var(--eldra-radius) !important;
  overflow: hidden;
  background: rgb(var(--eldra-panel-rgb) / max(var(--eldra-panel-alpha), 0.8)) !important;
  -webkit-backdrop-filter: blur(var(--eldra-panel-blur));
  backdrop-filter: blur(var(--eldra-panel-blur));
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.28);
  transition: margin-left var(--eldra-motion-duration) ease;
}

:deep(.leaflet-control-zoom a) {
  background: transparent !important;
  color: var(--eldra-text-strong) !important;
  border: 0 !important;
  border-radius: 0 !important;
}

:deep(.leaflet-control-zoom a + a) {
  border-top: 1px solid var(--eldra-border) !important;
}

:deep(.leaflet-control-zoom a:hover) {
  background: rgb(var(--eldra-accent-rgb) / 0.16) !important;
}

:deep(.eldra-leaflet-pin) {
  background: transparent !important;
  border: 0 !important;
}

:deep(.eldra-pin-tooltip) {
  background: rgb(var(--eldra-panel-rgb) / 0.92);
  border: 1px solid var(--eldra-border);
  border-radius: var(--eldra-radius);
  color: var(--eldra-text-strong);
  font-size: 12px;
  padding: 4px 10px;
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.3);
}

:deep(.eldra-pin-tooltip::before) {
  border-top-color: var(--eldra-border) !important;
}
</style>
