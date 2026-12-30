// "My Character" is the viewer's OWN characters in this World -- never
// another account's, and nothing before the account is known.
import { describe, expect, it } from 'vitest'
import { selectMyCharacters } from '~/composables/useMyCharacters'

const rows = [
  { id: 2, title: 'Brannoc Ashvale', entity_type: 'pc', owner_account_id: 'acct-player' },
  { id: 3, title: 'Aldra', entityType: 'player_character', ownerAccountId: 'acct-player', image_url: '/api/assets/a' },
  { id: 4, title: 'Someone Else', entity_type: 'pc', owner_account_id: 'acct-other' },
  { id: 5, title: 'Harbour of Lanterns', entity_type: 'location', owner_account_id: 'acct-player' }
]

describe('selectMyCharacters', () => {
  it('keeps only ownable characters owned by the viewer, sorted by name', () => {
    expect(selectMyCharacters(rows, 'acct-player')).toEqual([
      { id: '3', name: 'Aldra', imageUrl: '/api/assets/a' },
      { id: '2', name: 'Brannoc Ashvale', imageUrl: null }
    ])
  })

  it('never shows another account its characters', () => {
    expect(selectMyCharacters(rows, 'acct-other').map(c => c.id)).toEqual(['4'])
  })

  it('returns nothing without an account or without a list', () => {
    expect(selectMyCharacters(rows, '')).toEqual([])
    expect(selectMyCharacters(null, 'acct-player')).toEqual([])
    expect(selectMyCharacters({ data: rows }, 'acct-player')).toEqual([])
  })
})
