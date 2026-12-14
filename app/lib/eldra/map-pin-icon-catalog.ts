// Map Pin Configuration pass -- the fixed, developer-curated catalog of
// marker glyphs a World's Marker Styles can reference. A Marker Style
// (app/lib/eldra/map-pin-styles.ts) stores an `icon` field that is a KEY
// into this catalog, never raw markup -- this is the "safe declarative
// icon reference" the task's own SCOPE requires ("Do not accept arbitrary
// executable HTML, scripts, or unsanitized SVG"). Every `svgBody` below is
// developer-authored static content (shipped with the app, never
// user-supplied), so embedding it directly into a Leaflet `divIcon`'s HTML
// string (WorldMapLeaflet.client.vue's `makePinHtml`) is exactly as safe
// as the original hardcoded `getIconSvg` switch it replaces -- this file
// IS that switch, turned into data so both the renderer and the
// World-scoped Marker Style editor/picker can share one source of truth
// instead of drifting.
//
// The first 12 keys (marker..book) are copied VERBATIM from the pre
//-existing switch in WorldMapLeaftlet.client.vue -- byte-identical glyph
// markup, so every pin that already stores one of these keys renders
// pixel-identically after this change. The remaining keys are new,
// setting-neutral additions (task SCOPE: "users must not be limited to
// fantasy categories") in the same hand-authored visual language (a white
// silhouette, with `__PIN_BG__` as a placeholder for the marker's own
// background color on any accent detail) and the same 34x44 pin-shape
// coordinate space (glyph content centered roughly x:9-25, y:9-23) that
// WorldMapLeaflet.client.vue's `makePinHtml` draws every glyph inside.
//
// `label` is shown in the searchable icon picker (Map Pin Settings) next
// to a live preview of `svgBody` -- there is deliberately no second,
// separate "Lucide icon name" field: keeping exactly one declarative
// reference per entry is what makes this catalog closed and auditable.
export type MapPinIconCatalogEntry = {
  key: string
  label: string
  svgBody: string
}

