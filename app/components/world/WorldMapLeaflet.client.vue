<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import 'leaflet/dist/leaflet.css'
import type { LayerObject, SceneLayer, SceneModel } from '~/lib/eldra/scene'
import { clampRememberedZoom, computeCoverZoom, computeZoomFraction, parseRememberedMapView, pinReferenceZoom, shouldRefitOnResize } from './worldMapViewport'
import {
  extentFocusZoom,
  focusBoundsPaddingPx,
  pointFocusZoom,
  resolveObscuredInsets,
  workspaceShiftPx,
  type FocusInsets
} from './mapObjectFocus'
import { versionedTileUrlTemplate } from './mapTileUrlVersion'
import { buildMapPinSvgMarkup } from '~/lib/eldra/map-pin-render'
import type { MapPinArtworkAdjustment } from '~/lib/eldra/map-pin-styles'
import type { MeasureRenderModel } from '~/lib/eldra/map-measure'
import type { MapScale } from '~/lib/eldra/map-scale'
import { createAreaTemplateLayer, type AreaChange, type AreaRenderItem } from '~/lib/eldra/area-template-layer'
import { overlayRectFromGeometry, translateOverlayRect, type MapExtent, type OverlayRect } from '~/lib/eldra/image-overlay'
import { makeLabelHtml, nativeResolutionZoomFor, resolveLabelScaleFactor } from './mapLabelRender'
import {
  MOVE_LINE_HIT_RADIUS_PX,
  MOVE_POINT_HIT_RADIUS_PX,
  pinHitBox,
  pinHitPadding,
  pointInBox,
  canDragObject,
  distanceBetweenPoints,
  distanceToPolyline,
  hasExceededDragThreshold,
  hasRemoteAnchorChanged,
  hasRemotePolylineChanged,
  resolveHitDecision,
  translatePosition,
  translatePositions,
  type MoveCandidate,
  sortCandidatesByStackOrder,
  type MovableObjectKind
} from './mapObjectMove'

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
  // Layer stack -- which stack layer this pin renders in (resolved by the
  // page from the server's placement), the layer's rendering rank, and its
  // position within the layer (higher = on top).
  layerId?: string
  layerRank?: number
  layerLocked?: boolean
  orderInLayer?: number
}

// Layer stack -- every non-pin object this renderer draws is tagged, at
// resolve time, with where its layer sits in the stack.
type StackedObject = LayerObject & {
  stackLayerId: string
  stackRank: number
  stackLocked: boolean
  orderInLayer: number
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

// Text/Labels layer scaling/markup -- LABEL_ZOOM_TUNING, resolveLabelScaleFactor,
// nativeResolutionZoomFor, labelReferenceZoom, makeLabelHtml, labelHaloStyle,
// etc. now live in the pure, directly-unit-tested ./mapLabelRender module
// (Text/Labels rendering-bugs fix -- see that module's own header for the
// two confirmed defects fixed there: a reference zoom wrongly borrowed
// from Pins' own stretched zoom frame, and a halo technique that broke
// down once the shared scaleFactor made its radius large).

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
  selectedOverlayId?: string | null
  selectedTokenId?: string | null
  // Live-preview override for the Road currently open in the editor.
  // Read-only from this component's perspective -- never written back,
  // never persisted from here. Only applies to the Road matching
  // selectedRoadId; every other Road always renders its own persisted
  // style, unaffected.
  editingRoadStyle?: { color?: string; width?: number; opacity?: number; dashPattern?: string } | null
  buildMode?: boolean
  roadMode?: boolean
  // Universal Move tool -- true only while the Move tool itself is the
  // active Build tool (mirrors roadMode's own "this renderer needs to know
  // which specific tool is active, not just buildMode" precedent). Gates
  // whether a Pin/Label/Road's own rendered element gets a pointerdown
  // drag-start listener at all; see attachMoveDragHandlers.
  moveMode?: boolean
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
  // Mobile pass: sessionStorage key under which the last view the USER chose
  // is remembered and restored on the next mount instead of the automatic fit
  // (worldMapViewport.ts's mapViewMemoryKey). Absent = no memory, exactly as
  // before. View-only; never affects map coordinates or scene data.
  viewMemoryKey?: string | null
  // "Bring this object into view" -- set by the page when a Layers panel
  // object row is clicked. A NEW object (fresh `nonce`) per click, so
  // clicking the already-selected row refocuses it. View-only: never
  // alters selection, scene data or coordinates.
  focusRequest?: { kind: 'pin' | 'label' | 'road' | 'overlay' | 'token' | 'area-template'; objectId: string; nonce: number; highlight?: boolean } | null
  // Personal ruler / scale calibration. `measureMode` means a measuring tool
  // owns the map's clicks: a plain click or tap reports a point (a drag still
  // pans, the wheel/pinch still zooms) and nothing underneath -- pin, token,
  // road, overlay -- receives it. `measure` is what to draw: canonical points
  // and ready-made labels, converted to the screen here with this renderer's
  // own coordinate functions. Never persisted, never part of the scene.
  measureMode?: boolean
  measure?: MeasureRenderModel | null
  // Quick Overlays (Area Templates). The saved scale sizes them (their real-world
  // dimensions are the stored truth); the selected id shows handles; `areaDraft`
  // is the editor's unsaved preview. `pickMode` = the viewer is choosing where a
  // new one goes: a plain click reports a point and nothing underneath receives it.
  areaScale?: MapScale | null
  selectedAreaTemplateId?: string | null
  areaDraft?: AreaRenderItem | null
  pickMode?: boolean
}>()

// Named-tuple defineEmits syntax (this repo's own established convention --
// see e.g. AdminSectionRail.vue's `select: [key: string]`), not the legacy
// overloaded-call-signature style this previously used: three emits
// ('select-pin'/'select-road'/'select-label') share an identical `(id:
// string): void` shape, which the overload style triggers
// @typescript-eslint/unified-signatures on (signatures differing only in
// their literal first-arg type should be one signature with a union type)
// -- a genuinely new lint finding once 'select-label' became the third such
// overload, not just cosmetic. The named-tuple style has no overloaded call
// signatures at all, so the rule does not apply, with no change to any
// `emit(...)` call site.
const emit = defineEmits<{
  // Universal Move tool -- the optional `options.force` second argument
  // lets startMoveGesture's "preferred-but-different-element" branch keep
  // an already-selected underlying object selected (never toggle it off)
  // when re-grabbing it at a point another, topmost object's DOM element
  // actually received the pointerdown on. Every other existing call site
  // (plain clicks) omits it, which is unchanged toggle-select behavior.
  'select-pin': [id: string, options?: { force?: boolean }]
  'select-road': [id: string, options?: { force?: boolean }]
  'select-label': [id: string, options?: { force?: boolean }]
  'select-overlay': [id: string, options?: { force?: boolean }]
  'select-token': [id: string]
  'select-area-template': [id: string]
  // One change per completed gesture (never mid-drag); real-world metres.
  'change-area-template': [id: string, change: AreaChange]
  'pick-point': [point: { x: number; y: number }]
  // The map's own extent in pin/object coordinate space (tiled: original
  // pixel size; untiled: image size). Overlays are authored in this space.
  'map-extent': [extent: { width: number; height: number }]
  // measureMode only: a click/tap at this canonical map coordinate, and the
  // pointer's current coordinate (null when it leaves the map).
  'measure-point': [point: { x: number; y: number }]
  'measure-hover': [point: { x: number; y: number } | null]
  'map-click': [coords: { x: number; y: number; nodeRef?: string | null; junctionRef?: RoadJunctionRef | null }]
  'map-double-click': [coords: { x: number; y: number; nodeRef?: string | null; junctionRef?: RoadJunctionRef | null }]
  // Universal Move tool -- fired once, on pointerup, only when the pointer
  // actually moved past the drag threshold (a plain click never reaches
  // this; see beginObjectDrag/endObjectDrag). Carries the FINAL, absolute,
  // already-resolved map-coordinate geometry -- never a delta -- so the
  // parent (which owns persistence) can write it straight through the
  // existing per-type endpoint with no further geometry math of its own.
  // Roads report every vertex (nodeRef/junctionRef already resolved to
  // concrete coordinates by this renderer, the only place that CAN resolve
  // them) since only this renderer knows how to walk that chain.
  'move-object': [
    payload:
      | { kind: 'pin' | 'label'; objectId: string; x: number; y: number }
      | { kind: 'road'; objectId: string; coordinates: Array<{ x: number; y: number }> }
      | { kind: 'overlay'; objectId: string; x: number; y: number }
      | { kind: 'token'; objectId: string; x: number; y: number }
  ]
  // Universal Move tool, overlapping objects -- fired instead of starting a
  // drag when a pointerdown's hit-test finds MULTIPLE eligible objects at
  // the same point and none of them is already selected (see
  // resolveHitDecision's 'ambiguous' case). clientX/clientY are raw
  // viewport coordinates (not map/container-relative) so the parent can
  // position a fixed-positioned chooser popover with no coordinate
  // translation of its own.
  'overlap-candidates': [payload: { candidates: MoveCandidate[]; clientX: number; clientY: number }]
  // A right-click (or the keyboard/long-press equivalent) on the map. `x`/`y`
  // are map coordinates from the renderer's own conversion, `snap` is the road
  // snap target at that point (if any), and `candidates` are EVERY object under
  // the pointer; the page decides which are eligible in the current mode.
  'context-menu': [payload: {
    clientX: number
    clientY: number
    x: number
    y: number
    snap: { x: number; y: number; nodeRef?: string; junctionRef?: RoadJunctionRef } | null
    candidates: MoveCandidate[]
    source: 'pointer' | 'keyboard'
  }]
  // Universal Move tool, remote-conflict handling -- fired instead of
  // 'move-object' when a drag was cancelled because the object it was
  // dragging changed or was deleted remotely WHILE the gesture was still
  // active (see checkActiveDragForRemoteConflict's own header). The
  // parent has already received a fresh authoritative render by the time
  // this arrives (this renderer's own resolvedPins/resolvedLabels/
  // resolvedRoads already reflect it); this is purely a "tell the user
  // why their drag just vanished" signal, not a request to resync data.
  'move-conflict': [payload: { kind: MovableObjectKind; objectId: string }]
}>()

const rootEl = ref<HTMLDivElement | null>(null)

let L: any = null
let map: any = null
let imageOverlay: any = null
let tileLayer: any = null
let markerLayer: any = null
let overlayLayer: any = null
let roadLayer: any = null
// Leaflet itself ships no type declarations this project depends on (no
// @types/leaflet, nothing bundled -- every other Leaflet-touching variable
// above is `any` for that reason), so labelLayer/the Label marker click
// handler below use a minimal, locally-declared shape covering exactly
// what this feature's own code calls, rather than widening the existing
// any-typed surface area further.
type LeafletLayerGroupLike = { clearLayers: () => void }
type LeafletMouseEventLike = { originalEvent?: { stopPropagation: () => void } | null }
// Universal Move tool -- the only two methods beginObjectDrag/
// handleObjectDragPointerMove ever call on a dragged Leaflet layer
// (L.Marker has setLatLng; L.Polyline has setLatLngs). `unknown`, not
// `any`, for the latlng argument itself -- callers always pass mapPointFor's
// own (unavoidably `any`, no @types/leaflet) return value, which is
// assignable to `unknown` with no cast needed.
type LeafletPositionableLayer = {
  setLatLng?: (latlng: unknown) => void
  setLatLngs?: (latlngs: unknown[]) => void
  setBounds?: (bounds: unknown) => void
}
type LeafletClickEvent = { originalEvent?: MouseEvent }
// Locate briefly rings the token it brought into view.
let locateHighlightId = ''
let locateHighlightTimer: ReturnType<typeof setTimeout> | null = null
const LOCATE_HIGHLIGHT_MS = 2200

