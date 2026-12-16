// Map Pin Configuration pass. The pin-shape SVG markup, extracted out of
// WorldMapLeaflet.client.vue's own `makePinHtml` so the Map Pin Settings
// editor (icon picker swatches, color swatches, the editor's own live
// marker preview) can render through the EXACT same path the map itself
// does -- "Show live marker previews using the same rendering path as the
// map, including the selected color/icon combination" (task SCOPE). This
// is pure data->markup, has no Vue/Leaflet dependency, and only ever draws
// `resolveMapPinIconSvg`'s developer-authored catalog content (never raw
// user input), so it is safe to use with `v-html` wherever it's rendered.

import { resolveMapPinIconSvg } from './map-pin-icon-catalog'
import { DEFAULT_ARTWORK_ADJUSTMENT, type MapPinArtworkAdjustment, type MapPinArtworkArea } from './map-pin-styles'

const DEFAULT_PIN_COLOR = '#3b82f6'
const PIN_STROKE_WIDTH = 3

// The pin silhouette itself -- shared by the visible background/border
// paths in buildMapPinSvgMarkup AND (Full-Interior Artwork Area pass,
// below) the 'full' artwork clip, which transforms this SAME `d` so the
// clip is always "derived from the actual pin silhouette" by
// construction, never a hand-maintained lookalike that could drift from
// the real shape.
const PIN_SILHOUETTE_PATH_D = 'M17 1.5C8.44 1.5 1.5 8.44 1.5 17c0 11.17 12.63 22.62 14.1 23.92a2.1 2.1 0 0 0 2.8 0C19.87 39.62 32.5 28.17 32.5 17 32.5 8.44 25.56 1.5 17 1.5Z'

// Custom Marker Artwork pass -- the fixed box every catalog glyph's own
// hand-authored coordinates already target (map-pin-icon-catalog.ts's own
// header: "centered roughly x:9-25, y:9-23"). Custom artwork fits into
// this SAME box via SVG's native `preserveAspectRatio="xMidYMid meet"`
// (the SVG equivalent of CSS `object-fit: contain`, centered) -- so a
// differently-sized or -shaped source image is scaled proportionally and
// centered, never stretched or cropped, and never draws outside where a
// built-in glyph already does. Resizing the ACTUAL bytes to roughly this
// box (not just constraining the SVG box) is the derivative's own job --
// see buildMapPinArtworkUrl's `pin-icon` preset.
//
// Custom Pin Artwork Sizing pass -- this box is ALSO the fixed clip
// boundary artwork can never draw outside of, and the fixed anchor zoom is
// centered on -- see buildMapPinArtworkTransform below. It never changes
// with zoom/position; only what's drawn inside it does.
//
// Full-Interior Artwork Area pass -- this is now ONLY the box for
// `area: 'box'` (the pre-existing, default behavior, preserved exactly
// for rollout compatibility). 'full' uses PIN_FULL_ARTWORK_BOX below.
const PIN_INNER_BOX = { x: 9, y: 9, width: 16, height: 14 }

// Full-Interior Artwork Area pass -- 'full' lets artwork occupy the
// ENTIRE pin interior (including the tapered lower point), clipped to a
// shrunk copy of the silhouette itself rather than a hand-drawn
// lookalike curve. Scaling the silhouette uniformly about its own
// circular top's center (17,17) keeps it a smaller, exactly self-similar
// pin shape -- never self-intersecting, and "inset only enough to
// preserve the border" by construction: the inset grows with distance
// from that center, which is small across the wide circular top (where a
// uniform scale would otherwise risk a visible seam right next to the
// stroke) and largest at the narrow bottom point (where the taper is
// already thin and benefits from a bit more breathing room). The scale
// factor below clears the 3px stroke's own half-width (1.5) with a small
// margin at the top/sides, where the inset is smallest.
const PIN_SILHOUETTE_CENTER = { x: 17, y: 17 }
const PIN_SILHOUETTE_INSET_SCALE = 0.87
// Bounding box of PIN_SILHOUETTE_PATH_D itself (left 1.5, right 32.5,
// top 1.5, bottom ~43.92 -- the rounded tip) -- the base box
// PIN_FULL_ARTWORK_BOX scales down from, by the SAME factor/center as
// the clip shape, so the image's own "contain/cover" fit box always
// matches what the clip actually reveals.
const PIN_SILHOUETTE_BOUNDS = { x: 1.5, y: 1.5, width: 31, height: 42.42 }

