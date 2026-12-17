import { describe, expect, it, vi } from 'vitest'

vi.hoisted(() => Object.assign(globalThis as any, {
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const { validateAndNormalizeLabelObject } = await import('../../../server/utils/map-label-validation')

function candidate(overrides: any = {}) {
  return {
    objectId: 'label-1',
    objectType: 'label',
    geometry: { type: 'point', coordinates: { x: 10, y: 20 } },
    properties: { text: 'The Whispering Woods' },
    style: {},
    ...overrides
  }
}

describe('validateAndNormalizeLabelObject', () => {
  it('returns a fully-normalized replacement for a valid candidate', () => {
    const result = validateAndNormalizeLabelObject(candidate())

    expect(result.objectType).toBe('label')
    expect(result.objectSchemaVersion).toBe('1')
    expect(result.geometry).toEqual({ type: 'point', coordinates: { x: 10, y: 20 } })
    expect(result.properties).toEqual({ text: 'The Whispering Woods' })
    expect(result.name).toBe('The Whispering Woods')
    expect(result.style.fontFamily).toBe('display')
  })

  it('truncates the derived name to the first line, bounded to 80 chars', () => {
    const longFirstLine = 'x'.repeat(100)
    const result = validateAndNormalizeLabelObject(candidate({ properties: { text: `${longFirstLine}\nsecond line` } }))
    expect(result.name.length).toBe(80)
    expect(result.name.endsWith('…')).toBe(true)
  })

  it('rejects non-finite geometry coordinates', () => {
    expect(() => validateAndNormalizeLabelObject(candidate({ geometry: { type: 'point', coordinates: { x: 'nope', y: 20 } } })))
      .toThrowError(expect.objectContaining({ statusCode: 400 }))
    expect(() => validateAndNormalizeLabelObject(candidate({ geometry: {} })))
      .toThrowError(expect.objectContaining({ statusCode: 400 }))
  })

  it('rejects empty text', () => {
    expect(() => validateAndNormalizeLabelObject(candidate({ properties: { text: '   ' } })))
      .toThrowError(expect.objectContaining({ statusCode: 400 }))
  })

  it('rejects non-string text (e.g. an object/array injection attempt)', () => {
    expect(() => validateAndNormalizeLabelObject(candidate({ properties: { text: { malicious: true } } })))
      .toThrowError(expect.objectContaining({ statusCode: 400 }))
  })

  it('does not reject HTML-looking text -- it is stored and will be rendered as literal text, never as markup', () => {
    const result = validateAndNormalizeLabelObject(candidate({ properties: { text: '<script>alert(1)</script>' } }))
    expect(result.properties.text).toBe('<script>alert(1)</script>')
  })

  it('clamps out-of-bounds style values rather than rejecting the whole object', () => {
    const result = validateAndNormalizeLabelObject(candidate({ style: { fontSize: 99999, rotation: 99999 } }))
    expect(result.style.fontSize).toBeLessThanOrEqual(160)
    expect(result.style.rotation).toBeLessThanOrEqual(180)
  })
})
