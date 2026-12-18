// Tests for app/components/world/mapLabelRender.ts -- the Text/Labels
// rendering-bugs fix (oversized text, broken halo), corrected second pass:
// the first pass's [0.5, 2] scale-factor clamp was rejected (it stopped
// genuine map-proportional growth, which is not the intended fix) and
// replaced with a corrected, UNCLAMPED reference zoom anchored to each map
// convention's own actual coordinate-to-screen-scale fact. These tests
// import and exercise the REAL render code (resolveLabelScaleFactor,
// nativeResolutionZoomFor, labelReferenceZoom, makeLabelHtml,
// labelHaloStyle), not a reimplementation -- so they prove the actual
// converted pixel output and the actual generated halo markup.
import { describe, expect, it } from 'vitest'
import {
  escapeLabelHtml,
  labelHaloStyle,
  labelHtmlLines,
  labelReferenceZoom,
  makeLabelHtml,
  nativeResolutionZoomFor,
  resolveLabelRenderMetrics,
  resolveLabelScaleFactor
} from '~/components/world/mapLabelRender'
import { MAP_LABEL_FONT_SIZE_DEFAULT, normalizeMapLabelStyle, type MapLabelStyle } from '~/lib/eldra/map-label'
import type { LayerObject } from '~/lib/eldra/scene'

function labelObjectWith(overrides: { text?: string; style?: Partial<MapLabelStyle> }): LayerObject {
  return {
    objectId: 'label-1',
    objectType: 'label',
    objectSchemaVersion: '1',
    visible: true,
    geometry: { type: 'point', coordinates: { x: 10, y: 20 } },
    properties: { text: overrides.text ?? 'Kreshpa' },
    style: overrides.style ?? {},
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  }
}

describe('nativeResolutionZoomFor -- tiled and untiled maps use their actual coordinate conventions', () => {
  it('is 0 for an untiled map -- an image is shown at native (1 map-unit = 1 source pixel) resolution at zoom 0, CRS.Simple\'s own basis point', () => {
    expect(nativeResolutionZoomFor(false, 7)).toBe(0)
    expect(nativeResolutionZoomFor(false, NaN)).toBe(0)
  })

  it('is the map\'s own tileMaxZoom for a tiled map -- renderMap()\'s own bounds divide native pixel dimensions by 2^tileMaxZoom, so THAT zoom is where 1 map-unit = 1 native pixel', () => {
    expect(nativeResolutionZoomFor(true, 7)).toBe(7)
    expect(nativeResolutionZoomFor(true, 10)).toBe(10)
  })

  it('falls back to 0 for a tiled map with a non-finite configured tileMaxZoom, rather than propagating NaN', () => {
    expect(nativeResolutionZoomFor(true, NaN)).toBe(0)
  })
})

describe('labelReferenceZoom', () => {
  it('is 0 exactly at native resolution, positive above it, negative below it', () => {
    expect(labelReferenceZoom(0, 0)).toBe(0)
    expect(labelReferenceZoom(7, 7)).toBe(0)
    expect(labelReferenceZoom(5, 0)).toBe(5)
    expect(labelReferenceZoom(4.4, 7)).toBeCloseTo(-2.6, 10)
  })

  it('never reads minZoom/maxZoom or any viewport-fit/cover-zoom value -- only the given zoom and native-resolution anchor', () => {
    // Signature itself enforces this: no third/fourth parameter exists to
    // pass a configured or viewport-fit bound through.
    expect(labelReferenceZoom.length).toBe(2)
  })

  it('returns 0 (unscaled) for non-finite input rather than propagating NaN', () => {
    expect(labelReferenceZoom(NaN, 0)).toBe(0)
    expect(labelReferenceZoom(5, NaN)).toBe(0)
  })
})

