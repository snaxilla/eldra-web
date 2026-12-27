// Unit tests for app/lib/encounters/encounter.ts -- the pure v2 Encounter model.

import { describe, expect, it } from 'vitest'

import {
  addCombatant, adoptLegacyEncounterState, advanceTurn, applyCondition, emptyEncounterState, endEncounter,
  normalizeStoredEncounterState, pauseEncounter, previousTurn, publishEncounter, removeCombatant, reopenEncounter,
  reorderCombatant, resumeEncounter, setEncounterMap, setInitiative, sortByInitiative, startEncounter,
  tickConditionDuration, turnOrder, unpublishEncounter, type StoredEncounterState
} from '../../../app/lib/encounters/encounter'

function must(result: ReturnType<typeof addCombatant>): StoredEncounterState {
  if (!result.ok) throw new Error(`unexpected failure: ${result.message}`)
  return result.state
}

function roster(inits: Array<[string, number | null]>): StoredEncounterState {
  let state = emptyEncounterState({ title: 'T', mapId: 'map-1' })
  for (const [id, init] of inits) {
    state = must(addCombatant(state, { id, key: `character:${id}`, kind: 'character', ref: id, label: id }))
    if (init !== null) state = must(setInitiative(state, id, init))
  }
  return state
}

const ids = (state: StoredEncounterState) => turnOrder(state).map((c) => c.id)

describe('roster preparation is distinct from turn tracking', () => {
  it('adding combatants never starts the turn or picks a current combatant', () => {
    const state = roster([['a', 12], ['b', 8]])
    expect(state.status).toBe('preparing')
    expect(state.currentCombatantId).toBeNull()
  })

  it('a repeated Add of the same key is a no-op success, not a duplicate', () => {
    const state = roster([['a', 12]])
    const again = addCombatant(state, { id: 'zzz', key: 'character:a', kind: 'character', ref: 'a', label: 'a' })
    expect(again.ok && again.changed).toBe(false)
    expect(again.ok && again.state.combatants).toHaveLength(1)
  })

  it('Start needs at least one initiative and begins at round 1 on the top of the order', () => {
    const empty = startEncounter(roster([['a', null]]))
    expect(empty.ok).toBe(false)
    const started = must(startEncounter(roster([['a', 5], ['b', 15]])))
    expect(started.status).toBe('running')
    expect(started.round).toBe(1)
    expect(started.currentCombatantId).toBe('b')
  })
})

describe('explicit saved order', () => {
  it('the first initiative is placed at its sorted position without touching anyone else', () => {
    let state = roster([['a', 20], ['b', 10], ['c', null]])
    state = must(setInitiative(state, 'c', 15))
    expect(ids(state)).toEqual(['a', 'c', 'b'])
    expect(state.combatants.find((c) => c.id === 'a')!.initiative).toBe(20)
  })

  it('a tie goes after the existing tied combatants', () => {
    let state = roster([['a', 10], ['b', 10], ['c', null]])
    state = must(setInitiative(state, 'c', 10))
    expect(ids(state)).toEqual(['a', 'b', 'c'])
  })

  it('editing a number that is already set never reorders', () => {
    let state = roster([['a', 20], ['b', 10]])
    state = must(setInitiative(state, 'b', 99))
    expect(ids(state)).toEqual(['a', 'b'])
  })

  it('manual reorder moves the combatant and never rewrites an initiative number', () => {
    let state = roster([['a', 20], ['b', 10], ['c', 5]])
    state = must(reorderCombatant(state, 'c', 0))
    expect(ids(state)).toEqual(['c', 'a', 'b'])
    expect(state.combatants.map((c) => [c.id, c.initiative])).toEqual([['c', 5], ['a', 20], ['b', 10]])
  })

  it('reordering skips unset combatants and leaves their slots alone', () => {
    let state = roster([['a', 20], ['b', 10], ['x', null]])
    const [a, b, x] = state.combatants
    state = { ...state, combatants: [a!, x!, b!] }
    state = must(reorderCombatant(state, 'b', 0))
    expect(ids(state)).toEqual(['b', 'a'])
    expect(state.combatants.map((c) => c.id)).toEqual(['b', 'x', 'a'])
  })

  it('sorting by initiative is a deliberate, stable operation', () => {
    let state = roster([['a', 5], ['b', 15], ['c', 15]])
    state = must(reorderCombatant(state, 'a', 0))
    state = must(sortByInitiative(state))
    expect(ids(state)).toEqual(['b', 'c', 'a'])
  })

  it('refuses to place a combatant with no initiative in the order', () => {
    const result = reorderCombatant(roster([['a', null], ['b', 5]]), 'a', 0)
    expect(result.ok).toBe(false)
  })

  it('refuses to clear the initiative of the combatant whose turn it is', () => {
    const state = must(startEncounter(roster([['a', 20], ['b', 10]])))
    expect(setInitiative(state, 'a', null).ok).toBe(false)
  })
})