function flashToken(objectId: string) {
  if (locateHighlightTimer) clearTimeout(locateHighlightTimer)
  locateHighlightId = objectId
  renderTokens()
  locateHighlightTimer = setTimeout(() => {
    locateHighlightId = ''
    locateHighlightTimer = null
    renderTokens()
  }, LOCATE_HIGHLIGHT_MS)
}
let tokenLayer: LeafletLayerGroupLike | null = null
// Quick Overlays: drawing and gestures live in app/lib/eldra/area-template-layer.ts.
let areaLayer: ReturnType<typeof createAreaTemplateLayer> | null = null
let labelLayer: LeafletLayerGroupLike | null = null
let roadRubberBandLine: any = null
let roadDraftLastVertex: any = null
let roadSnapHighlightMarker: any = null
let currentBounds: any = null
let mapExtent: MapExtent | null = null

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

// Layer stack. `scene.layers` is ordered BOTTOM -> TOP, so a layer's array
// index is its rendering rank. Several layers may hold the same content
// type; every resolved* list below flattens ALL layers of its type and tags
// each object with its own layer's rank/lock, which is what the Leaflet
// panes, the overlap chooser and the Move lock gate all read.
function layerMatches(layer: SceneLayer, contentType: string) {
  const id = String(layer?.id || '').trim().toLowerCase()
  const type = String(layer?.type || '').trim().toLowerCase()
  const content = String(layer?.contentType || '').trim().toLowerCase()
  return content === contentType || id === contentType || type === contentType
}

function layersOfType(contentType: string) {
  const out: Array<{ layer: SceneLayer; rank: number }> = []
  inputLayers.value.forEach((layer, rank) => {
    if (layerMatches(layer, contentType)) out.push({ layer, rank })
  })
  return out
}

function collectStackedObjects(contentType: string, objectType: string): StackedObject[] {
  const out: StackedObject[] = []
  for (const { layer, rank } of layersOfType(contentType)) {
    if (layer.visible === false || !Array.isArray(layer.objects)) continue
    layer.objects.forEach((object, index) => {
      if (object?.visible === false) return
      if (String(object?.objectType || '').trim().toLowerCase() !== objectType) return
      out.push({
        ...object,
        stackLayerId: String(layer.id),
        stackRank: rank,
        stackLocked: layer.locked === true,
        orderInLayer: index,
      })
    })
  }
  return out
}

const resolvedPins = computed<Pin[]>(() => {
  const pinLayers = layersOfType('pins')

  if (!pinLayers.length) {
    return props.pins || []
  }

  const out: Pin[] = []

  for (const { layer, rank } of pinLayers) {
    if (layer.visible === false) continue

    if (Array.isArray(layer.objects)) {
      layer.objects.forEach((object, index) => {
        if (object?.visible === false || String(object?.objectType || '').trim().toLowerCase() !== 'pin') return
        const coordinates = object.geometry?.coordinates
        const x = typeof coordinates?.x === 'number' ? coordinates.x : Number(coordinates?.[0] ?? 0)
        const y = typeof coordinates?.y === 'number' ? coordinates.y : Number(coordinates?.[1] ?? 0)

        out.push({
          id: String(object.objectId),
          title: String(object.properties?.title || object.name || ''),
          x,
          y,
          color: object.style?.color ?? null,
          pinType: object.properties?.pinType ?? null,
          icon: object.style?.icon ?? null,
          // Custom Marker Artwork pass -- this IS the renderer's actual
          // live input (index.vue's pinLayerObjects/scene.layers watch).
          artworkFileId: object.style?.artworkFileId ?? null,
          artworkAdjustment: object.style?.artworkAdjustment ?? null,
          layerId: String(layer.id),
          layerRank: rank,
          layerLocked: layer.locked === true,
          orderInLayer: index,
        })
      })
      continue
    }

    // Legacy `data.pins` compatibility branch (see CLAUDE.md Technical
    // Debt -- unreachable from the current caller, intentionally kept).
    const candidate = layer?.data?.pins ?? layer?.data
    if (Array.isArray(candidate)) out.push(...(candidate as Pin[]))
  }

  return out
})

const resolvedImageOverlays = computed<StackedObject[]>(() => collectStackedObjects('image-overlays', 'image-overlay'))

const resolvedRoads = computed<StackedObject[]>(() => collectStackedObjects('roads', 'road'))

const resolvedLabels = computed<StackedObject[]>(() => collectStackedObjects('labels', 'label'))
const resolvedTokens = computed<StackedObject[]>(() => collectStackedObjects('tokens', 'token'))
const resolvedAreaTemplates = computed<StackedObject[]>(() => collectStackedObjects('effects', 'area-template'))

// ---- Real stacking across Leaflet panes ----------------------------------
// One Leaflet pane per stack layer, z-indexed by the layer's rank and given
// the layer's opacity. Every object's Leaflet layer is created INTO its own
// layer's pane (the `pane` option), so the panel order is the actual
// paint order across object types -- there is no hardcoded type stacking.
// Vector layers (roads) in a custom pane automatically get their own SVG
// renderer for that pane. The stack panes sit at z-index 100+rank; the
// default overlay/marker/tooltip/popup panes (drafts, selection
// highlights, tooltips) are raised above all of them -- see the styles.
const STACK_PANE_Z_BASE = 100

function stackPaneName(layerId: string) {
  return `eldra-layer-${layerId}`
}

function ensureStackPanes() {
  if (!map) return
  inputLayers.value.forEach((layer, rank) => {
    const name = stackPaneName(String(layer.id))
    let pane = map.getPane(name)
    if (!pane) {
      pane = map.createPane(name)
      pane.classList.add('eldra-stack-pane')
    }
    pane.style.zIndex = String(STACK_PANE_Z_BASE + rank)
    const opacity = Number(layer.opacity)
    pane.style.opacity = Number.isFinite(opacity) ? String(Math.max(0, Math.min(1, opacity))) : '1'
  })
}

// Falls back to Leaflet's default pane (undefined) for an object whose
// layer is unknown, so a malformed input still renders rather than vanishing.
function paneFor(layerId: string | undefined) {
  if (!layerId || !map) return undefined
  return map.getPane(stackPaneName(layerId)) ? stackPaneName(layerId) : undefined
}

// Marker z-index inside a pane is `pixelY + zIndexOffset`; a per-object
// offset this large makes the authored within-layer order win over latitude.
const WITHIN_LAYER_Z_STEP = 100000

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

// Pins use the same stored-coordinate -> map-position conversion as every
// other object (mapPointFor): one function, so the marker a pin is drawn at
// and any camera movement toward it can never disagree.
function pinToLatLng(pin: Pin) {
  return mapPointFor({ x: Number(pin.x), y: Number(pin.y) })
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

// The exact inverse of mapPointFor -- was previously duplicated inline in
// BOTH the 'click' and 'dblclick' map handlers below; the Universal Move
// tool needs this same conversion for every pointermove during a drag, so
// it is now one shared function instead of a third copy.
function coordsFromLatLng(latlng: { lat: number; lng: number }): { x: number; y: number } {
  const scale = mapCoordinateScale()
  const { lat, lng } = latlng
  return {
    x: usingTiles() ? lng * scale : lng,
    y: usingTiles() ? -lat * scale : lat,
  }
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

  // The ruler draws above every marker but never takes a pointer event.
  map.createPane('eldraMeasure')
  const measurePane = map.getPane('eldraMeasure')
  if (measurePane) {
    measurePane.style.zIndex = '640'
    measurePane.style.pointerEvents = 'none'
  }
  map.on('mouseout', () => {
    if (props.measureMode) emit('measure-hover', null)
  })

  map.on('click', (e: any) => {
    if (props.pickMode) {
      emit('pick-point', coordsFromLatLng(e.latlng))
      return
    }
    if (props.measureMode) {
      emit('measure-point', coordsFromLatLng(e.latlng))
      return
    }
    if (!props.buildMode) return
    const snapTarget = props.roadMode ? findNearbySnapTarget(e.latlng) : null

    emit('map-click', snapTarget ? snapTargetToCoords(snapTarget) : coordsFromLatLng(e.latlng))
  })

  map.on('dblclick', (e: any) => {
    if (!props.roadMode) return

    e.originalEvent?.preventDefault?.()
    const snapTarget = findNearbySnapTarget(e.latlng)

    emit('map-double-click', snapTarget ? snapTargetToCoords(snapTarget) : coordsFromLatLng(e.latlng))
  })

  map.on('mousemove', (e: any) => {
    if (props.measureMode) emit('measure-hover', coordsFromLatLng(e.latlng))
    updateRoadRubberBand(e.latlng)
    updateRoadSnapHighlight(e.latlng)
  })

  // Re-derive on-screen size for zoom-scaled objects (roads, pins) when
  // zoom settles -- authoring size never changes, only display size.
  map.on('zoomend', () => {
    renderMeasure()
    renderRoads()
    renderPins()
    renderLabels()
    renderTokens()
    // Inset padding is constant in screen pixels, so its size in map
    // units changes with zoom.
    if (hasViewportInsets() || focusPaddingOverride) applyMaxBounds()
  })

  // The user taking over (dragging, or any zoom after the focus move has
  // settled) ends the focus-only edge padding.
  map.on('dragstart zoomstart', () => {
    if (Date.now() < focusPaddingSettleUntil || !focusPaddingOverride) return
    focusPaddingOverride = null
    // The padded bounds are still installed on the map; put the ordinary ones
    // back once this gesture ends (not mid-drag, which would fight the user's
    // hand), so a focus never leaves the bounds loosened.
    map.once('moveend', () => applyMaxBounds())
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
    rememberView()
  })

  markerLayer = L.layerGroup().addTo(map)
}

// ---- personal ruler / calibration drawing ---------------------------------------
// Everything here is derived from `props.measure` (canonical points); the
// Leaflet objects are rebuilt from it and discarded, never stored. Line weights
// and label sizes are screen pixels, so they stay readable at every zoom; a
// segment label is dropped when its segment is too short on screen to hold it
// (the total always stays). No animation, so reduced-motion needs no special case.
let measureLayer: any = null

const MEASURE_LABEL_MIN_SEGMENT_PX = 64

function measureLabelIcon(text: string, className: string) {
  const safe = text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string))
  return L.divIcon({
    className: 'eldra-measure-icon',
    html: `<span class="eldra-measure-label ${className}">${safe}</span>`,
    iconSize: [0, 0]
  })
}

function renderMeasure() {
  if (!L || !map) return
  if (measureLayer) {
    map.removeLayer(measureLayer)
    measureLayer = null
  }
  const model = props.measure
  if (!model || !model.points.length) return

  const path = model.preview ? [...model.points, model.preview] : [...model.points]
  const latlngs = path.map((point) => mapPointFor(point))
  const calibrating = model.kind === 'calibration'
  const color = calibrating ? '#5fd3ff' : '#ffd166'
  measureLayer = L.layerGroup().addTo(map)
  const options = { pane: 'eldraMeasure', interactive: false, ...LINE_RENDER_QUALITY }

  if (latlngs.length >= 2) {
    // Dark casing under a bright core keeps the line legible on any artwork.
    L.polyline(latlngs, { ...options, color: '#05080c', weight: 7, opacity: 0.85 }).addTo(measureLayer)
    L.polyline(latlngs.slice(0, model.points.length), { ...options, color, weight: 3, opacity: 1 }).addTo(measureLayer)
    if (model.preview) {
      L.polyline(latlngs.slice(model.points.length - 1), { ...options, color, weight: 3, opacity: 0.85, dashArray: '2 7' }).addTo(measureLayer)
    }
  }

  model.points.forEach((_, index) => {
    L.marker(latlngs[index], {
      pane: 'eldraMeasure',
      interactive: false,
      keyboard: false,
      icon: L.divIcon({
        className: 'eldra-measure-icon',
        html: `<span class="eldra-measure-dot ${calibrating ? 'eldra-measure-dot-calibration' : ''}">${index === 0 ? 'A' : 'B'}</span>`,
        iconSize: [0, 0]
      })
    }).addTo(measureLayer)
  })

  // Segment labels at midpoints, only where the segment is long enough on screen.
  const segmentCount = path.length - 1
  if (segmentCount > 1) {
    for (let index = 0; index < segmentCount; index += 1) {
      const text = model.segmentLabels[index]
      if (!text) continue
      const a = map.latLngToContainerPoint(latlngs[index])
      const b = map.latLngToContainerPoint(latlngs[index + 1])
      if (Math.hypot(b.x - a.x, b.y - a.y) < MEASURE_LABEL_MIN_SEGMENT_PX) continue
      const mid = L.latLng((latlngs[index].lat + latlngs[index + 1].lat) / 2, (latlngs[index].lng + latlngs[index + 1].lng) / 2)
      L.marker(mid, { pane: 'eldraMeasure', interactive: false, keyboard: false, icon: measureLabelIcon(text, 'eldra-measure-label-segment') }).addTo(measureLayer)
    }
  }
  // The total (or the single segment's length) rides at the end of the path.
  if (model.totalLabel) {
    L.marker(latlngs[latlngs.length - 1], { pane: 'eldraMeasure', interactive: false, keyboard: false, icon: measureLabelIcon(model.totalLabel, 'eldra-measure-label-total') }).addTo(measureLayer)
  }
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

  if (tokenLayer && map) {
    map.removeLayer(tokenLayer)
    tokenLayer = null
  }

  areaLayer?.clear()

  if (tileLayer && map) {
    map.removeLayer(tileLayer)
    tileLayer = null
  }
}

