import { describe, expect, it } from 'vitest'
import {
  filterRestrictedBlocksFromHtml,
  restrictedBlockAttrsFromAudience,
  restrictedBlockAudienceFromAttrs
} from '../../../app/lib/eldra/restricted-block'

function restrictedDiv(mode: string, accountIdsCsv: string, inner: string) {
  return `<div data-eldra-restricted-block="true" data-eldra-audience-mode="${mode}" data-eldra-audience-account-ids="${accountIdsCsv}">${inner}</div>`
}

describe('restrictedBlockAudienceFromAttrs', () => {
  it('reads a gm-only block', () => {
    expect(restrictedBlockAudienceFromAttrs('gm-only', '')).toEqual({ mode: 'gm-only' })
  })

  it('reads a specific-players block with a comma-joined roster', () => {
    expect(restrictedBlockAudienceFromAttrs('specific-players', 'acct-a,acct-b')).toEqual({
      mode: 'specific-players',
      accountIds: ['acct-a', 'acct-b']
    })
  })

  it('trims and drops empty entries in the roster', () => {
    expect(restrictedBlockAudienceFromAttrs('specific-players', ' acct-a , ,acct-b ,')).toEqual({
      mode: 'specific-players',
      accountIds: ['acct-a', 'acct-b']
    })
  })

  it('treats an empty roster as specific-players with no one included', () => {
    expect(restrictedBlockAudienceFromAttrs('specific-players', '')).toEqual({
      mode: 'specific-players',
      accountIds: []
    })
  })

  it('fails closed to gm-only on a missing or unrecognized mode', () => {
    expect(restrictedBlockAudienceFromAttrs(null, 'acct-a')).toEqual({ mode: 'gm-only' })
    expect(restrictedBlockAudienceFromAttrs('something-else', 'acct-a')).toEqual({ mode: 'gm-only' })
  })
})

describe('restrictedBlockAttrsFromAudience', () => {
  it('round-trips gm-only', () => {
    expect(restrictedBlockAttrsFromAudience({ mode: 'gm-only' })).toEqual({
      mode: 'gm-only',
      accountIdsCsv: ''
    })
  })

  it('round-trips specific-players', () => {
    expect(restrictedBlockAttrsFromAudience({ mode: 'specific-players', accountIds: ['acct-a', 'acct-b'] })).toEqual({
      mode: 'specific-players',
      accountIdsCsv: 'acct-a,acct-b'
    })
  })

  it('round-trips through restrictedBlockAudienceFromAttrs', () => {
    const audience = { mode: 'specific-players' as const, accountIds: ['acct-a', 'acct-b'] }
    const attrs = restrictedBlockAttrsFromAudience(audience)
    expect(restrictedBlockAudienceFromAttrs(attrs.mode, attrs.accountIdsCsv)).toEqual(audience)
  })
})

describe('filterRestrictedBlocksFromHtml', () => {
  it('returns the input unchanged when no restricted block is present', () => {
    const html = '<p>Greyhaven is a shipbuilding port.</p>'
    expect(filterRestrictedBlocksFromHtml(html, () => false)).toBe(html)
  })

  it('removes a gm-only block entirely for a disallowed reader, leaving the rest of the article untouched', () => {
    const html = `<p>Before.</p>${restrictedDiv('gm-only', '', '<p>What Yani\'s uncle said.</p>')}<p>After.</p>`
    expect(filterRestrictedBlocksFromHtml(html, () => false)).toBe('<p>Before.</p><p>After.</p>')
  })

  it('keeps a specific-players block for an included reader but strips its audience metadata, emitting a private-knowledge marker', () => {
    const html = restrictedDiv('specific-players', 'acct-yani,acct-bob', '<p>Secret text.</p>')
    const result = filterRestrictedBlocksFromHtml(html, (audience) =>
      audience.mode === 'specific-players' && audience.accountIds.includes('acct-yani')
    )
    expect(result).toBe(
      '<div data-eldra-private-knowledge="true">' +
      '<span class="eldra-private-knowledge-label">Private knowledge</span>' +
      '<p>Secret text.</p></div>'
    )
    expect(result).not.toContain('data-eldra-audience-account-ids')
    expect(result).not.toContain('data-eldra-audience-mode')
    expect(result).not.toContain('acct-bob')
    expect(result).not.toContain('acct-yani')
  })

  it('removes a specific-players block entirely for an excluded reader', () => {
    const html = `<p>Everyone reads this.</p>${restrictedDiv('specific-players', 'acct-yani', '<p>Only Yani reads this.</p>')}`
    const result = filterRestrictedBlocksFromHtml(html, (audience) =>
      audience.mode === 'specific-players' && audience.accountIds.includes('acct-bob')
    )
    expect(result).toBe('<p>Everyone reads this.</p>')
  })

  it('evaluates and filters multiple restricted blocks independently', () => {
    const html = [
      '<p>Intro.</p>',
      restrictedDiv('specific-players', 'acct-a', '<p>For A only.</p>'),
      '<p>Middle.</p>',
      restrictedDiv('specific-players', 'acct-b', '<p>For B only.</p>'),
      '<p>Outro.</p>'
    ].join('')

    const result = filterRestrictedBlocksFromHtml(html, (audience) =>
      audience.mode === 'specific-players' && audience.accountIds.includes('acct-a')
    )

    expect(result).toBe(
      '<p>Intro.</p>' +
      '<div data-eldra-private-knowledge="true">' +
      '<span class="eldra-private-knowledge-label">Private knowledge</span>' +
      '<p>For A only.</p></div>' +
      '<p>Middle.</p><p>Outro.</p>'
    )
  })

  it('strips metadata from a kept block even when the predicate allows everyone, emitting a private-knowledge marker', () => {
    const html = restrictedDiv('gm-only', '', '<p>GM secret.</p>')
    const result = filterRestrictedBlocksFromHtml(html, () => true)
    expect(result).toBe(
      '<div data-eldra-private-knowledge="true">' +
      '<span class="eldra-private-knowledge-label">Private knowledge</span>' +
      '<p>GM secret.</p></div>'
    )
  })
})