describe('turn tracking', () => {
  const started = () => must(startEncounter(roster([['a', 20], ['b', 10], ['c', 5]])))

  it('advances through the order and increments the round on wrap', () => {
    let state = started()
    state = must(advanceTurn(state)); expect(state.currentCombatantId).toBe('b')
    state = must(advanceTurn(state)); expect(state.currentCombatantId).toBe('c')
    state = must(advanceTurn(state)); expect([state.currentCombatantId, state.round]).toEqual(['a', 2])
  })

  it('Previous crosses a round boundary back to the last combatant of the prior round', () => {
    let state = started()
    for (let i = 0; i < 3; i++) state = must(advanceTurn(state))
    expect([state.currentCombatantId, state.round]).toEqual(['a', 2])
    state = must(previousTurn(state))
    expect([state.currentCombatantId, state.round]).toEqual(['c', 1])
  })

  it('Previous is a no-op at the very start', () => {
    const result = previousTurn(started())
    expect(result.ok && result.changed).toBe(false)
  })

  it('does not advance unless running', () => {
    expect(advanceTurn(roster([['a', 5]])).ok).toBe(false)
    const paused = must(pauseEncounter(started()))
    expect(advanceTurn(paused).ok).toBe(false)
    expect(must(advanceTurn(must(resumeEncounter(paused)))).currentCombatantId).toBe('b')
  })

  it('a late addition and a reorder never move the current turn', () => {
    let state = must(advanceTurn(started()))
    state = must(addCombatant(state, { id: 'd', key: 'character:d', kind: 'character', ref: 'd', label: 'd', initiative: 30 }))
    expect(state.currentCombatantId).toBe('b')
    state = must(reorderCombatant(state, 'b', 0))
    expect(state.currentCombatantId).toBe('b')
    // Previous follows identity in the order as it stands now.
    expect(must(previousTurn(state)).round).toBe(1)
  })

  it('removing the current combatant hands the turn to the next one in the order', () => {
    let state = must(advanceTurn(started()))
    state = must(removeCombatant(state, 'b'))
    expect(state.currentCombatantId).toBe('c')
  })

  it('removing the last combatant of the order while current starts the next round', () => {
    let state = started()
    state = must(advanceTurn(must(advanceTurn(state))))
    state = must(removeCombatant(state, 'c'))
    expect([state.currentCombatantId, state.round]).toEqual(['a', 2])
  })

  it('removing everyone leaves no dangling current turn', () => {
    let state = must(startEncounter(roster([['a', 1]])))
    state = must(removeCombatant(state, 'a'))
    expect(state.currentCombatantId).toBeNull()
  })
})

describe('pause, end and reopen are distinct', () => {
  it('ended encounters refuse edits until explicitly reopened, preserving round and turn', () => {
    let state = must(advanceTurn(must(startEncounter(roster([['a', 20], ['b', 10]])))))
    state = must(endEncounter(state))
    expect(addCombatant(state, { id: 'z', key: 'character:z', kind: 'character', ref: 'z', label: 'z' }).ok).toBe(false)
    expect(resumeEncounter(state).ok).toBe(false)
    const reopened = must(reopenEncounter(state))
    expect([reopened.status, reopened.currentCombatantId, reopened.round]).toEqual(['paused', 'b', 1])
    expect(must(reopenEncounter(must(endEncounter(roster([['a', null]]))))).status).toBe('preparing')
  })
})

describe('header and map', () => {
  it('publishing needs a public title and unpublishing hides it again', () => {
    expect(publishEncounter(emptyEncounterState(), '  ').ok).toBe(false)
    const published = must(publishEncounter(emptyEncounterState({ title: 'Secret ambush' }), 'A quiet road'))
    expect(published.publicTitle).toBe('A quiet road')
    expect(published.title).toBe('Secret ambush')
    expect(must(unpublishEncounter(published)).published).toBe(false)
  })

  it('the map cannot change once an enemy combatant exists', () => {
    let state = emptyEncounterState({ mapId: 'm1' })
    state = must(addCombatant(state, { id: 'e', key: 'token:t1', kind: 'enemy', ref: 't1', label: 'Goblin' }))
    expect(setEncounterMap(state, 'm2').ok).toBe(false)
  })
})

describe('conditions', () => {
  it('apply and tick by combatant id', () => {
    let state = roster([['a', 5]])
    state = must(applyCondition(state, 'a', 'poisoned', { duration: 3 }))
    state = must(tickConditionDuration(state, 'a', 'condition-1', -1))
    expect(state.combatants[0]!.conditions[0]!.duration).toBe(2)
  })
})

describe('storage', () => {
  it('round-trips a v2 record and rejects anything else', () => {
    const state = must(startEncounter(roster([['a', 5]])))
    expect(normalizeStoredEncounterState(JSON.parse(JSON.stringify(state)))).toEqual(state)
    expect(normalizeStoredEncounterState({ status: 'active', combatants: [] })).toBeNull()
    expect(normalizeStoredEncounterState(null)).toBeNull()
  })

  it('adopts a v1 record keeping order, conditions, round and the current turn', () => {
    const adopted = adoptLegacyEncounterState({
      status: 'active', round: 3, currentTurnCharacterId: '2',
      combatants: [
        { characterId: '1', initiative: 8, conditions: [{ id: 'condition-1', conditionId: 'prone', duration: 2 }] },
        { characterId: '2', initiative: 17, conditions: [] }
      ]
    }, { title: 'Old fight', published: true })!
    expect(adopted.status).toBe('running')
    expect(adopted.round).toBe(3)
    expect(adopted.combatants.map((c) => c.ref)).toEqual(['2', '1'])
    expect(adopted.combatants.find((c) => c.ref === '2')!.id).toBe(adopted.currentCombatantId)
    expect(adopted.combatants.find((c) => c.ref === '1')!.conditions[0]!.conditionId).toBe('prone')
    expect(adopted.publicTitle).toBe('Old fight')
  })

  it('a v1 record with no current turn adopts as preparing; ended stays ended', () => {
    expect(adoptLegacyEncounterState({ status: 'active', round: 1, currentTurnCharacterId: null, combatants: [] }, { title: 't', published: false })!.status).toBe('preparing')
    expect(adoptLegacyEncounterState({ status: 'ended', round: 4, currentTurnCharacterId: null, combatants: [] }, { title: 't', published: false })!.status).toBe('ended')
  })
})