export const MAP_PIN_ICON_CATALOG: readonly MapPinIconCatalogEntry[] = [
  // --- Pre-existing 12, verbatim (do not reformat -- byte-for-byte parity
  // with every pin already stored with one of these keys). ---
  { key: 'marker', label: 'Marker', svgBody: `<circle cx="17" cy="17" r="5.5" fill="white" />` },
  {
    key: 'city',
    label: 'City',
    svgBody: `
        <rect x="10" y="12" width="4" height="10" rx="1.2" fill="white" />
        <rect x="15" y="9" width="4" height="13" rx="1.2" fill="white" />
        <rect x="20" y="14" width="4" height="8" rx="1.2" fill="white" />
      `
  },
  {
    key: 'castle',
    label: 'Castle',
    svgBody: `
        <path d="M10 22V11h3v2h3v-2h2v2h3v-2h3v11H10Z" fill="white"/>
        <rect x="15.2" y="17" width="3.6" height="5" rx="1" fill="${'__PIN_BG__'}"/>
      `
  },
  {
    key: 'tower',
    label: 'Tower',
    svgBody: `
        <path d="M14 22V12h6v10H14Z" fill="white"/>
        <path d="M13 12l4-3 4 3H13Z" fill="white"/>
        <rect x="16" y="15" width="2" height="7" rx="1" fill="${'__PIN_BG__'}"/>
      `
  },
  {
    key: 'dungeon',
    label: 'Dungeon',
    svgBody: `
        <path d="M11 12h12v10H11z" fill="white"/>
        <path d="M13 12V9h2v3M17 12V9h2v3M21 12V9h2v3" stroke="white" stroke-width="1.4" fill="none"/>
        <rect x="16" y="16" width="2" height="6" rx="1" fill="${'__PIN_BG__'}"/>
      `
  },
  {
    key: 'temple',
    label: 'Temple',
    svgBody: `
        <path d="M9 13l8-4 8 4H9Z" fill="white"/>
        <rect x="10.5" y="14" width="2.2" height="7" fill="white"/>
        <rect x="15.9" y="14" width="2.2" height="7" fill="white"/>
        <rect x="21.3" y="14" width="2.2" height="7" fill="white"/>
        <rect x="9" y="21" width="16" height="2" fill="white"/>
      `
  },
  {
    key: 'camp',
    label: 'Camp',
    svgBody: `
        <path d="M10 22l7-11 7 11H10Z" fill="white"/>
        <path d="M17 11v11" stroke="${'__PIN_BG__'}" stroke-width="1.8"/>
      `
  },
  {
    key: 'harbor',
    label: 'Harbor',
    svgBody: `
        <path d="M17 9v10" stroke="white" stroke-width="2" stroke-linecap="round"/>
        <path d="M17 11c3 0 5 2 5 5" stroke="white" stroke-width="2" fill="none" stroke-linecap="round"/>
        <path d="M17 11c-3 0-5 2-5 5" stroke="white" stroke-width="2" fill="none" stroke-linecap="round"/>
        <path d="M11 21c1.4 1.2 2.8 1.2 4.2 0 1.4-1.2 2.8-1.2 4.2 0 1.4 1.2 2.8 1.2 4.2 0" stroke="white" stroke-width="1.6" fill="none" stroke-linecap="round"/>
      `
  },
  {
    key: 'ruins',
    label: 'Ruins',
    svgBody: `
        <path d="M10 22l2-8h3l2 5 2-9h3l2 12H10Z" fill="white"/>
      `
  },
  {
    key: 'quest',
    label: 'Quest',
    svgBody: `
        <path d="M17 9l2.1 4.4 4.9.7-3.5 3.4.8 4.8-4.3-2.3-4.3 2.3.8-4.8-3.5-3.4 4.9-.7L17 9Z" fill="white"/>
      `
  },
  {
    key: 'skull',
    label: 'Skull',
    svgBody: `
        <path d="M17 9c-4.2 0-7 2.8-7 6.5 0 2.2 1 3.6 2.4 4.7V22h9.2v-1.8c1.4-1.1 2.4-2.5 2.4-4.7C24 11.8 21.2 9 17 9Z" fill="white"/>
        <circle cx="14.4" cy="15.5" r="1.3" fill="${'__PIN_BG__'}"/>
        <circle cx="19.6" cy="15.5" r="1.3" fill="${'__PIN_BG__'}"/>
        <rect x="15.4" y="18.3" width="3.2" height="2.2" rx="0.5" fill="${'__PIN_BG__'}"/>
      `
  },
  {
    key: 'book',
    label: 'Book',
    svgBody: `
        <path d="M10 10.5c0-1.1.9-2 2-2h5c1 0 1.9.3 2.8.9.9-.6 1.8-.9 2.8-.9h1.4c1.1 0 2 .9 2 2V22h-3.2c-1.2 0-2.3.3-3.4.9-.8-.6-1.8-.9-2.9-.9H10V10.5Z" fill="white"/>
        <path d="M17 9v12.2" stroke="${'__PIN_BG__'}" stroke-width="1.4"/>
      `
  },

  // --- New, setting-neutral additions (Map Pin Configuration pass). ---
  {
    key: 'sword',
    label: 'Sword',
    svgBody: `
        <path d="M17 8v11" stroke="white" stroke-width="2.2" stroke-linecap="round"/>
        <path d="M12.5 13h9" stroke="white" stroke-width="2" stroke-linecap="round"/>
        <path d="M15 19h4v2.2a2 2 0 0 1-2 2 2 2 0 0 1-2-2V19Z" fill="${'__PIN_BG__'}"/>
      `
  },
  {
    key: 'shield',
    label: 'Shield',
    svgBody: `
        <path d="M17 9l6 2.2v4.3c0 3.8-2.6 6.2-6 7.5-3.4-1.3-6-3.7-6-7.5v-4.3L17 9Z" fill="white"/>
        <path d="M17 11.5v8.6" stroke="${'__PIN_BG__'}" stroke-width="1.4"/>
      `
  },
  {
    key: 'tent',
    label: 'Tent',
    svgBody: `
        <path d="M17 9l7 13H10l7-13Z" fill="white"/>
        <path d="M17 13.5L13.2 22h7.6L17 13.5Z" fill="${'__PIN_BG__'}"/>
      `
  },
  {
    key: 'mountain',
    label: 'Mountain',
    svgBody: `
        <path d="M9 22l5.5-9 3 4.4L21 11l4 11H9Z" fill="white"/>
        <path d="M14.5 13l1.8 2.6-1 1.6-2.6 4.3h-1.9l3.7-8.5Z" fill="${'__PIN_BG__'}"/>
      `
  },
  {
    key: 'tree',
    label: 'Tree',
    svgBody: `
        <circle cx="17" cy="13.5" r="5" fill="white"/>
        <rect x="15.8" y="17.5" width="2.4" height="4.5" rx="0.8" fill="${'__PIN_BG__'}"/>
      `
  },
  {
    key: 'flag',
    label: 'Flag',
    svgBody: `
        <path d="M13.5 9v13" stroke="white" stroke-width="2" stroke-linecap="round"/>
        <path d="M14.5 10h8l-2.6 3 2.6 3h-8v-6Z" fill="white"/>
      `
  },
  {
    key: 'key',
    label: 'Key',
    svgBody: `
        <circle cx="13.5" cy="13.5" r="3.2" fill="none" stroke="white" stroke-width="1.8"/>
        <path d="M15.8 15.8L22.5 22.5" stroke="white" stroke-width="1.8" stroke-linecap="round"/>
        <path d="M19.5 19.5l1.6-1.6M21.4 21.4l1.6-1.6" stroke="white" stroke-width="1.8" stroke-linecap="round"/>
      `
  },
  {
    key: 'chest',
    label: 'Chest',
    svgBody: `
        <path d="M10 14c0-1.7 1.3-3 3-3h8c1.7 0 3 1.3 3 3v8H10v-8Z" fill="white"/>
        <path d="M10 15.5h14" stroke="${'__PIN_BG__'}" stroke-width="1.3"/>
        <circle cx="17" cy="15.5" r="1.1" fill="${'__PIN_BG__'}"/>
      `
  },
  {
    key: 'bridge',
    label: 'Bridge',
    svgBody: `
        <path d="M9 19c2.7-5.3 13.3-5.3 16 0" fill="none" stroke="white" stroke-width="2" stroke-linecap="round"/>
        <path d="M9 22v-3M12.5 22v-5M17 22v-6M21.5 22v-5M25 22v-3" stroke="white" stroke-width="1.6" stroke-linecap="round"/>
      `
  },
  {
    key: 'door',
    label: 'Door',
    svgBody: `
        <path d="M12.5 22V12.5c0-2 2-3.5 4.5-3.5s4.5 1.5 4.5 3.5V22H12.5Z" fill="white"/>
        <circle cx="19.4" cy="17" r="0.9" fill="${'__PIN_BG__'}"/>
      `
  },
  {
    key: 'scroll',
    label: 'Scroll',
    svgBody: `
        <rect x="11.5" y="11" width="11" height="11" rx="1.5" fill="white"/>
        <path d="M14 14.2h6M14 17h6M14 19.8h4" stroke="${'__PIN_BG__'}" stroke-width="1.1" stroke-linecap="round"/>
      `
  },
  {
    key: 'compass',
    label: 'Compass',
    svgBody: `
        <circle cx="17" cy="16.5" r="6.5" fill="none" stroke="white" stroke-width="1.8"/>
        <path d="M19.5 13.5l-1.8 4-4 1.8 1.8-4 4-1.8Z" fill="white"/>
      `
  }
] as const

const MAP_PIN_ICON_BY_KEY: ReadonlyMap<string, MapPinIconCatalogEntry> = new Map(
  MAP_PIN_ICON_CATALOG.map((entry) => [entry.key, entry])
)

export function isKnownMapPinIconKey(key: unknown): key is string {
  return typeof key === 'string' && MAP_PIN_ICON_BY_KEY.has(key)
}

export function getMapPinIconCatalogEntry(key: unknown): MapPinIconCatalogEntry | null {
  return typeof key === 'string' ? MAP_PIN_ICON_BY_KEY.get(key) ?? null : null
}

// The renderer's own pre-existing fallback (WorldMapLeaflet.client.vue's
// `case 'marker': default:`) -- used for any icon key this catalog does
// not recognize (a retired/removed key, or a genuinely unknown legacy
// value), so an unrecognized reference still draws a plain dot rather
// than nothing.
export const DEFAULT_MAP_PIN_ICON_SVG = `<circle cx="17" cy="17" r="5.5" fill="white" />`

export function resolveMapPinIconSvg(key: unknown): string {
  return getMapPinIconCatalogEntry(key)?.svgBody ?? DEFAULT_MAP_PIN_ICON_SVG
}
