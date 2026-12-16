// Map Pin Configuration pass -- unit tests for app/lib/eldra/
// map-pin-styles.ts: the shared Option shape, default catalog (backward
// -compat ids), patch validation/merge, and read-side resolution with
// legacy/unknown fallback.
import { describe, expect, it } from 'vitest'
import {
  ARTWORK_OFFSET_MAX,
  ARTWORK_OFFSET_MIN,
  ARTWORK_ZOOM_MAX,
  ARTWORK_ZOOM_MIN,
  DEFAULT_ARTWORK_ADJUSTMENT,
  DEFAULT_MAP_PIN_SETTINGS,
  MapPinSettingsValidationError,
  activeMapPinOptions,
  applyMapPinSettingsPatch,
  findDuplicateLabel,
  findMapPinOption,
  isBlankMapPinOptionLabel,
  isValidHexColor,
  normalizeArtworkAdjustment,
  resolveMapPinColorHex,
  resolveMapPinMarkerArtworkAdjustment,
  resolveMapPinMarkerIconKey,
  resolveMapPinMarkerStyleLabel,
  resolveMapPinTypeLabel,
  type MapPinSettings
} from '../../../app/lib/eldra/map-pin-styles'

function cloneDefaults(): MapPinSettings {
  return {
    pinTypes: DEFAULT_MAP_PIN_SETTINGS.pinTypes.map((o) => ({ ...o })),
    markerStyles: DEFAULT_MAP_PIN_SETTINGS.markerStyles.map((o) => ({ ...o })),
    pinColors: DEFAULT_MAP_PIN_SETTINGS.pinColors.map((o) => ({ ...o }))
  }
}

describe('DEFAULT_MAP_PIN_SETTINGS -- backward-compat ids', () => {
  it('every default pin type id matches its own former hardcoded `value`', () => {
    const dungeon = findMapPinOption(DEFAULT_MAP_PIN_SETTINGS.pinTypes, 'dungeon')
    expect(dungeon?.label).toBe('Dungeon')
    const poi = findMapPinOption(DEFAULT_MAP_PIN_SETTINGS.pinTypes, 'point_of_interest')
    expect(poi?.label).toBe('Point of Interest')
  })

  it('every default marker style id equals its own icon key (pre-pass, id === glyph key)', () => {
    for (const style of DEFAULT_MAP_PIN_SETTINGS.markerStyles) {
      expect(style.icon).toBe(style.id)
    }
  })

  it('every default color id equals its own hex string, hash included', () => {
    for (const color of DEFAULT_MAP_PIN_SETTINGS.pinColors) {
      expect(color.id).toBe(color.hex)
      expect(color.id.startsWith('#')).toBe(true)
    }
  })

  it('has exactly the previous 21 types, 12 marker styles, 8 colors', () => {
    expect(DEFAULT_MAP_PIN_SETTINGS.pinTypes).toHaveLength(21)
    expect(DEFAULT_MAP_PIN_SETTINGS.markerStyles).toHaveLength(12)
    expect(DEFAULT_MAP_PIN_SETTINGS.pinColors).toHaveLength(8)
  })

  it('no option starts retired', () => {
    for (const list of [DEFAULT_MAP_PIN_SETTINGS.pinTypes, DEFAULT_MAP_PIN_SETTINGS.markerStyles, DEFAULT_MAP_PIN_SETTINGS.pinColors]) {
      expect(list.every((o) => !o.retired)).toBe(true)
    }
  })
})

describe('isBlankMapPinOptionLabel / findDuplicateLabel', () => {
  it('treats empty/whitespace-only/non-string as blank', () => {
    expect(isBlankMapPinOptionLabel('')).toBe(true)
    expect(isBlankMapPinOptionLabel('   ')).toBe(true)
    expect(isBlankMapPinOptionLabel(null)).toBe(true)
    expect(isBlankMapPinOptionLabel(undefined)).toBe(true)
    expect(isBlankMapPinOptionLabel('Dungeon')).toBe(false)
  })

  it('finds a duplicate accounting for case and whitespace', () => {
    expect(findDuplicateLabel('dungeon', ['Dungeon'])).toBe(true)
    expect(findDuplicateLabel('  Dungeon  ', ['dungeon'])).toBe(true)
    expect(findDuplicateLabel('Dun  geon', ['Dun geon'])).toBe(true)
    expect(findDuplicateLabel('Cave', ['Dungeon', 'Ruin'])).toBe(false)
  })
})

