// Map Pin Configuration pass -- unit tests for app/lib/eldra/
// map-pin-render.ts, the pin-shape SVG markup shared by
// WorldMapLeaflet.client.vue's `makePinHtml` (the map) and the Map Pin
// Settings editor's own live preview, so both draw through one path.

import { describe, expect, it } from 'vitest'
import { buildMapPinArtworkUrl, buildMapPinSvgInner, buildMapPinSvgMarkup } from '../../../app/lib/eldra/map-pin-render'
import { DEFAULT_MAP_PIN_ICON_SVG } from '../../../app/lib/eldra/map-pin-icon-catalog'
import { DEFAULT_ARTWORK_ADJUSTMENT } from '../../../app/lib/eldra/map-pin-styles'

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

describe('buildMapPinArtworkUrl -- Custom Pin Artwork Sizing pass', () => {
  it('returns the plain pin-icon preset URL by default', () => {
    expect(buildMapPinArtworkUrl('file-1')).toBe('/api/assets/file-1?preset=pin-icon')
  })

  it('appends &trim=1 only when requested', () => {
    expect(buildMapPinArtworkUrl('file-1', true)).toBe('/api/assets/file-1?preset=pin-icon&trim=1')
    expect(buildMapPinArtworkUrl('file-1', false)).toBe('/api/assets/file-1?preset=pin-icon')
  })

  it('returns empty string for a missing file id regardless of trim', () => {
    expect(buildMapPinArtworkUrl(null, true)).toBe('')
    expect(buildMapPinArtworkUrl(undefined, true)).toBe('')
  })
})

describe('buildMapPinSvgInner -- Custom Pin Artwork Sizing (clip + transform)', () => {
  it('clips artwork to the fixed inner box and never the default/no-artwork case', () => {
    const withArtwork = buildMapPinSvgInner('#3b82f6', 'castle', 'file-1')
    expect(withArtwork).toContain('<clipPath')
    expect(withArtwork).toContain('<rect x="9" y="9" width="16" height="14"')
    expect(withArtwork).toContain('clip-path="url(#')

    const withoutArtwork = buildMapPinSvgInner('#3b82f6', 'castle')
    expect(withoutArtwork).not.toContain('<clipPath')
  })

  it('applies no visible transform at the default (100% zoom, centered) adjustment', () => {
    const inner = buildMapPinSvgInner('#3b82f6', 'castle', 'file-1', DEFAULT_ARTWORK_ADJUSTMENT)
    expect(inner).toContain('scale(1)')
    expect(inner).toContain('translate(0 0)')
  })

  it('reflects a non-default zoom/position in the transform', () => {
    const inner = buildMapPinSvgInner('#3b82f6', 'castle', 'file-1', { zoom: 200, offsetX: 25, offsetY: -25, trim: false })
    expect(inner).toContain('scale(2)')
    // offsetX=25% of width(16)=4, offsetY=-25% of height(14)=-3.5
    expect(inner).toContain('translate(4 -3.5)')
  })

  it('requests the trimmed derivative URL only when trim is enabled', () => {
    const trimmed = buildMapPinSvgInner('#3b82f6', 'castle', 'file-1', { ...DEFAULT_ARTWORK_ADJUSTMENT, trim: true })
    expect(trimmed).toContain('&trim=1')

    const untrimmed = buildMapPinSvgInner('#3b82f6', 'castle', 'file-1', DEFAULT_ARTWORK_ADJUSTMENT)
    expect(untrimmed).not.toContain('trim=1')
  })

  it('generates a distinct clip-path id on every call (markup is reused many times via v-html on one page)', () => {
    const first = buildMapPinSvgInner('#3b82f6', 'castle', 'file-1')
    const second = buildMapPinSvgInner('#3b82f6', 'castle', 'file-1')
    const idOf = (markup: string) => markup.match(/clipPath id="([^"]+)"/)?.[1]
    expect(idOf(first)).toBeTruthy()
    expect(idOf(first)).not.toBe(idOf(second))
  })

  it('still falls back to the hidden glyph wrapper when there is no artwork, regardless of adjustment', () => {
    const inner = buildMapPinSvgInner('#3b82f6', 'castle', null, { zoom: 200, offsetX: 10, offsetY: 10, trim: true })
    expect(inner).not.toContain('<image')
    expect(inner).not.toContain('<clipPath')
  })
})
