/* eslint-disable @typescript-eslint/no-explicit-any -- Leaflet is handed in untyped (client-only), as in WorldMapLeaflet */
// Leaflet drawing + gestures for Quick Overlays / Area Templates. Client-only
// (it is handed the Leaflet namespace and map by WorldMapLeaflet.client.vue and
// never imports Leaflet itself). Everything here is DERIVED from the template's
// real-world size and the map's scale on every render; no Leaflet object is the
// source of truth for anything.
//
// INTERACTION MODEL (the reason this is its own module)
//   * Only the OUTLINE is interactive (a wide invisible stroke), never the
//     translucent interior. A big effect therefore never swallows panning, token
//     clicks or other objects under it.
//   * Click selects; dragging the outline (or the centre handle) moves it freely,
//     with no snapping; handles resize. Corner handles keep the opposite corner
//     fixed; the circle's handle sets its radius.
//   * The gesture previews locally and reports ONE change on release. Escape or a
//     lost pointer cancels and restores the saved geometry; nothing is reported.
//   * A viewer who may not manage a template can still select it (to read it)
//     but cannot start a gesture, and a drag that starts on its outline pans.
import {
  circleOutline, describeAreaSize, footprintOf, moveCentre, rectHandlePoint, rectangleCorners,
  resizeCircleRadius, resizeRectFromHandle, MIN_FOOTPRINT_UNITS,
  type RectHandle
} from './area-template'
import { isMapExtent, type MapExtent, type MapPoint, type MapScale } from './map-scale'

export type AreaRenderItem = {
  id: string
  layerId: string
  stackRank: number
  order: number
  locked: boolean
  shape: 'circle' | 'rectangle'
  label: string
  x: number
  y: number
  radiusMeters?: number
  widthMeters?: number
  heightMeters?: number
  displayUnit: 'ft' | 'm' | 'km' | 'mi'
  color: string
  fillOpacity: number
  visibility: 'world' | 'private'
  canManage: boolean
  // A not-yet-saved preview from the editor: drawn dashed, never interactive.
  draft?: boolean
}

export type AreaChange = {
  x?: number
  y?: number
  radiusMeters?: number
  widthMeters?: number
  heightMeters?: number
}

export type AreaLayerHost = {
  L: any
  getMap: () => any
  mapPointFor: (point: MapPoint) => any
  coordsFromLatLng: (latlng: any) => MapPoint
  paneFor: (layerId: string) => string | undefined
  getScale: () => MapScale | null
  getExtent: () => MapExtent | null
  // False while a measuring/placement tool owns the map's clicks.
  isInteractive: () => boolean
  getSelectedId: () => string | null
  onSelect: (id: string) => void
  onChange: (id: string, change: AreaChange) => void
}

type Geometry = { center: MapPoint, radius?: number, width?: number, height?: number }

type Rendered = {
  item: AreaRenderItem
  fill: any
  line: any
  hit: any | null
  label: any
  handles: Array<{ marker: any, kind: 'move' | 'circle' | RectHandle }>
}

type Gesture = {
  id: string
  kind: 'move' | 'circle' | RectHandle
  pointerId: number
  element: Element
  startClient: { x: number, y: number }
  startPointer: MapPoint
  base: Geometry
  current: Geometry
  moved: boolean
}

const HANDLE_PANE = 'eldraAreaHandles'
const DRAG_THRESHOLD_PX = 4

function escapeHtml(text: string) {
  return text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string))
}

// Handles are bigger on touch screens. Sized through the icon itself: a CSS
// `scale` on the marker would also scale Leaflet's own positioning transform.
function handleSize(kind: string): number {
  const base = kind === 'move' ? 22 : 18
  const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true
  return coarse ? Math.round(base * 1.6) : base
}

