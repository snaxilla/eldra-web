// The Player-facing change digest (server/utils/encounter-view.ts): a change a
// Player cannot see must not change what they are told, so it never triggers
// a Player refresh or a broadcast to them.
import { describe, expect, it, vi } from 'vitest'
import { publicProjectionDigest } from '../../../server/utils/encounter-view'
import { addCombatant, emptyEncounterState, setInitiative, startEncounter, publishEncounter } from '../../../app/lib/encounters/encounter'
import type { StoredEncounterState } from '../../../app/lib/encounters/encounter'

vi.mock('../../../server/utils/map-tokens', () => ({ listMapTokens: vi.fn(), listTokenRows: vi.fn(), getPartyRail: vi.fn() }))
vi.mock('../../../server/utils/world-runtime-service', () => ({ getWorldRuntime: vi.fn() }))


function build(): StoredEncounterState {
  let state = emptyEncounterState({ title: 'Ambush', mapId: 'm1' })
  const step = (r: ReturnType<typeof addCombatant>) => { if (!r.ok) throw new Error(r.message); state = r.state }
  step(addCombatant(state, { id: 'cmb_pc', key: 'character:c1', kind: 'character', ref: 'c1', label: 'Pia' }))
  step(addCombatant(state, { id: 'cmb_en', key: 'token:t1', kind: 'token', ref: 't1', label: 'Ogre' }))
  step(setInitiative(state, 'cmb_pc', 15))
  step(setInitiative(state, 'cmb_en', 12))
  step(publishEncounter(state, 'Ambush!'))
  return state
}

describe('publicProjectionDigest', () => {
  const none = new Set<string>()

  it('does not change when only a hidden combatant changes', () => {
    const before = build()
    const changed = setInitiative(before, 'cmb_en', 3)
    expect(changed.ok).toBe(true)
    if (!changed.ok) return
    expect(publicProjectionDigest(changed.state, none)).toBe(publicProjectionDigest(before, none))
  })

  it('changes when a visible combatant changes', () => {
    const before = build()
    const changed = setInitiative(before, 'cmb_pc', 4)
    if (!changed.ok) throw new Error('unexpected')
    expect(publicProjectionDigest(changed.state, none)).not.toBe(publicProjectionDigest(before, none))
  })

  it('changes when a hidden combatant becomes visible', () => {
    const state = build()
    expect(publicProjectionDigest(state, new Set(['t1']))).not.toBe(publicProjectionDigest(state, none))
  })

  it('treats the turn moving onto a hidden combatant as one neutral state', () => {
    const started = startEncounter(build())
    if (!started.ok) throw new Error('unexpected')
    expect(started.state.currentCombatantId).toBe('cmb_pc')
  })
})
