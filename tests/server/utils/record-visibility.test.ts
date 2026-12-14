// Unit tests for server/utils/record-visibility.ts -- the shared
// may_read-style policy (ownership-and-permissions.md §8.3, refined by
// the approved product policy) every list/detail/search read this pass
// applies. No Directus dependency: Principal fixtures are constructed
// directly, matching this repo's own established convention (see
// tests/server/api/worlds/entity-direct-edit-routes.test.ts's own
// `principal()` helper).

import { describe, expect, it } from 'vitest'
import type { Principal, WorldCapability } from '../../../server/utils/authorization'
import {
  buildReadableVisibilityFilter,
  isWorldOwnerOrGM,
  mayReadRecord,
  normalizeRecordVisibility
} from '../../../server/utils/record-visibility'

const WORLD_ID = '5'
const OWNER_ACCOUNT_ID = 'acct-owner'
const OTHER_ACCOUNT_ID = 'acct-other'

function principal(accountId: string, worldCaps: Record<string, WorldCapability[]>): Principal {
  return {
    accountId,
    accountLookupKeys: [accountId],
    platformCapabilities: new Set(),
    worldCapabilities: new Map(Object.entries(worldCaps).map(([world, caps]) => [world, new Set(caps)]))
  }
}

// Role capability bundles copied from authorization.ts's own
// WORLD_ROLE_CAPABILITIES -- not re-derived, just the exact subsets this
// module's own logic actually branches on, so a test reads as "GM" or
// "Observer" rather than an opaque capability list.
const OWNER_CAPS: WorldCapability[] = ['world.read', 'world.character.edit_any', 'world.entity.edit']
const GM_CAPS: WorldCapability[] = ['world.read', 'world.character.edit_any', 'world.entity.edit']
const WORLDBUILDER_CAPS: WorldCapability[] = ['world.read', 'world.entity.edit', 'world.entity.create']
const PLAYER_CAPS: WorldCapability[] = ['world.read', 'world.character.edit_own']
const OBSERVER_CAPS: WorldCapability[] = ['world.read']

describe('normalizeRecordVisibility', () => {
  it('passes through the two known narrow values', () => {
    expect(normalizeRecordVisibility('private')).toBe('private')
    expect(normalizeRecordVisibility('public')).toBe('public')
  })

  it('treats null/undefined/empty-string (legacy-empty) AND an unrecognized explicit value as "world" for DISPLAY purposes -- never "public"', () => {
    // This function is display/non-security normalization only -- it
    // deliberately does NOT distinguish legacy-empty from unrecognized
    // the way mayReadRecord's own fail-closed behavior does below. See
    // this module's header and the describe block below for the
    // access-decision-relevant distinction.
    expect(normalizeRecordVisibility(null)).toBe('world')
    expect(normalizeRecordVisibility(undefined)).toBe('world')
    expect(normalizeRecordVisibility('')).toBe('world')
    expect(normalizeRecordVisibility('something-unexpected')).toBe('world')
    expect(normalizeRecordVisibility('world')).toBe('world')
  })
})

describe('isWorldOwnerOrGM', () => {
  it('true for Owner and GM (world.character.edit_any)', () => {
    expect(isWorldOwnerOrGM(principal('acct-1', { [WORLD_ID]: OWNER_CAPS }), WORLD_ID)).toBe(true)
    expect(isWorldOwnerOrGM(principal('acct-1', { [WORLD_ID]: GM_CAPS }), WORLD_ID)).toBe(true)
  })

  it('false for Worldbuilder -- world.entity.edit alone does NOT confer Owner/GM read authority', () => {
    expect(isWorldOwnerOrGM(principal('acct-1', { [WORLD_ID]: WORLDBUILDER_CAPS }), WORLD_ID)).toBe(false)
  })

  it('false for Player and Observer', () => {
    expect(isWorldOwnerOrGM(principal('acct-1', { [WORLD_ID]: PLAYER_CAPS }), WORLD_ID)).toBe(false)
    expect(isWorldOwnerOrGM(principal('acct-1', { [WORLD_ID]: OBSERVER_CAPS }), WORLD_ID)).toBe(false)
  })

  it('false for no principal or no membership in this World', () => {
    expect(isWorldOwnerOrGM(null, WORLD_ID)).toBe(false)
    expect(isWorldOwnerOrGM(principal('acct-1', {}), WORLD_ID)).toBe(false)
  })
})