describe('isValidHexColor', () => {
  it('accepts a well-formed 6-digit hex, case-insensitively', () => {
    expect(isValidHexColor('#3b82f6')).toBe(true)
    expect(isValidHexColor('#3B82F6')).toBe(true)
  })

  it('rejects anything else', () => {
    expect(isValidHexColor('3b82f6')).toBe(false)
    expect(isValidHexColor('#3b82f')).toBe(false)
    expect(isValidHexColor('#gggggg')).toBe(false)
    expect(isValidHexColor('red')).toBe(false)
    expect(isValidHexColor(null)).toBe(false)
  })
})

describe('applyMapPinSettingsPatch -- adding a Type', () => {
  it('adding a new Type assigns a fresh stable id and appends it, leaving other lists untouched', () => {
    const current = cloneDefaults()
    const next = applyMapPinSettingsPatch(current, {
      pinTypes: [...current.pinTypes, { label: 'Shrine' }]
    })

    expect(next.pinTypes).toHaveLength(22)
    const added = next.pinTypes[21]
    expect(added.label).toBe('Shrine')
    expect(added.id).toBeTruthy()
    expect(added.id).not.toBe('')
    // Untouched lists are the exact same objects the current settings held.
    expect(next.markerStyles).toBe(current.markerStyles)
    expect(next.pinColors).toBe(current.pinColors)
  })

  it('rejects a blank new Type name', () => {
    const current = cloneDefaults()
    expect(() =>
      applyMapPinSettingsPatch(current, { pinTypes: [...current.pinTypes, { label: '   ' }] })
    ).toThrow(MapPinSettingsValidationError)
  })

  it('rejects a duplicate Type name, accounting for whitespace/case', () => {
    const current = cloneDefaults()
    expect(() =>
      applyMapPinSettingsPatch(current, { pinTypes: [...current.pinTypes, { label: '  dungeon  ' }] })
    ).toThrow(/Duplicate/)
  })

  it('renaming an existing Type keeps its id stable', () => {
    const current = cloneDefaults()
    const renamed = current.pinTypes.map((o) => (o.id === 'dungeon' ? { ...o, label: 'Delve' } : o))
    const next = applyMapPinSettingsPatch(current, { pinTypes: renamed })

    const found = findMapPinOption(next.pinTypes, 'dungeon')
    expect(found?.label).toBe('Delve')
  })

  it('renaming does not collide with itself (comparing against its OWN prior label is not a duplicate)', () => {
    const current = cloneDefaults()
    // "Dungeon" renamed to "Dungeon " (re-saved with no real change) must not self-reject.
    const resaved = current.pinTypes.map((o) => (o.id === 'dungeon' ? { ...o, label: 'Dungeon' } : o))
    expect(() => applyMapPinSettingsPatch(current, { pinTypes: resaved })).not.toThrow()
  })

  it('retiring an option keeps it in the list with retired: true, not removed', () => {
    const current = cloneDefaults()
    const retired = current.pinTypes.map((o) => (o.id === 'dungeon' ? { ...o, retired: true } : o))
    const next = applyMapPinSettingsPatch(current, { pinTypes: retired })

    expect(next.pinTypes).toHaveLength(21)
    expect(findMapPinOption(next.pinTypes, 'dungeon')?.retired).toBe(true)
  })

  it('reordering changes array order without changing any id', () => {
    const current = cloneDefaults()
    const reversed = [...current.pinTypes].reverse()
    const next = applyMapPinSettingsPatch(current, { pinTypes: reversed })

    expect(next.pinTypes.map((o) => o.id)).toEqual(reversed.map((o) => o.id))
    expect(new Set(next.pinTypes.map((o) => o.id))).toEqual(new Set(current.pinTypes.map((o) => o.id)))
  })

  it('rejects an id that names no known option (no client-invented ids)', () => {
    const current = cloneDefaults()
    expect(() =>
      applyMapPinSettingsPatch(current, { pinTypes: [...current.pinTypes, { id: 'client-made-up-id', label: 'Shrine' }] })
    ).toThrow(/Unknown option id/)
  })
})

