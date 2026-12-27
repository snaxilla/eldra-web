// Encounter -- the Encounter tracker's stored state (v2).
//
// Pure, total, re-validated on read, computing no Rules Engine value. An
// Encounter tracks bookkeeping only: who is in it, their initiative, the
// SAVED turn order, whose turn it is, and which round this is. Nothing here
// rolls a die, resolves an attack or applies damage, and nothing here ever
// restricts movement or any other action: turn order is a tracker, not a
// gate.
//
// ---------------------------------------------------------------------------
// WHAT CHANGED FROM v1 (the character-only model), AND WHY
// ---------------------------------------------------------------------------
// - Combatants are keyed by an opaque `id`, not by `characterId`, so a map
//   enemy copy is its own combatant. `key` is the dedupe identity
//   ('character:<entityId>' | 'token:<mapTokenId>'). Ids are RANDOM, not
//   sequential: a Player's filtered roster must never show a numbering gap
//   that betrays a hidden combatant.
// - Turn order is the SAVED order of `combatants` (array order), restricted
//   to those with an initiative. Initiative numbers never reorder anything
//   on their own: a manual move never rewrites a number, and "sort by
//   initiative" is a deliberate command. A combatant that FIRST receives an
//   initiative is placed at its sorted position (a placement, not a
//   re-sort of anyone else).
// - Roster preparation is distinct from turn tracking: preparing -> running
//   (Start) -> paused <-> running -> ended; an ended encounter is reopened
//   explicitly. Joining never starts the turn.
// - The current turn is tracked by IDENTITY (`currentCombatantId`), never by
//   array index, so reordering, late additions and removals cannot silently
//   move it.
// - Hidden-ness is never stored. It is derived at read time from the live
//   token/character (server/utils/encounter-view.ts).
//
// CONDITIONS belong to the combatant (unchanged from v1): ending an encounter
// leaves them where they are as historical record; nothing auto-expires.

export type StoredCondition = {
  id: string
  conditionId: string
  duration: number | null
  source?: string
}

export type CombatantKind = 'character' | 'enemy'

export type StoredCombatant = {
  id: string
  key: string
  kind: CombatantKind
  // character entity id, or map_tokens.id for an enemy copy.
  ref: string
  // Display snapshot only; the live name/title is resolved at read time.
  label: string
  initiative: number | null
  // Set only when the number came from a server-verified roll event.
  initiativeRollEventId?: string
  conditions: StoredCondition[]
}

export type EncounterStatus = 'preparing' | 'running' | 'paused' | 'ended'

export type StoredEncounterState = {
  version: 2
  status: EncounterStatus
  round: number
  currentCombatantId: string | null
  // GM working title. Players only ever see `publicTitle` (once published).
  title: string
  publicTitle: string | null
  published: boolean
  // The ONE map this encounter is tied to (first pass).
  mapId: string | null
  combatants: StoredCombatant[]
}

export type EncounterErrorReason =
  | 'not-found' | 'wrong-status' | 'invalid' | 'no-initiative' | 'is-current' | 'ended'

export type EncounterMutation =
  | { ok: true; state: StoredEncounterState; changed: boolean }
  | { ok: false; reason: EncounterErrorReason; message: string }

export const MAX_COMBATANTS = 60
export const MAX_TITLE_LENGTH = 120

export function emptyEncounterState(init: { title?: string; mapId?: string | null } = {}): StoredEncounterState {
  return {
    version: 2,
    status: 'preparing',
    round: 1,
    currentCombatantId: null,
    title: (init.title ?? '').trim().slice(0, MAX_TITLE_LENGTH),
    publicTitle: null,
    published: false,
    mapId: init.mapId ?? null,
    combatants: []
  }
}

function fail(reason: EncounterErrorReason, message: string): EncounterMutation {
  return { ok: false, reason, message }
}

function ok(state: StoredEncounterState, changed = true): EncounterMutation {
  return { ok: true, state, changed }
}

