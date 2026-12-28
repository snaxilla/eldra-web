// Universal Move tool -- pure, Leaflet-free geometry/decision logic shared by
// every movable Scene Graph object type (Pin, Label, Road). Extracted out of
// WorldMapLeaflet.client.vue following this directory's own established
// pure-logic-sibling-module pattern (worldMapViewport.ts, mapLabelRender.ts,
// authoredD20Orientation.ts), so the actual threshold/translation/overlap
// decisions are directly unit-testable, not only reimplemented in a test
// file.
//
// Scope: Pins, Labels, and Roads are movable (anchor/whole-line translate).
// Image Overlays are NOT movable in this pass -- the current Scene Graph
// model gives an Image Overlay object no position/size of its own at all
// (geometry is a fixed `{ type: 'bounds', coordinates: { anchor: 'map' } }`
// placeholder; it always renders at the base map's own full bounds, and
// there is exactly one overlay object per map, keyed off the map id itself
// -- see buildImageOverlayObjectFromDraft in index.vue). There is nothing to
// translate without inventing a new per-instance position/size/rotation
// model. This is explicitly deferred to the NEXT task: replacing the
// map-wide singleton Image Overlay with independently positioned overlays
// in a Photoshop-style layer stack (each overlay its own LayerObject with
// real geometry) -- Image Overlay movement should be built as part of that
// task, not bolted onto the current singleton model. The base-map
// background and non-spatial/system layers are likewise never movable
// objects.
//
// Concurrency note: the mid-drag remote-conflict detection in this module
// (hasRemoteAnchorChanged/hasRemotePolylineChanged) and its caller
// (WorldMapLeaflet.client.vue's checkActiveDragForRemoteConflict) are
// entirely CLIENT-SIDE and best-effort. They compare the drag's starting
// snapshot against this component's own live reactive data feed to notice
// when an object moved or vanished out from under an in-progress drag, and
// the post-failure reconcile path in index.vue (reconcileAfterPinMoveFailure
// / reconcileAfterLabelMoveFailure / reconcileAfterRoadMoveFailure) always
// refetches authoritative state rather than trusting a local snapshot. None
// of this is backed by any server-side concurrency control: the Pin PATCH
// (server/api/map-pins/[pinId]/index.patch.ts) and Layer Object PATCH
// (server/api/worlds/[id]/maps/[mapId]/layer-objects/[objectId].patch.ts)
// endpoints have no ETag/version column/compare-and-swap -- they accept and
// apply whatever patch arrives, last-write-wins, same as before this pass.
// A genuinely simultaneous server-side write race is not prevented by any
// of this code; only noticed and recovered from on the client, after the
// fact.

export type MovableObjectKind = 'pin' | 'label' | 'road' | 'overlay' | 'token'

export type MapPoint = { x: number; y: number }

// Standard "did the user actually drag, or just click" distinguisher --
// compares the raw screen-pixel displacement since pointerdown against a
// small, fixed tolerance. Below this, pointerup is a click (select only,
// no write); at or above it, pointerup is a drag release (commit).
export const MOVE_DRAG_THRESHOLD_PX = 4

// Hit-test radii for deciding which rendered object(s) a pointerdown is
// "on", in screen pixels -- generous enough to be a comfortable target
// (matching typical touch/click affordances) without being so large that
// unrelated, distant objects become candidates.
export const MOVE_POINT_HIT_RADIUS_PX = 18
export const MOVE_LINE_HIT_RADIUS_PX = 10

// A pin is hit by its visible marker box (anchored at the tip, bottom-centre)
// plus a little padding -- not by a circle around the tip, which left the head
// outside the target. Touch gets more padding; neither is large enough to take
// over the map around the pin.
export const PIN_HIT_PADDING_PX = 4
export const PIN_HIT_PADDING_TOUCH_PX = 10

export type HitBox = { left: number, top: number, right: number, bottom: number }

export function pinHitPadding(touch: boolean): number {
  return touch ? PIN_HIT_PADDING_TOUCH_PX : PIN_HIT_PADDING_PX
}

