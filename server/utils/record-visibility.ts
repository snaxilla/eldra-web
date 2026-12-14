// Record-level read visibility -- ELDRA READ-VISIBILITY POLICY pass.
// See .github/docs/architecture/ownership-and-permissions.md §8.3's
// `may_read(principal, entity)`, kept there as the authoritative design;
// this module is its first real implementation, refined by the approved
// product policy this task specifies (the one deliberate deviation is
// noted below). ONE shared policy, reused by every list/detail/search
// read this pass touches -- not a per-route reinvention.
//
// Approved policy, restated precisely:
//   - World Owner/GM: read everything in the World, regardless of
//     ownership.
//   - private + owned: the owning Account, or Owner/GM.
//   - private + unowned: Owner/GM only.
//   - world: any world.read holder, including Observer.
//   - public (this pass): treated identically to 'world' -- anonymous/
//     nonmember access to a public World stays disabled, a deliberate
//     narrowing of §8.3's literal "public worlds fall out for free"
//     clause, not an oversight. `mayReadRecord` below still requires
//     `world.read` first for every branch, including `public`.
//   - `world.entity.edit` is NEVER consulted. It is a content-EDITING
//     capability held by Worldbuilder too (WORLDBUILDER_CAPABILITIES,
//     authorization.ts) and confers no private-record read authority
//     under this policy.
//   - an explicit, unrecognized visibility value (not 'private'/'world'/
//     'public', and not legacy-empty) fails closed for ordinary readers --
//     Owner/GM still read it, since that check runs before visibility is
//     classified at all. See "LEGACY-EMPTY vs. UNRECOGNIZED" below.
//
// WHICH CAPABILITY MEANS "OWNER/GM", AND WHY IT IS SAFE TO REUSE:
// `world.character.edit_any` -- verified directly against
// WORLD_ROLE_CAPABILITIES (authorization.ts) to be held by EXACTLY
// {owner, gm} and no other role: `owner` holds it via
// ALL_WORLD_CAPABILITIES; `gm` holds it via GM_CAPABILITIES
// (ALL_WORLD_CAPABILITIES minus world.delete/world.transfer_ownership,
// neither of which affects this); `worldbuilder` and `player` each have
// their own EXPLICIT capability lists that omit it; `observer` holds only
// `world.read`. Its NAME is character-flavored (it was introduced for
// character edit authority specifically), but ownership-and-permissions.md
// §8.3's own `may_read` formula already names this exact capability for
// this exact purpose ("entity.owner === principal.account OR
// has(principal, 'world.character.edit_any', entity.world)") -- this
// module follows that precedent rather than inventing a differently
// -named but equivalent capability, per this task's own instruction to
// confirm its grants before using it, not substitute an unrelated one.
//
// OWNERSHIP IDENTITY: `entity.owner_account_id` (server/utils/
// character-ownership.ts) is a POST-Phase-1 column -- Phase 4 of
// ownership-and-permissions.md, added well after the Eldra Account model
// (Phase 1) existed -- written exclusively through
// character-ownership.ts's own `setCharacterOwner`, which accepts and
// stores an Eldra Account id directly. Unlike `world_memberships.account_id`/
// `roll_events.roller_user_id` (pre-Phase-1 columns that may still hold a
// legacy Directus user id, which is why `Principal.accountLookupKeys`
// exists), there is no legacy-identity compatibility concern for this
// column: it never predates the Account model, so comparing it against
// `principal.accountId` alone -- the canonical id, never the legacy
// lookup-keys set -- is correct, not an assumption.
//
// LEGACY-EMPTY vs. UNRECOGNIZED VISIBILITY -- Round F boundary-review
// correction. These are NOT the same case, and collapsing them into one
// ("anything not 'private'/'public' is 'world'") is the bug this
// correction fixes.
//
// - LEGACY-EMPTY (`null`, `undefined`, `''`): `entities.visibility`/
//   `character_sheets.visibility` are hardcoded to `'world'` at every
//   known write site (`entity-factory.ts`, `character-sheets.ts`,
//   `import-save.ts`, `homebrew/index.ts` line ~1510) -- confirmed by
//   reading each site directly, not assumed. `eras.visibility`
//   (timelines) is hardcoded to `'public'` at ITS write sites
//   (`timelines/index.post.ts`, `[timelineId].patch.ts`,
//   `events.post.ts`) -- a genuinely different literal default, but
//   policy-EQUIVALENT here (both `'world'` and `'public'` require only
//   `world.read`). A legacy-empty value is therefore retained as
//   `'world'` -- not because every collection's own default happens to
//   literally be `'world'` (eras' is not), but because `'world'` and
//   `'public'` produce the IDENTICAL access decision under this policy,
//   so collapsing legacy-empty to `'world'` changes no real access
//   outcome for either traced write path. This is a read-time
//   classification only -- no stored row is rewritten.
// - UNRECOGNIZED (an explicit value that is none of `'private'`,
//   `'world'`, `'public'`, and is not legacy-empty either -- a typo, a
//   removed/renamed future literal, a non-string): this must FAIL CLOSED
//   for ordinary readers. No write path has ever produced such a value
//   (confirmed above), so there is no "traced historical contract" to
//   retain it under `'world'` the way legacy-empty has one. Silently
//   defaulting an unrecognized value to `'world'` would make a value
//   nobody chose MORE visible than any value any write path actually
//   produces. `mayReadRecord` denies ordinary readers on this
//   classification -- but Owner/GM read-all is unaffected, because that
//   check runs BEFORE visibility is classified at all (§8.3's own
//   ordering: World authorization, then Owner/GM, then visibility).
//
// Whether a database-level NOT NULL constraint backs the legacy-empty
// case was not verified against live schema (no safe disposable access
// this pass); this module's handling does not depend on one existing.
import type { Principal } from './authorization'
import { can } from './authorization'