describe('applyMapPinSettingsPatch -- Marker Styles (icon validation)', () => {
  it('adding a new Marker Style requires a known catalog icon key', () => {
    const current = cloneDefaults()
    expect(() =>
      applyMapPinSettingsPatch(current, { markerStyles: [...current.markerStyles, { label: 'Keep', icon: 'not-a-real-icon' }] })
    ).toThrow(/Unknown icon/)
  })

  it('accepts a new Marker Style with a real catalog icon', () => {
    const current = cloneDefaults()
    const next = applyMapPinSettingsPatch(current, {
      markerStyles: [...current.markerStyles, { label: 'Keep', icon: 'sword' }]
    })
    expect(next.markerStyles).toHaveLength(13)
    expect(next.markerStyles[12].icon).toBe('sword')
  })

  it('editing a shared style\'s icon updates it for every pin referencing the id (no pin-side migration)', () => {
    const current = cloneDefaults()
    const repainted = current.markerStyles.map((o) => (o.id === 'castle' ? { ...o, icon: 'tower' } : o))
    const next = applyMapPinSettingsPatch(current, { markerStyles: repainted })

    // Resolution is by id -> icon, so every pin storing style id 'castle'
    // immediately resolves to the new glyph key.
    expect(resolveMapPinMarkerIconKey(next.markerStyles, 'castle')).toBe('tower')
  })
})

describe('applyMapPinSettingsPatch -- Colors (hex validation)', () => {
  it('rejects an invalid hex', () => {
    const current = cloneDefaults()
    expect(() =>
      applyMapPinSettingsPatch(current, { pinColors: [...current.pinColors, { label: 'Gold', hex: 'not-a-hex' }] })
    ).toThrow(/Invalid color/)
  })

  it('normalizes a valid hex to lowercase', () => {
    const current = cloneDefaults()
    const next = applyMapPinSettingsPatch(current, {
      pinColors: [...current.pinColors, { label: 'Gold', hex: '#C9A45A' }]
    })
    expect(next.pinColors[8].hex).toBe('#c9a45a')
  })

  it('editing a shared color\'s hex updates every pin referencing the id', () => {
    const current = cloneDefaults()
    const repainted = current.pinColors.map((o) => (o.id === '#3b82f6' ? { ...o, hex: '#000000' } : o))
    const next = applyMapPinSettingsPatch(current, { pinColors: repainted })

    expect(resolveMapPinColorHex(next.pinColors, '#3b82f6')).toBe('#000000')
  })
})

describe('activeMapPinOptions', () => {
  it('excludes retired options, keeps active ones', () => {
    const list = [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B', retired: true },
      { id: 'c', label: 'C' }
    ]
    expect(activeMapPinOptions(list).map((o) => o.id)).toEqual(['a', 'c'])
  })
})

describe('resolveMapPinMarkerIconKey -- legacy/unknown fallback', () => {
  it('resolves a known style id to its icon', () => {
    expect(resolveMapPinMarkerIconKey(DEFAULT_MAP_PIN_SETTINGS.markerStyles, 'castle')).toBe('castle')
  })

  it('falls back to treating the stored value itself as a legacy glyph key when no style matches', () => {
    expect(resolveMapPinMarkerIconKey(DEFAULT_MAP_PIN_SETTINGS.markerStyles, 'some-legacy-value')).toBe('some-legacy-value')
  })

  it('handles a retired style the same as an active one (still resolvable)', () => {
    const styles = DEFAULT_MAP_PIN_SETTINGS.markerStyles.map((o) => (o.id === 'castle' ? { ...o, retired: true } : o))
    expect(resolveMapPinMarkerIconKey(styles, 'castle')).toBe('castle')
  })
})

