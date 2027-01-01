import { describe, expect, it } from 'vitest'
import { formatGrantNotice, safeNoticeText } from '../../../app/lib/characters/grant-notice'

describe('grant notice text', () => {
  it('names grantor, character and the actual currency amount', () => {
    expect(formatGrantNotice({ grantor: 'GM', character: 'Bobbert Jr', kind: 'currency', quantity: 20000, unit: 'gp', unitAmount: 200 })).toBe('GM granted Bobbert Jr 200 gp.')
  })

  it('falls back to the ruleset rendering of the stored total when no unit was chosen', () => {
    expect(formatGrantNotice({ grantor: 'GM', character: 'Bobbert Jr', kind: 'currency', quantity: 250, baseText: '2 gp 5 sp' })).toBe('GM granted Bobbert Jr 2 gp 5 sp.')
  })

  it('names item quantity and label', () => {
    expect(formatGrantNotice({ grantor: 'GM', character: 'Bobbert Jr', kind: 'item', quantity: 2, itemLabel: 'Potion of Healing' })).toBe('GM granted Bobbert Jr 2 × Potion of Healing.')
  })

  it('treats names as text: markup characters and control codes are neutralised, length capped', () => {
    const text = formatGrantNotice({ grantor: `<img src=x onerror=alert(1)>\n${String.fromCharCode(7)}GM`, character: 'A', kind: 'item', quantity: 1, itemLabel: 'x'.repeat(500) })
    expect(text).not.toMatch(/[<>\n]/)
    expect(text).not.toContain(String.fromCharCode(7))
    expect(text.length).toBeLessThan(260)
    expect(safeNoticeText('   ', 'fallback')).toBe('fallback')
  })
})