export type RecordVisibilityValue = 'private' | 'world' | 'public'

export type VisibilityScopedRecord = {
  worldId: string | number
  visibility: unknown
  // `undefined` and `null` are both "no owner" -- items/spells/locations/
  // factions/NPCs never carry this field at all (§8.4: "populated only
  // for player characters"), which is the EXPECTED, common case, not an
  // ambiguity to resolve.
  ownerAccountId?: string | null
}

type VisibilityClassification =
  | { kind: 'recognized'; value: RecordVisibilityValue }
  | { kind: 'legacy-empty' }
  | { kind: 'unrecognized' }

function classifyVisibility(value: unknown): VisibilityClassification {
  if (value === 'private' || value === 'world' || value === 'public') {
    return { kind: 'recognized', value }
  }
  if (value === null || value === undefined || value === '') {
    return { kind: 'legacy-empty' }
  }
  return { kind: 'unrecognized' }
}

// Display/non-security normalization only. Collapses BOTH legacy-empty
// and unrecognized values to `'world'` -- which is correct for, say,
// showing a value in an admin UI, but is deliberately NOT what
// `mayReadRecord` uses to decide access: it calls `classifyVisibility`
// directly so it can fail closed on `'unrecognized'` specifically rather
// than treating it the same as legacy-empty. Do not use this function's
// return value to gate read access.
export function normalizeRecordVisibility(value: unknown): RecordVisibilityValue {
  const classification = classifyVisibility(value)
  return classification.kind === 'recognized' ? classification.value : 'world'
}

// Whether `principal` holds the World's Owner/GM read-everything
// authority -- exported standalone so a caller that already knows it
// needs this answer for several records in the same World (a list route)
// computes it once, not once per record.
export function isWorldOwnerOrGM(principal: Principal | null, worldId: string | number): boolean {
  return can(principal, 'world.character.edit_any', { kind: 'world', worldId: String(worldId) })
}

// The shared policy. Pure -- no I/O, same discipline `can()` itself
// holds -- so every route this pass touches calls the SAME function
// rather than reimplementing it, and it is directly unit-testable without
// Directus.
export function mayReadRecord(principal: Principal | null, record: VisibilityScopedRecord): boolean {
  if (!principal) return false

  const worldId = String(record.worldId)
  if (!can(principal, 'world.read', { kind: 'world', worldId })) return false

  // Owner/GM read-all is preserved AFTER World authorization but BEFORE
  // visibility is even classified -- so an unrecognized visibility value
  // (see `classifyVisibility` above) denies an ordinary reader without
  // ever affecting Owner/GM, who read everything in the World regardless
  // of visibility, recognized or not.
  if (isWorldOwnerOrGM(principal, worldId)) return true

  const classification = classifyVisibility(record.visibility)

  // Fail closed for ordinary readers on a value no write path has ever
  // produced -- see this module's header. Never silently opened to
  // 'world' the way legacy-empty is.
  if (classification.kind === 'unrecognized') return false

  const visibility = classification.kind === 'recognized' ? classification.value : 'world' // legacy-empty
  if (visibility === 'world' || visibility === 'public') return true

  // visibility === 'private'
  const ownerAccountId = record.ownerAccountId ? String(record.ownerAccountId) : null
  if (!ownerAccountId) return false // unowned private -- Owner/GM only, already checked above
  return ownerAccountId === principal.accountId
}