function scaleBoxAboutCenter(
  box: { x: number; y: number; width: number; height: number },
  scale: number,
  center: { x: number; y: number }
): { x: number; y: number; width: number; height: number } {
  const left = center.x + (box.x - center.x) * scale
  const top = center.y + (box.y - center.y) * scale
  const right = center.x + (box.x + box.width - center.x) * scale
  const bottom = center.y + (box.y + box.height - center.y) * scale
  return { x: left, y: top, width: right - left, height: bottom - top }
}

const PIN_FULL_ARTWORK_BOX = scaleBoxAboutCenter(PIN_SILHOUETTE_BOUNDS, PIN_SILHOUETTE_INSET_SCALE, PIN_SILHOUETTE_CENTER)

function getArtworkBox(area: MapPinArtworkArea): { x: number; y: number; width: number; height: number } {
  return area === 'full' ? PIN_FULL_ARTWORK_BOX : PIN_INNER_BOX
}

// The clip CONTENT for each area -- 'box' is the original fixed rect
// (byte-identical markup to before this pass), 'full' is the silhouette
// path itself, scaled about its own center exactly like
// PIN_FULL_ARTWORK_BOX above, so the clip boundary and the fit box agree.
function buildArtworkClipShape(area: MapPinArtworkArea): string {
  if (area === 'full') {
    const { x, y } = PIN_SILHOUETTE_CENTER
    return `<path d="${PIN_SILHOUETTE_PATH_D}" transform="translate(${x} ${y}) scale(${PIN_SILHOUETTE_INSET_SCALE}) translate(${-x} ${-y})" />`
  }
  const { x, y, width, height } = PIN_INNER_BOX
  return `<rect x="${x}" y="${y}" width="${width}" height="${height}" />`
}

// The ONE place a Marker Style's artwork file id becomes a URL -- every
// caller (the map renderer, the Map Pin Settings editor, the per-pin
// editor) goes through this so "same rendering/resolution path" holds by
// construction, not by convention. `encodeURIComponent` defends against a
// stored id ever containing a character that could break out of the
// `href="..."` attribute this is embedded into below -- Directus file ids
// are server-generated UUIDs in practice, but this function does not rely
// on that being true to stay safe.
//
// `trim` (Transparent-Padding Trim pass) requests the alpha-trimmed
// derivative instead of the plain one -- a distinct query param, so it is
// also a distinct cache key/URL (never silently reusing the untrimmed
// derivative's cache entry -- see server/utils/asset-preset-transform.ts).
export function buildMapPinArtworkUrl(fileId: string | null | undefined, trim = false): string {
  const id = String(fileId || '').trim()
  if (!id) return ''
  return trim
    ? `/api/assets/${encodeURIComponent(id)}?preset=pin-icon&trim=1`
    : `/api/assets/${encodeURIComponent(id)}?preset=pin-icon`
}

let clipPathCounter = 0

// Custom Pin Artwork Sizing pass -- the one place the documented
// coordinate convention (see MapPinArtworkAdjustment's header in
// map-pin-styles.ts) becomes an actual SVG transform. Reasoned in terms of
// SVG's own right-to-left transform-list application order: reading the
// `transform` string below right-to-left, the artwork is first translated
// so the inner box's center sits at the origin, then scaled (i.e. scaled
// AROUND that center, not around the box's top-left corner), then
// translated back out to the box's real center, then translated again by
// the position offset -- "zoom around the inner box's center, then apply
// positioning", in that order, exactly as specified.
function buildMapPinArtworkTransform(
  adjustment: MapPinArtworkAdjustment,
  box: { x: number; y: number; width: number; height: number }
): string {
  const { x, y, width, height } = box
  const cx = x + width / 2
  const cy = y + height / 2
  const scale = adjustment.zoom / 100
  const dx = (adjustment.offsetX / 100) * width
  const dy = (adjustment.offsetY / 100) * height
  return `translate(${dx} ${dy}) translate(${cx} ${cy}) scale(${scale}) translate(${-cx} ${-cy})`
}