describe('mayReadRecord', () => {
  it('nonmember/unauthenticated: always denied, regardless of visibility', () => {
    const record = { worldId: WORLD_ID, visibility: 'public' }
    expect(mayReadRecord(null, record)).toBe(false)
    expect(mayReadRecord(principal('acct-1', {}), record)).toBe(false)
  })

  it('member of a DIFFERENT World only: denied for this World', () => {
    const p = principal('acct-1', { '999': OWNER_CAPS })
    expect(mayReadRecord(p, { worldId: WORLD_ID, visibility: 'world' })).toBe(false)
  })

  it('World-visible record: any world.read holder, including Observer', () => {
    const observer = principal('acct-1', { [WORLD_ID]: OBSERVER_CAPS })
    expect(mayReadRecord(observer, { worldId: WORLD_ID, visibility: 'world' })).toBe(true)
  })

  it('public record, this pass: treated like "world" -- still requires world.read, never anonymous/unauthenticated', () => {
    const observer = principal('acct-1', { [WORLD_ID]: OBSERVER_CAPS })
    expect(mayReadRecord(observer, { worldId: WORLD_ID, visibility: 'public' })).toBe(true)
    expect(mayReadRecord(null, { worldId: WORLD_ID, visibility: 'public' })).toBe(false)
  })

  it('private + owned: the owning Account may read it', () => {
    const owner = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: PLAYER_CAPS })
    expect(mayReadRecord(owner, { worldId: WORLD_ID, visibility: 'private', ownerAccountId: OWNER_ACCOUNT_ID })).toBe(true)
  })

  it('private + owned: a DIFFERENT account (even a fellow Player) may not read it', () => {
    const other = principal(OTHER_ACCOUNT_ID, { [WORLD_ID]: PLAYER_CAPS })
    expect(mayReadRecord(other, { worldId: WORLD_ID, visibility: 'private', ownerAccountId: OWNER_ACCOUNT_ID })).toBe(false)
  })

  it('private + owned: World Owner/GM may read it regardless of ownership', () => {
    const gm = principal('acct-gm', { [WORLD_ID]: GM_CAPS })
    expect(mayReadRecord(gm, { worldId: WORLD_ID, visibility: 'private', ownerAccountId: OWNER_ACCOUNT_ID })).toBe(true)
  })

  it('private + UNOWNED (null/undefined owner -- items/spells/locations/NPCs, per §8.4): Owner/GM only', () => {
    const gm = principal('acct-gm', { [WORLD_ID]: GM_CAPS })
    const player = principal('acct-1', { [WORLD_ID]: PLAYER_CAPS })
    expect(mayReadRecord(gm, { worldId: WORLD_ID, visibility: 'private', ownerAccountId: null })).toBe(true)
    expect(mayReadRecord(gm, { worldId: WORLD_ID, visibility: 'private' })).toBe(true) // ownerAccountId omitted entirely
    expect(mayReadRecord(player, { worldId: WORLD_ID, visibility: 'private', ownerAccountId: null })).toBe(false)
  })

  it('Worldbuilder (world.entity.edit) gains NO private-read bypass merely by holding edit authority', () => {
    const worldbuilder = principal('acct-wb', { [WORLD_ID]: WORLDBUILDER_CAPS })
    expect(mayReadRecord(worldbuilder, { worldId: WORLD_ID, visibility: 'private', ownerAccountId: null })).toBe(false)
    expect(mayReadRecord(worldbuilder, { worldId: WORLD_ID, visibility: 'private', ownerAccountId: OWNER_ACCOUNT_ID })).toBe(false)
  })

  it('legacy-empty (null/undefined/empty-string) visibility is treated as "world" -- readable by any member, never silently private nor silently public', () => {
    const observer = principal('acct-1', { [WORLD_ID]: OBSERVER_CAPS })
    expect(mayReadRecord(observer, { worldId: WORLD_ID, visibility: null })).toBe(true)
    expect(mayReadRecord(observer, { worldId: WORLD_ID, visibility: undefined })).toBe(true)
    expect(mayReadRecord(observer, { worldId: WORLD_ID, visibility: '' })).toBe(true)
  })

  it('an EXPLICIT unrecognized visibility value (a typo/future literal, not legacy-empty) fails CLOSED for an ordinary reader -- this is the Round F correction, distinct from legacy-empty above', () => {
    const observer = principal('acct-1', { [WORLD_ID]: OBSERVER_CAPS })
    const player = principal('acct-1', { [WORLD_ID]: PLAYER_CAPS })
    expect(mayReadRecord(observer, { worldId: WORLD_ID, visibility: 'archived' })).toBe(false)
    expect(mayReadRecord(player, { worldId: WORLD_ID, visibility: 'draft' })).toBe(false)
    expect(mayReadRecord(observer, { worldId: WORLD_ID, visibility: 123 })).toBe(false)
    expect(mayReadRecord(observer, { worldId: WORLD_ID, visibility: {} })).toBe(false)
  })

  it('Owner/GM read-all survives an unrecognized visibility value -- the fail-closed correction only narrows ORDINARY reads, never Owner/GM authority, because that check runs before visibility is classified at all', () => {
    const gm = principal('acct-gm', { [WORLD_ID]: GM_CAPS })
    expect(mayReadRecord(gm, { worldId: WORLD_ID, visibility: 'archived' })).toBe(true)
    expect(mayReadRecord(gm, { worldId: WORLD_ID, visibility: 123 })).toBe(true)
  })

  it('an unrecognized visibility value is still denied to a nonmember/unauthenticated caller, same as any other value', () => {
    expect(mayReadRecord(null, { worldId: WORLD_ID, visibility: 'archived' })).toBe(false)
    expect(mayReadRecord(principal('acct-1', {}), { worldId: WORLD_ID, visibility: 'archived' })).toBe(false)
  })

  it('accountId comparison is canonical-only -- a legacy lookup key that is NOT the canonical accountId does not match', () => {
    // Simulates a Principal whose accountLookupKeys includes a legacy
    // Directus-user-id-shaped entry in addition to the canonical id --
    // ownership comparison must use accountId alone, never the broader
    // lookup-keys set (see record-visibility.ts's own header on why
    // owner_account_id is never a legacy-identity column).
    const p: Principal = {
      accountId: OWNER_ACCOUNT_ID,
      accountLookupKeys: [OWNER_ACCOUNT_ID, 'legacy-directus-user-id'],
      platformCapabilities: new Set(),
      worldCapabilities: new Map([[WORLD_ID, new Set(PLAYER_CAPS)]])
    }
    expect(mayReadRecord(p, { worldId: WORLD_ID, visibility: 'private', ownerAccountId: 'legacy-directus-user-id' })).toBe(false)
    expect(mayReadRecord(p, { worldId: WORLD_ID, visibility: 'private', ownerAccountId: OWNER_ACCOUNT_ID })).toBe(true)
  })
})

