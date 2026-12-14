// Audience Picker UX pass -- unit tests for the pure selection/filter/
// label logic behind AudienceMemberPicker.vue (app/components/
// AudienceMemberPicker.vue), the one reusable member-selector shared by
// MapPinEditor.vue (pin reveals), the whole-article audience editor, and
// EldraRichTextEditor.vue's Restricted Block. There is no Vue SFC mount
// -testing harness in this repo (see tests/components/world/
// WorldMediaPicker.source.test.ts's own header), so the component's logic
// was pulled out into audienceMemberPickerLogic.ts specifically so it
// could be exercised directly here, independent of any DOM/mount.
import { describe, expect, it } from 'vitest'
import type { AudienceMember } from '../../app/lib/eldra/audience'
import {
  buildMemberLookup,
  filterEligibleMembers,
  filterMembersBySearch,
  labelForAccountId,
  removeFromSelection,
  toggleSelection
} from '../../app/components/audienceMemberPickerLogic'

// 25 fixture members: a realistic multi-campaign World roster, covering
// every WorldMembershipRole (server/utils/world-memberships.ts), two
// deliberately duplicate display names ("Alex Kim" appears twice, under
// different account ids), and one long display name -- per this task's
// own VERIFICATION section ("Exercise 20-30 fixture members, long/
// duplicate display names").
function buildFixtureRoster(): AudienceMember[] {
  const members: AudienceMember[] = [
    { accountId: 'owner-1', displayName: 'Dana Whitlock', role: 'owner' },
    { accountId: 'gm-1', displayName: 'Priya Natarajan', role: 'gm' }
  ]

  for (let i = 1; i <= 20; i++) {
    members.push({
      accountId: `player-${i}`,
      displayName: `Player Number ${i}`,
      role: i % 5 === 0 ? 'observer' : i % 3 === 0 ? 'worldbuilder' : 'player'
    })
  }

  members.push({ accountId: 'dup-1', displayName: 'Alex Kim', role: 'player' })
  members.push({ accountId: 'dup-2', displayName: 'Alex Kim', role: 'worldbuilder' })
  members.push({
    accountId: 'long-name-1',
    displayName: 'Bartholomew Reginald Featherington-Montgomery the Third',
    role: 'player'
  })

  return members
}

describe('filterEligibleMembers', () => {
  it('excludes Owner and GM -- their access is automatic regardless of selection', () => {
    const roster = buildFixtureRoster()
    const eligible = filterEligibleMembers(roster)

    expect(eligible.some((m) => m.role === 'owner')).toBe(false)
    expect(eligible.some((m) => m.role === 'gm')).toBe(false)
    expect(eligible).toHaveLength(roster.length - 2)
  })

  it('keeps every other role the server already supports, including Worldbuilders', () => {
    const roster = buildFixtureRoster()
    const eligible = filterEligibleMembers(roster)

    expect(eligible.some((m) => m.role === 'worldbuilder')).toBe(true)
    expect(eligible.some((m) => m.role === 'player')).toBe(true)
    expect(eligible.some((m) => m.role === 'observer')).toBe(true)
  })

  it('returns an empty list for a roster of only Owner/GM, not an error', () => {
    expect(filterEligibleMembers([
      { accountId: 'owner-1', displayName: 'Dana', role: 'owner' },
      { accountId: 'gm-1', displayName: 'Priya', role: 'gm' }
    ])).toEqual([])
  })

  it('handles an empty roster', () => {
    expect(filterEligibleMembers([])).toEqual([])
  })
})