export function characterKey(entityId: string): string { return `character:${entityId}` }
export function tokenKey(tokenId: string): string { return `token:${tokenId}` }

// ---------------------------------------------------------------------------
// Normalization -- stored state is re-validated, never trusted.
// ---------------------------------------------------------------------------

function nonNegativeInt(value: unknown, fallback = 0): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  const whole = Math.trunc(parsed)
  return whole < 0 ? fallback : whole
}

export function normalizeInitiative(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return null
  return Math.max(-1000, Math.min(1000, Math.trunc(parsed)))
}

function durationNumber(value: unknown): number | null {
  if (value === null) return null
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return null
  return Math.max(0, Math.trunc(parsed))
}

function normalizeConditions(value: unknown): StoredCondition[] {
  if (!Array.isArray(value)) return []
  const conditions: StoredCondition[] = []
  const seen = new Set<string>()
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const record = raw as Record<string, unknown>
    const id = typeof record.id === 'string' ? record.id.trim() : ''
    const conditionId = typeof record.conditionId === 'string' ? record.conditionId.trim() : ''
    if (!id || !conditionId || seen.has(id)) continue
    seen.add(id)
    const source = typeof record.source === 'string' ? record.source.trim() : ''
    conditions.push({ id, conditionId, duration: durationNumber(record.duration), ...(source ? { source } : {}) })
  }
  return conditions
}

const STATUSES: readonly EncounterStatus[] = ['preparing', 'running', 'paused', 'ended']

// Reads a stored v2 record. Returns null for anything that is not one (the
// caller then tries the legacy path). A malformed COMBATANT is dropped rather
// than failing the whole record.
export function normalizeStoredEncounterState(value: unknown): StoredEncounterState | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const input = value as Record<string, unknown>
  if (input.version !== 2 || !Array.isArray(input.combatants)) return null

  const combatants: StoredCombatant[] = []
  const ids = new Set<string>()
  const keys = new Set<string>()
  for (const raw of input.combatants) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const record = raw as Record<string, unknown>
    const id = typeof record.id === 'string' ? record.id.trim() : ''
    const key = typeof record.key === 'string' ? record.key.trim() : ''
    const ref = typeof record.ref === 'string' ? record.ref.trim() : ''
    const kind: CombatantKind | null = record.kind === 'character' || record.kind === 'enemy' ? record.kind : null
    if (!id || !key || !ref || !kind || ids.has(id) || keys.has(key)) continue
    ids.add(id)
    keys.add(key)
    const rollEventId = typeof record.initiativeRollEventId === 'string' ? record.initiativeRollEventId.trim() : ''
    combatants.push({
      id, key, kind, ref,
      label: typeof record.label === 'string' ? record.label.slice(0, 120) : '',
      initiative: normalizeInitiative(record.initiative),
      ...(rollEventId ? { initiativeRollEventId: rollEventId } : {}),
      conditions: normalizeConditions(record.conditions)
    })
  }

  const status = STATUSES.includes(input.status as EncounterStatus) ? (input.status as EncounterStatus) : 'preparing'
  const currentCombatantId =
    typeof input.currentCombatantId === 'string' && combatants.some((c) => c.id === input.currentCombatantId && c.initiative !== null)
      ? input.currentCombatantId
      : null

  return {
    version: 2,
    status,
    round: Math.max(1, nonNegativeInt(input.round, 1)),
    currentCombatantId,
    title: typeof input.title === 'string' ? input.title.slice(0, MAX_TITLE_LENGTH) : '',
    publicTitle: typeof input.publicTitle === 'string' && input.publicTitle.trim() ? input.publicTitle.trim().slice(0, MAX_TITLE_LENGTH) : null,
    published: input.published === true,
    mapId: typeof input.mapId === 'string' && input.mapId ? input.mapId : null,
    combatants
  }
}

