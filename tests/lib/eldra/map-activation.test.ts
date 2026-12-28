import { describe, expect, it } from 'vitest'
import { activationIsFresh } from '../../../app/lib/eldra/map-activation'

describe('activationIsFresh', () => {
  it('a just-delivered activation is live', () => {
    expect(activationIsFresh({ ttlMs: 60_000, ageMs: 5 })).toBe(true)
  })
  it('one already at or past its lifetime when handed over never fires', () => {
    expect(activationIsFresh({ ttlMs: 60_000, ageMs: 60_000 })).toBe(false)
    expect(activationIsFresh({ ttlMs: 60_000, ageMs: 90_000 })).toBe(false)
  })
  it('time held by the client counts toward expiry (no clock comparison involved)', () => {
    expect(activationIsFresh({ ttlMs: 60_000, ageMs: 1_000 }, 30_000)).toBe(true)
    expect(activationIsFresh({ ttlMs: 60_000, ageMs: 1_000 }, 59_500)).toBe(false)
  })
  it('malformed timing is treated as expired', () => {
    expect(activationIsFresh({ ttlMs: Number.NaN, ageMs: 0 })).toBe(false)
    expect(activationIsFresh({ ttlMs: 60_000, ageMs: Number.NaN })).toBe(false)
  })
})