describe('filterMembersBySearch', () => {
  const roster = buildFixtureRoster()
  const eligible = filterEligibleMembers(roster)

  it('returns every eligible member for an empty or whitespace-only query', () => {
    expect(filterMembersBySearch(eligible, '')).toEqual(eligible)
    expect(filterMembersBySearch(eligible, '   ')).toEqual(eligible)
  })

  it('matches case-insensitively on display name', () => {
    const results = filterMembersBySearch(eligible, 'player number 7')
    expect(results.map((m) => m.accountId)).toEqual(['player-7'])
  })

  it('matches a substring, not just a prefix', () => {
    const results = filterMembersBySearch(eligible, 'umber 1')
    // "Player Number 1", "Player Number 10"-"19" all contain "umber 1"
    expect(results.length).toBeGreaterThanOrEqual(11)
  })

  it('returns both duplicate-named members for a name shared by two accounts', () => {
    const results = filterMembersBySearch(eligible, 'Alex Kim')
    expect(results.map((m) => m.accountId).sort()).toEqual(['dup-1', 'dup-2'])
  })

  it('matches a long display name', () => {
    const results = filterMembersBySearch(eligible, 'Featherington-Montgomery')
    expect(results.map((m) => m.accountId)).toEqual(['long-name-1'])
  })

  it('returns an empty list, not an error, when nothing matches', () => {
    expect(filterMembersBySearch(eligible, 'zzz-no-such-member')).toEqual([])
  })

  it('never searches Owner/GM back into the results (they were already filtered out before search runs)', () => {
    const results = filterMembersBySearch(eligible, 'Dana Whitlock')
    expect(results).toEqual([])
  })
})

describe('buildMemberLookup / labelForAccountId', () => {
  it('resolves an eligible member to their display name', () => {
    const lookup = buildMemberLookup(buildFixtureRoster())
    expect(labelForAccountId(lookup, 'player-3')).toBe('Player Number 3')
  })

  it('still resolves an Owner/GM account id to their real name (e.g. a stored selection from before they were promoted)', () => {
    const lookup = buildMemberLookup(buildFixtureRoster())
    expect(labelForAccountId(lookup, 'owner-1')).toBe('Dana Whitlock')
    expect(labelForAccountId(lookup, 'gm-1')).toBe('Priya Natarajan')
  })

  it('falls back to "Former member" for an id that left the World (or whose roster failed to load), without exposing the raw id', () => {
    const lookup = buildMemberLookup(buildFixtureRoster())
    const label = labelForAccountId(lookup, 'someone-who-left-12345')
    expect(label).toBe('Former member')
    expect(label).not.toContain('someone-who-left-12345')
  })

  it('falls back to "Former member" against a completely empty roster (a failed load never deletes the id, only the lookup)', () => {
    const lookup = buildMemberLookup([])
    expect(labelForAccountId(lookup, 'player-3')).toBe('Former member')
  })
})

describe('toggleSelection', () => {
  it('adds an unselected id to the end of the list', () => {
    expect(toggleSelection(['a', 'b'], 'c')).toEqual(['a', 'b', 'c'])
  })

  it('removes an already-selected id', () => {
    expect(toggleSelection(['a', 'b', 'c'], 'b')).toEqual(['a', 'c'])
  })

  it('never mutates the input array', () => {
    const input = ['a', 'b']
    const result = toggleSelection(input, 'c')
    expect(input).toEqual(['a', 'b'])
    expect(result).not.toBe(input)
  })

  it('starting from an empty selection and toggling one member reveals to exactly that one member, not everyone', () => {
    expect(toggleSelection([], 'player-1')).toEqual(['player-1'])
  })
})

describe('removeFromSelection', () => {
  it('removes exactly the named id and leaves the rest, in order', () => {
    expect(removeFromSelection(['a', 'b', 'c'], 'b')).toEqual(['a', 'c'])
  })

  it('removing a chip for a "Former member" id (not present in any roster) still drops only that id', () => {
    expect(removeFromSelection(['a', 'gone-1', 'b'], 'gone-1')).toEqual(['a', 'b'])
  })

  it('is a no-op (returns an equal, new array) when the id is not present', () => {
    const input = ['a', 'b']
    const result = removeFromSelection(input, 'not-there')
    expect(result).toEqual(['a', 'b'])
    expect(result).not.toBe(input)
  })

  it('removing every remaining chip reaches an empty selection -- the "no one selected" state, not an error', () => {
    expect(removeFromSelection(['only-one'], 'only-one')).toEqual([])
  })
})