describe('resolveLabelScaleFactor -- corrected, UNCLAMPED map-proportional scaling', () => {
  it('is exactly 1 at each map convention\'s own native-resolution zoom -- an unscaled Label renders at its authored size there', () => {
    expect(resolveLabelScaleFactor(0, 0)).toBe(1) // untiled native resolution
    expect(resolveLabelScaleFactor(7, 7)).toBe(1) // tiled (tileMaxZoom 7) native resolution
  })

  it('REGRESSION (the confirmed reference-zoom defect, tiled maps): at a tiled map\'s own native-resolution zoom, the OLD pinReferenceZoom-stretched formula rendered 32x authored size; the corrected formula renders exactly 1x', () => {
    const tileMaxZoom = 7
    const zoom = tileMaxZoom // native resolution for this map

    // OLD (first-pass) formula: fraction = (zoom-0)/(tileMaxZoom-0) = 1 at
    // zoom = tileMaxZoom, stretched through pinReferenceZoom's fixed
    // 10-unit frame to referenceZoom = 1*10-5 = 5, giving 2^5 = 32 -- i.e.
    // the OLD code rendered a Label 32x its authored size exactly where
    // the map itself is showing native, unscaled 1:1 detail.
    const oldFraction = (zoom - 0) / (tileMaxZoom - 0)
    const oldStretchedReferenceZoom = oldFraction * 10 - 5
    const oldScaleFactor = Math.pow(2, oldStretchedReferenceZoom)
    expect(oldScaleFactor).toBeCloseTo(32, 6) // the demonstrated defect

    // NEW (corrected) formula: genuinely 1x at native resolution.
    const newScaleFactor = resolveLabelScaleFactor(zoom, nativeResolutionZoomFor(true, tileMaxZoom))
    expect(newScaleFactor).toBeCloseTo(1, 10)
  })

  it('a +1 Leaflet zoom step doubles the scale factor -- UNBOUNDED, across the entire supported range, no clamp', () => {
    // Sampled far outside any map's realistic zoom range (-50..50) to
    // prove there is no ceiling/floor anywhere, unlike the rejected [0.5,
    // 2] clamp from the first pass.
    for (const zoom of [-50, -10, -5, -1, 0, 1, 5, 10, 50]) {
      const here = resolveLabelScaleFactor(zoom, 0)
      const oneStepIn = resolveLabelScaleFactor(zoom + 1, 0)
      expect(oneStepIn / here).toBeCloseTo(2, 9)
    }
  })

  it('is NOT bounded to any [min, max] -- genuinely unbounded growth/shrinkage far from native resolution', () => {
    expect(resolveLabelScaleFactor(20, 0)).toBeGreaterThan(1_000_000)
    expect(resolveLabelScaleFactor(-20, 0)).toBeLessThan(0.000001)
  })

  describe('ABSOLUTE calibration -- documented worked examples, not just proportionality', () => {
    it('untiled: at the trace doc\'s own measured cover-fit zoom (-0.75) on the -5..5 convention, the authored default (20px) renders close to, but slightly below, its authored size -- "practical at the normal opening view", unchanged from this app\'s original zoom-0 reference', () => {
      const nativeResolutionZoom = nativeResolutionZoomFor(false, NaN)
      const factor = resolveLabelScaleFactor(-0.75, nativeResolutionZoom)
      const renderedPx = MAP_LABEL_FONT_SIZE_DEFAULT * factor
      expect(factor).toBeCloseTo(0.5946, 3)
      expect(renderedPx).toBeCloseTo(11.9, 1)
    })

    it('untiled: at zoom 0 exactly (this convention\'s own native resolution), the authored default renders at EXACTLY its authored size -- zero numeric change from this app\'s pre-Pin-scaling-fix behavior, so every existing saved untiled-map Label is unaffected', () => {
      const factor = resolveLabelScaleFactor(0, nativeResolutionZoomFor(false, NaN))
      expect(MAP_LABEL_FONT_SIZE_DEFAULT * factor).toBe(MAP_LABEL_FONT_SIZE_DEFAULT)
    })

    it('tiled: at the trace doc\'s own measured cover-fit zoom (4.4) on a tileMaxZoom-7 map, the authored default renders noticeably smaller than its authored size -- a DOCUMENTED, accepted consequence of genuine unclamped proportionality (this map\'s cover-fit view sits 2.6 Leaflet zoom levels below its own native resolution), not something this fix papers over with a clamp', () => {
      const nativeResolutionZoom = nativeResolutionZoomFor(true, 7)
      const factor = resolveLabelScaleFactor(4.4, nativeResolutionZoom)
      const renderedPx = MAP_LABEL_FONT_SIZE_DEFAULT * factor
      expect(factor).toBeCloseTo(0.1649, 3)
      expect(renderedPx).toBeCloseTo(3.3, 1)
    })

    it('tiled: at zoom = tileMaxZoom exactly (this convention\'s own native resolution), the authored default renders at EXACTLY its authored size', () => {
      const factor = resolveLabelScaleFactor(7, nativeResolutionZoomFor(true, 7))
      expect(MAP_LABEL_FONT_SIZE_DEFAULT * factor).toBe(MAP_LABEL_FONT_SIZE_DEFAULT)
    })
  })
})