// ---------------------------------------------------------------------------
// Universal Move tool
//
// ONE shared pointer-drag controller for every movable object type (Pin,
// Label, Road -- see mapObjectMove.ts's own header for why Image Overlays
// are excluded). A pointerdown on an eligible object's own rendered DOM
// element (`marker.getElement()`/`polyline.getElement()` -- both exist on
// every Leaflet Marker/Path layer, confirmed in leaflet-src.js, no plugin
// needed) starts tracking; pointermove previews by mutating that SAME
// Leaflet layer directly (`setLatLng`/`setLatLngs` -- cheap, incremental,
// does not recreate the DOM element, so pointer capture survives);
// pointerup commits. Nothing is written to the Scene Graph or persisted
// until release -- see commitObjectDrag.
//
// Native Pointer Events (not mouse/touch separately) unify mouse, touch,
// and pen in one event stream and support explicit capture
// (setPointerCapture) -- "use pointer capture where supported" directly,
// rather than leaning on Leaflet's own Marker `draggable` option (which
// only exists for Markers, not Polylines, and would mean two different
// drag mechanisms for Pins/Labels vs. Roads instead of one shared one).
//
// map.dragging.disable()/.enable() is called explicitly on every
// start/end path (not relied upon implicitly via event propagation
// quirks) -- see endObjectDrag, the single function every exit path
// (commit, cancel, pointercancel, Escape, tool-switch-away, unmount) funnels
// through, so panning is restored exactly once per gesture no matter how it
// ends.
type ActiveObjectDrag = {
  kind: MovableObjectKind
  objectId: string
  pointerId: number
  element: HTMLElement
  layer: LeafletPositionableLayer
  startClientX: number
  startClientY: number
  startMapPoint: { x: number; y: number }
  moved: boolean
  // Pin/Label: the object's own anchor at drag start. Road: every vertex's
  // RESOLVED position at drag start (nodeRef/junctionRef already walked --
  // see resolveRoadCoordinateXY -- since only this renderer can do that).
  // A fixed snapshot, never re-derived mid-drag, so repeated pointermoves
  // cannot compound rounding drift (every preview frame computes snapshot
  // + delta from scratch, not snapshot + delta + delta + ...).
  basePosition?: { x: number; y: number }
  basePositions?: Array<{ x: number; y: number } | null>
  baseSize?: { width: number; height: number }
  // Set when this gesture began on an already-selected target that other
  // objects (including an image overlay) also sit under. A plain tap -- no
  // movement -- then opens the overlap chooser so the underlying object can
  // be picked, instead of toggling the selection off.
  tapChooser?: MoveCandidate[]
  tapChooserPoint?: { clientX: number; clientY: number }
}

// Snapshot of an object's geometry at drag start (see ActiveObjectDrag).
type DragBase = {
  basePosition?: { x: number; y: number }
  basePositions?: Array<{ x: number; y: number } | null>
  // Overlay only: its fixed size -- a drag translates, never resizes.
  baseSize?: { width: number; height: number }
}

let activeObjectDrag: ActiveObjectDrag | null = null

// Overlapping objects, "usable on the next gesture" fix: every movable
// object currently rendered registers its own element/layer/base here,
// keyed `${kind}:${objectId}`, regardless of which object's element a
// future pointerdown physically lands on. startMoveGesture resolves WHICH
// object to drag first (resolveHitDecision), then looks up and drags
// THAT object's own registered entry -- never the firing element's own
// element/layer/base, which would only be correct for the 'single' case.
// Without this, re-grabbing an already-chosen underlying object (the
// 'preferred' case) could only ever re-select it -- the SAME topmost
// element keeps receiving the native pointerdown at that screen point, so
// a "fresh gesture" could never actually reach a different element to
// drag from. Rebuilt by each render function alongside its own
// clearLayers() (skipped, like the render itself, while that kind's own
// drag is active -- see the early-return guards below).
const moveTargets = new Map<string, {
  element: HTMLElement
  layer: LeafletPositionableLayer
  base: DragBase
}>()

function moveTargetKey(kind: MovableObjectKind, objectId: string): string {
  return `${kind}:${objectId}`
}

function registerMoveTarget(
  kind: MovableObjectKind,
  objectId: string,
  element: HTMLElement,
  layer: LeafletPositionableLayer,
  base: DragBase
) {
  moveTargets.set(moveTargetKey(kind, objectId), { element, layer, base })
}

function clearMoveTargetsForKind(kind: MovableObjectKind) {
  const prefix = `${kind}:`
  for (const key of Array.from(moveTargets.keys())) {
    if (key.startsWith(prefix)) moveTargets.delete(key)
  }
}

// Set on every pointerup this controller handles (both a plain click and a
// real drag release) and checked at the top of the PRE-EXISTING native
// 'click' handlers (marker.on('click', ...)/polyline.on('click', ...)) --
// this renderer now owns click-vs-drag detection itself whenever the Move
// tool is active, so the browser's own (unreliable, implementation-
// dependent) post-drag click suppression is never relied upon. A short,
// fixed window is enough to swallow the one synthetic click that may follow
// this SAME gesture's pointerup; it is not a general cooldown.
let suppressNextClickUntil = 0
const SUPPRESS_CLICK_WINDOW_MS = 400

function shouldSuppressClick(): boolean {
  return Date.now() < suppressNextClickUntil
}

function armClickSuppression() {
  suppressNextClickUntil = Date.now() + SUPPRESS_CLICK_WINDOW_MS
}

// Every exit path for a drag gesture funnels through here exactly once --
// releases pointer capture, detaches the move/up/cancel listeners this
// SAME beginObjectDrag attached, and unconditionally restores map panning.
function endObjectDrag() {
  const drag = activeObjectDrag
  if (!drag) return

  if (typeof drag.element.releasePointerCapture === 'function') {
    try {
      drag.element.releasePointerCapture(drag.pointerId)
    } catch {
      // Already released (e.g. by a pointercancel) -- nothing to do.
    }
  }

  drag.element.removeEventListener('pointermove', handleObjectDragPointerMove)
  drag.element.removeEventListener('pointerup', handleObjectDragPointerUp)
  drag.element.removeEventListener('pointercancel', handleObjectDragPointerCancel)

  activeObjectDrag = null
  if (map) map.dragging.enable()
}

// Restores the dragged layer's own on-screen position to its pre-drag
// snapshot -- used by both Escape-cancel and pointercancel (this module's
// documented, consistent behavior for lost pointer capture: cancel and
// restore, never try to guess/resume). Never touches the Scene Graph --
// nothing was ever written there mid-drag, so there is nothing to revert
// server-side either.
function restoreObjectDragPreview(drag: ActiveObjectDrag) {
  if (drag.kind === 'road') {
    const positions = drag.basePositions || []
    drag.layer.setLatLngs?.(positions.filter((p) => p != null).map((p) => mapPointFor(p)))
    return
  }

  if (drag.kind === 'overlay' && drag.basePosition && drag.baseSize) {
    drag.layer.setBounds?.(boundsForOverlayRect({ ...drag.basePosition, ...drag.baseSize }))
    return
  }

  if (drag.basePosition) {
    drag.layer.setLatLng?.(mapPointFor(drag.basePosition))
  }
}

function cancelObjectDrag() {
  const drag = activeObjectDrag
  if (!drag) return

  restoreObjectDragPreview(drag)
  endObjectDrag()

  if (drag.kind === 'pin') renderPins()
  if (drag.kind === 'label') renderLabels()
  if (drag.kind === 'road') renderRoads()
  if (drag.kind === 'overlay') renderImageOverlays()
  if (drag.kind === 'token') renderTokens()
}

function pointerEventMapPoint(e: PointerEvent): { x: number; y: number } {
  return coordsFromLatLng(map.mouseEventToLatLng(e))
}

function handleObjectDragPointerMove(e: PointerEvent) {
  const drag = activeObjectDrag
  if (!drag || e.pointerId !== drag.pointerId) return

  if (!drag.moved) {
    const exceeded = hasExceededDragThreshold(e.clientX - drag.startClientX, e.clientY - drag.startClientY)
    if (!exceeded) return
    drag.moved = true
  }

  e.preventDefault()
  const current = pointerEventMapPoint(e)
  const dx = current.x - drag.startMapPoint.x
  const dy = current.y - drag.startMapPoint.y

  if (drag.kind === 'road') {
    const translated = translatePositions(drag.basePositions || [], dx, dy)
    drag.layer.setLatLngs?.(translated.map((p) => mapPointFor(p)))
    return
  }

  if (drag.kind === 'overlay' && drag.basePosition && drag.baseSize) {
    // Translate only: the size is the fixed drag-start snapshot.
    const moved = translateOverlayRect({ ...drag.basePosition, ...drag.baseSize }, dx, dy)
    drag.layer.setBounds?.(boundsForOverlayRect(moved))
    return
  }

  if (drag.basePosition) {
    drag.layer.setLatLng?.(mapPointFor(translatePosition(drag.basePosition, dx, dy)))
  }
}

function handleObjectDragPointerUp(e: PointerEvent) {
  const drag = activeObjectDrag
  if (!drag || e.pointerId !== drag.pointerId) return

  armClickSuppression()

  if (!drag.moved) {
    // A plain click/tap -- no geometry write, just the ordinary
    // click-to-select path (toggling included), reusing the EXACT same
    // emits the native 'click' handlers already use for Select tool.
    endObjectDrag()
    if (drag.tapChooser && drag.tapChooserPoint) {
      emit('overlap-candidates', { candidates: drag.tapChooser, ...drag.tapChooserPoint })
      return
    }
    if (drag.kind === 'pin') emit('select-pin', drag.objectId)
    if (drag.kind === 'label') emit('select-label', drag.objectId)
    if (drag.kind === 'road') emit('select-road', drag.objectId)
    if (drag.kind === 'overlay') emit('select-overlay', drag.objectId)
    if (drag.kind === 'token') emit('select-token', drag.objectId)
    return
  }

  const current = pointerEventMapPoint(e)
  const dx = current.x - drag.startMapPoint.x
  const dy = current.y - drag.startMapPoint.y

  if (drag.kind === 'road') {
    const coordinates = translatePositions(drag.basePositions || [], dx, dy)
    endObjectDrag()
    emit('move-object', { kind: 'road', objectId: drag.objectId, coordinates })
    return
  }

  if (drag.basePosition) {
    const final = translatePosition(drag.basePosition, dx, dy)
    endObjectDrag()
    emit('move-object', { kind: drag.kind as 'pin' | 'label' | 'overlay' | 'token', objectId: drag.objectId, x: final.x, y: final.y })
    return
  }

  endObjectDrag()
}

// Lost capture / browser-initiated cancellation (e.g. a touch gesture the
// OS decided was a scroll instead) -- this module's documented, consistent
// behavior is the SAME as Escape: cancel and restore, never silently commit
// a possibly-incomplete gesture.
function handleObjectDragPointerCancel(e: PointerEvent) {
  const drag = activeObjectDrag
  if (!drag || e.pointerId !== drag.pointerId) return
  cancelObjectDrag()
}

