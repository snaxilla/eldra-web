import { describe, expect, it } from 'vitest'
import {
  HEALTH_MERGE_PATHS, NOTES_MERGE_PATHS, mergeFields, mergeKeyedList, mergeNumberMap
} from '../../../app/lib/characters/stale-merge'
import { readBaseField } from '../../../server/utils/character-stale-write'
import { normalizeStoredCharacterHealth } from '../../../app/lib/characters/health'

const health = (currentHp: number, successes = 0, failures = 0, temporaryHp = 0, hitDiceSpent = 0) =>
  ({ currentHp, temporaryHp, hitDiceSpent, deathSaves: { successes, failures } })

describe('mergeFields (health)', () => {
  it('a death-save edit from a stale view does not restore old HP', () => {
    const base = health(12)            // what the stale view was looking at
    const server = health(0)           // damage landed meanwhile
    const next = health(12, 1)         // the stale view marks one success
    const r = mergeFields(base, next, server, HEALTH_MERGE_PATHS)
    expect(r).toEqual({ ok: true, merged: health(0, 1) })
  })
  it('same field changed differently on both sides is a conflict and names the field', () => {
    const r = mergeFields(health(12), health(9), health(5), HEALTH_MERGE_PATHS)
    expect(r).toEqual({ ok: false, conflicts: ['currentHp'] })
  })
  it('both sides reaching the same value is not a conflict', () => {
    expect(mergeFields(health(12), health(5), health(5), HEALTH_MERGE_PATHS)).toEqual({ ok: true, merged: health(5) })
  })
  it('an untouched record keeps every newer server value', () => {
    const r = mergeFields(health(12), health(12), health(3, 2, 1, 4, 1), HEALTH_MERGE_PATHS)
    expect(r).toEqual({ ok: true, merged: health(3, 2, 1, 4, 1) })
  })
})

describe('mergeFields (notes)', () => {
  const notes = (o: Record<string, string> = {}) => ({ general: '', appearance: '', personality: '', backstory: '', goals: '', secrets: '', ...o })
  it('keeps another field saved meanwhile, conflicts on the same field', () => {
    expect(mergeFields(notes(), notes({ goals: 'mine' }), notes({ secrets: 'theirs' }), NOTES_MERGE_PATHS))
      .toEqual({ ok: true, merged: notes({ goals: 'mine', secrets: 'theirs' }) })
    expect(mergeFields(notes(), notes({ goals: 'mine' }), notes({ goals: 'theirs' }), NOTES_MERGE_PATHS))
      .toEqual({ ok: false, conflicts: ['goals'] })
  })
})

describe('mergeNumberMap (spell slots)', () => {
  it('a spell edit that did not touch slots keeps the cast slot', () => {
    expect(mergeNumberMap({ '1': 0 }, { '1': 0 }, { '1': 2 })).toEqual({ ok: true, merged: { '1': 2 } })
  })
  it('both spending the same level differently conflicts', () => {
    expect(mergeNumberMap({ '1': 0 }, { '1': 1 }, { '1': 2 })).toEqual({ ok: false, conflicts: ['expendedSlots.1'] })
  })
  it('recovered slot (server 0) is kept when the client did not touch it', () => {
    expect(mergeNumberMap({ '1': 2 }, { '1': 2 }, {})).toEqual({ ok: true, merged: {} })
  })
})

describe('mergeKeyedList (inventory / spells)', () => {
  const item = (id: string, extra: object = {}) => ({ instanceId: id, quantity: 1, equipped: false, ...extra })
  it('keeps items added elsewhere, applies this client\'s own change', () => {
    const base = [item('a')]
    const r = mergeKeyedList(base, [item('a', { equipped: true })], [item('a'), item('b')], 'items')
    expect(r).toEqual({ ok: true, merged: [item('a', { equipped: true }), item('b')] })
  })
  it('does not resurrect an item someone else deleted and this client left alone', () => {
    expect(mergeKeyedList([item('a'), item('b')], [item('a'), item('b')], [item('a')], 'items'))
      .toEqual({ ok: true, merged: [item('a')] })
  })
  it('same item changed differently conflicts; removal of an item changed elsewhere conflicts', () => {
    expect(mergeKeyedList([item('a')], [item('a', { quantity: 3 })], [item('a', { quantity: 2 })], 'items'))
      .toEqual({ ok: false, conflicts: ['items.a'] })
    expect(mergeKeyedList([item('a')], [], [item('a', { quantity: 2 })], 'items'))
      .toEqual({ ok: false, conflicts: ['items.a'] })
  })
  it('appends an item this client added', () => {
    expect(mergeKeyedList([], [item('n')], [item('x')], 'items')).toEqual({ ok: true, merged: [item('x'), item('n')] })
  })
})

describe('readBaseField (compatibility)', () => {
  it('absent base = legacy contract', () => {
    expect(readBaseField(health(1), normalizeStoredCharacterHealth)).toBeUndefined()
  })
  it('valid base is normalized; an unreadable base is a 400, never a silent fallback', () => {
    expect(readBaseField({ ...health(1), base: health(2) }, normalizeStoredCharacterHealth)).toEqual(health(2))
    expect(() => readBaseField({ ...health(1), base: 'nope' }, normalizeStoredCharacterHealth)).toThrow()
  })
})