export function pinHitBox(tip: MapPoint, size: { width: number, height: number }, padding: number): HitBox {
  return {
    left: tip.x - size.width / 2 - padding,
    right: tip.x + size.width / 2 + padding,
    top: tip.y - size.height - padding,
    bottom: tip.y + padding,
  }
}

export function pointInBox(point: MapPoint, box: HitBox): boolean {
  return point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom
}

export function hasExceededDragThreshold(
  dxPx: number,
  dyPx: number,
  thresholdPx: number = MOVE_DRAG_THRESHOLD_PX
): boolean {
  return Math.hypot(dxPx, dyPx) > thresholdPx
}

export function translatePosition(base: MapPoint, dx: number, dy: number): MapPoint {
  return { x: base.x + dx, y: base.y + dy }
}

// Roads keep a plain array of resolved vertex positions (resolving
// nodeRef/junctionRef happens upstream, in the renderer, once at drag
// start -- see this module's own header note on WorldMapLeaflet.client.vue's
// resolveRoadCoordinateXY). A `null` entry means that vertex could not be
// resolved (its referenced Pin/Road vanished) and is dropped rather than
// translated into a bogus position.
export function translatePositions(
  basePositions: Array<MapPoint | null>,
  dx: number,
  dy: number
): MapPoint[] {
  return basePositions
    .filter((position): position is MapPoint => position != null)
    .map((position) => translatePosition(position, dx, dy))
}

// Lock/authorization gate -- an object OR its containing layer being locked
// blocks a move from ever starting, mirroring toggleSceneLayer's own
// `if (!layer || layer.locked) return` convention in index.vue. Pins have no
// `locked` field at all (legacy map_pins collection; see CLAUDE.md's Scene
// Graph Status) -- passing `null`/`undefined` for either argument is always
// "not locked", so this is a safe no-op gate for Pins today, and becomes
// load-bearing automatically if/when a `locked` UI is ever added for
// Labels/Roads (the field already round-trips through scene-layer-objects.ts
// persistence, just with no UI control yet).
export function canDragObject(
  object: { locked?: boolean } | null | undefined,
  layer: { locked?: boolean } | null | undefined
): boolean {
  return object?.locked !== true && layer?.locked !== true
}

