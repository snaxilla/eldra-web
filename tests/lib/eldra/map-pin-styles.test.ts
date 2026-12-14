// Map Pin Configuration pass -- unit tests for app/lib/eldra/
// map-pin-styles.ts: the shared Option shape, default catalog (backward
// -compat ids), patch validation/merge, and read-side resolution with
// legacy/unknown fallback.
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_MAP_PIN_SETTINGS,
  MapPinSettingsValidationError,
  activeMapPinOptions,
  applyMapPinSettingsPatch,
  findDuplicateLabel,
  findMapPinOption,
  isBlankMapPinOptionLabel,
  isValidHexColor,
  resolveMapPinColorHex,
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
