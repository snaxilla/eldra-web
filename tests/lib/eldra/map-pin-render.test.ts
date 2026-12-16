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
    const inner = buildMapPinSvgInner('#3b82f6', 'castle', null, { zoom: 200, offsetX: 10, offsetY: 10, trim: true, area: 'full', frame: 'fill' })
    expect(inner).not.toContain('<image')
    expect(inner).not.toContain('<clipPath')
  })
})

describe('buildMapPinSvgInner -- Full-Interior Artwork Area pass (area/frame)', () => {
  it('defaults to the pre-existing rectangular box clip when area is omitted', () => {
    const inner = buildMapPinSvgInner('#3b82f6', 'castle', 'file-1')
    expect(inner).toContain('<rect x="9" y="9" width="16" height="14"')
    expect(inner).not.toContain('<path d="M17 1.5')
  })

  it('clips to a shrunk copy of the pin silhouette for area: full, not a rectangle', () => {
    const inner = buildMapPinSvgInner('#3b82f6', 'castle', 'file-1', { ...DEFAULT_ARTWORK_ADJUSTMENT, area: 'full' })
    // Scope to the <clipPath> content itself -- the hidden fallback glyph
    // (always present alongside the clip, regardless of area) legitimately
    // contains its own unrelated <rect>.
    const clipPathContent = inner.match(/<clipPath[^>]*>([\s\S]*?)<\/clipPath>/)?.[1] ?? ''
    expect(clipPathContent).not.toContain('<rect')
    expect(clipPathContent).toContain('<path d="M17 1.5')
    // The clip path is the pin silhouette's own `d`, transformed by a
    // scale-about-center -- never a hand-drawn second curve that could
    // drift from the real shape.
    expect(inner).toMatch(/<path d="M17 1\.5[^"]+" transform="translate\(17 17\) scale\(0\.87\) translate\(-17 -17\)" \/>/)
  })

  it('uses a larger fit/clip box for area: full than the legacy box', () => {
    const boxInner = buildMapPinSvgInner('#3b82f6', 'castle', 'file-1', { ...DEFAULT_ARTWORK_ADJUSTMENT, area: 'box' })
    const fullInner = buildMapPinSvgInner('#3b82f6', 'castle', 'file-1', { ...DEFAULT_ARTWORK_ADJUSTMENT, area: 'full' })
    const widthOf = (markup: string) => Number(markup.match(/<image[^>]*width="([\d.]+)"/)?.[1])
    expect(widthOf(fullInner)).toBeGreaterThan(widthOf(boxInner))
  })

  it('uses "meet" (contain) for frame: fit and "slice" (cover) for frame: fill', () => {
    const fit = buildMapPinSvgInner('#3b82f6', 'castle', 'file-1', { ...DEFAULT_ARTWORK_ADJUSTMENT, frame: 'fit' })
    const fill = buildMapPinSvgInner('#3b82f6', 'castle', 'file-1', { ...DEFAULT_ARTWORK_ADJUSTMENT, frame: 'fill' })
    expect(fit).toContain('preserveAspectRatio="xMidYMid meet"')
    expect(fill).toContain('preserveAspectRatio="xMidYMid slice"')
  })

  it('never stretches -- preserveAspectRatio is always one of the two non-stretching keywords', () => {
    for (const frame of ['fit', 'fill'] as const) {
      for (const area of ['box', 'full'] as const) {
        const inner = buildMapPinSvgInner('#3b82f6', 'castle', 'file-1', { ...DEFAULT_ARTWORK_ADJUSTMENT, area, frame })
        expect(inner).toMatch(/preserveAspectRatio="xMidYMid (meet|slice)"/)
      }
    }
  })
})

describe('buildMapPinSvgMarkup -- render order (background -> artwork -> border)', () => {
  it('draws the background fill before the artwork/glyph, and the border stroke after it', () => {
    const markup = buildMapPinSvgMarkup('#10b981', 'castle', { artworkFileId: 'file-1', artworkAdjustment: { ...DEFAULT_ARTWORK_ADJUSTMENT, area: 'full' } })
    const backgroundIndex = markup.indexOf('fill="#10b981"')
    const imageIndex = markup.indexOf('<image')
    const borderIndex = markup.indexOf('stroke="rgba(255,255,255,0.55)"')
    expect(backgroundIndex).toBeGreaterThan(-1)
    expect(imageIndex).toBeGreaterThan(-1)
    expect(borderIndex).toBeGreaterThan(-1)
    expect(backgroundIndex).toBeLessThan(imageIndex)
    expect(imageIndex).toBeLessThan(borderIndex)
  })

  it('draws the silhouette as exactly one fill-only background path and one stroke-only border path, with no artwork', () => {
    const markup = buildMapPinSvgMarkup('#10b981', 'castle')
    // The silhouette `d` is reused for both -- match on it directly
    // rather than on `fill="#10b981"` alone, since some built-in glyphs
    // (e.g. 'castle') also legitimately use the pin color for their own
    // internal cutout, independent of the outer silhouette.
    const silhouetteOccurrences = markup.match(/d="M17 1\.5C8\.44[^"]+Z"/g)
    expect(silhouetteOccurrences).toHaveLength(2)
    expect(markup).toContain('fill="#10b981"')
    expect(markup).toContain('fill="none"')
    expect(markup).toContain('stroke="rgba(255,255,255,0.55)"')
  })
})
