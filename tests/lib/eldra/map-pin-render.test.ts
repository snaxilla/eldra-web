// Map Pin Configuration pass -- unit tests for app/lib/eldra/
// map-pin-render.ts, the pin-shape SVG markup shared by
// WorldMapLeaflet.client.vue's `makePinHtml` (the map) and the Map Pin
// Settings editor's own live preview, so both draw through one path.

import { describe, expect, it } from 'vitest'
import { buildMapPinSvgInner, buildMapPinSvgMarkup } from '../../../app/lib/eldra/map-pin-render'
import { DEFAULT_MAP_PIN_ICON_SVG } from '../../../app/lib/eldra/map-pin-icon-catalog'

describe('buildMapPinSvgInner', () => {
  it('substitutes the marker color into an icon that uses __PIN_BG__', () => {
    const inner = buildMapPinSvgInner('#ff0000', 'castle')
    expect(inner).toContain('fill="#ff0000"')
    expect(inner).not.toContain('__PIN_BG__')
  })

  it('falls back to the default blue when no color is given', () => {
    expect(buildMapPinSvgInner(null, 'castle')).toContain('fill="#3b82f6"')
    expect(buildMapPinSvgInner(undefined, 'castle')).toContain('fill="#3b82f6"')
    expect(buildMapPinSvgInner('', 'castle')).toContain('fill="#3b82f6"')
  })

  it('falls back to the plain-dot glyph for an unknown/retired icon key', () => {
    expect(buildMapPinSvgInner('#3b82f6', 'not-a-real-icon')).toBe(DEFAULT_MAP_PIN_ICON_SVG)
  })
})

describe('buildMapPinSvgMarkup', () => {
  it('wraps the icon inner markup in the pin-shape SVG with the marker color as the pin fill', () => {
    const markup = buildMapPinSvgMarkup('#10b981', 'marker')
    expect(markup).toContain('<svg')
    expect(markup).toContain('viewBox="0 0 34 44"')
    expect(markup).toContain('fill="#10b981"')
    expect(markup).toContain('<circle cx="17" cy="17" r="5.5" fill="white" />')
  })

  it('uses a brighter stroke only when selected', () => {
    expect(buildMapPinSvgMarkup('#3b82f6', 'marker', { selected: true })).toContain('stroke="#ffffff"')
    expect(buildMapPinSvgMarkup('#3b82f6', 'marker', { selected: false })).toContain('stroke="rgba(255,255,255,0.55)"')
    expect(buildMapPinSvgMarkup('#3b82f6', 'marker')).toContain('stroke="rgba(255,255,255,0.55)"')
  })
})