function beginObjectDrag(
  kind: MovableObjectKind,
  objectId: string,
  element: HTMLElement,
  layer: LeafletPositionableLayer,
  nativeEvent: PointerEvent,
  base: DragBase
) {
  if (!map) return

  // Only one gesture at a time -- a second pointerdown while one is already
  // active (e.g. a second finger) is ignored outright rather than stealing
  // the first gesture's tracking.
  if (activeObjectDrag) return

  nativeEvent.stopPropagation()
  map.dragging.disable()

  if (typeof element.setPointerCapture === 'function') {
    try {
      element.setPointerCapture(nativeEvent.pointerId)
    } catch {
      // Unsupported/already captured elsewhere -- the window-less
      // element-scoped listeners below still work for an ordinary,
      // uninterrupted gesture; only the "pointer leaves the element"
      // edge case degrades, not the core interaction.
    }
  }

  activeObjectDrag = {
    kind,
    objectId,
    pointerId: nativeEvent.pointerId,
    element,
    layer,
    startClientX: nativeEvent.clientX,
    startClientY: nativeEvent.clientY,
    startMapPoint: pointerEventMapPoint(nativeEvent),
    moved: false,
    ...base,
  }

  element.addEventListener('pointermove', handleObjectDragPointerMove)
  element.addEventListener('pointerup', handleObjectDragPointerUp)
  element.addEventListener('pointercancel', handleObjectDragPointerCancel)
}

// Overlapping objects: every CURRENTLY RENDERED (i.e. already
// visible-layer-and-object, never hidden -- see resolvedPins/
// resolvedLabels/resolvedRoads's own visibility filtering, reused here
// as-is) candidate whose on-screen hit area covers `containerPoint`. Pure
// screen-pixel hit-testing; the actual decision (single/preferred/
// ambiguous/none) is resolveHitDecision's job, not this function's.
const AREA_OUTLINE_HIT_PX = 12

function findMovableHitCandidates(containerPoint: { x: number; y: number }, forContextMenu = false, touch = false): MoveCandidate[] {
  const candidates: MoveCandidate[] = []

  // A pin is hit by its VISIBLE marker (head to tip), not by a circle around its
  // anchor: the anchor is the tip, so a circle left the head -- the biggest part
  // of the marker, and what a viewer aims at -- outside the target. Padding makes
  // it comfortable to hit; a point only inside the padding loses to a pin whose
  // marker it is actually on.
  const pinSize = pinMarkerSize()
  const pad = pinHitPadding(touch)
  const pinHits: Array<{ candidate: MoveCandidate, inside: boolean }> = []
  for (const pin of resolvedPins.value || []) {
    const tip = map.latLngToContainerPoint(pinToLatLng(pin))
    const box = pinHitBox(tip, pinSize, pad)
    if (!pointInBox(containerPoint, box)) continue
    const inside = pointInBox(containerPoint, pinHitBox(tip, pinSize, 0))
    const centre = { x: tip.x, y: tip.y - pinSize.height / 2 }
    pinHits.push({ inside, candidate: { kind: 'pin', objectId: String(pin.id), label: pin.title || 'Pin', distancePx: distanceBetweenPoints(containerPoint, centre), stackRank: pin.layerRank } })
  }
  const pinsOnMarker = pinHits.some(hit => hit.inside)
  for (const hit of pinHits) if (!pinsOnMarker || hit.inside) candidates.push(hit.candidate)

  for (const labelObject of resolvedLabels.value || []) {
    const coordinates = labelObject.geometry?.coordinates
    const x = Number(coordinates?.x)
    const y = Number(coordinates?.y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue

    const point = map.latLngToContainerPoint(mapPointFor({ x, y }))
    const distancePx = distanceBetweenPoints(containerPoint, point)
    if (distancePx <= MOVE_POINT_HIT_RADIUS_PX) {
      const text = String(labelObject.properties?.text || '').split('\n')[0] || 'Label'
      candidates.push({ kind: 'label', objectId: String(labelObject.objectId), label: text, distancePx, stackRank: labelObject.stackRank })
    }
  }

  for (const roadObject of resolvedRoads.value || []) {
    if (roadObject?.properties?.isDraft === true) continue

    const coordinates = Array.isArray(roadObject.geometry?.coordinates) ? roadObject.geometry.coordinates : []
    const positions = coordinates
      .map((coordinate) => resolveRoadCoordinateXY(coordinate))
      .filter((position) => position != null)
      .map((position) => map.latLngToContainerPoint(mapPointFor(position)))

    const distancePx = distanceToPolyline(containerPoint, positions)
    if (distancePx <= MOVE_LINE_HIT_RADIUS_PX) {
      const name = String(roadObject.name || roadObject.properties?.name || 'Road')
      candidates.push({ kind: 'road', objectId: String(roadObject.objectId), label: name, distancePx, stackRank: roadObject.stackRank })
    }
  }

  // The SELECTED overlay is always a candidate wherever the pointer is
  // inside its rect, even with a pin/label/road under the pointer. It is
  // the current selection, so resolveHitDecision prefers it (drag it); a
  // tap there opens the chooser (see tapChooser) so an underlying object
  // can be picked, which then becomes the preferred target. Unselected
  // overlays are never candidates, so a large overlay can't swallow panning
  // or clicks meant for other objects.
  // (Only when it is actually draggable -- a locked layer registers no target.)
  if (props.selectedOverlayId && (forContextMenu || moveTargets.has(moveTargetKey('overlay', String(props.selectedOverlayId))))) {
    const overlayObject = (resolvedImageOverlays.value || []).find(
      (o) => String(o.objectId) === String(props.selectedOverlayId)
    )
    const rect = overlayObject ? overlayRectOf(overlayObject) : null
    if (overlayObject && rect) {
      const pointer = coordsFromLatLng(map.containerPointToLatLng(containerPoint))
      if (pointer.x >= rect.x && pointer.x <= rect.x + rect.width && pointer.y >= rect.y && pointer.y <= rect.y + rect.height) {
        candidates.push({
          kind: 'overlay',
          objectId: String(overlayObject.objectId),
          label: String(overlayObject.name || overlayObject.properties?.name || 'Image overlay'),
          distancePx: 0,
          stackRank: overlayObject.stackRank,
        })
      }
    }
  }

  for (const token of resolvedTokens.value || []) {
    const position = tokenPosition(token)
    if (!position) continue
    const distancePx = distanceBetweenPoints(containerPoint, map.latLngToContainerPoint(mapPointFor(position)))
    if (distancePx <= Math.max(MOVE_POINT_HIT_RADIUS_PX, tokenPixelSize(token) / 2)) {
      candidates.push({ kind: 'token', objectId: String(token.objectId), label: String(token.name || 'Token'), distancePx, stackRank: token.stackRank })
    }
  }

  // Quick Overlays answer a right-click only on their OUTLINE (never their
  // interior), so a big effect never hides what is under it.
  if (forContextMenu && areaLayer) {
    for (const hit of areaLayer.outlineCandidates(containerPoint, AREA_OUTLINE_HIT_PX)) {
      candidates.push({ kind: 'area-template', objectId: hit.id, label: hit.label, distancePx: hit.distancePx, stackRank: hit.stackRank })
    }
  }

  // Outside the Move tool only pins and tokens respond to a click, so only
  // they are offered.
  return props.moveMode || forContextMenu ? candidates : candidates.filter((candidate) => candidate.kind === 'pin' || candidate.kind === 'token')
}

// Whichever single movable object is currently selected, any kind -- the
// three selectedXId props are mutually exclusive by construction (see
// selectPin/selectLabel/selectRoad in index.vue, each clearing the other
// two's selection), so checking all three here (rather than requiring
// each call site to know its own kind's selectedId prop) is what lets
// resolveHitDecision's 'preferred' case work across kinds, e.g. a Label
// already selected underneath a Road/Pin cluster.
function currentSelection(): { kind: MovableObjectKind; objectId: string } | null {
  if (props.selectedPinId) return { kind: 'pin', objectId: String(props.selectedPinId) }
  if (props.selectedLabelId) return { kind: 'label', objectId: String(props.selectedLabelId) }
  if (props.selectedRoadId) return { kind: 'road', objectId: String(props.selectedRoadId) }
  if (props.selectedOverlayId) return { kind: 'overlay', objectId: String(props.selectedOverlayId) }
  if (props.selectedTokenId) return { kind: 'token', objectId: String(props.selectedTokenId) }
  return null
}

// The single pointerdown entry point for every movable object type's own
// rendered element (attached conditionally in renderPins/renderLabels/
// renderRoads). Runs the overlap decision FIRST, every time, rather than
// trusting "this element received the event" -- a topmost Label visually
// covering a Pin would otherwise always win, which is exactly the problem
// section 4 of this feature exists to solve. `kind`/`objectId` here are
// only the ELEMENT THAT RECEIVED THE EVENT's own identity, used solely to
// detect whether the resolved target is that same object (the common,
// unambiguous case) -- the actual drag always begins from the resolved
// TARGET's own registered element/layer/base (via moveTargets), never
// from this pointerdown's own element/layer, since those two can differ
// (the 'preferred' case).
function startMoveGesture(kind: MovableObjectKind, objectId: string, nativeEvent: PointerEvent) {
  if (!map) return
  // Only the primary button (or a touch/pen contact) grabs an object; a
  // right-click opens the context menu and never starts a drag.
  if (nativeEvent.button > 0) return

  const containerPoint = map.mouseEventToContainerPoint(nativeEvent)
  const candidates = findMovableHitCandidates(containerPoint)
  // A selection that cannot be dragged (a pin in Play mode, someone else's
  // token) must not be "preferred" over the token being grabbed.
  const selection = currentSelection()
  const draggable = selection && moveTargets.has(moveTargetKey(selection.kind, selection.objectId))
  const decision = resolveHitDecision(candidates, props.moveMode || draggable ? selection : null)

  if (decision.decision === 'ambiguous') {
    nativeEvent.stopPropagation()
    nativeEvent.preventDefault()
    emit('overlap-candidates', {
      candidates: decision.candidates,
      clientX: nativeEvent.clientX,
      clientY: nativeEvent.clientY,
    })
    return
  }

  if (decision.decision === 'none') return

  const target = decision.candidate
  // Quick Overlays have their own handles; they are never Move-tool drag targets.
  if (target.kind === 'area-template') return
  const registered = moveTargets.get(moveTargetKey(target.kind, target.objectId))
  if (!registered) return

  nativeEvent.stopPropagation()

  // Only when the resolved target differs from the element this
  // pointerdown physically landed on (the 'preferred' case: re-grabbing
  // an already-chosen underlying object through a topmost one) -- keep
  // the rest of the UI (selection highlight, open editor panel) in sync
  // with what's actually about to move. `force: true` because the target
  // may already BE the current selection (that is exactly what
  // 'preferred' means); a plain toggle-select would wrongly deselect it.
  if (target.kind !== kind || target.objectId !== objectId) {
    armClickSuppression()
    if (target.kind === 'pin') emit('select-pin', target.objectId, { force: true })
    if (target.kind === 'label') emit('select-label', target.objectId, { force: true })
    if (target.kind === 'road') emit('select-road', target.objectId, { force: true })
    if (target.kind === 'overlay') emit('select-overlay', target.objectId, { force: true })
    if (target.kind === 'token') emit('select-token', target.objectId)
  }

  // Begins the drag on THIS SAME gesture, using the target's own
  // registered element/layer/base -- no second "fresh gesture" is
  // required, and re-grabbing an underlying object at the same ambiguous
  // point can never get permanently stuck re-selecting it instead of
  // moving it.
  beginObjectDrag(target.kind, target.objectId, registered.element, registered.layer, nativeEvent, registered.base)

  if (
    activeObjectDrag
    && decision.decision === 'preferred'
    && candidates.length > 1
    && candidates.some((candidate) => candidate.kind === 'overlay')
  ) {
    activeObjectDrag.tapChooser = sortCandidatesByStackOrder(candidates)
    activeObjectDrag.tapChooserPoint = { clientX: nativeEvent.clientX, clientY: nativeEvent.clientY }
  }
}

// Mid-drag remote-conflict detection. While a drag is active, this
// renderer deliberately SUPPRESSES rebuilding the dragged object's own
// layer (see the early-return guards in renderPins/renderLabels/
// renderRoads) so a full re-render can't destroy the DOM element pointer
// capture is attached to. But resolvedPins/resolvedLabels/resolvedRoads
// themselves are plain computeds over props, unaffected by that guard --
// and nothing in THIS component's own code touches that data mid-drag
// (the optimistic cache write happens in the PARENT only AFTER the
// gesture already ended, see handleMoveObject in index.vue). So any
// change here while a drag is active is, by construction, a remote one --
// another viewer's edit/delete, or a realtime refetch's own catch-up.
// Detecting and cancelling here (not just reacting to a failed save) is
// what "cancel the local move... if the dragged object changes remotely
// or is deleted" requires.
function checkActiveDragForRemoteConflict(kind: MovableObjectKind) {
  const drag = activeObjectDrag
  if (!drag || drag.kind !== kind) return

  let changed: boolean

  if (kind === 'pin') {
    const live = (resolvedPins.value || []).find((p) => String(p.id) === drag.objectId)
    changed = hasRemoteAnchorChanged(drag.basePosition, live ? { x: live.x, y: live.y } : null)
  } else if (kind === 'label') {
    const live = (resolvedLabels.value || []).find((l) => String(l.objectId) === drag.objectId)
    const coordinates = live?.geometry?.coordinates
    const livePosition = Number.isFinite(Number(coordinates?.x)) && Number.isFinite(Number(coordinates?.y))
      ? { x: Number(coordinates.x), y: Number(coordinates.y) }
      : null
    changed = hasRemoteAnchorChanged(drag.basePosition, livePosition)
  } else if (kind === 'token') {
    const live = (resolvedTokens.value || []).find((t) => String(t.objectId) === drag.objectId)
    // A token also stops being draggable when its layer is locked or the
    // viewer loses control of it.
    changed = hasRemoteAnchorChanged(drag.basePosition, live ? tokenPosition(live) : null)
      || (live != null && (live.properties?.canMove !== true || !canDragObject(null, { locked: live.stackLocked })))
  } else if (kind === 'overlay') {
    const live = (resolvedImageOverlays.value || []).find((o) => String(o.objectId) === drag.objectId)
    const rect = live ? overlayRectOf(live) : null
    changed = hasRemoteAnchorChanged(drag.basePosition, rect ? { x: rect.x, y: rect.y } : null)
      || (rect != null && drag.baseSize != null && (rect.width !== drag.baseSize.width || rect.height !== drag.baseSize.height))
  } else {
    const live = (resolvedRoads.value || []).find((r) => String(r.objectId) === drag.objectId)
    const livePositions = Array.isArray(live?.geometry?.coordinates)
      ? live.geometry.coordinates.map((coordinate: any) => resolveRoadCoordinateXY(coordinate))
      : null
    changed = hasRemotePolylineChanged(drag.basePositions, livePositions)
  }

  if (!changed) return

  cancelObjectDrag()
  emit('move-conflict', { kind, objectId: drag.objectId })
}

function renderRoads() {
  if (!L || !map || !currentBounds) return
  // Universal Move tool -- a Road actively being dragged is previewed by
  // direct, incremental layer mutation (setLatLngs), never by a full
  // teardown/rebuild; rebuilding here mid-drag would replace the exact DOM
  // element pointer capture is attached to, silently ending the gesture.
  // The drag's own endObjectDrag path always triggers one final, normal
  // render once it clears activeObjectDrag.
  if (activeObjectDrag?.kind === 'road') return
  clearMoveTargetsForKind('road')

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
  ensureStackPanes()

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
        pane: paneFor(roadObject.stackLayerId),
        color: '#f5e7bd',
        weight: displayWeight + 4,
        opacity: 0.35,
        interactive: false,
      }).addTo(roadLayer)
    }

    const polyline = L.polyline(latLngs, {
      ...LINE_RENDER_QUALITY,
      pane: paneFor(roadObject.stackLayerId),
      color: roadStyle.color,
      weight: isDraft ? 3 : displayWeight,
      opacity: isDraft ? 0.8 : displayOpacity,
      interactive: !isDraft,
      dashArray: isDraft ? '8 6' : roadStyle.dashArray,
    })

    if (!isDraft) {
      polyline.on('click', (e: any) => {
        if (shouldSuppressClick()) return
        e.originalEvent?.stopPropagation?.()
        emit('select-road', String(roadObject?.objectId || ''))
      })
    }

    // getElement() only returns a real DOM node once the Path has been
    // added to the map (Leaflet creates `_path` in Path.onAdd) -- must
    // come after addTo, not before.
    polyline.addTo(roadLayer)

    // Universal Move tool -- only while the Move tool is active, and only
    // when the Road and its layer are both unlocked (see canDragObject).
    // Draft (in-progress, not-yet-saved) Roads are never eligible -- they
    // have no stable id to drag yet.
    if (!isDraft && props.moveMode && canDragObject(roadObject, { locked: roadObject.stackLocked })) {
      const element = polyline.getElement()
      if (element) {
        const basePositions = coordinates.map((coordinate: any) => resolveRoadCoordinateXY(coordinate))
        registerMoveTarget('road', String(roadObject.objectId), element, polyline, { basePositions })
        element.addEventListener('pointerdown', (e: PointerEvent) => {
          startMoveGesture('road', String(roadObject.objectId), e)
        })
      }
    }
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

