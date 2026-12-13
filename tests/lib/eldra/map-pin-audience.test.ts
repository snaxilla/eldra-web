// Unit tests for app/lib/eldra/map-pin-audience.ts -- the map_pins /
// maps wire-format translation to and from app/lib/eldra/audience.ts's
// generic Audience rule.
import { describe, expect, it } from 'vitest'
import {
  audienceFromMapPinDefault,
  audienceFromPinRow,
  audienceToPinRow
} from '../../../app/lib/eldra/map-pin-audience'

describe('audienceFromPinRow', () => {
  it('legacy-empty (null/undefined/\'\') is \'inherit\' -- every pre-existing pin is unaffected', () => {
    expect(audienceFromPinRow(null, null)).toEqual({ mode: 'inherit' })
    expect(audienceFromPinRow(undefined, undefined)).toEqual({ mode: 'inherit' })
    expect(audienceFromPinRow('', null)).toEqual({ mode: 'inherit' })
  })

  it('\'world\'/\'public\' is \'world\'', () => {
    expect(audienceFromPinRow('world', null)).toEqual({ mode: 'world' })
    expect(audienceFromPinRow('public', null)).toEqual({ mode: 'world' })
  })

  it('\'private\' is \'gm-only\'', () => {
    expect(audienceFromPinRow('private', null)).toEqual({ mode: 'gm-only' })
  })

  it('\'specific\' is \'specific-players\', with the stored account id list', () => {
    expect(audienceFromPinRow('specific', ['acct-1', 'acct-2'])).toEqual({
      mode: 'specific-players',
      accountIds: ['acct-1', 'acct-2']
    })
  })

  it('\'specific\' with a missing/malformed account id list defaults to an empty roster, not a crash', () => {
    expect(audienceFromPinRow('specific', null)).toEqual({ mode: 'specific-players', accountIds: [] })
    expect(audienceFromPinRow('specific', 'not-an-array')).toEqual({ mode: 'specific-players', accountIds: [] })
  })

  it('\'specific\' silently drops non-string/empty-string entries rather than storing garbage ids', () => {
    expect(audienceFromPinRow('specific', ['acct-1', 42, '', null, 'acct-2'])).toEqual({
      mode: 'specific-players',
      accountIds: ['acct-1', 'acct-2']
    })
  })

  it('an unrecognized explicit value fails closed as \'gm-only\' -- same posture as record-visibility.ts\'s classifyVisibility(\'unrecognized\')', () => {
    expect(audienceFromPinRow('nonsense-value', null)).toEqual({ mode: 'gm-only' })
  })
})

describe('audienceFromMapPinDefault', () => {
  it('\'world\'/\'public\' is \'world\'', () => {
    expect(audienceFromMapPinDefault('world')).toEqual({ mode: 'world' })
    expect(audienceFromMapPinDefault('public')).toEqual({ mode: 'world' })
  })

  it('\'private\' is \'gm-only\'', () => {
    expect(audienceFromMapPinDefault('private')).toEqual({ mode: 'gm-only' })
  })

  it('null/unrecognized is \'inherit\' -- falls through to the legacy-empty-world rule', () => {
    expect(audienceFromMapPinDefault(null)).toEqual({ mode: 'inherit' })
    expect(audienceFromMapPinDefault(undefined)).toEqual({ mode: 'inherit' })
    expect(audienceFromMapPinDefault('specific')).toEqual({ mode: 'inherit' })
  })
})

describe('audienceToPinRow', () => {
  it('\'inherit\' clears both fields to null', () => {
    expect(audienceToPinRow({ mode: 'inherit' })).toEqual({ visibility: null, accountIds: null })
  })

  it('\'gm-only\' writes \'private\' with no account id list', () => {
    expect(audienceToPinRow({ mode: 'gm-only' })).toEqual({ visibility: 'private', accountIds: null })
  })

  it('\'world\' writes \'world\' with no account id list', () => {
    expect(audienceToPinRow({ mode: 'world' })).toEqual({ visibility: 'world', accountIds: null })
  })

  it('\'specific-players\' writes \'specific\' with its own account id list', () => {
    expect(audienceToPinRow({ mode: 'specific-players', accountIds: ['acct-1'] })).toEqual({
      visibility: 'specific',
      accountIds: ['acct-1']
    })
  })

  it('round-trips through audienceFromPinRow for every mode', () => {
    const cases: Array<{ mode: 'inherit' | 'gm-only' | 'world' } | { mode: 'specific-players'; accountIds: string[] }> = [
      { mode: 'inherit' },
      { mode: 'gm-only' },
      { mode: 'world' },
      { mode: 'specific-players', accountIds: ['acct-1', 'acct-2'] }
    ]

    for (const audience of cases) {
      const stored = audienceToPinRow(audience)
      expect(audienceFromPinRow(stored.visibility, stored.accountIds)).toEqual(audience)
    }
  })
})