// No `filterReadableRecords` helper or its tests -- removed, see
// record-visibility.ts's own header for the reproduced Nuxt typed-route
// inference hazard that caused. Every route inlines
// `rows.filter((row) => mayReadRecord(principal, {...}))` directly;
// `mayReadRecord`'s own tests above already cover the decision each
// inlined call makes per row.
describe('list-filtering is done by callers inlining mayReadRecord, not a shared generic helper', () => {
  it('the equivalent inline pattern behaves identically to the removed helper, for the record', () => {
    const rows = [
      { id: 1, worldId: WORLD_ID, visibility: 'world', ownerAccountId: null },
      { id: 2, worldId: WORLD_ID, visibility: 'private', ownerAccountId: OTHER_ACCOUNT_ID },
      { id: 3, worldId: WORLD_ID, visibility: 'private', ownerAccountId: OWNER_ACCOUNT_ID }
    ]
    const p = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: PLAYER_CAPS })

    const result = rows.filter((row) => mayReadRecord(p, row))
    expect(result.map((r) => r.id)).toEqual([1, 3])
  })
})

// World-Wide Search bounded-query pass -- equivalence suite for
// `buildReadableVisibilityFilter`. A tiny, DELIBERATELY NARROW filter
// evaluator -- it understands only the exact operator/clause shapes this
// module's own filter can produce (`_or`, `_and`, `_eq`, `_in`, `_null`
// on a flat field), never a generic Directus filter engine (out of
// scope, and unnecessary: the only thing this needs to prove is that
// THIS module's own filter and `mayReadRecord`'s own decision agree).
type DbRow = { id?: unknown; visibility: unknown; owner_account_id?: string | null }