describe('resolveMapPinColorHex -- legacy/unknown fallback', () => {
  it('resolves a known color id to its hex', () => {
    expect(resolveMapPinColorHex(DEFAULT_MAP_PIN_SETTINGS.pinColors, '#3b82f6')).toBe('#3b82f6')
  })

  it('falls back to treating the stored value as a raw hex when no color option matches', () => {
    expect(resolveMapPinColorHex(DEFAULT_MAP_PIN_SETTINGS.pinColors, '#abcdef')).toBe('#abcdef')
  })

  it('returns null for an empty/missing stored value', () => {
    expect(resolveMapPinColorHex(DEFAULT_MAP_PIN_SETTINGS.pinColors, null)).toBeNull()
    expect(resolveMapPinColorHex(DEFAULT_MAP_PIN_SETTINGS.pinColors, '')).toBeNull()
  })
})

describe('resolveMapPinTypeLabel -- legacy/unknown fallback', () => {
  it('resolves a known type id to its label', () => {
    expect(resolveMapPinTypeLabel(DEFAULT_MAP_PIN_SETTINGS.pinTypes, 'point_of_interest')).toBe('Point of Interest')
  })

  it('title-cases an unrecognized legacy value instead of returning blank', () => {
    expect(resolveMapPinTypeLabel(DEFAULT_MAP_PIN_SETTINGS.pinTypes, 'ancient_ruin')).toBe('Ancient Ruin')
  })

  it('returns empty string for an empty/missing stored value', () => {
    expect(resolveMapPinTypeLabel(DEFAULT_MAP_PIN_SETTINGS.pinTypes, null)).toBe('')
    expect(resolveMapPinTypeLabel(DEFAULT_MAP_PIN_SETTINGS.pinTypes, '')).toBe('')
  })
})

describe('normalizeArtworkAdjustment -- Custom Pin Artwork Sizing pass', () => {
  it('passes through a well-formed adjustment unchanged', () => {
    expect(normalizeArtworkAdjustment({ zoom: 150, offsetX: 10, offsetY: -20, trim: true, area: 'full', frame: 'fill' }))
      .toEqual({ zoom: 150, offsetX: 10, offsetY: -20, trim: true, area: 'full', frame: 'fill' })
  })

  it('defaults a missing/non-object value entirely', () => {
    expect(normalizeArtworkAdjustment(undefined)).toEqual(DEFAULT_ARTWORK_ADJUSTMENT)
    expect(normalizeArtworkAdjustment(null)).toEqual(DEFAULT_ARTWORK_ADJUSTMENT)
    expect(normalizeArtworkAdjustment('not-an-object')).toEqual(DEFAULT_ARTWORK_ADJUSTMENT)
  })

  it('clamps zoom/offsets to their documented bounded ranges', () => {
    expect(normalizeArtworkAdjustment({ zoom: 9999, offsetX: 9999, offsetY: -9999, trim: false }))
      .toEqual({ zoom: ARTWORK_ZOOM_MAX, offsetX: ARTWORK_OFFSET_MAX, offsetY: ARTWORK_OFFSET_MIN, trim: false, area: 'box', frame: 'fit' })
    expect(normalizeArtworkAdjustment({ zoom: -50, offsetX: -9999, offsetY: 9999, trim: false }))
      .toEqual({ zoom: ARTWORK_ZOOM_MIN, offsetX: ARTWORK_OFFSET_MIN, offsetY: ARTWORK_OFFSET_MAX, trim: false, area: 'box', frame: 'fit' })
  })

  it('coerces a non-finite numeric field to its own default rather than persisting NaN/Infinity', () => {
    expect(normalizeArtworkAdjustment({ zoom: Number.NaN, offsetX: Number.POSITIVE_INFINITY, offsetY: 'oops', trim: true }))
      .toEqual({ zoom: DEFAULT_ARTWORK_ADJUSTMENT.zoom, offsetX: DEFAULT_ARTWORK_ADJUSTMENT.offsetX, offsetY: DEFAULT_ARTWORK_ADJUSTMENT.offsetY, trim: true, area: 'box', frame: 'fit' })
  })

  it('treats anything other than a literal true as trim: false', () => {
    expect(normalizeArtworkAdjustment({ trim: 'yes' }).trim).toBe(false)
    expect(normalizeArtworkAdjustment({ trim: 1 }).trim).toBe(false)
  })

  // Full-Interior Artwork Area pass -- "Preserve existing saved artwork
  // framing on rollout": anything other than the one other recognized
  // value for each field (including a legacy/pre-this-pass row that has
  // neither field at all) must degrade to the pre-existing default
  // behavior, never to the new one.
  it('defaults area/frame to the pre-existing box/fit behavior when absent or unrecognized', () => {
    expect(normalizeArtworkAdjustment({}).area).toBe('box')
    expect(normalizeArtworkAdjustment({}).frame).toBe('fit')
    expect(normalizeArtworkAdjustment({ area: 'nope', frame: 'nope' })).toEqual(
      expect.objectContaining({ area: 'box', frame: 'fit' })
    )
  })

  it('accepts the new full/fill values', () => {
    expect(normalizeArtworkAdjustment({ area: 'full' }).area).toBe('full')
    expect(normalizeArtworkAdjustment({ frame: 'fill' }).frame).toBe('fill')
  })
})