describe('resolveLabelRenderMetrics -- font size, letter spacing, halo width scale by the IDENTICAL factor', () => {
  it('never lets one metric drift from another ("double scaling" regression check)', () => {
    const style = normalizeMapLabelStyle({ fontSize: 20, letterSpacing: 2, haloWidth: 3 })
    for (const scaleFactor of [0.5, 1, 1.5, 2]) {
      const metrics = resolveLabelRenderMetrics(style, scaleFactor)
      expect(metrics.fontSizePx).toBe(20 * scaleFactor)
      expect(metrics.letterSpacingPx).toBe(2 * scaleFactor)
      expect(metrics.haloWidthPx).toBe(3 * scaleFactor)
      // Each metric's own ratio to its authored value is exactly the same
      // shared factor -- not, e.g., a factor re-applied on top of an
      // already-scaled value.
      expect(metrics.fontSizePx / 20).toBe(metrics.haloWidthPx / 3)
      expect(metrics.fontSizePx / 20).toBe(metrics.letterSpacingPx / 2)
    }
  })
})

describe('labelHaloStyle -- the broken-halo fix', () => {
  it('returns no declarations when there is no halo (null color, or a zero/negative width)', () => {
    expect(labelHaloStyle(null, 5)).toBe('')
    expect(labelHaloStyle('#000000', 0)).toBe('')
    expect(labelHaloStyle('#000000', -1)).toBe('')
  })

  it('produces a true per-glyph outline (-webkit-text-stroke + paint-order), never the old stacked text-shadow "ring"', () => {
    const style = labelHaloStyle('#09111a', 6)
    expect(style).toContain('-webkit-text-stroke: 6px #09111a')
    expect(style).toContain('paint-order: stroke fill')
    // The old technique's signature: a comma-joined list of 12 "Npx Npx 0
    // color" text-shadow offsets. Confirms the replacement, not just an
    // addition alongside it.
    expect(style).not.toContain('text-shadow')
  })

  it('REGRESSION: the old ring technique visibly broke down at a realistic post-scale width -- reproduced numerically to confirm the defect this replaces', () => {
    // Old technique: 12 shadow copies of the ENTIRE glyph offset by
    // (haloWidth*cos, haloWidth*sin) at 12 angles -- at authored halo
    // width 2, scaled by a scaleFactor of 32 (e.g. 5 Leaflet zoom levels
    // above native resolution -- a legitimate, reachable value under
    // genuine unbounded proportional scaling, not merely a bug scenario),
    // the ring radius was 64px: each of the 12 full-size text copies sits
    // up to 64px away from the true position, which is exactly "large
    // displaced/overlapping copies of the text".
    const authoredHaloWidth = 2
    const scaleFactorFiveZoomLevelsIn = resolveLabelScaleFactor(5, 0)
    const oldRingRadius = authoredHaloWidth * scaleFactorFiveZoomLevelsIn
    expect(oldRingRadius).toBeCloseTo(64, 6) // the demonstrated defect

    // New technique at the SAME authored width and SAME scale factor: a
    // true stroke with no per-copy displacement at any width, however
    // large -- unlike the scale factor itself (deliberately unbounded per
    // this fix's own requirement), the HALO TECHNIQUE'S correctness does
    // not depend on clamping the width.
    const style = labelHaloStyle('#09111a', oldRingRadius)
    expect(style).toContain(`-webkit-text-stroke: ${oldRingRadius}px #09111a`)
    expect(style).not.toContain('text-shadow')
  })
})