// Rect of an overlay in object space: legacy map-wide rows read as the whole
// map extent (identical placement to before), rect rows as authored.
function overlayRectOf(overlayObject: LayerObject): OverlayRect | null {
  if (!mapExtent) return null
  return overlayRectFromGeometry(overlayObject?.geometry as any, mapExtent)
}

function boundsForOverlayRect(rect: OverlayRect) {
  return L.latLngBounds(
    mapPointFor({ x: rect.x, y: rect.y }),
    mapPointFor({ x: rect.x + rect.width, y: rect.y + rect.height })
  )
}

function renderImageOverlays() {
  if (!L || !map || !currentBounds) return
  // A dragged overlay is previewed by setBounds on its live layer; a full
  // rebuild here would replace the DOM element pointer capture is on.
  if (activeObjectDrag?.kind === 'overlay') return
  clearMoveTargetsForKind('overlay')

  if (!overlayLayer) {
    overlayLayer = L.layerGroup().addTo(map)
  } else {
    overlayLayer.clearLayers()
  }

  ensureStackPanes()

  for (const overlayObject of resolvedImageOverlays.value || []) {
    const imageUrl = String(overlayObject?.properties?.imageUrl || '').trim()
    if (!imageUrl) continue

    const rect = overlayRectOf(overlayObject)
    if (!rect) continue

    const opacityCandidate = overlayObject?.style?.opacity ?? overlayObject?.properties?.opacity
    const opacity = Number.isFinite(Number(opacityCandidate))
      ? Math.max(0, Math.min(1, Number(opacityCandidate)))
      : 1

    const objectId = String(overlayObject.objectId)
    const selected = objectId === String(props.selectedOverlayId || '')
    // Only the SELECTED overlay, under the Move tool, in an unlocked layer,
    // takes pointer events -- an unselected (often map-sized) overlay must
    // never swallow panning or clicks meant for the map or other objects.
    const movable = props.moveMode === true
      && selected
      && canDragObject(overlayObject, { locked: overlayObject.stackLocked })

    const imageLayer = L.imageOverlay(imageUrl, boundsForOverlayRect(rect), {
      pane: paneFor(overlayObject.stackLayerId),
      opacity,
      interactive: movable,
      zIndex: overlayObject.orderInLayer,
      className: selected ? 'eldra-overlay-selected' : undefined,
    }).addTo(overlayLayer)

    if (movable) {
      const element = imageLayer.getElement?.() as HTMLElement | undefined
      if (element) {
        // An <img> is natively draggable: without this the browser starts an
        // HTML5 drag on the first pointermove and cancels the pointer stream,
        // so the gesture would die after a few pixels (found in the real
        // browser run). Also stop touch scrolling from cancelling it.
        element.draggable = false
        element.style.touchAction = 'none'
        element.addEventListener('dragstart', (e) => e.preventDefault())
        registerMoveTarget('overlay', objectId, element, imageLayer, {
          basePosition: { x: rect.x, y: rect.y },
          baseSize: { width: rect.width, height: rect.height },
        })
        element.addEventListener('pointerdown', (e: PointerEvent) => {
          startMoveGesture('overlay', objectId, e)
        })
      }
    }
  }
}

// The pin marker's on-screen box, from the same numbers renderPins uses for the
// icon (size follows the map's zoom; the anchor is the tip, bottom-centre).
function pinMarkerSize(): { width: number, height: number } {
  const zoomFraction = computeZoomFraction(map.getZoom(), map.getMinZoom(), map.getMaxZoom())
  const referenceZoom = pinReferenceZoom(zoomFraction)
  const pinScale = scaledSize(1, referenceZoom, PIN_ZOOM_TUNING.damping, PIN_ZOOM_TUNING.min, PIN_ZOOM_TUNING.max)
  return { width: 20 * pinScale, height: 28 * pinScale }
}