// Adopts a v1 (`encounter_state` block) record WITHOUT losing conditions or
// silently resetting the turn: v1 order (initiative desc, stable by join
// order) becomes the explicit saved order; an 'active' encounter that had a
// current turn is `running` at that same round and combatant, one that had
// none is `preparing`. Deterministic ids, so adoption is replay-safe.
export function adoptLegacyEncounterState(
  value: unknown,
  context: { title: string; published: boolean }
): StoredEncounterState | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const input = value as Record<string, unknown>
  if (!Array.isArray(input.combatants) || input.version === 2) return null

  const seen = new Set<string>()
  const legacy: StoredCombatant[] = []
  for (const raw of input.combatants) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const record = raw as Record<string, unknown>
    const characterId = typeof record.characterId === 'string' ? record.characterId.trim() : ''
    if (!characterId || seen.has(characterId)) continue
    seen.add(characterId)
    legacy.push({
      id: `legacy-${characterId}`,
      key: characterKey(characterId),
      kind: 'character',
      ref: characterId,
      label: '',
      initiative: normalizeInitiative(record.initiative) ?? 0,
      conditions: normalizeConditions(record.conditions)
    })
  }
  // v1's computed order, frozen as the saved order.
  const combatants = legacy
    .map((combatant, index) => ({ combatant, index }))
    .sort((a, b) => (b.combatant.initiative ?? 0) - (a.combatant.initiative ?? 0) || a.index - b.index)
    .map((entry) => entry.combatant)

  const currentRaw = typeof input.currentTurnCharacterId === 'string' ? input.currentTurnCharacterId : ''
  const current = combatants.find((c) => c.ref === currentRaw)
  const round = Math.max(1, nonNegativeInt(input.round, 1))
  const status: EncounterStatus = input.status === 'ended' ? 'ended' : current ? 'running' : 'preparing'

  return {
    version: 2,
    status,
    round,
    currentCombatantId: current?.id ?? null,
    title: context.title.slice(0, MAX_TITLE_LENGTH),
    publicTitle: context.published ? context.title.slice(0, MAX_TITLE_LENGTH) : null,
    published: context.published,
    mapId: null,
    combatants
  }
}

// ---------------------------------------------------------------------------
// Turn order -- the saved order, restricted to combatants with an initiative.
// ---------------------------------------------------------------------------

export function turnOrder(state: StoredEncounterState): StoredCombatant[] {
  return state.combatants.filter((c) => c.initiative !== null)
}

export function unsetCombatants(state: StoredEncounterState): StoredCombatant[] {
  return state.combatants.filter((c) => c.initiative === null)
}

function indexOfId(state: StoredEncounterState, id: string): number {
  return state.combatants.findIndex((c) => c.id === id)
}

// Writes `sequence` (a permutation of the set combatants) back into the slots
// the set combatants occupy; unset combatants keep their own slots.
function withTurnOrder(state: StoredEncounterState, sequence: StoredCombatant[]): StoredEncounterState {
  let cursor = 0
  const combatants = state.combatants.map((c) => (c.initiative !== null ? sequence[cursor++]! : c))
  return { ...state, combatants }
}

function requireOpen(state: StoredEncounterState): EncounterMutation | null {
  return state.status === 'ended' ? fail('ended', 'This encounter has ended. Reopen it to change it.') : null
}

// ---------------------------------------------------------------------------
// Roster
// ---------------------------------------------------------------------------

export function addCombatant(
  state: StoredEncounterState,
  input: { id: string; key: string; kind: CombatantKind; ref: string; label: string; initiative?: number | null }
): EncounterMutation {
  const blocked = requireOpen(state)
  if (blocked) return blocked
  // Repeated Add of an already-present combatant is a no-op success.
  if (state.combatants.some((c) => c.key === input.key)) return ok(state, false)
  if (state.combatants.length >= MAX_COMBATANTS) return fail('invalid', `An encounter holds at most ${MAX_COMBATANTS} combatants.`)

  const combatant: StoredCombatant = {
    id: input.id, key: input.key, kind: input.kind, ref: input.ref,
    label: input.label.slice(0, 120), initiative: null, conditions: []
  }
  const added: StoredEncounterState = { ...state, combatants: [...state.combatants, combatant] }
  if (input.initiative === undefined || input.initiative === null) return ok(added)
  return setInitiative(added, input.id, input.initiative)
}