describe('applyMapPinSettingsPatch -- Marker Style artworkAdjustment', () => {
  it('accepts and normalizes a shared-default artworkAdjustment', () => {
    const current = cloneDefaults()
    const withArtwork = current.markerStyles.map((o) => (o.id === 'castle' ? { ...o, artworkFileId: 'file-1' } : o))
    const next = applyMapPinSettingsPatch(current, {
      markerStyles: withArtwork.map((o) => (o.id === 'castle' ? { ...o, artworkAdjustment: { zoom: 200, offsetX: 5, offsetY: -5, trim: true } } : o))
    })
    expect(findMapPinOption(next.markerStyles, 'castle')?.artworkAdjustment).toEqual({ zoom: 200, offsetX: 5, offsetY: -5, trim: true, area: 'box', frame: 'fit' })
  })

  it('rejects a non-object artworkAdjustment', () => {
    const current = cloneDefaults()
    expect(() =>
      applyMapPinSettingsPatch(current, {
        markerStyles: current.markerStyles.map((o) => (o.id === 'castle' ? { ...o, artworkAdjustment: 'nope' } : o))
      })
    ).toThrow(/artworkAdjustment/)
  })

  it('switching a style\'s artworkFileId with no explicit artworkAdjustment in the same patch clears the existing one back to inherit/default, rather than carrying it over to the new artwork', () => {
    // Mirrors the real caller's shape (AdminMapPinSettingsPanel.vue's
    // setMarkerStyleArtwork): artworkAdjustment is explicitly OMITTED
    // (never spread-forwarded) whenever artworkFileId itself is being
    // changed -- see that function's own header for why a raw `{ ...o }`
    // spread would defeat this entirely.
    const current = cloneDefaults()
    const withArtwork = applyMapPinSettingsPatch(current, {
      markerStyles: current.markerStyles.map((o) => (o.id === 'castle'
        ? { ...o, artworkFileId: 'file-1', artworkAdjustment: { zoom: 250, offsetX: 20, offsetY: 20, trim: true } }
        : o))
    })
    expect(findMapPinOption(withArtwork.markerStyles, 'castle')?.artworkAdjustment).toBeTruthy()

    const swapped = applyMapPinSettingsPatch(withArtwork, {
      markerStyles: withArtwork.markerStyles.map((o) => (o.id === 'castle'
        ? { ...o, artworkFileId: 'file-2', artworkAdjustment: undefined }
        : o))
    })
    expect(findMapPinOption(swapped.markerStyles, 'castle')?.artworkAdjustment).toBeUndefined()
  })

  it('re-saving the SAME artworkFileId never clears an existing artworkAdjustment', () => {
    const current = cloneDefaults()
    const withArtwork = applyMapPinSettingsPatch(current, {
      markerStyles: current.markerStyles.map((o) => (o.id === 'castle'
        ? { ...o, artworkFileId: 'file-1', artworkAdjustment: { zoom: 180, offsetX: 0, offsetY: 0, trim: false } }
        : o))
    })
    const resaved = applyMapPinSettingsPatch(withArtwork, {
      markerStyles: withArtwork.markerStyles.map((o) => (o.id === 'castle' ? { ...o, label: 'Keep' } : o))
    })
    expect(findMapPinOption(resaved.markerStyles, 'castle')?.artworkAdjustment).toEqual({ zoom: 180, offsetX: 0, offsetY: 0, trim: false, area: 'box', frame: 'fit' })
  })
})

