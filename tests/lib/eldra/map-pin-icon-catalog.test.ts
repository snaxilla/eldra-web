// Map Pin Configuration pass -- unit tests for app/lib/eldra/
// map-pin-icon-catalog.ts, the fixed, developer-curated glyph catalog
// shared by WorldMapLeaflet.client.vue (rendering) and the Marker Style
// icon picker (selection).
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_MAP_PIN_ICON_SVG,
  MAP_PIN_ICON_CATALOG,
  getMapPinIconCatalogEntry,
  isKnownMapPinIconKey,
  resolveMapPinIconSvg
} from '../../../app/lib/eldra/map-pin-icon-catalog'

// The 12 keys WorldMapLeaflet.client.vue's pre-existing `getIconSvg`
// switch recognized before this pass -- every existing pin's `icon`
// column can only ever hold one of these (or an unrecognized legacy
// value). Asserting their exact svgBody strings here is what guarantees
// "every pin that already stores one of these keys renders
// pixel-identically after this change" (this file's own header).
const PRE_EXISTING_ICONS: Record<string, string> = {
  marker: `<circle cx="17" cy="17" r="5.5" fill="white" />`,
  city: `
        <rect x="10" y="12" width="4" height="10" rx="1.2" fill="white" />
        <rect x="15" y="9" width="4" height="13" rx="1.2" fill="white" />
        <rect x="20" y="14" width="4" height="8" rx="1.2" fill="white" />
      `,
  castle: `
        <path d="M10 22V11h3v2h3v-2h2v2h3v-2h3v11H10Z" fill="white"/>
        <rect x="15.2" y="17" width="3.6" height="5" rx="1" fill="${'__PIN_BG__'}"/>
      `,
  tower: `
        <path d="M14 22V12h6v10H14Z" fill="white"/>
        <path d="M13 12l4-3 4 3H13Z" fill="white"/>
        <rect x="16" y="15" width="2" height="7" rx="1" fill="${'__PIN_BG__'}"/>
      `,
  dungeon: `
        <path d="M11 12h12v10H11z" fill="white"/>
        <path d="M13 12V9h2v3M17 12V9h2v3M21 12V9h2v3" stroke="white" stroke-width="1.4" fill="none"/>
        <rect x="16" y="16" width="2" height="6" rx="1" fill="${'__PIN_BG__'}"/>
      `,
  temple: `
        <path d="M9 13l8-4 8 4H9Z" fill="white"/>
        <rect x="10.5" y="14" width="2.2" height="7" fill="white"/>
        <rect x="15.9" y="14" width="2.2" height="7" fill="white"/>
        <rect x="21.3" y="14" width="2.2" height="7" fill="white"/>
        <rect x="9" y="21" width="16" height="2" fill="white"/>
      `,
  camp: `
        <path d="M10 22l7-11 7 11H10Z" fill="white"/>
        <path d="M17 11v11" stroke="${'__PIN_BG__'}" stroke-width="1.8"/>
      `,
  harbor: `
        <path d="M17 9v10" stroke="white" stroke-width="2" stroke-linecap="round"/>
        <path d="M17 11c3 0 5 2 5 5" stroke="white" stroke-width="2" fill="none" stroke-linecap="round"/>
        <path d="M17 11c-3 0-5 2-5 5" stroke="white" stroke-width="2" fill="none" stroke-linecap="round"/>
        <path d="M11 21c1.4 1.2 2.8 1.2 4.2 0 1.4-1.2 2.8-1.2 4.2 0 1.4 1.2 2.8 1.2 4.2 0" stroke="white" stroke-width="1.6" fill="none" stroke-linecap="round"/>
      `,
  ruins: `
        <path d="M10 22l2-8h3l2 5 2-9h3l2 12H10Z" fill="white"/>
      `,
  quest: `
        <path d="M17 9l2.1 4.4 4.9.7-3.5 3.4.8 4.8-4.3-2.3-4.3 2.3.8-4.8-3.5-3.4 4.9-.7L17 9Z" fill="white"/>
      `,
  skull: `
        <path d="M17 9c-4.2 0-7 2.8-7 6.5 0 2.2 1 3.6 2.4 4.7V22h9.2v-1.8c1.4-1.1 2.4-2.5 2.4-4.7C24 11.8 21.2 9 17 9Z" fill="white"/>
        <circle cx="14.4" cy="15.5" r="1.3" fill="${'__PIN_BG__'}"/>
        <circle cx="19.6" cy="15.5" r="1.3" fill="${'__PIN_BG__'}"/>
        <rect x="15.4" y="18.3" width="3.2" height="2.2" rx="0.5" fill="${'__PIN_BG__'}"/>
      `,
  book: `
        <path d="M10 10.5c0-1.1.9-2 2-2h5c1 0 1.9.3 2.8.9.9-.6 1.8-.9 2.8-.9h1.4c1.1 0 2 .9 2 2V22h-3.2c-1.2 0-2.3.3-3.4.9-.8-.6-1.8-.9-2.9-.9H10V10.5Z" fill="white"/>
        <path d="M17 9v12.2" stroke="${'__PIN_BG__'}" stroke-width="1.4"/>
      `
}

describe('MAP_PIN_ICON_CATALOG -- pre-existing icon byte-for-byte parity', () => {
  for (const [key, svgBody] of Object.entries(PRE_EXISTING_ICONS)) {
    it(`reproduces '${key}' exactly`, () => {
      expect(getMapPinIconCatalogEntry(key)?.svgBody).toBe(svgBody)
    })
  }
})

describe('MAP_PIN_ICON_CATALOG -- new additions', () => {
  it('has no duplicate keys', () => {
    const keys = MAP_PIN_ICON_CATALOG.map((entry) => entry.key)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('adds at least 10 setting-neutral icons beyond the pre-existing 12', () => {
    expect(MAP_PIN_ICON_CATALOG.length).toBeGreaterThanOrEqual(22)
  })

  it('every entry has a non-blank label and non-blank svgBody', () => {
    for (const entry of MAP_PIN_ICON_CATALOG) {
      expect(entry.label.trim().length).toBeGreaterThan(0)
      expect(entry.svgBody.trim().length).toBeGreaterThan(0)
    }
  })
})

describe('isKnownMapPinIconKey / getMapPinIconCatalogEntry', () => {
  it('recognizes every catalog key', () => {
    for (const entry of MAP_PIN_ICON_CATALOG) {
      expect(isKnownMapPinIconKey(entry.key)).toBe(true)
    }
  })

  it('rejects an unknown key', () => {
    expect(isKnownMapPinIconKey('not-a-real-icon')).toBe(false)
    expect(getMapPinIconCatalogEntry('not-a-real-icon')).toBeNull()
  })

  it('rejects non-string input without throwing', () => {
    expect(isKnownMapPinIconKey(null)).toBe(false)
    expect(isKnownMapPinIconKey(undefined)).toBe(false)
    expect(isKnownMapPinIconKey(42)).toBe(false)
  })
})

describe('resolveMapPinIconSvg', () => {
  it('resolves a known key to its svgBody', () => {
    expect(resolveMapPinIconSvg('castle')).toBe(PRE_EXISTING_ICONS.castle)
  })

  it('falls back to the default plain-dot marker for an unrecognized key', () => {
    expect(resolveMapPinIconSvg('some-retired-or-unknown-key')).toBe(DEFAULT_MAP_PIN_ICON_SVG)
    expect(resolveMapPinIconSvg(null)).toBe(DEFAULT_MAP_PIN_ICON_SVG)
    expect(resolveMapPinIconSvg(undefined)).toBe(DEFAULT_MAP_PIN_ICON_SVG)
  })
})
