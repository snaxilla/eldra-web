// Audience Picker UX pass -- the pure selection/filter/label logic behind
// AudienceMemberPicker.vue, pulled out into a plain module so it can be
// unit-tested directly. There is no Vue SFC mount-testing harness in this
// repo (no @vitejs/plugin-vue in vitest.config.ts, no @vue/test-utils/
// jsdom/happy-dom installed -- see tests/components/world/
// WorldMediaPicker.source.test.ts's own header for the same constraint)
// -- the same "extract the pure logic into its own module" answer this
// session's authoredD20Orientation.ts already established for
// WorldAuthoredDiceRenderer.vue. The component itself stays a thin
// wrapper: template + a few computeds/handlers that call straight into
// these functions, with zero decision logic of its own left to miss.
import type { AudienceMember } from '~/lib/eldra/audience'

// Owner/GM already have access regardless of selection (see
// app/lib/eldra/audience.ts) -- never offer them as a NEW recipient. Every
// other role the server already recognizes (worldbuilder, player,
// observer, and any future addition) stays exactly as selectable as the
// server already allows; this is a display-time filter only.
const AUTOMATIC_ACCESS_ROLES: ReadonlySet<string> = new Set(['owner', 'gm'])

export function filterEligibleMembers(members: readonly AudienceMember[]): AudienceMember[] {
  return members.filter((member) => !AUTOMATIC_ACCESS_ROLES.has(member.role))
}

// Search matches display name only -- this codebase has no separate
// "username" field distinct from displayName (confirmed: directus_users
// has first_name/last_name/email only, and server/utils/accounts.ts's own
// header says so explicitly; an Eldra-created Player's displayName IS
// already their user-facing identifier). Case-insensitive substring match,
// matching AdminMembersPanel.vue's own account search's informality (no
// ranking, no fuzzy matching).
export function filterMembersBySearch(members: readonly AudienceMember[], query: string): AudienceMember[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...members]
  return members.filter((member) => member.displayName.toLowerCase().includes(q))
}

// Builds a lookup across EVERY member passed in, not just the eligible
// subset -- a stored selection naming an Owner/GM (e.g. someone promoted
// after being granted access while still a Player) should still resolve
// to their real name, even though they can never be newly selected.
export function buildMemberLookup(members: readonly AudienceMember[]): Map<string, AudienceMember> {
  const map = new Map<string, AudienceMember>()
  for (const member of members) map.set(member.accountId, member)
  return map
}

// A selected accountId that is no longer present in `members` -- because
// they left the World, or because the roster simply failed to load --
// still needs a label for its chip. Never exposes the raw accountId
// (a backend identifier); "Former member" is the only fallback.
export function labelForAccountId(lookup: ReadonlyMap<string, AudienceMember>, accountId: string): string {
  return lookup.get(accountId)?.displayName || 'Former member'
}

// Toggling an already-selected id removes it; toggling an absent one adds
// it at the end. Never mutates `selectedAccountIds` -- always returns a
// fresh array, so a caller's `v-model`-style prop/emit pair stays strictly
// one-way.
export function toggleSelection(selectedAccountIds: readonly string[], accountId: string): string[] {
  return selectedAccountIds.includes(accountId)
    ? selectedAccountIds.filter((id) => id !== accountId)
    : [...selectedAccountIds, accountId]
}

export function removeFromSelection(selectedAccountIds: readonly string[], accountId: string): string[] {
  return selectedAccountIds.filter((id) => id !== accountId)
}