// Removing a combatant never touches the character, source or token. If the
// leaver held the turn it passes to whoever was NEXT in the order they left
// (wrapping starts the next round), so the current-turn selection is never
// left dangling.
export function removeCombatant(state: StoredEncounterState, id: string): EncounterMutation {
  const blocked = requireOpen(state)
  if (blocked) return blocked
  if (indexOfId(state, id) === -1) return ok(state, false)

  const combatants = state.combatants.filter((c) => c.id !== id)
  if (state.currentCombatantId !== id) return ok({ ...state, combatants })

  const before = turnOrder(state)
  const remaining = before.filter((c) => c.id !== id)
  if (!remaining.length) return ok({ ...state, combatants, currentCombatantId: null })

  const at = before.findIndex((c) => c.id === id)
  const wrapped = at + 1 >= before.length
  const next = wrapped ? remaining[0]! : before[at + 1]!
  const round = wrapped && state.status === 'running' ? state.round + 1 : state.round
  return ok({ ...state, combatants, currentCombatantId: next.id, round })
}

export function setInitiative(
  state: StoredEncounterState,
  id: string,
  value: number | null,
  rollEventId?: string
): EncounterMutation {
  const blocked = requireOpen(state)
  if (blocked) return blocked
  const at = indexOfId(state, id)
  if (at === -1) return fail('not-found', 'That combatant is not in this encounter.')
  const target = state.combatants[at]!

  const next = value === null ? null : normalizeInitiative(value)
  if (value !== null && next === null) return fail('invalid', 'Initiative must be a number.')

  if (next === null) {
    if (state.currentCombatantId === id) return fail('is-current', 'The combatant whose turn it is cannot be moved out of the turn order.')
    const { initiativeRollEventId: _drop, ...rest } = target
    return ok({ ...state, combatants: state.combatants.map((c) => (c.id === id ? { ...rest, initiative: null } : c)) })
  }

  const updated: StoredCombatant = { ...target, initiative: next }
  if (rollEventId) updated.initiativeRollEventId = rollEventId
  else delete updated.initiativeRollEventId

  // Already in the turn order: change the number only. Never reorder.
  if (target.initiative !== null) {
    return ok({ ...state, combatants: state.combatants.map((c) => (c.id === id ? updated : c)) })
  }

  // FIRST initiative: place at the sorted position among the set combatants
  // (after any it ties with). No other combatant's number or slot changes.
  const without = state.combatants.filter((c) => c.id !== id)
  const set = without.filter((c) => c.initiative !== null)
  const firstLower = set.findIndex((c) => (c.initiative as number) < next)
  let insertAt: number
  if (firstLower !== -1) insertAt = without.indexOf(set[firstLower]!)
  else if (set.length) insertAt = without.indexOf(set[set.length - 1]!) + 1
  else insertAt = 0
  const combatants = [...without.slice(0, insertAt), updated, ...without.slice(insertAt)]
  return ok({ ...state, combatants })
}

// Moves a combatant to `toIndex` within the turn order. Never edits a number.
export function reorderCombatant(state: StoredEncounterState, id: string, toIndex: number): EncounterMutation {
  const blocked = requireOpen(state)
  if (blocked) return blocked
  const order = turnOrder(state)
  const from = order.findIndex((c) => c.id === id)
  if (from === -1) {
    return indexOfId(state, id) === -1
      ? fail('not-found', 'That combatant is not in this encounter.')
      : fail('no-initiative', 'Set an initiative before placing this combatant in the turn order.')
  }
  const to = Math.max(0, Math.min(order.length - 1, Math.trunc(toIndex)))
  if (to === from) return ok(state, false)
  const sequence = [...order]
  const [moved] = sequence.splice(from, 1)
  sequence.splice(to, 0, moved!)
  return ok(withTurnOrder(state, sequence))
}