export function createAreaTemplateLayer(host: AreaLayerHost) {
  let group: any = null
  let rendered = new Map<string, Rendered>()
  let gesture: Gesture | null = null
  let escapeListener: ((event: KeyboardEvent) => void) | null = null

  const map = () => host.getMap()

  function ensureHandlePane() {
    const m = map()
    if (!m || m.getPane(HANDLE_PANE)) return
    const pane = m.createPane(HANDLE_PANE)
    // Stacked above every layer pane by the renderer's stylesheet (non-stack panes
    // are otherwise forced to z-index 1), so a handle is never under its own outline.
    pane.classList.add('eldra-area-handle-pane')
  }

  function geometryOf(item: AreaRenderItem, scale: MapScale): Geometry | null {
    const footprint = footprintOf(item, scale)
    if (!footprint) return null
    const center = { x: item.x, y: item.y }
    return footprint.shape === 'circle'
      ? { center, radius: footprint.radius }
      : { center, width: footprint.width, height: footprint.height }
  }

  function outlinePoints(item: AreaRenderItem, geometry: Geometry): MapPoint[] {
    return item.shape === 'circle'
      ? circleOutline(geometry.center, geometry.radius ?? 0)
      : rectangleCorners(geometry.center, geometry.width ?? 0, geometry.height ?? 0)
  }

  function labelText(item: AreaRenderItem, geometry: Geometry, scale: MapScale, withSize: boolean): string {
    const parts: string[] = []
    if (item.label) parts.push(`<strong>${escapeHtml(item.label)}</strong>`)
    if (withSize) {
      const size = item.shape === 'circle'
        ? { radiusMeters: (geometry.radius ?? 0) * scale.metersPerUnit }
        : { widthMeters: (geometry.width ?? 0) * scale.metersPerUnit, heightMeters: (geometry.height ?? 0) * scale.metersPerUnit }
      parts.push(escapeHtml(describeAreaSize(item.shape, size, item.displayUnit)))
    }
    return parts.join('<br>')
  }

  function labelIcon(html: string) {
    return host.L.divIcon({
      className: 'eldra-area-label-icon',
      html: html ? `<span class="eldra-area-label">${html}</span>` : '',
      iconSize: [0, 0]
    })
  }

  function handleSpecs(item: AreaRenderItem, geometry: Geometry): Array<{ kind: 'move' | 'circle' | RectHandle, at: MapPoint }> {
    const specs: Array<{ kind: 'move' | 'circle' | RectHandle, at: MapPoint }> = [{ kind: 'move', at: geometry.center }]
    if (item.shape === 'circle') {
      specs.push({ kind: 'circle', at: { x: geometry.center.x + (geometry.radius ?? 0), y: geometry.center.y } })
    } else {
      for (const kind of ['nw', 'ne', 'se', 'sw'] as RectHandle[]) {
        specs.push({ kind, at: rectHandlePoint(geometry.center, geometry.width ?? 0, geometry.height ?? 0, kind) })
      }
    }
    return specs
  }

  function clear() {
    endGesture()
    if (group && map()) map().removeLayer(group)
    group = null
    rendered = new Map()
  }

  function render(items: AreaRenderItem[]) {
    const L = host.L
    const m = map()
    if (!L || !m) return
    const gestureId = gesture?.id ?? null
    // A rebuild mid-gesture would replace the very element holding the pointer;
    // the committed state arrives after release instead.
    if (gesture && items.some((item) => item.id === gesture!.id)) return
    clear()
    const scale = host.getScale()
    if (!scale) return
    ensureHandlePane()
    group = L.layerGroup().addTo(m)
    const selectedId = host.getSelectedId()
    const interactive = host.isInteractive()
    void gestureId

    const sorted = [...items].sort((a, b) => a.stackRank - b.stackRank || a.order - b.order)
    for (const item of sorted) {
      const geometry = geometryOf(item, scale)
      if (!geometry) continue
      const latlngs = outlinePoints(item, geometry).map((point) => host.mapPointFor(point))
      const pane = host.paneFor(item.layerId)
      const selected = !item.draft && item.id === selectedId
      const fill = L.polygon(latlngs, { pane, stroke: false, fill: true, fillColor: item.color, fillOpacity: item.fillOpacity, interactive: false })
      const line = L.polygon(latlngs, {
        pane, fill: false, color: item.color, weight: selected ? 4 : 2.5, opacity: item.visibility === 'private' ? 0.65 : 1,
        dashArray: item.draft || item.visibility === 'private' ? '7 6' : undefined, interactive: false
      })
      fill.addTo(group)
      line.addTo(group)

      let hit: any = null
      if (!item.draft) {
        hit = L.polygon(latlngs, { pane, fill: false, color: '#000', weight: 16, opacity: 0.001, interactive: true, bubblingMouseEvents: false, className: 'eldra-area-hit' })
        hit.addTo(group)
        const element: Element | null = hit.getElement?.() ?? null
        if (element) {
          element.setAttribute('data-area-template-id', item.id)
          element.addEventListener('pointerdown', (event) => onOutlinePointerDown(item.id, 'move', event as PointerEvent))
        }
        hit.on('click', (event: any) => {
          // A click that ended a gesture already selected/changed; Leaflet's own
          // click must not also reach the map (placing a pin, clearing selection).
          event.originalEvent?.stopPropagation?.()
          if (!gestureJustEnded()) host.onSelect(item.id)
        })
      }

      const center = host.mapPointFor(geometry.center)
      const label = L.marker(center, { pane, interactive: false, keyboard: false, icon: labelIcon(labelText(item, geometry, scale, selected)) })
      label.addTo(group)

      const handles: Rendered['handles'] = []
      if (selected && item.canManage && !item.locked && interactive) {
        for (const spec of handleSpecs(item, geometry)) {
          const marker = L.marker(host.mapPointFor(spec.at), {
            pane: HANDLE_PANE,
            interactive: true,
            keyboard: false,
            bubblingMouseEvents: false,
            icon: L.divIcon({
              className: `eldra-area-handle eldra-area-handle-${spec.kind === 'move' ? 'move' : spec.kind === 'circle' ? 'radius' : 'corner'}`,
              html: '',
              iconSize: [handleSize(spec.kind), handleSize(spec.kind)]
            })
          })
          marker.addTo(group)
          const element: Element | null = marker.getElement?.() ?? null
          if (element) {
            element.setAttribute('data-area-handle', spec.kind)
            element.addEventListener('pointerdown', (event) => onOutlinePointerDown(item.id, spec.kind, event as PointerEvent))
          }
          marker.on('click', (event: any) => event.originalEvent?.stopPropagation?.())
          handles.push({ marker, kind: spec.kind })
        }
      }
      rendered.set(item.id, { item, fill, line, hit, label, handles })
    }
  }

  // ---- gestures -------------------------------------------------------------------

  let endedAt = 0
  const gestureJustEnded = () => Date.now() - endedAt < 350

  function pointerMapPoint(event: PointerEvent): MapPoint {
    return host.coordsFromLatLng(map().mouseEventToLatLng(event))
  }

  function onOutlinePointerDown(id: string, kind: Gesture['kind'], event: PointerEvent) {
    if (event.button !== 0 || gesture || !host.isInteractive()) return
    const entry = rendered.get(id)
    const scale = host.getScale()
    if (!entry || !scale) return
    const { item } = entry
    // Anyone may click an outline to select it; only a manager of an unlocked
    // template may drag or resize it. For everyone else the press is left to the
    // map, so a drag starting on the outline still pans.
    if (!item.canManage || item.locked) return
    if (kind !== 'move' && id !== host.getSelectedId()) return
    const base = geometryOf(item, scale)
    if (!base) return
    const element = event.currentTarget as Element
    gesture = {
      id, kind, pointerId: event.pointerId, element,
      startClient: { x: event.clientX, y: event.clientY },
      startPointer: pointerMapPoint(event),
      base, current: base, moved: false
    }
    map().dragging.disable()
    try { (element as HTMLElement).setPointerCapture?.(event.pointerId) } catch { /* no capture: window listeners still work */ }
    element.addEventListener('pointermove', onPointerMove as EventListener)
    element.addEventListener('pointerup', onPointerUp as EventListener)
    element.addEventListener('pointercancel', onPointerCancel as EventListener)
    escapeListener = (keyEvent) => {
      if (keyEvent.key !== 'Escape' || !gesture) return
      keyEvent.stopPropagation()
      cancelGesture()
    }
    document.addEventListener('keydown', escapeListener, true)
  }

  function geometryFor(g: Gesture, pointer: MapPoint): Geometry {
    const scale = host.getScale()!
    const minHalf = MIN_FOOTPRINT_UNITS / 2
    if (g.kind === 'move') {
      return { ...g.base, center: moveCentre(g.base.center, pointer.x - g.startPointer.x, pointer.y - g.startPointer.y, host.getExtent()) }
    }
    if (g.kind === 'circle') {
      return { center: g.base.center, radius: Math.max(minHalf, resizeCircleRadius(g.base.center, pointer)) }
    }
    void scale
    const next = resizeRectFromHandle({ center: g.base.center, width: g.base.width ?? 0, height: g.base.height ?? 0 }, g.kind, pointer)
    return { center: next.center, width: Math.max(MIN_FOOTPRINT_UNITS, next.width), height: Math.max(MIN_FOOTPRINT_UNITS, next.height) }
  }

  function applyPreview(entry: Rendered, geometry: Geometry) {
    const scale = host.getScale()
    if (!scale) return
    const latlngs = outlinePoints(entry.item, geometry).map((point) => host.mapPointFor(point))
    entry.fill.setLatLngs(latlngs)
    entry.line.setLatLngs(latlngs)
    entry.hit?.setLatLngs(latlngs)
    entry.label.setLatLng(host.mapPointFor(geometry.center))
    entry.label.setIcon(labelIcon(labelText(entry.item, geometry, scale, true)))
    const specs = new Map(handleSpecs(entry.item, geometry).map((spec) => [spec.kind, spec.at]))
    for (const handle of entry.handles) {
      const at = specs.get(handle.kind)
      if (at) handle.marker.setLatLng(host.mapPointFor(at))
    }
  }

  function onPointerMove(event: PointerEvent) {
    const g = gesture
    if (!g || event.pointerId !== g.pointerId) return
    if (!g.moved) {
      if (Math.hypot(event.clientX - g.startClient.x, event.clientY - g.startClient.y) < DRAG_THRESHOLD_PX) return
      g.moved = true
    }
    event.preventDefault()
    const entry = rendered.get(g.id)
    if (!entry) return
    g.current = geometryFor(g, pointerMapPoint(event))
    applyPreview(entry, g.current)
  }

  function onPointerUp(event: PointerEvent) {
    const g = gesture
    if (!g || event.pointerId !== g.pointerId) return
    const { id, moved, current, kind } = g
    const scale = host.getScale()
    endGesture()
    if (!moved) {
      // A press without a drag is a click: select (a handle press does nothing).
      if (kind === 'move') host.onSelect(id)
      return
    }
    if (!scale) return
    if (kind === 'move') host.onChange(id, { x: current.center.x, y: current.center.y })
    else if (kind === 'circle') host.onChange(id, { radiusMeters: (current.radius ?? 0) * scale.metersPerUnit })
    else {
      host.onChange(id, {
        x: current.center.x, y: current.center.y,
        widthMeters: (current.width ?? 0) * scale.metersPerUnit,
        heightMeters: (current.height ?? 0) * scale.metersPerUnit
      })
    }
  }

  function onPointerCancel(event: PointerEvent) {
    if (!gesture || event.pointerId !== gesture.pointerId) return
    cancelGesture()
  }

  // Escape / lost pointer: put the saved geometry back and report nothing.
  function cancelGesture() {
    const g = gesture
    if (!g) return
    const entry = rendered.get(g.id)
    endGesture()
    if (entry) applyPreview(entry, g.base)
  }

  function endGesture() {
    const g = gesture
    if (!g) return
    try { (g.element as HTMLElement).releasePointerCapture?.(g.pointerId) } catch { /* already released */ }
    g.element.removeEventListener('pointermove', onPointerMove as EventListener)
    g.element.removeEventListener('pointerup', onPointerUp as EventListener)
    g.element.removeEventListener('pointercancel', onPointerCancel as EventListener)
    if (escapeListener) document.removeEventListener('keydown', escapeListener, true)
    escapeListener = null
    gesture = null
    endedAt = Date.now()
    map()?.dragging.enable()
  }

  // ---- hit testing for the context menu / overlap chooser --------------------------------

  function distanceToSegment(p: { x: number, y: number }, a: { x: number, y: number }, b: { x: number, y: number }) {
    const dx = b.x - a.x
    const dy = b.y - a.y
    const lengthSq = dx * dx + dy * dy
    const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq))
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
  }

  // Templates whose OUTLINE is within `radiusPx` of a container point. The
  // interior is deliberately not a hit area.
  function outlineCandidates(containerPoint: { x: number, y: number }, radiusPx: number) {
    const m = map()
    const scale = host.getScale()
    const out: Array<{ id: string, label: string, distancePx: number, stackRank: number }> = []
    if (!m || !scale) return out
    for (const entry of rendered.values()) {
      if (entry.item.draft) continue
      const geometry = geometryOf(entry.item, scale)
      if (!geometry) continue
      const points = outlinePoints(entry.item, geometry).map((point) => m.latLngToContainerPoint(host.mapPointFor(point)))
      let best = Infinity
      for (let i = 0; i < points.length; i += 1) best = Math.min(best, distanceToSegment(containerPoint, points[i], points[(i + 1) % points.length]))
      if (best <= radiusPx) out.push({ id: entry.item.id, label: entry.item.label || (entry.item.shape === 'circle' ? 'Circle overlay' : 'Rectangle overlay'), distancePx: best, stackRank: entry.item.stackRank })
    }
    return out
  }

  // A rough camera target: the template's bounding box in map coordinates.
  function boundsOf(item: AreaRenderItem): { min: MapPoint, max: MapPoint } | null {
    const scale = host.getScale()
    if (!scale) return null
    const geometry = geometryOf(item, scale)
    if (!geometry) return null
    const points = outlinePoints(item, geometry)
    const xs = points.map((p) => p.x)
    const ys = points.map((p) => p.y)
    const extent = host.getExtent()
    void (extent && isMapExtent(extent))
    return { min: { x: Math.min(...xs), y: Math.min(...ys) }, max: { x: Math.max(...xs), y: Math.max(...ys) } }
  }

  return {
    render,
    clear,
    cancelGesture,
    isGesturing: () => gesture !== null,
    outlineCandidates,
    boundsOf
  }
}