export function distanceBetweenPoints(a: MapPoint, b: MapPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

// Shortest distance from `point` to the segment [a, b] -- the standard
// clamped-projection formula. Used to hit-test a click against a Road's
// rendered line (a sequence of segments), in screen-pixel space (callers
// pass already-projected container points, not map coordinates).
export function distanceToSegment(point: MapPoint, a: MapPoint, b: MapPoint): number {
  const abx = b.x - a.x
  const aby = b.y - a.y
  const lengthSquared = abx * abx + aby * aby

  if (lengthSquared === 0) return distanceBetweenPoints(point, a)

  const t = Math.max(0, Math.min(1, ((point.x - a.x) * abx + (point.y - a.y) * aby) / lengthSquared))
  const projection = { x: a.x + t * abx, y: a.y + t * aby }
  return distanceBetweenPoints(point, projection)
}

// Shortest distance from `point` to a whole polyline (a Road's rendered
// vertex sequence) -- the minimum over every consecutive segment. A single
// vertex (or no vertices) has no line to measure against.
export function distanceToPolyline(point: MapPoint, positions: MapPoint[]): number {
  if (positions.length < 2) return Infinity

  let closest = Infinity
  for (let i = 0; i < positions.length - 1; i++) {
    const segmentDistance = distanceToSegment(point, positions[i]!, positions[i + 1]!)
    if (segmentDistance < closest) closest = segmentDistance
  }
  return closest
}

export type MoveCandidate = {
  // 'area-template' (Quick Overlays) is a context-menu / chooser target only;
  // it is never a Move-tool drag target (it has its own handles).
  kind: MovableObjectKind | 'area-template'
  objectId: string
  label: string
  distancePx: number
  // Layer stack: the object's actual rendered stacking rank (higher = drawn
  // on top). When present on every candidate the overlap chooser lists them
  // topmost-first -- the order the user SEES -- instead of nearest-first.
  stackRank?: number
}

// Sorted nearest-first -- callers (the overlap chooser) show candidates in
// the order a user would naturally expect ("closest match first").
export function sortCandidatesByDistance(candidates: MoveCandidate[]): MoveCandidate[] {
  return [...candidates].sort((a, b) => a.distancePx - b.distancePx)
}

// Topmost-rendered first (real stack order across every object type), ties
// and rank-less candidates falling back to nearest-first.
export function sortCandidatesByStackOrder(candidates: MoveCandidate[]): MoveCandidate[] {
  return [...candidates].sort((a, b) => {
    const rankA = a.stackRank ?? -1
    const rankB = b.stackRank ?? -1
    if (rankA !== rankB) return rankB - rankA
    return a.distancePx - b.distancePx
  })
}

export type HitDecision =
  | { decision: 'none' }
  | { decision: 'single'; candidate: MoveCandidate }
  | { decision: 'preferred'; candidate: MoveCandidate }
  | { decision: 'ambiguous'; candidates: MoveCandidate[] }

// The whole "overlapping objects" policy in one pure, testable function.
//
// - No candidates at this point: 'none' (ordinary empty-space pointerdown).
// - Exactly one candidate: 'single' -- no ambiguity, act on it directly.
// - Multiple candidates, but one of them is already the selected object:
//   'preferred' -- "Allow choosing an underlying object, then dragging that
//   chosen object without immediately switching back to the topmost one":
//   once a specific underlying object has been explicitly selected, further
//   pointerdowns at the same ambiguous point keep operating on THAT object
//   rather than snapping back to whichever one is visually on top.
// - Multiple candidates, none of them currently selected: 'ambiguous' --
//   the caller shows the overlap chooser instead of guessing.
export function resolveHitDecision(
  candidates: MoveCandidate[],
  selected: { kind: MovableObjectKind; objectId: string } | null
): HitDecision {
  if (candidates.length === 0) return { decision: 'none' }
  if (candidates.length === 1) return { decision: 'single', candidate: candidates[0]! }

  if (selected) {
    const preferred = candidates.find(
      (candidate) => candidate.kind === selected.kind && candidate.objectId === selected.objectId
    )
    if (preferred) return { decision: 'preferred', candidate: preferred }
  }

  return { decision: 'ambiguous', candidates: sortCandidatesByStackOrder(candidates) }
}

// Mid-drag remote-conflict detection (pure comparison half; see
// WorldMapLeaflet.client.vue's checkActiveDragForRemoteConflict for the
// Leaflet/reactive-data wiring that calls these). While a drag is active,
// nothing in this app's OWN code touches the dragged object's authoritative
// data until the gesture already ended -- so if the live position no
// longer matches what was captured at drag start, that divergence can only
// have come from somewhere else: another viewer's concurrent edit, or a
// delete. These functions decide ONLY "has it diverged" -- they are
// deliberately position-only (not a full field-by-field object diff): this
// Move tool's own scope is geometry, and a concurrent edit to an unrelated
// field (e.g. a Label's color) is not a movement conflict.
export function hasRemoteAnchorChanged(
  basePosition: MapPoint | null | undefined,
  livePosition: MapPoint | null | undefined
): boolean {
  if (!basePosition || !livePosition) return true
  return basePosition.x !== livePosition.x || basePosition.y !== livePosition.y
}

export function hasRemotePolylineChanged(
  basePositions: Array<MapPoint | null> | null | undefined,
  livePositions: Array<MapPoint | null> | null | undefined
): boolean {
  if (!livePositions) return true
  const base = basePositions || []
  if (base.length !== livePositions.length) return true

  for (let i = 0; i < base.length; i++) {
    const a = base[i]
    const b = livePositions[i]
    if (!a || !b) return true
    if (a.x !== b.x || a.y !== b.y) return true
  }

  return false
}
