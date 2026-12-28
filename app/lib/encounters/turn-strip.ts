// The Player turn strip's PRESENTATION MODEL -- a pure function of the
// server-built, per-viewer EncounterView (server/utils/encounter-view.ts).
//
// It computes nothing about the encounter itself: no sorting by initiative, no
// round arithmetic, no turn advancement. `turnOrder` is already in the server's
// saved order, `round` is the authoritative counter and `isCurrentTurn` marks
// the current actor. This module only decides what to SHOW and in what order.
//
// HIDDEN COMBATANTS: a Player's view never contains them (no row, no count, no
// gap). Everything here is derived from visible rows only, so a hidden slot can
// neither be shown nor inferred from the model:
//   - a hidden current turn yields NO current actor and NO upcoming sequence,
//     only the neutral `gm-resolving` state (the visible rows are listed in
//     their saved order, without a "next round" boundary);
//   - the "Next round" boundary is emitted only while a VISIBLE actor is
//     current, and only between visible rows. Each combatant appears once.
import type { EncounterCombatantView, EncounterView } from './view-types'

export type StripEntry = {
  combatantId: string
  name: string
  portraitUrl: string
  initiative: number | null
  conditionCount: number
  kind: 'character' | 'enemy'
  characterId: string
  tokenId: string
  locatable: boolean
  canOpenSheet: boolean
  canOpenStatBlock: boolean
}

export type StripItem =
  | { type: 'combatant', entry: StripEntry }
  | { type: 'boundary', label: 'Next round' }

export type StripState = 'preparing' | 'running' | 'paused' | 'ended' | 'resolving'

export type StripModel = {
  title: string
  round: number
  roundLabel: string
  state: StripState
  // Short compact status text beside the round ("Acting now" lives on the actor).
  statusText: string
  current: StripEntry | null
  // Upcoming turns (and the boundary), or the plain visible order when no
  // visible actor is current. Empty when ended.
  items: StripItem[]
  // True when `items` follows a visible current actor (so "Upcoming" is accurate).
  sequenced: boolean
  // Visible combatants still needing an initiative (preparing / late joins).
  waiting: number
  // The viewer's OWN combatants that may submit an initiative (server-decided).
  ownInitiative: StripEntry[]
  rollingAvailable: boolean
  // One short, public sentence. Changes only when the PUBLIC turn/round/state does.
  announcement: string
}

function entryOf(row: EncounterCombatantView): StripEntry {
  return {
    combatantId: row.combatantId,
    name: row.name,
    portraitUrl: row.portraitUrl,
    initiative: row.initiative,
    conditionCount: row.conditions.length,
    kind: row.kind,
    characterId: row.characterId,
    tokenId: row.tokenId,
    locatable: row.locatable,
    canOpenSheet: row.canOpenSheet,
    canOpenStatBlock: row.canOpenStatBlock
  }
}

export function buildTurnStripModel(view: EncounterView): StripModel {
  const order = view.turnOrder
  const round = view.round
  const roundLabel = `Round ${round}`
  const currentRow = view.status === 'running' || view.status === 'paused'
    ? order.find((row) => row.isCurrentTurn) ?? null
    : null
  const resolving = view.status === 'running' && !currentRow && view.turnNote === 'gm-resolving'

  const state: StripState = resolving ? 'resolving' : view.status
  const current = currentRow ? entryOf(currentRow) : null

  let items: StripItem[] = []
  let sequenced = false
  if (view.status !== 'ended') {
    if (currentRow) {
      const at = order.indexOf(currentRow)
      const after = order.slice(at + 1)
      const before = order.slice(0, at)
      items = after.map((row) => ({ type: 'combatant', entry: entryOf(row) }))
      if (before.length) {
        items.push({ type: 'boundary', label: 'Next round' })
        for (const row of before) items.push({ type: 'combatant', entry: entryOf(row) })
      }
      sequenced = true
    } else {
      items = order.map((row) => ({ type: 'combatant', entry: entryOf(row) }))
    }
  }

  const statusText = {
    preparing: 'Preparing',
    running: 'Running',
    paused: 'Paused',
    ended: 'Ended',
    resolving: 'GM resolving actions'
  }[state]

  let announcement: string
  if (state === 'preparing') announcement = 'Encounter preparing.'
  else if (state === 'ended') announcement = 'Encounter ended.'
  else if (state === 'resolving') announcement = `${roundLabel}. GM resolving actions.`
  else if (state === 'paused') announcement = `${roundLabel}. Encounter paused.`
  else announcement = current ? `${roundLabel}. ${current.name} is acting now.` : `${roundLabel}.`

  return {
    title: view.title,
    round,
    roundLabel,
    state,
    statusText,
    current,
    items,
    sequenced,
    waiting: view.unset.length,
    ownInitiative: view.unset.filter((row) => row.canSubmitInitiative).map(entryOf),
    rollingAvailable: view.rollingAvailable,
    announcement
  }
}

// Which presentation an encounter gets: decided by the capability the server
// reported (`canManage`, i.e. world.session.run), never by platform-admin status
// or the Play/Build toggle.
export function encounterPresentation(canManage: boolean): 'roster' | 'strip' {
  return canManage ? 'roster' : 'strip'
}