function evaluateFilter(filter: Record<string, any> | null, row: DbRow): boolean {
  if (filter === null) return true // Owner/GM -- no filter clause at all

  if (Array.isArray(filter._or)) return filter._or.some((clause: any) => evaluateFilter(clause, row))
  if (Array.isArray(filter._and)) return filter._and.every((clause: any) => evaluateFilter(clause, row))

  return Object.entries(filter).every(([field, condition]) => {
    const value = (row as any)[field]
    const cond = condition as Record<string, any>
    if ('_eq' in cond) return value === cond._eq
    if ('_in' in cond) return cond._in.includes(value)
    if ('_null' in cond) return cond._null ? value === null : value !== null
    if ('_empty' in cond) {
      const isEmpty = value === null || value === ''
      return cond._empty ? isEmpty : !isEmpty
    }
    throw new Error(`evaluateFilter: unsupported condition ${JSON.stringify(cond)}`)
  })
}

describe('buildReadableVisibilityFilter -- equivalence with mayReadRecord', () => {
  const gm = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: GM_CAPS })
  const player = principal(OTHER_ACCOUNT_ID, { [WORLD_ID]: PLAYER_CAPS })

  it('returns null (no filter clause) for an Owner/GM, matching their read-everything authority', () => {
    expect(buildReadableVisibilityFilter(gm, WORLD_ID)).toBeNull()
  })

  // One row per representative visibility/ownership case `mayReadRecord`
  // itself branches on -- every case below is checked for BOTH an
  // ordinary reader (whose filter clause is non-null) and confirms the
  // filter's own match decision equals mayReadRecord's.
  const cases: Array<{ name: string; row: DbRow; ownerAccountIdForMayRead: string | null }> = [
    { name: 'visibility: world', row: { id: 1, visibility: 'world', owner_account_id: null }, ownerAccountIdForMayRead: null },
    { name: 'visibility: public', row: { id: 2, visibility: 'public', owner_account_id: null }, ownerAccountIdForMayRead: null },
    { name: 'visibility: null (legacy-empty)', row: { id: 3, visibility: null, owner_account_id: null }, ownerAccountIdForMayRead: null },
    { name: 'visibility: "" (legacy-empty)', row: { id: 4, visibility: '', owner_account_id: null }, ownerAccountIdForMayRead: null },
    { name: 'visibility: private, owned by the reader', row: { id: 5, visibility: 'private', owner_account_id: OTHER_ACCOUNT_ID }, ownerAccountIdForMayRead: OTHER_ACCOUNT_ID },
    { name: 'visibility: private, owned by someone else', row: { id: 6, visibility: 'private', owner_account_id: 'acct-a-third-party' }, ownerAccountIdForMayRead: 'acct-a-third-party' },
    { name: 'visibility: private, unowned', row: { id: 7, visibility: 'private', owner_account_id: null }, ownerAccountIdForMayRead: null },
    { name: 'visibility: an unrecognized value', row: { id: 8, visibility: 'bogus-value', owner_account_id: null }, ownerAccountIdForMayRead: null }
  ]

  for (const { name, row, ownerAccountIdForMayRead } of cases) {
    it(`agrees with mayReadRecord for an ordinary reader -- ${name}`, () => {
      const filter = buildReadableVisibilityFilter(player, WORLD_ID)
      const filterDecision = evaluateFilter(filter, row)
      const policyDecision = mayReadRecord(player, { worldId: WORLD_ID, visibility: row.visibility, ownerAccountId: ownerAccountIdForMayRead })

      expect(filterDecision).toBe(policyDecision)
    })
  }
})
