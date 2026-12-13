// Unit tests for app/lib/eldra/audience.ts -- the generic, storage
// -agnostic "who may see this" rule behind the Selective pin reveals
// pass's first use (server/utils/map-visibility.ts's isPinReadable).
import { describe, expect, it } from 'vitest'
import { isAudienceMember, isAudienceMode, resolveAudience, type Audience } from '../../../app/lib/eldra/audience'

describe('isAudienceMode', () => {
  it('accepts every real mode', () => {
    expect(isAudienceMode('inherit')).toBe(true)
    expect(isAudienceMode('gm-only')).toBe(true)
    expect(isAudienceMode('world')).toBe(true)
    expect(isAudienceMode('specific-players')).toBe(true)
  })

  it('rejects anything else', () => {
    expect(isAudienceMode('party')).toBe(false)
    expect(isAudienceMode('private')).toBe(false)
    expect(isAudienceMode('')).toBe(false)
    expect(isAudienceMode(null)).toBe(false)
    expect(isAudienceMode(undefined)).toBe(false)
    expect(isAudienceMode(42)).toBe(false)
  })
})

describe('resolveAudience', () => {
  it('a non-inherit audience is returned unchanged -- its own explicit choice always wins', () => {
    const audience: Audience = { mode: 'gm-only' }
    expect(resolveAudience(audience, { mode: 'world' })).toEqual({ mode: 'gm-only' })
  })

  it('an \'inherit\' audience defers entirely to the fallback', () => {
    expect(resolveAudience({ mode: 'inherit' }, { mode: 'world' })).toEqual({ mode: 'world' })
    expect(resolveAudience({ mode: 'inherit' }, { mode: 'gm-only' })).toEqual({ mode: 'gm-only' })
  })

  it('a \'specific-players\' audience is never overridden by the fallback', () => {
    const audience: Audience = { mode: 'specific-players', accountIds: ['acct-1'] }
    expect(resolveAudience(audience, { mode: 'gm-only' })).toEqual(audience)
  })

  it('chaining through an inherit fallback that is itself inherit stays inherit -- the caller must flatten a final default', () => {
    expect(resolveAudience({ mode: 'inherit' }, { mode: 'inherit' })).toEqual({ mode: 'inherit' })
  })
})

describe('isAudienceMember', () => {
  it('\'world\' admits any viewer, including an unauthenticated one', () => {
    expect(isAudienceMember({ mode: 'world' }, 'acct-1')).toBe(true)
    expect(isAudienceMember({ mode: 'world' }, null)).toBe(true)
  })

  it('\'gm-only\' admits no ordinary viewer -- the GM/Owner bypass is the caller\'s own job, earlier', () => {
    expect(isAudienceMember({ mode: 'gm-only' }, 'acct-1')).toBe(false)
    expect(isAudienceMember({ mode: 'gm-only' }, null)).toBe(false)
  })

  it('an unresolved \'inherit\' fails closed -- every real caller must resolve first', () => {
    expect(isAudienceMember({ mode: 'inherit' }, 'acct-1')).toBe(false)
  })

  it('\'specific-players\' admits only a listed accountId', () => {
    const audience: Audience = { mode: 'specific-players', accountIds: ['acct-1', 'acct-2'] }
    expect(isAudienceMember(audience, 'acct-1')).toBe(true)
    expect(isAudienceMember(audience, 'acct-2')).toBe(true)
    expect(isAudienceMember(audience, 'acct-3')).toBe(false)
    expect(isAudienceMember(audience, null)).toBe(false)
  })

  it('an empty \'specific-players\' list admits no one', () => {
    expect(isAudienceMember({ mode: 'specific-players', accountIds: [] }, 'acct-1')).toBe(false)
  })
})