// The deliberate "sort by initiative" operation. Stable: ties keep their
// saved relative order. The current turn follows its combatant (identity).
export function sortByInitiative(state: StoredEncounterState): EncounterMutation {
  const blocked = requireOpen(state)
  if (blocked) return blocked
  const order = turnOrder(state)
  const sorted = order
    .map((combatant, index) => ({ combatant, index }))
    .sort((a, b) => (b.combatant.initiative as number) - (a.combatant.initiative as number) || a.index - b.index)
    .map((entry) => entry.combatant)
  const changed = sorted.some((c, i) => c.id !== order[i]!.id)
  return changed ? ok(withTurnOrder(state, sorted)) : ok(state, false)
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

export function startEncounter(state: StoredEncounterState): EncounterMutation {
  if (state.status !== 'preparing') return fail('wrong-status', 'Only a preparing encounter can be started.')
  const order = turnOrder(state)
  if (!order.length) return fail('no-initiative', 'Set at least one initiative before starting.')
  return ok({ ...state, status: 'running', round: 1, currentCombatantId: order[0]!.id })
}

export function pauseEncounter(state: StoredEncounterState): EncounterMutation {
  if (state.status !== 'running') return fail('wrong-status', 'Only a running encounter can be paused.')
  return ok({ ...state, status: 'paused' })
}

export function resumeEncounter(state: StoredEncounterState): EncounterMutation {
  if (state.status !== 'paused') return fail('wrong-status', 'Only a paused encounter can be resumed.')
  return ok({ ...state, status: 'running' })
}

// Ending changes only bookkeeping. It never touches a character's or token's
// health (nothing in this module can).
export function endEncounter(state: StoredEncounterState): EncounterMutation {
  if (state.status === 'ended') return ok(state, false)
  return ok({ ...state, status: 'ended' })
}

// Explicit reopen of an ended encounter: back to `paused` (round and current
// turn preserved) if it had started, otherwise back to `preparing`.
export function reopenEncounter(state: StoredEncounterState): EncounterMutation {
  if (state.status !== 'ended') return fail('wrong-status', 'Only an ended encounter can be reopened.')
  return ok({ ...state, status: state.currentCombatantId ? 'paused' : 'preparing' })
}

export function advanceTurn(state: StoredEncounterState): EncounterMutation {
  if (state.status !== 'running') return fail('wrong-status', 'Start or resume the encounter to advance turns.')
  const order = turnOrder(state)
  if (!order.length) return ok(state, false)
  const at = order.findIndex((c) => c.id === state.currentCombatantId)
  if (at === -1) return ok({ ...state, currentCombatantId: order[0]!.id })
  if (at + 1 >= order.length) return ok({ ...state, round: state.round + 1, currentCombatantId: order[0]!.id })
  return ok({ ...state, currentCombatantId: order[at + 1]!.id })
}

// Previous steps back one combatant in the CURRENT order. At the first
// combatant of a round it returns to the last combatant of the round before
// (round - 1); at round 1 it is a no-op. After roster edits it follows the
// current combatant's identity in the order as it stands now.
export function previousTurn(state: StoredEncounterState): EncounterMutation {
  if (state.status !== 'running') return fail('wrong-status', 'Start or resume the encounter to step turns.')
  const order = turnOrder(state)
  if (!order.length) return ok(state, false)
  const at = order.findIndex((c) => c.id === state.currentCombatantId)
  if (at === -1) return ok(state, false)
  if (at === 0) {
    if (state.round <= 1) return ok(state, false)
    return ok({ ...state, round: state.round - 1, currentCombatantId: order[order.length - 1]!.id })
  }
  return ok({ ...state, currentCombatantId: order[at - 1]!.id })
}

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

export function setEncounterTitle(state: StoredEncounterState, title: string): EncounterMutation {
  const next = title.trim().slice(0, MAX_TITLE_LENGTH)
  if (!next) return fail('invalid', 'A title is required.')
  return next === state.title ? ok(state, false) : ok({ ...state, title: next })
}

export function publishEncounter(state: StoredEncounterState, publicTitle: string): EncounterMutation {
  const next = publicTitle.trim().slice(0, MAX_TITLE_LENGTH)
  if (!next) return fail('invalid', 'A public title is required to show an encounter to players.')
  if (state.published && state.publicTitle === next) return ok(state, false)
  return ok({ ...state, published: true, publicTitle: next })
}

export function unpublishEncounter(state: StoredEncounterState): EncounterMutation {
  return state.published ? ok({ ...state, published: false }) : ok(state, false)
}

// Only while no enemy combatant exists: enemy tokens belong to ONE map.
export function setEncounterMap(state: StoredEncounterState, mapId: string): EncounterMutation {
  if (!mapId) return fail('invalid', 'A map is required.')
  if (state.mapId === mapId) return ok(state, false)
  if (state.combatants.some((c) => c.kind === 'enemy')) return fail('invalid', 'Remove the enemy combatants before changing the encounter map.')
  return ok({ ...state, mapId })
}

// ---------------------------------------------------------------------------
// Conditions -- by combatant id.
// ---------------------------------------------------------------------------

function nextConditionInstanceId(existing: readonly StoredCondition[]): string {
  let highest = 0
  for (const condition of existing) {
    const match = /^condition-(\d+)$/.exec(condition.id)
    if (!match) continue
    const value = Number(match[1])
    if (Number.isFinite(value) && value > highest) highest = value
  }
  return `condition-${highest + 1}`
}

function mapCombatant(state: StoredEncounterState, id: string, fn: (c: StoredCombatant) => StoredCombatant): StoredEncounterState {
  return { ...state, combatants: state.combatants.map((c) => (c.id === id ? fn(c) : c)) }
}

export function applyCondition(
  state: StoredEncounterState,
  id: string,
  conditionId: string,
  options: { duration?: number | null; source?: string } = {}
): EncounterMutation {
  const blocked = requireOpen(state)
  if (blocked) return blocked
  if (indexOfId(state, id) === -1) return fail('not-found', 'That combatant is not in this encounter.')
  const trimmed = conditionId.trim()
  if (!trimmed) return fail('invalid', 'conditionId is required')
  const source = options.source?.trim()
  return ok(mapCombatant(state, id, (c) => ({
    ...c,
    conditions: [...c.conditions, {
      id: nextConditionInstanceId(c.conditions),
      conditionId: trimmed,
      duration: options.duration === undefined ? null : options.duration,
      ...(source ? { source } : {})
    }]
  })))
}

export function removeCondition(state: StoredEncounterState, id: string, conditionInstanceId: string): EncounterMutation {
  const blocked = requireOpen(state)
  if (blocked) return blocked
  const combatant = state.combatants.find((c) => c.id === id)
  if (!combatant) return fail('not-found', 'That combatant is not in this encounter.')
  if (!combatant.conditions.some((c) => c.id === conditionInstanceId)) return fail('not-found', 'This condition is not active on this combatant')
  return ok(mapCombatant(state, id, (c) => ({ ...c, conditions: c.conditions.filter((x) => x.id !== conditionInstanceId) })))
}

export function tickConditionDuration(state: StoredEncounterState, id: string, conditionInstanceId: string, delta: number): EncounterMutation {
  const blocked = requireOpen(state)
  if (blocked) return blocked
  const combatant = state.combatants.find((c) => c.id === id)
  if (!combatant) return fail('not-found', 'That combatant is not in this encounter.')
  if (!combatant.conditions.some((c) => c.id === conditionInstanceId)) return fail('not-found', 'This condition is not active on this combatant')
  if (!Number.isFinite(delta)) return fail('invalid', 'delta must be a number')
  return ok(mapCombatant(state, id, (c) => ({
    ...c,
    conditions: c.conditions.map((x) =>
      x.id === conditionInstanceId && x.duration !== null
        ? { ...x, duration: Math.max(0, x.duration + Math.trunc(delta)) }
        : x)
  })))
}
