// Unit tests for app/components/world/worldEntityIdentity.ts -- the pure
// predicate behind WorldEntityContextDrawer.vue's `isRealEntityId` (drawer
// render-gate for the relationships panel) and
// WorldEntityRelationshipsPanel.vue's own `entityId` computed (request
// gate inside `loadRelationships`). No DOM/browser component harness
// exists in this repo (see worldEntityRelationshipsEligibility.test.ts for
// the established sibling pattern), so this is what proves the search-
// acceptance-fix review's relationship-isolation requirement actually
// holds, rather than only being argued from reading the two call sites.
import { describe, expect, it } from 'vitest'
import { isRealWorldEntityId } from '../../../app/components/world/worldEntityIdentity'

describe('isRealWorldEntityId', () => {
  it('true for a plain numeric World Entity id (string)', () => {
    expect(isRealWorldEntityId('42')).toBe(true)
  })

  it('true for a plain numeric World Entity id (number)', () => {
    expect(isRealWorldEntityId(42)).toBe(true)
  })

  it('false for a catalogue pseudo-id -- the exact case this predicate exists to catch', () => {
    expect(isRealWorldEntityId('catalogue:phb:longsword')).toBe(false)
  })

  it('false for an "entity:"-prefixed id -- callers strip that prefix themselves before calling this', () => {
    expect(isRealWorldEntityId('entity:42')).toBe(false)
  })

  it('false for empty, null, and undefined', () => {
    expect(isRealWorldEntityId('')).toBe(false)
    expect(isRealWorldEntityId(null)).toBe(false)
    expect(isRealWorldEntityId(undefined)).toBe(false)
  })

  it('false for a non-integer numeric-looking string (no partial/fuzzy match)', () => {
    expect(isRealWorldEntityId('42.5')).toBe(false)
    expect(isRealWorldEntityId('42abc')).toBe(false)
    expect(isRealWorldEntityId('-42')).toBe(false)
  })
})
