import { describe, expect, it } from 'vitest'
import {
  applyHealthOp,
  normalizeStoredHealth,
  parseHpNumber,
  parseTokenHealthOp,
  rememberRequestId,
  usableSourceHitPoints,
  type TokenHealthState
} from '../../../app/lib/eldra/map-token-health'

const full: TokenHealthState = { maxHp: 135, currentHp: 135, tempHp: 0 }
const blank: TokenHealthState = { maxHp: null, currentHp: null, tempHp: 0 }

describe('source hit points are never fabricated', () => {
  it('accepts a positive whole number or numeric string', () => {
    expect(usableSourceHitPoints(135)).toBe(135)
    expect(usableSourceHitPoints('135')).toBe(135)
  })
  it.each([undefined, null, 0, -4, 12.5, 'many', '', NaN, 2_000_000, {}])('rejects %s', (value) => {
    expect(usableSourceHitPoints(value)).toBeNull()
  })
})

describe('normalizeStoredHealth', () => {
  it('reads an uninitialized row as uninitialized', () => {
    expect(normalizeStoredHealth({})).toEqual(blank)
  })
  it('does not trust half-written state', () => {
    expect(normalizeStoredHealth({ maxHp: 10, currentHp: null })).toEqual(blank)
    expect(normalizeStoredHealth({ maxHp: null, currentHp: 5 })).toEqual(blank)
  })
  it('keeps a valid record', () => {
    expect(normalizeStoredHealth({ maxHp: 10, currentHp: 4, tempHp: 3 })).toEqual({ maxHp: 10, currentHp: 4, tempHp: 3 })
  })
})

describe('applyHealthOp', () => {
  it('initializes only from a usable source and only once', () => {
    expect(applyHealthOp(blank, { op: 'init-from-source' }, 135)).toEqual({ ok: true, state: full })
    expect(applyHealthOp(blank, { op: 'init-from-source' }, null).ok).toBe(false)
    expect(applyHealthOp(full, { op: 'init-from-source' }, 999).ok).toBe(false)
  })
  it('refuses damage before health is set', () => {
    expect(applyHealthOp(blank, { op: 'damage', amount: 3 }, 10).ok).toBe(false)
  })
  it('temporary HP absorbs damage first', () => {
    const result = applyHealthOp({ maxHp: 20, currentHp: 20, tempHp: 5 }, { op: 'damage', amount: 8 }, null)
    expect(result).toEqual({ ok: true, state: { maxHp: 20, currentHp: 17, tempHp: 0 } })
  })
  it('damage stops at zero', () => {
    expect(applyHealthOp({ maxHp: 10, currentHp: 4, tempHp: 0 }, { op: 'damage', amount: 99 }, null)).toEqual({ ok: true, state: { maxHp: 10, currentHp: 0, tempHp: 0 } })
  })
  it('healing stops at the maximum and leaves temporary HP alone', () => {
    expect(applyHealthOp({ maxHp: 10, currentHp: 8, tempHp: 2 }, { op: 'heal', amount: 50 }, null)).toEqual({ ok: true, state: { maxHp: 10, currentHp: 10, tempHp: 2 } })
  })
  it('set-current clamps to the maximum', () => {
    expect(applyHealthOp(full, { op: 'set-current', value: 500 }, null)).toEqual({ ok: true, state: full })
  })
  it('set-max initializes a blank placement', () => {
    expect(applyHealthOp(blank, { op: 'set-max', value: 30 }, null)).toEqual({ ok: true, state: { maxHp: 30, currentHp: 30, tempHp: 0 } })
  })
  it('lowering the maximum pulls current down; raising it does not heal', () => {
    expect(applyHealthOp({ maxHp: 30, currentHp: 25, tempHp: 0 }, { op: 'set-max', value: 20 }, null)).toMatchObject({ state: { maxHp: 20, currentHp: 20 } })
    expect(applyHealthOp({ maxHp: 30, currentHp: 25, tempHp: 0 }, { op: 'set-max', value: 40 }, null)).toMatchObject({ state: { maxHp: 40, currentHp: 25 } })
  })
  it('rejects fractional, negative and oversized numbers', () => {
    expect(applyHealthOp(full, { op: 'damage', amount: 1.5 }, null).ok).toBe(false)
    expect(applyHealthOp(full, { op: 'heal', amount: -1 }, null).ok).toBe(false)
    expect(applyHealthOp(full, { op: 'set-temp', value: 2_000_000 }, null).ok).toBe(false)
    expect(applyHealthOp(full, { op: 'set-max', value: 0 }, null).ok).toBe(false)
  })
})

describe('parseTokenHealthOp', () => {
  it('parses the supported operations', () => {
    expect(parseTokenHealthOp({ op: 'damage', amount: 4 })).toEqual({ op: 'damage', amount: 4 })
    expect(parseTokenHealthOp({ op: 'set-max', value: '12' })).toEqual({ op: 'set-max', value: 12 })
    expect(parseTokenHealthOp({ op: 'init-from-source' })).toEqual({ op: 'init-from-source' })
  })
  it('rejects anything else', () => {
    expect(parseTokenHealthOp({ op: 'kill' })).toBeNull()
    expect(parseTokenHealthOp({ op: 'damage', amount: 'x' })).toBeNull()
    expect(parseTokenHealthOp(null)).toBeNull()
    expect(parseHpNumber(3.2)).toBeNull()
  })
})

describe('rememberRequestId', () => {
  it('is bounded and moves a repeated id to the end', () => {
    let ids: string[] = []
    for (let i = 0; i < 30; i++) ids = rememberRequestId(ids, `request-${String(i).padStart(2, '0')}`)
    expect(ids).toHaveLength(16)
    expect(ids.at(-1)).toBe('request-29')
    expect(rememberRequestId(ids, 'request-20').at(-1)).toBe('request-20')
  })
})