function renderPins() {
  if (!L || !map || !markerLayer) return
  // Universal Move tool -- see renderRoads's identical guard above.
  if (activeObjectDrag?.kind === 'pin') return
  clearMoveTargetsForKind('pin')

  markerLayer.clearLayers()

  // Authoring size stays the base 20x28 icon -- only the on-screen scale
  // multiplier is zoom-driven, same scaledSize() helper roads use. The
  // INPUT to that helper is now this map's own relative zoom fraction,
  // re-expressed in the untiled path's original reference frame -- never
  // the raw, map-type-dependent `map.getZoom()` -- see PIN_ZOOM_TUNING's
  // own comment above for why.
  const { width, height } = pinMarkerSize()

  ensureStackPanes()

  for (const pin of resolvedPins.value || []) {
    const marker = L.marker(pinToLatLng(pin), {
      pane: paneFor(pin.layerId),
      zIndexOffset: (pin.orderInLayer ?? 0) * WITHIN_LAYER_Z_STEP,
      icon: L.divIcon({
        className: 'eldra-leaflet-pin',
        html: makePinHtml(pin, pin.id === props.selectedPinId, width, height),
        iconSize: [width, height],
        iconAnchor: [width / 2, height - 1],
        tooltipAnchor: [0, -(height - 4)],
      }),
    })

    marker.on('click', (e: any) => {
      if (shouldSuppressClick()) return
      e.originalEvent?.stopPropagation()
      if (offerStackedTokens(e.originalEvent)) return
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

    // Universal Move tool -- Pins have no `locked` field at all (legacy
    // map_pins collection); canDragObject(null, ...) is always "not
    // locked" for them, so this only ever gates on the Pins layer itself
    // and whether the Move tool is active.
    if (props.moveMode && canDragObject(null, { locked: pin.layerLocked })) {
      const element = marker.getElement()
      if (element) {
        registerMoveTarget('pin', String(pin.id), element, marker, { basePosition: { x: pin.x, y: pin.y } })
        element.addEventListener('pointerdown', (e: PointerEvent) => {
          startMoveGesture('pin', String(pin.id), e)
        })
      }
    }
  }
}

function tokenPosition(token: StackedObject): { x: number; y: number } | null {
  const x = Number(token.geometry?.coordinates?.x)
  const y = Number(token.geometry?.coordinates?.y)
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
}

// Token size is stored in map units, so it scales exactly with the map. A
// floor keeps it clickable when zoomed far out.
function tokenPixelSize(token: StackedObject): number {
  const units = Number(token.properties?.size) || 0
  return Math.max(18, (units / mapCoordinateScale()) * Math.pow(2, map.getZoom()))
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}

function makeTokenHtml(token: StackedObject, selected: boolean, located = false): string {
  const name = String(token.name || 'Token')
  const art = String(token.properties?.artUrl || '')
  const classes = [
    'eldra-token',
    token.properties?.sourceType === 'enemy' ? 'eldra-token-enemy' : '',
    token.properties?.visibility === 'private' ? 'eldra-token-private' : '',
    selected ? 'eldra-token-selected' : '',
    located ? 'eldra-token-locate' : '',
  ].filter(Boolean).join(' ')
  return `<div class="${classes}" data-token-id="${escapeHtml(token.objectId)}">`
    + `<span class="eldra-token-initial">${escapeHtml(name.charAt(0).toUpperCase())}</span>`
    + (art ? `<img src="${escapeHtml(art)}" alt="" draggable="false" onerror="this.remove()">` : '')
    + `</div>`
}

// Shows the overlap chooser when a click lands on a token stacked with
// something else and none of them is selected yet.
function offerStackedTokens(nativeEvent: MouseEvent | undefined): boolean {
  if (!map || !nativeEvent) return false
  const candidates = findMovableHitCandidates(map.mouseEventToContainerPoint(nativeEvent))
  if (!candidates.some((candidate) => candidate.kind === 'token')) return false
  const decision = resolveHitDecision(candidates, currentSelection())
  if (decision.decision !== 'ambiguous') return false
  emit('overlap-candidates', { candidates: decision.candidates, clientX: nativeEvent.clientX, clientY: nativeEvent.clientY })
  return true
}

function areaItemFrom(object: StackedObject): AreaRenderItem {
  const p = (object.properties ?? {}) as Record<string, unknown>
  return {
    id: String(object.objectId),
    layerId: String(object.stackLayerId),
    stackRank: Number(object.stackRank ?? 0),
    order: Number(object.orderInLayer ?? 0),
    locked: object.stackLocked === true || p.locked === true,
    shape: p.shape === 'rectangle' ? 'rectangle' : 'circle',
    label: String(object.name ?? p.label ?? ''),
    x: Number(object.geometry?.coordinates?.x),
    y: Number(object.geometry?.coordinates?.y),
    radiusMeters: p.radiusMeters as number | undefined,
    widthMeters: p.widthMeters as number | undefined,
    heightMeters: p.heightMeters as number | undefined,
    displayUnit: (p.displayUnit ?? 'ft') as AreaRenderItem['displayUnit'],
    color: String(object.style?.color ?? '#ff7a3d'),
    fillOpacity: Number(object.style?.fillOpacity ?? 0.3),
    visibility: p.visibility === 'private' ? 'private' : 'world',
    canManage: p.canManage === true
  }
}

function ensureAreaLayer() {
  if (areaLayer || !L || !map) return
  areaLayer = createAreaTemplateLayer({
    L,
    getMap: () => map,
    mapPointFor: (point) => mapPointFor(point),
    coordsFromLatLng: (latlng) => coordsFromLatLng(latlng),
    paneFor: (layerId) => paneFor(layerId),
    getScale: () => props.areaScale ?? null,
    getExtent: () => mapExtent,
    isInteractive: () => !props.measureMode && !props.pickMode,
    getSelectedId: () => props.selectedAreaTemplateId ?? null,
    onSelect: (id) => emit('select-area-template', id),
    onChange: (id, change) => emit('change-area-template', id, change)
  })
}

function renderAreaTemplates() {
  if (!L || !map) return
  ensureAreaLayer()
  const draft = props.areaDraft ?? null
  const items = (resolvedAreaTemplates.value || [])
    .map(areaItemFrom)
    // The editor's preview replaces the saved template it is editing.
    .filter((item) => !draft || draft.id !== item.id)
  if (draft) items.push({ ...draft, draft: true })
  areaLayer?.render(items)
}

function renderTokens() {
  if (!L || !map || !currentBounds) return
  // Same guard as renderPins: never rebuild the element being dragged.
  if (activeObjectDrag?.kind === 'token') return
  clearMoveTargetsForKind('token')

  const group: LeafletLayerGroupLike = tokenLayer ?? L.layerGroup().addTo(map)
  tokenLayer = group
  group.clearLayers()
  ensureStackPanes()

  for (const token of resolvedTokens.value || []) {
    const position = tokenPosition(token)
    if (!position) continue
    const id = String(token.objectId)
    const size = tokenPixelSize(token)
    const marker = L.marker(mapPointFor(position), {
      pane: paneFor(token.stackLayerId),
      zIndexOffset: (token.orderInLayer ?? 0) * WITHIN_LAYER_Z_STEP,
      keyboard: true,
      alt: String(token.name || 'Token'),
      icon: L.divIcon({
        className: 'eldra-leaflet-token',
        html: makeTokenHtml(token, id === props.selectedTokenId, id === locateHighlightId),
        iconSize: [size, size],
        iconAnchor: [size / 2, size / 2],
        tooltipAnchor: [0, -size / 2],
      }),
    })
    marker.bindTooltip(escapeHtml(token.name), { direction: 'top', className: 'eldra-pin-tooltip' })
    marker.addTo(group)

    const element = marker.getElement()
    if (element && token.properties?.canMove === true && canDragObject(null, { locked: token.stackLocked })) {
      // The drag controller also handles the plain click.
      registerMoveTarget('token', id, element, marker, { basePosition: position })
      element.addEventListener('pointerdown', (e: PointerEvent) => {
        if (e.button === 0) startMoveGesture('token', id, e)
      })
      element.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'Enter') emit('select-token', id)
      })
      marker.on('click', (e: LeafletClickEvent) => e.originalEvent?.stopPropagation())
    } else {
      marker.on('click', (e: LeafletClickEvent) => {
        if (shouldSuppressClick()) return
        e.originalEvent?.stopPropagation()
        if (offerStackedTokens(e.originalEvent)) return
        emit('select-token', id)
      })
    }
  }
}

// ---- context menu ------------------------------------------------------------
// One entry point for the pointer (right-click, long-press) and the keyboard
// (Menu key / Shift+F10 on a focused marker). It only REPORTS what is at the
// point; the page decides what to offer. Never places, moves or pans anything.
function contextPayloadAt(clientX: number, clientY: number) {
  const containerPoint = map!.mouseEventToContainerPoint({ clientX, clientY } as MouseEvent)
  const latlng = map!.containerPointToLatLng(containerPoint)
  const snapTarget = findNearbySnapTarget(latlng)
  return {
    clientX,
    clientY,
    ...coordsFromLatLng(latlng),
    snap: snapTarget ? snapTargetToCoords(snapTarget) : null,
  }
}

function reportContextMenu(clientX: number, clientY: number, source: 'pointer' | 'keyboard', touch = false): boolean {
  if (!map) return false
  const containerPoint = map.mouseEventToContainerPoint({ clientX, clientY } as MouseEvent)
  emit('context-menu', {
    ...contextPayloadAt(clientX, clientY),
    candidates: findMovableHitCandidates(containerPoint, true, touch),
    source,
  })
  return true
}

// Touch long-press. Browsers differ on whether a held touch fires `contextmenu`
// (Android does, iOS Safari does not), so a held, unmoved single touch opens the
// same menu itself; whichever of the two arrives second is ignored.
const LONG_PRESS_MS = 550
const LONG_PRESS_SLOP_PX = 10
let longPress: { pointerId: number, x: number, y: number, timer: ReturnType<typeof setTimeout> } | null = null
let longPressFiredAt = 0

function cancelLongPress() {
  if (longPress) clearTimeout(longPress.timer)
  longPress = null
}

function handleLongPressDown(event: PointerEvent) {
  if (event.pointerType !== 'touch' || !event.isPrimary) return cancelLongPress()
  if ((event.target as Element | null)?.closest('.leaflet-control, button, input, textarea, select, a')) return
  cancelLongPress()
  const { pointerId, clientX, clientY } = event
  longPress = {
    pointerId, x: clientX, y: clientY,
    timer: setTimeout(() => {
      longPress = null
      if (activeObjectDrag?.moved) return
      if (activeObjectDrag) cancelObjectDrag()
      longPressFiredAt = Date.now()
      reportContextMenu(clientX, clientY, 'pointer', true)
    }, LONG_PRESS_MS),
  }
}

function handleLongPressMove(event: PointerEvent) {
  if (!longPress || event.pointerId !== longPress.pointerId) return
  if (Math.hypot(event.clientX - longPress.x, event.clientY - longPress.y) > LONG_PRESS_SLOP_PX) cancelLongPress()
}

function handleMapContextMenu(event: MouseEvent) {
  const target = event.target as Element | null
  // The zoom buttons keep the browser's own menu.
  if (target?.closest('.leaflet-control')) return
  event.preventDefault()
  event.stopPropagation()
  // The long-press timer already opened this menu a moment ago (only a held touch
  // sets this, so quick successive mouse right-clicks are never swallowed).
  if (Date.now() - longPressFiredAt < 1000) return
  cancelLongPress()
  const drag = activeObjectDrag
  // A held press that has not moved is a long-press: drop it and show the menu.
  // A drag that is moving keeps going.
  if (drag) {
    if (drag.moved) return
    cancelObjectDrag()
  }
  reportContextMenu(event.clientX, event.clientY, 'pointer')
}