// World-Wide Search bounded-query pass. A Directus `filter` object
// equivalent to `mayReadRecord`'s own per-row decision for an ORDINARY
// reader (non-Owner/GM) -- pushes visibility filtering INTO the Directus
// query itself, so a row-count LIMIT applied after this filter only ever
// consumes rows this principal could actually read. Without this, a
// `limit` applied on an UNFILTERED, alphabetically-sorted query can let
// inaccessible rows crowd an accessible (even exact-name) match out of
// the capped result entirely -- the exact bug this filter exists to
// prevent at the query layer, rather than only after an unbounded read.
//
// SCOPE: mirrors ONLY the per-record branch of `mayReadRecord` (its own
// lines after the `world.read`/Owner-GM checks) -- the caller is always
// a route that has ALREADY called `requireCapability(principal,
// 'world.read', ...)` before reaching here (every search source route
// does), so re-deriving that same capability check as a filter clause
// would be redundant, not a gap.
//
// Returns `null` for an Owner/GM (`isWorldOwnerOrGM`) -- per
// `mayReadRecord`, they read everything in the World regardless of
// visibility, so no filter clause should be added for them at all (an
// empty/omitted filter, not an all-matching tautology, so callers simply
// skip merging this into their query's own `filter` object).
//
// EQUIVALENCE, NOT A SEPARATE POLICY: every clause here corresponds 1:1
// to a branch `mayReadRecord` itself takes for an ordinary reader --
// `_in: ['world', 'public']` mirrors its `visibility === 'world' ||
// visibility === 'public'` branch; the two legacy-empty clauses
// (`_null`, `_eq: ''`) mirror `classifyVisibility`'s own legacy-empty
// case (collapsed to 'world', i.e. readable); the private+self-owned
// `_and` clause mirrors the final `ownerAccountId === principal.accountId`
// comparison. An UNRECOGNIZED visibility value (anything not
// private/world/public and not legacy-empty) matches NONE of these
// clauses, so it is correctly excluded here exactly as `mayReadRecord`
// fails closed on it for an ordinary reader -- there is no `_nin` or
// "everything else" clause to accidentally admit one.
// `tests/server/utils/record-visibility.test.ts`'s own equivalence suite
// proves this directly against `mayReadRecord`, not by inspection alone.
//
// A caller MUST STILL re-check every returned row with `mayReadRecord`
// before treating it as a result -- this filter is a bounding PRE-filter,
// never the sole authority, exactly like every other DB-level
// optimization in this codebase that still re-verifies in application
// code (see this module's own header on why).
export function buildReadableVisibilityFilter(
  principal: Principal | null,
  worldId: string | number
): Record<string, unknown> | null {
  if (!principal) {
    // Defensive only -- every real caller already required a principal
    // before reaching here (see SCOPE above). A filter that can never
    // match any real row, rather than omitting the clause and silently
    // behaving like an Owner/GM.
    return { id: { _eq: '__eldra_no_principal__' } }
  }

  if (isWorldOwnerOrGM(principal, worldId)) return null

  return {
    _or: [
      { visibility: { _in: ['world', 'public'] } },
      { visibility: { _null: true } },
      // Directus 11.12.0 rejects `_eq: ''` outright ("You can't filter
      // for an empty string in \"_eq\". Use \"_empty\" or \"_nempty\"
      // instead") -- confirmed against a disposable instance, not
      // merely read in changelogs. `_empty` also matches NULL, making
      // this clause redundant with the one above for that case, but
      // never wrong: both resolve to the same legacy-empty, readable
      // branch `mayReadRecord`/`classifyVisibility` already treat as one.
      { visibility: { _empty: true } },
      {
        _and: [
          { visibility: { _eq: 'private' } },
          { owner_account_id: { _eq: principal.accountId } }
        ]
      }
    ]
  }
}

// DELIBERATELY NO `filterReadableRecords<T>(...)` GENERIC HELPER HERE.
// An earlier version of this module had one (`rows.filter((row) =>
// mayReadRecord(principal, toRecord(row)))`, generic over `T`), and
// every list route below called it instead of inlining the filter.
// Importing it into a `server/api/**` route file under Nuxt's typed
// -route inference produced a REAL, reproduced-by-bisection bug: the
// route handler's inferred return type became corrupted, which then
// broke an UNRELATED page's own `useFetch` type inference for that same
// route (confirmed by reverting ONLY the generic-helper usage, with
// every other line of the same diff left in place, and watching a
// cascade of spurious "Property does not exist" errors in a completely
// different file disappear). Root cause not fully isolated beyond that
// -- plain `rows.filter((row: any) => mayReadRecord(principal, {...}))`,
// written out at each call site instead of factored through a generic,
// made the same errors vanish with IDENTICAL runtime behavior. Every
// route this pass touches now inlines the filter for that reason: this
// module's only exports are non-generic, so the hazard cannot recur by
// accident. If a shared list-filtering helper is wanted again, it must
// not be generic over the row type while anything imports it into a
// Nitro route file -- confirm that constraint still holds before
// reintroducing one.
//
// FOLLOW-UP (Round F boundary review): confirmed the hazard is specific
// to the generic IMPORT itself, not to any non-`any` type at a filter
// call site. A narrow local structural interface (e.g.
// `{ visibility: unknown; owner_account_id?: string | null }`) at each
// inline filter does NOT reproduce it (verified via the same typecheck
// -diff methodology, zero new/zero fixed). Every route's filter now uses
// such a type instead of `(row: any)`.
