// The Player turn strip's presentation model, exercised over REAL per-viewer
// projections: the encounter state machine (app/lib/encounters/encounter.ts) is
// driven through round boundaries, reorders, late adds and removals; the server's
// projectEncounter builds the Player's filtered view; buildTurnStripModel renders
// it. So the claims below -- authoritative round, no local sorting, no hidden
// information in the model -- are checked against the same code the browser gets.
import { describe, expect, it, vi } from 'vitest'
import { buildTurnStripModel, encounterPresentation } from '../../../app/lib/encounters/turn-strip'
import {
  addCombatant, advanceTurn, emptyEncounterState, endEncounter, pauseEncounter, previousTurn, publishEncounter,
  removeCombatant, reopenEncounter, reorderCombatant, resumeEncounter, setInitiative, startEncounter
} from '../../../app/lib/encounters/encounter'
import type { EncounterMutation, StoredEncounterState } from '../../../app/lib/encounters/encounter'

vi.mock('../../../server/utils/map-tokens', () => ({ listMapTokens: vi.fn(), listTokenRows: vi.fn(), getPartyRail: vi.fn() }))
vi.mock('../../../server/utils/world-runtime-service', () => ({ getWorldRuntime: vi.fn() }))

const { projectEncounter } = await import('../../../server/utils/encounter-view')

const WORLD = '7'
const player = {
  accountId: 'acct-player',
  platformCapabilities: new Set(),
  worldCapabilities: new Map([[WORLD, new Set(['world.read', 'world.character.edit_own'])]]),
  linkedAccountIds: new Set(['acct-player'])
} as never
const gm = {
  accountId: 'acct-gm',
  platformCapabilities: new Set(),
  worldCapabilities: new Map([[WORLD, new Set(['world.read', 'world.session.run'])]]),
  linkedAccountIds: new Set(['acct-gm'])
} as never

type Seed = { id: string, kind: 'character' | 'token', ref: string, label: string, init: number }
function build(seeds: Seed[]): StoredEncounterState {
  let state = emptyEncounterState({ title: 'Ambush', mapId: 'm1' })
  const apply = (result: EncounterMutation) => { if (!result.ok) throw new Error(result.message); state = result.state }
  for (const seed of seeds) apply(addCombatant(state, { id: seed.id, key: `${seed.kind}:${seed.ref}`, kind: seed.kind === 'token' ? 'enemy' : 'character', ref: seed.ref, label: seed.label } as never))
  for (const seed of seeds) apply(setInitiative(state, seed.id, seed.init))
  apply(publishEncounter(state, 'Ambush!'))
  return state
}

// Visible: characters (readable) and the tokens in `visibleTokens`.
function playerView(state: StoredEncounterState, visibleTokens: string[] = [], viewer: unknown = player) {
  const tokens = visibleTokens.map((id) => ({ id, name: id === 't-seen' ? 'Goblin' : `Token ${id}`, artUrl: '', visibility: 'world', sourceType: 'enemy', source: null }))
  const characters = new Map(state.combatants.filter((c) => c.kind === 'character').map((c) => [c.ref, {
    id: c.ref, title: c.label, visibility: 'world', ownerAccountId: c.ref === 'c1' ? 'acct-player' : null, entityType: 'pc'
  }]))
  return projectEncounter({
    principal: viewer as never, worldId: WORLD,
    entity: { id: 'e1', title: 'Ambush', visibility: 'world', ownerAccountId: null } as never,
    revision: 5, state, facts: { tokens: tokens as never, characters: characters as never, catalog: {}, rollingAvailable: true }
  })
}

const names = (model: ReturnType<typeof buildTurnStripModel>) => model.items.map((i) => (i.type === 'boundary' ? '|' : i.entry.name))
const step = (state: StoredEncounterState, fn: (s: StoredEncounterState) => EncounterMutation) => {
  const result = fn(state)
  if (!result.ok) throw new Error(result.message)
  return result.state
}

const SEEDS: Seed[] = [
  { id: 'a', kind: 'character', ref: 'c1', label: 'Aria', init: 20 },
  { id: 'b', kind: 'character', ref: 'c2', label: 'Brom', init: 15 },
  { id: 'c', kind: 'character', ref: 'c3', label: 'Cyra', init: 10 }
]

