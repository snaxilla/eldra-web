// Selective pin reveals pass -- a GENERIC "who may see this" rule, not a
// Scene Graph concept and not map_pins-specific. First real consumer:
// per-pin visibility (server/utils/map-visibility.ts,
// app/components/world/map/MapPinEditor.vue). Designed so a future
// article-editor "Insert -> Restricted Block" can reuse this EXACT type
// and the same two predicate functions rather than inventing its own --
// this task's own explicit instruction.
//
// Deliberately has NO named-group/"the party" mode. No real party/group
// model exists in this codebase yet (server/utils/world-memberships.ts's
// own WorldMembershipRecord is just {worldId, accountId, role} -- nothing
// resembling a party), so "Specific Players" below names individual
// Eldra Account ids directly rather than approximating a party that
// doesn't exist. A future named-party/group audience mode is a NEW mode
// value to add later -- the same way new Scene Graph Object Types are
// added as new types rather than by changing Scene/Layer core fields --
// not something to fake now by mislabeling 'world' as "the party."
export type AudienceMode = 'inherit' | 'gm-only' | 'world' | 'specific-players'

export type Audience =
  | { mode: 'inherit' }
  | { mode: 'gm-only' }
  | { mode: 'world' }
  | { mode: 'specific-players'; accountIds: readonly string[] }

const AUDIENCE_MODES: readonly AudienceMode[] = ['inherit', 'gm-only', 'world', 'specific-players']

export function isAudienceMode(value: unknown): value is AudienceMode {
  return typeof value === 'string' && (AUDIENCE_MODES as readonly string[]).includes(value)
}

// Flattens 'inherit' against a fallback that is itself ALREADY resolved
// (never 'inherit' -- that is the caller's job, e.g. chaining this
// against a map-level default and then against a final hardcoded
// policy). An audience with no explicit choice of its own defers
// entirely to the fallback, so a later change to the fallback (e.g. a
// GM's map-level pin default) is picked up by every pin that never set
// an audience of its own, without rewriting a single row -- this
// generalizes the pre-existing `pinVisibility ??
// mapInfo.pinDefaultVisibility` fallback it replaces.
export function resolveAudience(audience: Audience, fallback: Audience): Audience {
  return audience.mode === 'inherit' ? fallback : audience
}

// Pure membership test for an ORDINARY viewer who has ALREADY been
// confirmed to pass whatever broader container requirement applies (a
// map's own visibility today; a future article's own visibility later)
// and who is NOT the GM/Owner bypass -- callers own both of those checks
// themselves; this function only ever answers "does THIS resolved
// audience include this viewer." `accountId` is the viewer's own
// Principal.accountId, or null for an unauthenticated caller.
// `audience.mode === 'inherit'` reaching here is a caller bug (every
// real caller must resolve against a fallback first via resolveAudience)
// -- fails closed rather than silently guessing a default.
export function isAudienceMember(audience: Audience, accountId: string | null): boolean {
  switch (audience.mode) {
    case 'inherit':
      return false
    case 'gm-only':
      return false
    case 'world':
      return true
    case 'specific-players':
      return accountId != null && audience.accountIds.includes(accountId)
  }
}

// Audience Picker UX pass -- the roster shape `GET /api/worlds/:id/members`
// returns, as consumed by every "Specific Players" editor (MapPinEditor.vue,
// the whole-article audience editor, EldraRichTextEditor.vue's Restricted
// Block). Previously redeclared independently (and inconsistently -- one
// copy, one inline `any[]`) at each of those three call sites; centralized
// here since it is this file's own `Audience`/`isAudienceMember` that gives
// `role` its meaning (`'owner' | 'gm' | 'worldbuilder' | 'player' |
// 'observer'`, per server/utils/world-memberships.ts's `WorldMembershipRole`
// -- not re-imported here to keep this app-layer file free of a server/
// import, since the shape, not the exact union, is all a picker needs).
export type AudienceMember = {
  accountId: string
  displayName: string
  role: string
}