function handleMapKeydown(event: KeyboardEvent) {
  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
  const keyTarget = event.target as Element | null
  const marker = keyTarget?.closest('.leaflet-marker-icon')
  if (!marker) {
    // The map itself (not a button, field or other control) has focus: open the
    // empty-map menu at the centre of the uncovered view -- the keyboard path to
    // what a right-click on empty map offers, for viewers without a toolbar button.
    if (keyTarget?.closest('button, input, textarea, select, a, .leaflet-control') || !rootEl.value) return
    event.preventDefault()
    const rect = rootEl.value.getBoundingClientRect()
    const x = rect.left + (viewportInset('left') + rect.width - viewportInset('right')) / 2
    const y = rect.top + rect.height / 2
    emit('context-menu', { ...contextPayloadAt(x, y), candidates: [], source: 'keyboard' })
    return
  }
  event.preventDefault()
  const rect = marker.getBoundingClientRect()
  // A pin's anchor is its tip, a token's is its centre; use whichever finds it.
  const points = [
    { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
    { x: rect.left + rect.width / 2, y: rect.bottom - 2 },
  ]
  for (const point of points) {
    if (!map) return
    const containerPoint = map.mouseEventToContainerPoint({ clientX: point.x, clientY: point.y } as MouseEvent)
    if (findMovableHitCandidates(containerPoint, true).length) {
      reportContextMenu(point.x, point.y, 'keyboard')
      return
    }
  }
  reportContextMenu(points[0]!.x, points[0]!.y, 'keyboard')
}

// Map coordinates under a viewport point, or null when the point is not on the
// map itself (a panel or control is in the way).
function clientPointToMap(clientX: number, clientY: number): { x: number; y: number } | null {
  if (!map || !rootEl.value) return null
  const target = document.elementFromPoint(clientX, clientY)
  if (!target || !rootEl.value.contains(target as never) || target.closest('.leaflet-control')) return null
  return coordsFromLatLng(map.mouseEventToLatLng({ clientX, clientY } as MouseEvent))
}

// The map point at the middle of the part of the map no panel covers.
function workspaceCenter(): { x: number; y: number } | null {
  if (!map || !rootEl.value) return null
  const rect = rootEl.value.getBoundingClientRect()
  const left = viewportInset('left')
  const right = viewportInset('right')
  return coordsFromLatLng(map.mouseEventToLatLng({
    clientX: rect.left + (left + rect.width - right) / 2,
    clientY: rect.top + rect.height / 2,
  } as MouseEvent))
}

defineExpose({ clientPointToMap, workspaceCenter })

function renderLabels() {
  if (!L || !map) return
  // Universal Move tool -- see renderRoads's identical guard above.
  if (activeObjectDrag?.kind === 'label') return
  clearMoveTargetsForKind('label')

  if (!labelLayer) {
    labelLayer = L.layerGroup().addTo(map)
  } else {
    labelLayer.clearLayers()
  }

  ensureStackPanes()

  const zoom = map.getZoom()
  // Deliberately NOT map.getMinZoom()/getMaxZoom() -- those are this map
  // instance's configured VIEWING range, which for a tiled map commonly
  // differs from its own native-resolution point, and reading them here
  // would reintroduce exactly the "normalize against configured/viewport-
  // fit bounds" problem this fix was told to avoid. nativeResolutionZoomFor
  // instead derives the reference zoom from each map CONVENTION's own
  // fixed bounds-construction fact (see mapLabelRender.ts's own header):
  // tileMaxZoomValue() for a tiled map, 0 for an untiled one.
  const nativeResolutionZoom = nativeResolutionZoomFor(usingTiles(), tileMaxZoomValue())
  // Same scale factor for every Label at this zoom -- computed once per
  // render pass, not per label, since it depends only on zoom/
  // nativeResolutionZoom, never on an individual Label's own authored
  // style.
  const scaleFactor = resolveLabelScaleFactor(zoom, nativeResolutionZoom)

  for (const labelObject of resolvedLabels.value || []) {
    const coordinates = labelObject.geometry?.coordinates
    const x = Number(coordinates?.x)
    const y = Number(coordinates?.y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue

    const selected = String(labelObject.objectId) === String(props.selectedLabelId || '')
    // Single source of truth for interactivity, passed to BOTH the Leaflet
    // marker option below AND into the rendered content's own pointer-events
    // (see mapLabelRender.ts's header, defect #4) -- the two must never be
    // computed independently again, since that divergence is exactly what
    // made saved Labels unselectable after placement.
    const interactive = props.labelInteractive !== false

    const marker = L.marker(mapPointFor({ x, y }), {
      pane: paneFor(labelObject.stackLayerId),
      zIndexOffset: labelObject.orderInLayer * WITHIN_LAYER_Z_STEP,
      icon: L.divIcon({
        className: 'eldra-leaflet-label',
        html: makeLabelHtml(labelObject, selected, scaleFactor, interactive),
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      }),
      // Play mode (labelInteractive false): non-interactive, so a Label
      // never intercepts ordinary map panning/clicks for a viewer who
      // cannot edit it -- same posture Image Overlays already use
      // (`interactive: false` in renderImageOverlays).
      interactive,
    })

    if (interactive) {
      marker.on('click', (e: LeafletMouseEventLike) => {
        if (shouldSuppressClick()) return
        e.originalEvent?.stopPropagation()
        emit('select-label', String(labelObject.objectId))
      })
    }

    marker.addTo(labelLayer)

    // Universal Move tool -- only while the Move tool is active (implies
    // Build mode, so `interactive`/labelInteractive is already true too),
    // and only when the Label and its layer are both unlocked.
    if (props.moveMode && canDragObject(labelObject, { locked: labelObject.stackLocked })) {
      const element = marker.getElement()
      if (element) {
        registerMoveTarget('label', String(labelObject.objectId), element, marker, { basePosition: { x, y } })
        element.addEventListener('pointerdown', (e: PointerEvent) => {
          startMoveGesture('label', String(labelObject.objectId), e)
        })
      }
    }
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
// Edge padding of the most recent object focus. maxBounds is re-padded on
// every zoomend (padding is constant in screen pixels, so its size in map
// units changes with zoom); without remembering this, the re-pad right after
// a focus that changed zoom would swap the focus padding for the ordinary
// insets and clamp the freshly focused view back toward the map edge. It is
// dropped as soon as the user takes over (see the dragstart/zoomstart
// listener in ensureMap), so ordinary behavior resumes.
let focusPaddingOverride: (FocusInsets & { vertical?: number }) | null = null
let focusPaddingSettleUntil = 0

function insetMaxBounds(zoom?: number, insets?: FocusInsets & { vertical?: number }) {
  const explicit = insets ?? focusPaddingOverride
  const left = explicit ? explicit.left : viewportInset('left')
  const right = explicit ? explicit.right : viewportInset('right')
  if (!map || !currentBounds || (!explicit && !hasViewportInsets())) return currentBounds
  const unitsPerPx = 1 / Math.pow(2, zoom ?? map.getZoom())
  const sw = currentBounds.getSouthWest()
  const ne = currentBounds.getNorthEast()
  const vertical = (explicit?.vertical ?? 0) * unitsPerPx
  return L.latLngBounds(
    [sw.lat - vertical, sw.lng - left * unitsPerPx],
    [ne.lat + vertical, ne.lng + right * unitsPerPx]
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
function visibleCenter(center: any, zoom: number, insets?: FocusInsets) {
  if (!map || (!insets && !hasViewportInsets())) return center
  const shift = insets ? workspaceShiftPx(insets) : (viewportInset('left') - viewportInset('right')) / 2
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

// ---------------------------------------------------------------------------
// Object focus -- bringing a Layers-panel object into view.
//
// Pure math lives in mapObjectFocus.ts. This part only gathers the live
// facts: the object's RENDERED position (through the very same helpers the
// renderers use -- pinToLatLng/mapPointFor, resolveRoadCoordinateXY,
// overlayRectOf -- so the camera can never target a different place than the
// marker/line/image is drawn), and which panels currently cover the map.
// View only: nothing here touches selection, scene data or coordinates.
// ---------------------------------------------------------------------------
type LatLngLike = { lat: number; lng: number }
type BoundsLike = { getSouthWest(): LatLngLike; getNorthEast(): LatLngLike; getCenter(): LatLngLike }
type FocusTarget =
  | { kind: 'point'; latlng: LatLngLike }
  | { kind: 'extent'; bounds: BoundsLike }

function focusTargetFor(request: NonNullable<typeof props.focusRequest>): FocusTarget | null {
  const id = String(request.objectId)

  if (request.kind === 'pin') {
    const pin = (resolvedPins.value || []).find((candidate) => String(candidate.id) === id)
    return pin ? { kind: 'point', latlng: pinToLatLng(pin) } : null
  }

  if (request.kind === 'label') {
    const label = (resolvedLabels.value || []).find((candidate) => String(candidate.objectId) === id)
    const x = Number(label?.geometry?.coordinates?.x)
    const y = Number(label?.geometry?.coordinates?.y)
    return Number.isFinite(x) && Number.isFinite(y) ? { kind: 'point', latlng: mapPointFor({ x, y }) } : null
  }

  if (request.kind === 'road') {
    const road = (resolvedRoads.value || []).find((candidate) => String(candidate.objectId) === id)
    const coordinates = Array.isArray(road?.geometry?.coordinates) ? road.geometry.coordinates : []
    const latLngs = coordinates
      .map((coordinate: unknown) => {
        const resolved = resolveRoadCoordinateXY(coordinate)
        return resolved ? mapPointFor(resolved) : null
      })
      .filter(Boolean)
    if (!latLngs.length) return null
    return { kind: 'extent', bounds: L.latLngBounds(latLngs) as BoundsLike }
  }

  if (request.kind === 'area-template') {
    const area = (resolvedAreaTemplates.value || []).find((candidate) => String(candidate.objectId) === id)
    const item = area ? areaItemFrom(area) : null
    const box = item && areaLayer ? areaLayer.boundsOf(item) : null
    return box ? { kind: 'extent', bounds: L.latLngBounds([mapPointFor(box.min), mapPointFor(box.max)]) as BoundsLike } : null
  }

  if (request.kind === 'token') {
    const token = (resolvedTokens.value || []).find((candidate) => String(candidate.objectId) === id)
    const position = token ? tokenPosition(token) : null
    return position ? { kind: 'point', latlng: mapPointFor(position) } : null
  }

  const overlay = (resolvedImageOverlays.value || []).find((candidate) => String(candidate.objectId) === id)
  const rect = overlay ? overlayRectOf(overlay) : null
  return rect ? { kind: 'extent', bounds: boundsForOverlayRect(rect) } : null
}

// Horizontal strips of the map covered by floating panels RIGHT NOW: the
// page-supplied insets (sidebar, editors) plus every open `.eldra-ornate-panel`
// (Layers panel, selected-pin card, editors). Layout metrics rather than
// getBoundingClientRect: panels slide in with a CSS transform, and a rect
// read mid-transition would place the panel in the wrong spot.
function measureFocusInsets(): FocusInsets {
  const base = { left: viewportInset('left'), right: viewportInset('right') }
  const container = rootEl.value
  if (!container || typeof document === 'undefined') return base

  const containerRect = container.getBoundingClientRect()
  const panels: { left: number; right: number }[] = []
  for (const element of document.querySelectorAll<HTMLElement>('.eldra-ornate-panel, [data-map-occluder]')) {
    if (container.contains(element)) continue
    const position = getComputedStyle(element).position
    if (position !== 'absolute' && position !== 'fixed') continue
    const width = element.offsetWidth
    if (!width) continue
    const parent = element.offsetParent as HTMLElement | null
    // A fixed panel has no offsetParent; its offsetLeft is then measured from
    // the viewport (still ignoring transforms).
    const left = parent
      ? parent.getBoundingClientRect().left + parent.clientLeft + element.offsetLeft
      : element.offsetLeft
    panels.push({ left, right: left + width })
  }

  return resolveObscuredInsets({ containerLeft: containerRect.left, containerWidth: containerRect.width, base, panels })
}

async function focusObject(request: NonNullable<typeof props.focusRequest>) {
  // Let the same tick's panel changes (editor/card mounting for the new
  // selection) reach the DOM before measuring what covers the map.
  await nextTick()
  if (!map || !L || !currentBounds) return

  const target = focusTargetFor(request)
  if (!target) return

  const insets = measureFocusInsets()
  const size = map.getSize()
  const minZoom = map.getMinZoom()
  const maxZoom = map.getMaxZoom()

  let zoom: number
  let center: LatLngLike
  if (target.kind === 'point') {
    zoom = pointFocusZoom({ currentZoom: map.getZoom(), minZoom, maxZoom })
    center = target.latlng
  } else {
    const sw = target.bounds.getSouthWest()
    const ne = target.bounds.getNorthEast()
    zoom = extentFocusZoom({
      extentWidth: Math.abs(ne.lng - sw.lng),
      extentHeight: Math.abs(ne.lat - sw.lat),
      containerWidth: size.x,
      containerHeight: size.y,
      insets,
      currentZoom: map.getZoom(),
      minZoom,
      maxZoom
    })
    center = target.bounds.getCenter()
  }

  // One programmatic unit, like applyFit: the bounds are padded for the
  // TARGET zoom first, so the (clamped) center is attainable and no later
  // bounds correction can undo it.
  focusPaddingOverride = focusBoundsPaddingPx(insets, { width: size.x, height: size.y })
  focusPaddingSettleUntil = Date.now() + 1500
  withProgrammaticViewChange(() => {
    map.setMaxBounds(insetMaxBounds(zoom, focusPaddingOverride!))
    map.setView(visibleCenter(center, zoom, insets), zoom, { animate: !prefersReducedMotion() })
  })
  if (request.highlight && request.kind === 'token') flashToken(String(request.objectId))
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
// ---- remembered view (mobile pass) ---------------------------------------------
function rememberView() {
  if (!map || !props.viewMemoryKey) return
  try {
    const center = map.getCenter()
    sessionStorage.setItem(props.viewMemoryKey, JSON.stringify({ lat: center.lat, lng: center.lng, zoom: map.getZoom() }))
  } catch {
    // Storage unavailable: the view simply is not remembered.
  }
}

// Restores the remembered view once per mount, in place of the cover-fit. It
// counts as the user's own choice (they made it), so later resizes keep it.
let restoredView = false
function restoreRememberedView(): boolean {
  if (restoredView || !map || !props.viewMemoryKey) return false
  let stored: string | null = null
  try {
    stored = sessionStorage.getItem(props.viewMemoryKey)
  } catch {
    return false
  }
  const view = parseRememberedMapView(stored)
  if (!view || getCoverZoom(currentBounds) === null) return false
  const zoom = clampRememberedZoom(view.zoom, map.getMinZoom(), map.getMaxZoom())
  withProgrammaticViewChange(() => {
    map.setMaxBounds(insetMaxBounds(zoom))
    map.options.maxBoundsViscosity = 1.0
    map.setView([view.lat, view.lng], zoom, { animate: false })
  })
  restoredView = true
  hasUserInteracted = true
  return true
}

function attemptInitialFit() {
  if (!map || !currentBounds || !shouldRefitOnResize(hasUserInteracted)) return
  if (restoreRememberedView()) return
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

  // Overlays are authored in pin/object space (tiled: original pixels).
  mapExtent = { width: mapWidth * scale, height: mapHeight * scale }
  emit('map-extent', { ...mapExtent })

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

    imageOverlay = L.imageOverlay(props.mapImageUrl, currentBounds, { pane: 'tilePane' }).addTo(map)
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
  renderTokens()
  renderAreaTemplates()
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
    // Universal Move tool -- see checkActiveDragForRemoteConflict's own
    // header. Must run BEFORE renderPins(), not after: cancelling nulls
    // activeObjectDrag, so the render guard below no longer suppresses
    // the rebuild, and this same renderPins() call already reflects the
    // fresh authoritative state.
    checkActiveDragForRemoteConflict('pin')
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
    checkActiveDragForRemoteConflict('overlay')
    renderImageOverlays()
  },
  { deep: true }
)

watch(
  () => resolvedRoads.value,
  () => {
    checkActiveDragForRemoteConflict('road')
    renderRoads()
  },
  { deep: true }
)

watch(
  () => resolvedTokens.value,
  () => {
    checkActiveDragForRemoteConflict('token')
    renderTokens()
  },
  { deep: true }
)

watch(() => props.measure, () => renderMeasure(), { deep: true })

// A measuring tool takes plain clicks, so the browser's double-click zoom (which
// would also add two waypoints) is suspended for as long as it is active, and
// restored the moment it ends. Dragging to pan and wheel/pinch zoom stay on.
watch(() => props.measureMode, (active) => {
  if (!map) return
  if (active) map.doubleClickZoom.disable()
  else map.doubleClickZoom.enable()
  if (!active) emit('measure-hover', null)
})

watch(
  () => props.selectedTokenId,
  () => renderTokens()
)

watch(
  () => resolvedLabels.value,
  () => {
    checkActiveDragForRemoteConflict('label')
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
    renderTokens()
    renderAreaTemplates()
  },
  { deep: true }
)

watch(
  () => [props.areaScale, props.selectedAreaTemplateId, props.areaDraft, props.measureMode, props.pickMode] as const,
  () => renderAreaTemplates(),
  { deep: true }
)

// One watcher for both inputs, so a Layers-panel click (which changes the
// selection AND issues a focus request in the same flush) is handled once and
// in a defined order: the focus wins and the minimal keep-visible nudge is
// skipped. A map-click selection (no new request) keeps the nudge.
watch(
  () => [props.selectedPinId, props.focusRequest] as const,
  ([pinId, request], [previousPinId, previousRequest]) => {
    if (pinId !== previousPinId) renderPins()
    if (request && request !== previousRequest) {
      void focusObject(request)
      return
    }
    if (pinId !== previousPinId) ensureSelectedPinVisible()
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
  () => [props.selectedOverlayId, props.moveMode],
  () => {
    renderImageOverlays()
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

// Universal Move tool -- switching the Build tool away from Move while a
// drag is still active (e.g. a keyboard shortcut, or clicking a different
// tool button mid-gesture) must not leave the pointer holding a capture
// map.dragging never got re-enabled from, or a Scene object silently
// mid-translated with no further input ever arriving. Same documented
// behavior as Escape/pointercancel: cancel and restore.
watch(
  () => props.moveMode,
  (active) => {
    if (!active) cancelObjectDrag()
    // Drag handlers are attached while rendering, so a mode switch must repaint.
    renderPins()
    renderLabels()
    renderRoads()
  }
)

function handleMoveToolKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !activeObjectDrag) return
  event.preventDefault()
  cancelObjectDrag()
}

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
  document.addEventListener('keydown', handleMoveToolKeydown)
  rootEl.value?.addEventListener('contextmenu', handleMapContextMenu)
  rootEl.value?.addEventListener('keydown', handleMapKeydown)
  rootEl.value?.addEventListener('pointerdown', handleLongPressDown)
  rootEl.value?.addEventListener('pointermove', handleLongPressMove)
  rootEl.value?.addEventListener('pointerup', cancelLongPress)
  rootEl.value?.addEventListener('pointercancel', cancelLongPress)
})


onBeforeUnmount(() => {
  document.removeEventListener('keydown', handleMoveToolKeydown)
  rootEl.value?.removeEventListener('contextmenu', handleMapContextMenu)
  rootEl.value?.removeEventListener('keydown', handleMapKeydown)
  rootEl.value?.removeEventListener('pointerdown', handleLongPressDown)
  rootEl.value?.removeEventListener('pointermove', handleLongPressMove)
  rootEl.value?.removeEventListener('pointerup', cancelLongPress)
  rootEl.value?.removeEventListener('pointercancel', cancelLongPress)
  cancelLongPress()
  if (locateHighlightTimer) clearTimeout(locateHighlightTimer)
  // A drag mid-gesture at unmount time (e.g. navigating away) must still
  // release pointer capture and re-enable panning on whatever `map`
  // instance it holds, even though that instance is about to be removed
  // anyway -- endObjectDrag (via cancelObjectDrag) is the only path that
  // does both, so it runs before map.remove() below, not after.
  cancelObjectDrag()
  if (resizeObserver) {
    resizeObserver.disconnect()
    resizeObserver = null
  }
  if (map) {
    map.remove()
    map = null
  }
})
// NOTE (template): `eldra-measuring` is bound on the OUTER wrapper, never on the
// Leaflet-managed `rootEl`: Vue re-applying `class` to that element would wipe
// the classes Leaflet adds to it (it stops being a `.leaflet-container`).
</script>

<template>
  <div class="absolute inset-0 overflow-hidden bg-[#09111a]" :class="{ 'eldra-measuring': measureMode || pickMode }">
    <div ref="rootEl" class="h-full w-full" />
  </div>
</template>

<style scoped>
/* A measuring tool owns plain clicks: nothing underneath (pin, token, road,
   overlay, label) may receive one, hover, or start a drag. Dragging the map
   itself still pans. */
.eldra-measuring {
  cursor: crosshair;
}
.eldra-measuring :deep(.leaflet-marker-icon),
.eldra-measuring :deep(.leaflet-interactive),
.eldra-measuring :deep(.leaflet-tooltip) {
  pointer-events: none !important;
}
.eldra-measuring :deep(.leaflet-container),
.eldra-measuring :deep(.leaflet-grab) {
  cursor: crosshair;
}

/* Quick Overlays (Area Templates): the label never takes a pointer event; only
   the outline's wide stroke and the handles do. */
:deep(.eldra-area-label-icon) {
  background: none;
  border: none;
  overflow: visible;
  pointer-events: none;
}
:deep(.eldra-area-label) {
  position: absolute;
  transform: translate(-50%, -50%);
  white-space: nowrap;
  text-align: center;
  font-size: 12px;
  line-height: 1.25;
  color: #fff;
  text-shadow: 0 0 3px #000, 0 0 3px #000, 0 0 6px #000;
  pointer-events: none;
}
:deep(.eldra-area-hit) {
  cursor: pointer;
}
:deep(.eldra-area-handle) {
  background: #fff;
  border: 2px solid #111;
  border-radius: 50%;
  box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.45);
  cursor: nwse-resize;
  touch-action: none;
}
:deep(.eldra-area-handle-corner) {
  border-radius: 3px;
}
:deep(.eldra-area-handle-radius) {
  cursor: ew-resize;
}
:deep(.eldra-area-handle-move) {
  background: rgba(255, 255, 255, 0.85);
  cursor: move;
}

:deep(.eldra-measure-icon) {
  background: none;
  border: none;
  overflow: visible;
  pointer-events: none;
}
:deep(.eldra-measure-dot) {
  position: absolute;
  left: -11px;
  top: -11px;
  display: flex;
  width: 22px;
  height: 22px;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  border: 2px solid #05080c;
  background: #ffd166;
  color: #05080c;
  font: 700 11px/1 ui-sans-serif, system-ui, sans-serif;
  box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.85);
}
:deep(.eldra-measure-dot-calibration) {
  background: #5fd3ff;
}
:deep(.eldra-measure-label) {
  position: absolute;
  transform: translate(-50%, calc(-100% - 10px));
  white-space: nowrap;
  padding: 2px 7px;
  border: 1px solid rgba(255, 255, 255, 0.85);
  background: rgba(5, 8, 12, 0.92);
  color: #fff;
  font: 600 12px/1.25 ui-sans-serif, system-ui, sans-serif;
  letter-spacing: 0.02em;
}
:deep(.eldra-measure-label-total) {
  border-color: #ffd166;
  color: #ffd166;
  font-size: 13px;
  transform: translate(10px, -50%);
}

/* Click-to-place: the next click is a position, even on top of a marker. */
.eldra-placing :deep(.leaflet-marker-icon),
.eldra-placing :deep(.leaflet-interactive) {
  pointer-events: none !important;
}

:deep(.eldra-token) {
  position: relative;
  display: flex;
  width: 100%;
  height: 100%;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: 9999px;
  border: 2px solid var(--color-eldra-accent, #c9a45a);
  background: var(--color-eldra-panel, #14110c);
  color: var(--color-eldra-text-strong, #f4ecd8);
  font-weight: 700;
  box-shadow: 0 6px 14px rgba(0, 0, 0, 0.45);
  cursor: pointer;
  touch-action: none;
  user-select: none;
}

:deep(.eldra-token img) {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  pointer-events: none;
}

:deep(.eldra-token-enemy) {
  border-color: #b4503c;
}

:deep(.eldra-token-private) {
  border-style: dashed;
  opacity: 0.65;
}

:deep(.eldra-token-locate) {
  box-shadow: 0 0 0 6px rgb(232 198 122 / 0.6), 0 0 22px 10px rgb(232 198 122 / 0.45);
}

/* The pulse is skipped for an OS reduced-motion preference; Eldra's own
   reduced-motion setting is handled globally (themes/accessibility.css cuts
   every animation to one 0.01ms iteration). The static ring above stays. */
@media (prefers-reduced-motion: no-preference) {
  :deep(.eldra-token-locate) {
    animation: eldra-token-locate-pulse 0.7s ease-in-out 3;
  }
}

@keyframes eldra-token-locate-pulse {
  0%, 100% { box-shadow: 0 0 0 4px rgb(232 198 122 / 0.5), 0 0 14px 6px rgb(232 198 122 / 0.35); }
  50% { box-shadow: 0 0 0 12px rgb(232 198 122 / 0.15), 0 0 30px 16px rgb(232 198 122 / 0.6); }
}

:deep(.eldra-token-selected) {
  outline: 3px solid var(--color-eldra-accent-bright, #e8c67a);
  outline-offset: 2px;
}

:deep(.leaflet-container) {
  width: 100%;
  height: 100%;
  background: #09111a;
  font-family: inherit;
}

:deep(.leaflet-pane:not(.eldra-stack-pane)),
:deep(.leaflet-top),
:deep(.leaflet-bottom) {
  z-index: 1 !important;
}

/* Layer stack: every stack layer owns a pane z-indexed 100+rank (inline).
   The default overlay/marker/tooltip/popup panes now hold only transient
   authoring chrome (drafts, selection highlights, tooltips), so they sit
   ABOVE every stack pane rather than at the DOM-order z-index 1 above. */
:deep(.leaflet-pane.leaflet-overlay-pane),
:deep(.leaflet-pane.leaflet-shadow-pane),
:deep(.leaflet-pane.leaflet-marker-pane) {
  z-index: 1000 !important;
}

:deep(.leaflet-pane.eldra-area-handle-pane) {
  z-index: 900 !important;
}

:deep(.leaflet-pane.leaflet-tooltip-pane) {
  z-index: 1100 !important;
}

:deep(.leaflet-pane.leaflet-popup-pane) {
  z-index: 1200 !important;
}

:deep(.eldra-overlay-selected) {
  -webkit-user-drag: none;
  user-select: none;
  outline: 2px dashed rgb(245 231 189 / 0.85);
  outline-offset: -2px;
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
