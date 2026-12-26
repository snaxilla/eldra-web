import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Regression: a CSS `scale` on a Leaflet marker is applied on top of Leaflet's own
// translate3d() positioning, so on touch screens (pointer: coarse) every resize
// handle was drawn at 1.6x its true offset from the overlay. Touch sizing must come
// from the icon size instead.
describe('Quick Overlay handles on touch screens', () => {
  it('never scales the positioned marker element with CSS', () => {
    const vue = readFileSync('app/components/world/WorldMapLeaflet.client.vue', 'utf8')
    const rules = vue.match(/\.eldra-area-handle[^{]*\{[^}]*\}/g) ?? []
    expect(rules.length).toBeGreaterThan(0)
    for (const rule of rules) expect(rule).not.toMatch(/(^|[\s;{])scale\s*:/)
    expect(vue).not.toMatch(/pointer:\s*coarse\)\s*\{[^}]*eldra-area-handle/)
  })

  it('sizes handles through the icon instead', () => {
    const src = readFileSync('app/lib/eldra/area-template-layer.ts', 'utf8')
    expect(src).toMatch(/function handleSize/)
    expect(src).toMatch(/iconSize:\s*\[handleSize\(/)
  })
})
