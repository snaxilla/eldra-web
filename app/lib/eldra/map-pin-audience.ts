// Selective pin reveals pass -- the wire/storage shape for a map pin's
// own Audience (app/lib/eldra/audience.ts), and for the map-level pin
// default it falls back to. Kept SEPARATE from audience.ts itself: that
// module is the generic, storage-agnostic domain rule a future article
// Restricted Block can reuse outright; this module is specific to the
// `map_pins`/`maps` Directus columns that happen to back it today.
//
// `map_pins.visibility` keeps its PRE-EXISTING 'world' | 'private' | null
// vocabulary exactly as the Player World Map pass defined it (see
// scripts/directus/alter-map-pins-visibility.mjs) -- no previously
// -written pin's stored meaning changes. 'specific' is the one NEW value
// this pass adds, paired with the new `visibility_account_ids` column
// (see scripts/directus/alter-map-pins-audience.mjs) that is only ever
// meaningful when `visibility === 'specific'`.
import type { Audience } from './audience'

export type StoredPinVisibility = 'world' | 'private' | 'specific' | null

export function audienceFromPinRow(visibility: unknown, accountIds: unknown): Audience {
  if (visibility === 'specific') {
    const ids = Array.isArray(accountIds)
      ? accountIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : []
    return { mode: 'specific-players', accountIds: ids }
  }
  if (visibility === 'world' || visibility === 'public') return { mode: 'world' }
  if (visibility === 'private') return { mode: 'gm-only' }
  if (visibility === null || visibility === undefined || visibility === '') return { mode: 'inherit' }

  // Unrecognized explicit value -- fails closed for ordinary readers,
  // exactly like server/utils/record-visibility.ts's own
  // classifyVisibility('unrecognized') does (the Owner/GM bypass runs
  // BEFORE this conversion is ever consulted, in isPinReadable, so this
  // never affects Owner/GM).
  return { mode: 'gm-only' }
}

// The map-level default (maps.pin_default_visibility) only ever carries
// the two pre-existing values -- this pass adds "Specific Players" to
// the PER-PIN control only, never to the map-wide default -- so
// 'specific' is never a legitimate input here. Kept as its own function
// rather than reused from audienceFromPinRow, whose 'specific' branch
// would misinterpret a map-default row that somehow held that value, so
// each caller's own vocabulary stays explicit about what it actually
// accepts.
export function audienceFromMapPinDefault(pinDefaultVisibility: unknown): Audience {
  if (pinDefaultVisibility === 'world' || pinDefaultVisibility === 'public') return { mode: 'world' }
  if (pinDefaultVisibility === 'private') return { mode: 'gm-only' }
  return { mode: 'inherit' }
}

// Inverse of audienceFromPinRow, for the write side -- given the
// Audience a GM chose in the editor, what should be PATCHed onto the pin
// row. Always returns BOTH fields explicitly (including clearing
// `accountIds` to null for every non-'specific-players' mode) so
// switching a pin AWAY from "Specific Players" never leaves a stale
// account-id list sitting underneath an unrelated mode.
export function audienceToPinRow(audience: Audience): { visibility: StoredPinVisibility; accountIds: string[] | null } {
  switch (audience.mode) {
    case 'inherit':
      return { visibility: null, accountIds: null }
    case 'gm-only':
      return { visibility: 'private', accountIds: null }
    case 'world':
      return { visibility: 'world', accountIds: null }
    case 'specific-players':
      return { visibility: 'specific', accountIds: [...audience.accountIds] }
  }
}
