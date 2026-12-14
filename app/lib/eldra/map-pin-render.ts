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

export function buildMapPinSvgInner(color: string | null | undefined, icon: string | null | undefined): string {
  const bg = color || DEFAULT_PIN_COLOR
  return resolveMapPinIconSvg(icon).replaceAll('__PIN_BG__', bg)
}

// `selected` mirrors the renderer's own selected-pin stroke treatment
// (brighter outline) -- previews default to the unselected stroke, since
// nothing in a settings editor is ever "the selected pin on the map".
export function buildMapPinSvgMarkup(
  color: string | null | undefined,
  icon: string | null | undefined,
  options: { selected?: boolean } = {}
): string {
  const bg = color || DEFAULT_PIN_COLOR
  const stroke = options.selected ? '#ffffff' : 'rgba(255,255,255,0.55)'
  const inner = buildMapPinSvgInner(bg, icon)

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