describe('resolveMapPinMarkerArtworkAdjustment -- override/inherit/default precedence', () => {
  it('falls back to the plain default when neither a pin override nor a style default exists', () => {
    expect(resolveMapPinMarkerArtworkAdjustment(DEFAULT_MAP_PIN_SETTINGS.markerStyles, 'castle', null)).toEqual(DEFAULT_ARTWORK_ADJUSTMENT)
  })

  it('inherits the style\'s own shared default when the pin has no override', () => {
    const styles = DEFAULT_MAP_PIN_SETTINGS.markerStyles.map((o) => (o.id === 'castle'
      ? { ...o, artworkAdjustment: { zoom: 150, offsetX: 10, offsetY: 10, trim: true } }
      : o))
    expect(resolveMapPinMarkerArtworkAdjustment(styles, 'castle', null)).toEqual({ zoom: 150, offsetX: 10, offsetY: 10, trim: true, area: 'box', frame: 'fit' })
  })

  it('a pin\'s own override wins over the style\'s shared default', () => {
    const styles = DEFAULT_MAP_PIN_SETTINGS.markerStyles.map((o) => (o.id === 'castle'
      ? { ...o, artworkAdjustment: { zoom: 150, offsetX: 10, offsetY: 10, trim: true } }
      : o))
    expect(resolveMapPinMarkerArtworkAdjustment(styles, 'castle', { zoom: 80, offsetX: -5, offsetY: -5, trim: false }))
      .toEqual({ zoom: 80, offsetX: -5, offsetY: -5, trim: false, area: 'box', frame: 'fit' })
  })

  it('removing a pin\'s override (null) restores live inheritance from the style\'s CURRENT default', () => {
    const styles = DEFAULT_MAP_PIN_SETTINGS.markerStyles.map((o) => (o.id === 'castle'
      ? { ...o, artworkAdjustment: { zoom: 300, offsetX: 0, offsetY: 0, trim: false } }
      : o))
    expect(resolveMapPinMarkerArtworkAdjustment(styles, 'castle', null)).toEqual({ zoom: 300, offsetX: 0, offsetY: 0, trim: false, area: 'box', frame: 'fit' })
  })

  it('a pin override can select the full-interior area/fill frame independently of the style default', () => {
    const styles = DEFAULT_MAP_PIN_SETTINGS.markerStyles.map((o) => (o.id === 'castle'
      ? { ...o, artworkAdjustment: { zoom: 100, offsetX: 0, offsetY: 0, trim: false, area: 'box', frame: 'fit' } }
      : o))
    expect(resolveMapPinMarkerArtworkAdjustment(styles, 'castle', { zoom: 100, offsetX: 0, offsetY: 0, trim: false, area: 'full', frame: 'fill' }))
      .toEqual({ zoom: 100, offsetX: 0, offsetY: 0, trim: false, area: 'full', frame: 'fill' })
  })
})

describe('resolveMapPinMarkerStyleLabel -- legacy/unknown fallback', () => {
  it('resolves a known marker style id to its label', () => {
    expect(resolveMapPinMarkerStyleLabel(DEFAULT_MAP_PIN_SETTINGS.markerStyles, 'castle')).toBe('Castle')
  })

  it('title-cases an unrecognized legacy value instead of defaulting to "Marker"', () => {
    expect(resolveMapPinMarkerStyleLabel(DEFAULT_MAP_PIN_SETTINGS.markerStyles, 'ancient_rune')).toBe('Ancient Rune')
  })

  it('falls back to "Marker" for an empty/missing stored value', () => {
    expect(resolveMapPinMarkerStyleLabel(DEFAULT_MAP_PIN_SETTINGS.markerStyles, null)).toBe('Marker')
    expect(resolveMapPinMarkerStyleLabel(DEFAULT_MAP_PIN_SETTINGS.markerStyles, '')).toBe('Marker')
  })

  it('a renamed shared style propagates to every pin referencing it', () => {
    const renamed = DEFAULT_MAP_PIN_SETTINGS.markerStyles.map((o) => (o.id === 'castle' ? { ...o, label: 'Keep' } : o))
    expect(resolveMapPinMarkerStyleLabel(renamed, 'castle')).toBe('Keep')
  })
})
