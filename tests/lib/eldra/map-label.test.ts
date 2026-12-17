import { describe, expect, it } from 'vitest'
import {
  MAP_LABEL_FONT_SIZE_MAX,
  MAP_LABEL_FONT_SIZE_MIN,
  MAP_LABEL_HALO_WIDTH_MAX,
  MAP_LABEL_OPACITY_MAX,
  MAP_LABEL_ROTATION_MAX,
  MAP_LABEL_ROTATION_MIN,
  MAP_LABEL_STYLE_DEFAULTS,
  MAP_LABEL_TEXT_MAX_LENGTH,
  cssFontFamilyFor,
  isMapLabelFontFamilyId,
  normalizeMapLabelStyle,
  validateMapLabelText
} from '../../../app/lib/eldra/map-label'

describe('validateMapLabelText', () => {
  it('accepts plain multiline text, trimmed', () => {
    const result = validateMapLabelText('  The Whispering Woods\nHome of the Fae  ')
    expect(result).toEqual({ ok: true, text: 'The Whispering Woods\nHome of the Fae' })
  })

  it('normalizes CRLF line breaks to LF', () => {
    const result = validateMapLabelText('Line One\r\nLine Two')
    expect(result).toEqual({ ok: true, text: 'Line One\nLine Two' })
  })

  it('rejects a non-string payload', () => {
    expect(validateMapLabelText(123)).toEqual({ ok: false, error: 'text must be a string' })
    expect(validateMapLabelText(null)).toEqual({ ok: false, error: 'text must be a string' })
    expect(validateMapLabelText(undefined)).toEqual({ ok: false, error: 'text must be a string' })
  })

  it('rejects empty/whitespace-only text', () => {
    expect(validateMapLabelText('')).toEqual({ ok: false, error: 'text must not be empty' })
    expect(validateMapLabelText('   \n  ')).toEqual({ ok: false, error: 'text must not be empty' })
  })

  it('rejects text over the max length', () => {
    const tooLong = 'x'.repeat(MAP_LABEL_TEXT_MAX_LENGTH + 1)
    const result = validateMapLabelText(tooLong)
    expect(result.ok).toBe(false)
  })

  it('accepts text exactly at the max length', () => {
    const exact = 'x'.repeat(MAP_LABEL_TEXT_MAX_LENGTH)
    expect(validateMapLabelText(exact)).toEqual({ ok: true, text: exact })
  })

  it('HTML/SVG-looking text is accepted as literal content, not rejected -- plain text is never interpreted as markup, so there is nothing to reject it for', () => {
    const htmlLooking = '<img src=x onerror=alert(1)>'
    expect(validateMapLabelText(htmlLooking)).toEqual({ ok: true, text: htmlLooking })
  })
})

describe('normalizeMapLabelStyle', () => {
  it('fills in every field with documented defaults given no input', () => {
    expect(normalizeMapLabelStyle(undefined)).toEqual(MAP_LABEL_STYLE_DEFAULTS)
    expect(normalizeMapLabelStyle(null)).toEqual(MAP_LABEL_STYLE_DEFAULTS)
    expect(normalizeMapLabelStyle('not an object')).toEqual(MAP_LABEL_STYLE_DEFAULTS)
  })

  it('clamps numeric fields into bounds rather than rejecting them', () => {
    const result = normalizeMapLabelStyle({
      fontSize: MAP_LABEL_FONT_SIZE_MAX + 1000,
      rotation: MAP_LABEL_ROTATION_MIN - 1000,
      letterSpacing: 9999,
      haloWidth: MAP_LABEL_HALO_WIDTH_MAX + 50,
      opacity: 5
    })

    expect(result.fontSize).toBe(MAP_LABEL_FONT_SIZE_MAX)
    expect(result.rotation).toBe(MAP_LABEL_ROTATION_MIN)
    expect(result.letterSpacing).toBeLessThanOrEqual(20)
    expect(result.haloWidth).toBe(MAP_LABEL_HALO_WIDTH_MAX)
    expect(result.opacity).toBe(MAP_LABEL_OPACITY_MAX)
  })

  it('clamps a negative/garbage fontSize up to the documented minimum', () => {
    expect(normalizeMapLabelStyle({ fontSize: -50 }).fontSize).toBe(MAP_LABEL_FONT_SIZE_MIN)
    expect(normalizeMapLabelStyle({ fontSize: 'not a number' }).fontSize).toBe(MAP_LABEL_STYLE_DEFAULTS.fontSize)
    expect(normalizeMapLabelStyle({ rotation: MAP_LABEL_ROTATION_MAX + 1 }).rotation).toBe(MAP_LABEL_ROTATION_MAX)
  })

  it('falls back to the default font family for an unrecognized id', () => {
    expect(normalizeMapLabelStyle({ fontFamily: 'comic-sans-remote-url' }).fontFamily).toBe(MAP_LABEL_STYLE_DEFAULTS.fontFamily)
    expect(normalizeMapLabelStyle({ fontFamily: 'fantasy' }).fontFamily).toBe('fantasy')
  })

  it('falls back to the default align for an unrecognized value', () => {
    expect(normalizeMapLabelStyle({ align: 'justify' }).align).toBe(MAP_LABEL_STYLE_DEFAULTS.align)
    expect(normalizeMapLabelStyle({ align: 'left' }).align).toBe('left')
  })

  it('falls back to the default color for a malformed hex string, but accepts a well-formed one', () => {
    expect(normalizeMapLabelStyle({ color: 'javascript:alert(1)' }).color).toBe(MAP_LABEL_STYLE_DEFAULTS.color)
    expect(normalizeMapLabelStyle({ color: '#ff00aa' }).color).toBe('#ff00aa')
  })

  it('treats an empty/absent haloColor as "no halo" (null), independent of the color default', () => {
    expect(normalizeMapLabelStyle({ haloColor: '' }).haloColor).toBeNull()
    expect(normalizeMapLabelStyle({ haloColor: null }).haloColor).toBeNull()
    expect(normalizeMapLabelStyle({ haloColor: '#000000' }).haloColor).toBe('#000000')
  })

  it('coerces bold/italic to strict booleans', () => {
    expect(normalizeMapLabelStyle({ bold: 'yes' }).bold).toBe(false)
    expect(normalizeMapLabelStyle({ bold: true }).bold).toBe(true)
  })
})

describe('isMapLabelFontFamilyId / cssFontFamilyFor', () => {
  it('only recognizes the curated set', () => {
    expect(isMapLabelFontFamilyId('display')).toBe(true)
    expect(isMapLabelFontFamilyId('body')).toBe(true)
    expect(isMapLabelFontFamilyId('fantasy')).toBe(true)
    expect(isMapLabelFontFamilyId('arial')).toBe(false)
    expect(isMapLabelFontFamilyId(undefined)).toBe(false)
  })

  it('resolves a curated id to a bundled, non-remote CSS font-family value', () => {
    expect(cssFontFamilyFor('fantasy')).toContain('Uncial Antiqua')
    expect(cssFontFamilyFor('nonsense')).toBe(cssFontFamilyFor('display'))
    for (const id of ['display', 'body', 'fantasy']) {
      expect(cssFontFamilyFor(id)).not.toMatch(/https?:\/\//)
    }
  })
})