export function buildMapPinSvgInner(
  color: string | null | undefined,
  icon: string | null | undefined,
  artworkFileId?: string | null,
  artworkAdjustment: MapPinArtworkAdjustment = DEFAULT_ARTWORK_ADJUSTMENT
): string {
  const bg = color || DEFAULT_PIN_COLOR
  const fallback = resolveMapPinIconSvg(icon).replaceAll('__PIN_BG__', bg)
  const artworkUrl = buildMapPinArtworkUrl(artworkFileId, artworkAdjustment.trim)

  if (!artworkUrl) return fallback

  const area = artworkAdjustment.area || 'box'
  const frame = artworkAdjustment.frame || 'fit'
  const box = getArtworkBox(area)
  const { x, y, width, height } = box
  const transform = buildMapPinArtworkTransform(artworkAdjustment, box)
  // Full-Interior Artwork Area pass -- 'fill' (cover: image covers the
  // area's bounds proportionally, clipping excess) vs 'fit' (contain: the
  // complete image is always visible) -- SVG's native
  // `preserveAspectRatio` already has both as `slice`/`meet`, so neither
  // needs any manual aspect-ratio math. Never stretches either way.
  const preserveAspectRatio = frame === 'fill' ? 'xMidYMid slice' : 'xMidYMid meet'
  // Unique per call -- this markup is reused for many pins/swatches on one
  // page at once (via v-html), so a fixed id would collide and every clip
  // would silently resolve to whichever element defined that id last.
  const clipId = `map-pin-artwork-clip-${(clipPathCounter += 1)}`
  const clipShape = buildArtworkClipShape(area)
  // The fallback glyph is drawn first but hidden -- "the pin itself must
  // remain usable" if the artwork fails to load (deleted file, network
  // hiccup, a hidden-for-this-viewer reference): the `<image>`'s own
  // `onerror` reveals it and hides the clipped artwork group instead (the
  // image is now nested inside the clip `<g>`, not a direct sibling of the
  // fallback, so `this.parentElement` reaches that group).
  //
  // The clip shape is defined in fixed, untransformed coordinates and
  // lives on the OUTER `<g>`, while `transform` is applied to the
  // `<image>` itself -- so the clip boundary never moves, no matter how
  // far zoom/position shift the artwork inside it. This is what "clip
  // cleanly to the artwork's area so it cannot cover the pin outline or
  // spill onto the map" means concretely, for either area.
  return `
    <defs>
      <clipPath id="${clipId}">
        ${clipShape}
      </clipPath>
    </defs>
    <g style="display:none">${fallback}</g>
    <g clip-path="url(#${clipId})">
      <image
        x="${x}" y="${y}" width="${width}" height="${height}"
        preserveAspectRatio="${preserveAspectRatio}"
        transform="${transform}"
        href="${artworkUrl}"
        onerror="this.parentElement.previousElementSibling.style.display='block';this.parentElement.style.display='none'"
      />
    </g>
  `
}

// `selected` mirrors the renderer's own selected-pin stroke treatment
// (brighter outline) -- previews default to the unselected stroke, since
// nothing in a settings editor is ever "the selected pin on the map".
// `artworkFileId` (Custom Marker Artwork pass) -- when set, replaces only
// the inner glyph (see buildMapPinSvgInner above); the pin silhouette,
// background color, and stroke are completely unaffected either way.
// Full-Interior Artwork Area pass -- the silhouette is now drawn as TWO
// separate elements (fill-only background, then stroke-only border),
// with `inner` (fallback glyph, or clipped artwork) sandwiched between
// them, in that exact order -- "existing colored background -> custom
// artwork -> existing border/highlight" (task SCOPE). Both paths share
// the one PIN_SILHOUETTE_PATH_D constant, so this is still visually
// identical to the old single fill+stroke path for the no-artwork and
// `area: 'box'` cases (neither of which ever draws anywhere near the
// border), while guaranteeing the border is always the topmost thing a
// viewer sees even for `area: 'full'` artwork clipped right up to it.
export function buildMapPinSvgMarkup(
  color: string | null | undefined,
  icon: string | null | undefined,
  options: { selected?: boolean; artworkFileId?: string | null; artworkAdjustment?: MapPinArtworkAdjustment | null } = {}
): string {
  const bg = color || DEFAULT_PIN_COLOR
  const stroke = options.selected ? '#ffffff' : 'rgba(255,255,255,0.55)'
  const inner = buildMapPinSvgInner(bg, icon, options.artworkFileId, options.artworkAdjustment || DEFAULT_ARTWORK_ADJUSTMENT)

  return `
    <svg viewBox="0 0 34 44" xmlns="http://www.w3.org/2000/svg">
      <path d="${PIN_SILHOUETTE_PATH_D}" fill="${bg}" />
      ${inner}
      <path d="${PIN_SILHOUETTE_PATH_D}" fill="none" stroke="${stroke}" stroke-width="${PIN_STROKE_WIDTH}" />
    </svg>
  `
}
