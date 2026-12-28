// Pin right-click targeting. The defect: a pin was hit by an 18px circle around
// its anchor (the TIP), so the head -- 20-28px above the tip at normal zoom -- and
// the sides missed and the empty-map menu opened. A pin is now hit by its visible
// marker box plus padding, the same area a left-click uses.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { MOVE_POINT_HIT_RADIUS_PX, pinHitBox, pinHitPadding, pointInBox } from '../../../app/components/world/mapObjectMove'

const tip = { x: 400, y: 300 }
const size = { width: 20, height: 28 } // the base marker, scale 1

describe('pin hit box', () => {
  const box = pinHitBox(tip, size, pinHitPadding(false))
  const hit = (dx: number, dy: number) => pointInBox({ x: tip.x + dx, y: tip.y + dy }, box)

  it('covers the whole visible marker: tip, centre, head, sides', () => {
    expect(hit(0, -1)).toBe(true) // tip
    expect(hit(0, -14)).toBe(true) // centre
    expect(hit(0, -27)).toBe(true) // top of the head
    expect(hit(-9, -20)).toBe(true) // left side of the head
    expect(hit(9, -20)).toBe(true)
  })

  it('the old circle around the tip missed these visible points', () => {
    for (const [dx, dy] of [[0, -27], [-9, -24], [9, -24]] as const) {
      expect(Math.hypot(dx, dy)).toBeGreaterThan(MOVE_POINT_HIT_RADIUS_PX)
      expect(hit(dx, dy)).toBe(true)
    }
  })

  it('adds only modest padding: points well outside the marker do not hit', () => {
    expect(hit(0, -35)).toBe(false)
    expect(hit(16, -14)).toBe(false)
    expect(hit(0, 10)).toBe(false)
  })

  it('touch gets a larger target than a mouse', () => {
    const touch = pinHitBox(tip, size, pinHitPadding(true))
    expect(pointInBox({ x: 400 + 18, y: 300 - 14 }, touch)).toBe(true)
    expect(pointInBox({ x: 400 + 18, y: 300 - 14 }, box)).toBe(false)
  })

  it('scales with the marker size', () => {
    const big = pinHitBox(tip, { width: 40, height: 56 }, 4)
    expect(pointInBox({ x: 400, y: 300 - 50 }, big)).toBe(true)
    expect(pointInBox({ x: 400, y: 300 - 50 }, box)).toBe(false)
  })
})

describe('renderer wiring', () => {
  const src = readFileSync('app/components/world/WorldMapLeaflet.client.vue', 'utf8')
  const fn = src.slice(src.indexOf('function findMovableHitCandidates'), src.indexOf('for (const labelObject'))

  it('hit-tests pins by the marker box built from the same size as the rendered icon', () => {
    expect(fn).toContain('pinHitBox(tip, pinSize')
    expect(fn).not.toMatch(/pinToLatLng\(pin\)\)\s*\n\s*const distancePx[^\n]*\n\s*if \(distancePx <= MOVE_POINT_HIT_RADIUS_PX\)/)
    const render = src.slice(src.indexOf('function renderPins'), src.indexOf('function tokenPosition'))
    expect(render).toContain('pinMarkerSize()')
  })

  it('a touch long-press uses the larger touch target', () => {
    expect(src).toContain("reportContextMenu(clientX, clientY, 'pointer', true)")
  })

  it('only a long-press suppresses the native contextmenu; mouse right-clicks in quick succession are never swallowed', () => {
    const handler = src.slice(src.indexOf('function handleMapContextMenu'), src.indexOf('function handleMapKeydown'))
    expect(handler).toContain('longPressFiredAt')
    expect(handler).not.toMatch(/lastContextMenuAt/)
    expect(handler).not.toMatch(/longPressFiredAt = Date\.now\(\)/)
  })
})
