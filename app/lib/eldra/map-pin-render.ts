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

const DEFAULT_PIN_COLOR = '#3b82f6'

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
const PIN_INNER_BOX = { x: 9, y: 9, width: 16, height: 14 }

// The ONE place a Marker Style's artwork file id becomes a URL -- every
// caller (the map renderer, the Map Pin Settings editor, the per-pin
// editor) goes through this so "same rendering/resolution path" holds by
// construction, not by convention. `encodeURIComponent` defends against a
// stored id ever containing a character that could break out of the
// `href="..."` attribute this is embedded into below -- Directus file ids
// are server-generated UUIDs in practice, but this function does not rely
// on that being true to stay safe.
export function buildMapPinArtworkUrl(fileId: string | null | undefined): string {
  const id = String(fileId || '').trim()
  return id ? `/api/assets/${encodeURIComponent(id)}?preset=pin-icon` : ''
}

export function buildMapPinSvgInner(
  color: string | null | undefined,
  icon: string | null | undefined,
  artworkFileId?: string | null
): string {
  const bg = color || DEFAULT_PIN_COLOR
  const fallback = resolveMapPinIconSvg(icon).replaceAll('__PIN_BG__', bg)
  const artworkUrl = buildMapPinArtworkUrl(artworkFileId)

  if (!artworkUrl) return fallback

  const { x, y, width, height } = PIN_INNER_BOX
  // The fallback glyph is drawn first but hidden -- "the pin itself must
  // remain usable" if the artwork fails to load (deleted file, network
  // hiccup, a hidden-for-this-viewer reference): the `<image>`'s own
  // `onerror` reveals it. Reached via DOM traversal (`previousElementSibling`),
  // never an id -- this markup is reused for many pins/swatches on one
  // page at once, and ids would collide.
  return `
    <g style="display:none">${fallback}</g>
    <image
      x="${x}" y="${y}" width="${width}" height="${height}"
      preserveAspectRatio="xMidYMid meet"
      href="${artworkUrl}"
      onerror="this.previousElementSibling.style.display='block';this.style.display='none'"
    />
  `
}

// `selected` mirrors the renderer's own selected-pin stroke treatment
// (brighter outline) -- previews default to the unselected stroke, since
// nothing in a settings editor is ever "the selected pin on the map".
// `artworkFileId` (Custom Marker Artwork pass) -- when set, replaces only
// the inner glyph (see buildMapPinSvgInner above); the pin silhouette,
// background color, and stroke are completely unaffected either way.
export function buildMapPinSvgMarkup(
  color: string | null | undefined,
  icon: string | null | undefined,
  options: { selected?: boolean; artworkFileId?: string | null } = {}
): string {
  const bg = color || DEFAULT_PIN_COLOR
  const stroke = options.selected ? '#ffffff' : 'rgba(255,255,255,0.55)'
  const inner = buildMapPinSvgInner(bg, icon, options.artworkFileId)

  return `
    <svg viewBox="0 0 34 44" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M17 1.5C8.44 1.5 1.5 8.44 1.5 17c0 11.17 12.63 22.62 14.1 23.92a2.1 2.1 0 0 0 2.8 0C19.87 39.62 32.5 28.17 32.5 17 32.5 8.44 25.56 1.5 17 1.5Z"
        fill="${bg}"
        stroke="${stroke}"
        stroke-width="3"
      />
      ${inner}
    </svg>
  `
}