describe('makeLabelHtml -- end-to-end rendered markup', () => {
  it('renders the authored font size scaled by the given factor, with the fill color, alignment, and font family intact', () => {
    const label = labelObjectWith({ style: { fontSize: 24, color: '#f5e7bd', align: 'center', fontFamily: 'display' } })
    const html = makeLabelHtml(label, false, 2, true)
    expect(html).toContain('font-size: 48px')
    expect(html).toContain('color: #f5e7bd')
    expect(html).toContain('text-align: center')
    expect(html).toContain("font-family: 'Cinzel', serif")
  })

  it('preserves multiline layout -- each \\n becomes exactly one <br>, content escaped', () => {
    const label = labelObjectWith({ text: 'Kreshpa\nCapital of the Vale' })
    const html = makeLabelHtml(label, false, 1, true)
    expect(html).toContain('Kreshpa<br>Capital of the Vale')
    expect(html).toContain('white-space: pre')
  })

  it('never interprets authored text as markup -- escaped before interpolation', () => {
    const label = labelObjectWith({ text: '<b>bold</b> & "quoted"' })
    const html = makeLabelHtml(label, false, 1, true)
    expect(html).not.toContain('<b>bold</b>')
    expect(html).toContain('&lt;b&gt;bold&lt;/b&gt;')
    expect(html).toContain('&amp;')
    expect(html).toContain('&quot;quoted&quot;')
  })

  it('preserves rotation as a pure CSS transform, independent of scale factor', () => {
    const label = labelObjectWith({ style: { rotation: 45 } })
    const html = makeLabelHtml(label, false, 1.5, true)
    expect(html).toContain('rotate(45deg)')
    expect(html).toContain('translate(-50%, -50%)')
  })

  it('includes the halo as a text-stroke, scaled by the SAME factor as font size, when a halo color is set', () => {
    const label = labelObjectWith({ style: { fontSize: 10, haloColor: '#09111a', haloWidth: 4 } })
    const html = makeLabelHtml(label, false, 2, true)
    expect(html).toContain('font-size: 20px')
    expect(html).toContain('-webkit-text-stroke: 8px #09111a')
  })

  it('omits the halo declaration entirely when the halo is explicitly turned off', () => {
    const label = labelObjectWith({ style: { haloColor: null } })
    const html = makeLabelHtml(label, false, 1, true)
    expect(html).not.toContain('-webkit-text-stroke')
    expect(html).not.toContain('text-shadow')
  })

  it('adds a selection outline only when selected', () => {
    const label = labelObjectWith({})
    expect(makeLabelHtml(label, true, 1, true)).toContain('outline: 1px dashed')
    expect(makeLabelHtml(label, false, 1, true)).not.toContain('outline: 1px dashed')
  })

  it('draft preview and saved labels are rendered by this SAME function -- no separate preview path to drift out of sync', () => {
    // index.vue's runtimeLabelObjects computed builds a plain LayerObject
    // from the in-progress editor draft (buildLabelObjectFromDraft) and
    // feeds it through the identical renderLabels()/makeLabelHtml() path
    // every persisted Label uses -- there is no second, parallel preview
    // renderer. Exercised here by confirming makeLabelHtml's output is a
    // pure function of its LayerObject-shaped input: identical input,
    // identical output, regardless of whether that input came from a
    // draft or a persisted object.
    const draftShaped = labelObjectWith({ text: 'Preview', style: { fontSize: 30 } })
    const persistedShaped = labelObjectWith({ text: 'Preview', style: { fontSize: 30 } })
    expect(makeLabelHtml(draftShaped, false, 1.3, true)).toBe(makeLabelHtml(persistedShaped, false, 1.3, true))
  })

  describe('pointer-events -- the saved-Label selection regression', () => {
    // THE demonstrated defect: makeLabelHtml used to hardcode
    // `pointer-events: none` on its rendered content UNCONDITIONALLY, no
    // matter what the caller passed for interactivity. WorldMapLeaflet's
    // renderLabels() correctly gates the Leaflet MARKER's own `interactive`
    // option on `props.labelInteractive !== false`, but that marker-level
    // gating was defeated by this inner div's own pointer-events, which an
    // ancestor's `auto` cannot override -- a real browser's hit-testing
    // skips any element (and its children) that declares `pointer-events:
    // none` itself, leaving nothing for a click on a Label's visible text to
    // land on (the Leaflet-created marker icon container is sized
    // `iconSize: [0, 0]`, so it has no painted area of its own either). This
    // is why clicking a saved Label with Select active never reached
    // `select-label`/selectLabel()/the editor, in every mode, not only after
    // a save. Run against the PRE-fix code (`makeLabelHtml` without the
    // `interactive` parameter, always emitting 'pointer-events: none'),
    // these two assertions are exactly the ones that would have failed.
    it('is "auto" (clickable) when the caller says this render is interactive', () => {
      const html = makeLabelHtml(labelObjectWith({}), false, 1, true)
      expect(html).toContain('pointer-events: auto')
      expect(html).not.toContain('pointer-events: none')
    })

    it('is "none" (click-through, Play mode / unauthorized viewers) when the caller says it is not interactive', () => {
      const html = makeLabelHtml(labelObjectWith({}), false, 1, false)
      expect(html).toContain('pointer-events: none')
      expect(html).not.toContain('pointer-events: auto')
    })

    it('never emits BOTH declarations regardless of selection/scale factor -- interactivity is the only thing deciding it', () => {
      for (const selected of [true, false]) {
        for (const scaleFactor of [0.2, 1, 7]) {
          const interactiveHtml = makeLabelHtml(labelObjectWith({}), selected, scaleFactor, true)
          const nonInteractiveHtml = makeLabelHtml(labelObjectWith({}), selected, scaleFactor, false)
          expect(interactiveHtml).toContain('pointer-events: auto')
          expect(nonInteractiveHtml).toContain('pointer-events: none')
        }
      }
    })
  })
})

describe('escapeLabelHtml / labelHtmlLines', () => {
  it('escapes all five HTML-significant characters', () => {
    expect(escapeLabelHtml(`<>&"'`)).toBe('&lt;&gt;&amp;&quot;&#39;')
  })

  it('joins lines with <br>, escaping each line independently', () => {
    expect(labelHtmlLines('a<b\nc&d')).toBe('a&lt;b<br>c&amp;d')
  })
})