describe('current actor, upcoming order and the round', () => {
  it('shows the current actor, the saved order after it and the round counter', () => {
    const state = step(build(SEEDS), startEncounter)
    const model = buildTurnStripModel(playerView(state))
    expect(model.roundLabel).toBe('Round 1')
    expect(model.state).toBe('running')
    expect(model.current?.name).toBe('Aria')
    expect(names(model)).toEqual(['Brom', 'Cyra'])
  })

  it('labels a wrapped preview "Next round" and never repeats a combatant', () => {
    let state = step(build(SEEDS), startEncounter)
    state = step(state, advanceTurn) // Brom
    const model = buildTurnStripModel(playerView(state))
    expect(model.current?.name).toBe('Brom')
    expect(names(model)).toEqual(['Cyra', '|', 'Aria'])
    const ids = [model.current!.combatantId, ...model.items.flatMap((i) => (i.type === 'combatant' ? [i.entry.combatantId] : []))]
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('has no boundary when the first actor is current', () => {
    const model = buildTurnStripModel(playerView(step(build(SEEDS), startEncounter)))
    expect(model.items.some((i) => i.type === 'boundary')).toBe(false)
  })

  it('follows the authoritative round across Next and Previous at a boundary', () => {
    let state = step(build(SEEDS), startEncounter)
    state = step(step(step(state, advanceTurn), advanceTurn), advanceTurn) // wraps to Aria, round 2
    let model = buildTurnStripModel(playerView(state))
    expect(model.roundLabel).toBe(`Round ${state.round}`)
    expect(state.round).toBe(2)
    expect(model.current?.name).toBe('Aria')
    state = step(state, previousTurn)
    model = buildTurnStripModel(playerView(state))
    expect(model.roundLabel).toBe(`Round ${state.round}`)
    expect(state.round).toBe(1)
    expect(model.current?.name).toBe('Cyra')
  })

  it('does not sort locally: a manual reorder is shown in the server order, not by initiative', () => {
    let state = step(build(SEEDS), startEncounter)
    state = step(state, (s) => reorderCombatant(s, 'c', 0))
    const model = buildTurnStripModel(playerView(state))
    expect(model.current?.name).toBe('Aria') // the turn did not silently move
    const view = playerView(state)
    const all = [model.current!.name, ...names(model).filter((n) => n !== '|')]
    expect(new Set(all)).toEqual(new Set(view.turnOrder.map((r) => r.name)))
    // the server's order is Cyra, Aria, Brom; Aria is current => after = Brom, then Next round, then Cyra
    expect(names(model)).toEqual(['Brom', '|', 'Cyra'])
  })

  it('keeps the current turn through a late addition and a removal', () => {
    let state = step(build(SEEDS), startEncounter)
    state = step(state, advanceTurn) // Brom
    state = step(state, (s) => addCombatant(s, { id: 'd', key: 'character:c4', kind: 'character', ref: 'c4', label: 'Dax' } as never))
    state = step(state, (s) => setInitiative(s, 'd', 12))
    expect(buildTurnStripModel(playerView(state)).current?.name).toBe('Brom')
    state = step(state, (s) => removeCombatant(s, 'c'))
    const model = buildTurnStripModel(playerView(state))
    expect(model.current?.name).toBe('Brom')
    expect(names(model)).not.toContain('Cyra')
  })
})

describe('preparing, paused and ended', () => {
  it('preparing shows the round, a waiting count and the viewer\'s own initiative entry only', () => {
    let state = build(SEEDS)
    state = step(state, (s) => addCombatant(s, { id: 'e', key: 'character:c1b', kind: 'character', ref: 'c1b', label: 'Eli' } as never))
    state = step(state, (s) => addCombatant(s, { id: 'f', key: 'character:c9', kind: 'character', ref: 'c9', label: 'Fen' } as never))
    const model = buildTurnStripModel(playerView(state))
    expect(model.state).toBe('preparing')
    expect(model.roundLabel).toBe('Round 1')
    expect(model.current).toBeNull()
    expect(model.waiting).toBe(2)
    expect(model.ownInitiative).toEqual([]) // c1b/c9 belong to nobody here
  })

  it('offers own-character initiative only for a combatant the server says this Player controls', () => {
    let state = emptyEncounterState({ title: 'X', mapId: 'm1' })
    state = step(state, (s) => addCombatant(s, { id: 'mine', key: 'character:c1', kind: 'character', ref: 'c1', label: 'Aria' } as never))
    state = step(state, (s) => addCombatant(s, { id: 'theirs', key: 'character:c2', kind: 'character', ref: 'c2', label: 'Brom' } as never))
    state = step(state, (s) => publishEncounter(s, 'X'))
    const model = buildTurnStripModel(playerView(state))
    expect(model.ownInitiative.map((e) => e.name)).toEqual(['Aria'])
    expect(model.waiting).toBe(2)
  })

  it('paused keeps the current actor and says so; resume restores the running state', () => {
    let state = step(build(SEEDS), startEncounter)
    state = step(state, pauseEncounter)
    let model = buildTurnStripModel(playerView(state))
    expect(model.state).toBe('paused')
    expect(model.current?.name).toBe('Aria')
    expect(model.roundLabel).toBe('Round 1')
    state = step(state, resumeEncounter)
    model = buildTurnStripModel(playerView(state))
    expect(model.state).toBe('running')
  })

  it('ended shows no upcoming turns; reopen brings the same round back', () => {
    let state = step(step(build(SEEDS), startEncounter), advanceTurn)
    state = step(state, endEncounter)
    let model = buildTurnStripModel(playerView(state))
    expect(model.state).toBe('ended')
    expect(model.items).toEqual([])
    expect(model.current).toBeNull()
    state = step(state, reopenEncounter)
    model = buildTurnStripModel(playerView(state))
    expect(model.roundLabel).toBe(`Round ${state.round}`)
    expect(model.state).not.toBe('ended')
  })
})

describe('hidden combatants never reach the model', () => {
  const SEEDS_H: Seed[] = [
    { id: 'a', kind: 'character', ref: 'c1', label: 'Aria', init: 20 },
    { id: 'h1', kind: 'token', ref: 't-hidden', label: 'Secret Ogre', init: 18 },
    { id: 'h2', kind: 'token', ref: 't-hidden2', label: 'Secret Imp', init: 17 },
    { id: 'b', kind: 'character', ref: 'c2', label: 'Brom', init: 15 },
    { id: 'v', kind: 'token', ref: 't-seen', label: 'Goblin', init: 12 },
    { id: 'h3', kind: 'token', ref: 't-hidden3', label: 'Secret Wraith', init: 1 }
  ]
  const serialize = (state: StoredEncounterState) => JSON.stringify(buildTurnStripModel(playerView(state, ['t-seen'])))

  it('a hidden current actor is the neutral "GM resolving" state: no actor, no sequence, no boundary', () => {
    let state = step(build(SEEDS_H), startEncounter)
    state = step(state, advanceTurn) // h1 is current
    const model = buildTurnStripModel(playerView(state, ['t-seen']))
    expect(model.state).toBe('resolving')
    expect(model.current).toBeNull()
    expect(model.sequenced).toBe(false)
    expect(model.items.some((i) => i.type === 'boundary')).toBe(false)
    expect(model.announcement).toBe(`Round ${state.round}. GM resolving actions.`)
    expect(model.roundLabel).toBe(`Round ${state.round}`)
  })

  it('consecutive hidden turns produce an identical public model and announcement', () => {
    let state = step(build(SEEDS_H), startEncounter)
    state = step(state, advanceTurn) // h1
    const first = serialize(state)
    state = step(state, advanceTurn) // h2
    expect(serialize(state)).toBe(first)
  })

  it('contains no hidden name, id, initiative or slot, and no gaps or counts', () => {
    let state = step(build(SEEDS_H), startEncounter)
    const hiddenIds = ['h1', 'h2', 'h3', 't-hidden', 't-hidden2', 't-hidden3', 'Secret']
    for (let i = 0; i < 8; i++) {
      const json = serialize(state)
      for (const secret of hiddenIds) expect(json).not.toContain(secret)
      const model = buildTurnStripModel(playerView(state, ['t-seen']))
      expect(model.items.length).toBeLessThanOrEqual(3)
      expect(model.waiting).toBe(0)
      state = step(state, advanceTurn)
    }
  })

  it('near the round boundary, a hidden last slot adds no marker, hole or count', () => {
    let state = step(build(SEEDS_H), startEncounter)
    for (let i = 0; i < 4; i++) state = step(state, advanceTurn) // v (Goblin) is current; h3 (hidden) is last
    const model = buildTurnStripModel(playerView(state, ['t-seen']))
    expect(model.current?.name).toBe('Goblin')
    // Visible order: Aria, Brom, Goblin. After the current: nothing left, so the
    // wrapped preview is Aria, Brom behind a labelled boundary -- the hidden slot
    // at the end contributes nothing.
    expect(names(model)).toEqual(['|', 'Aria', 'Brom'])
    state = step(state, advanceTurn) // h3: hidden current, last of the round
    expect(buildTurnStripModel(playerView(state, ['t-seen'])).state).toBe('resolving')
    state = step(state, advanceTurn) // wraps: Aria, round 2
    const wrapped = buildTurnStripModel(playerView(state, ['t-seen']))
    expect(wrapped.roundLabel).toBe('Round 2')
    expect(wrapped.current?.name).toBe('Aria')
  })

  it('the model is built from the Player view only: the manager view is never an input', () => {
    const state = step(build(SEEDS_H), startEncounter)
    const managerView = playerView(state, ['t-seen'], gm)
    expect(managerView.canManage).toBe(true)
    const playerModel = buildTurnStripModel(playerView(state, ['t-seen']))
    expect(playerModel.items.length + (playerModel.current ? 1 : 0)).toBe(3)
    expect(managerView.turnOrder.length).toBe(6)
  })
})

describe('presentation by capability', () => {
  it('managers get the roster, everyone else the strip', () => {
    expect(encounterPresentation(true)).toBe('roster')
    expect(encounterPresentation(false)).toBe('strip')
  })
})
