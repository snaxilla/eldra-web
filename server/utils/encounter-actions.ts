// Encounter commands -- the ONE canonical writer for encounter state.
//
// EVERY encounter mutation goes through `applyEncounterCommand`: the tracker
// roster window, the map context menu, and the Character Sheet's Join/Leave
// and Conditions panel alike. Nothing writes the legacy `encounter_state`
// block any more (encounter-persistence.ts).
//
// GUARANTEES (each is exercised against a real Postgres/Directus in
// tests/integration/encounter-revisions.integration.test.ts):
//
//  1. ONE COHERENT STATE. A command is a pure function of the current state
//     (app/lib/encounters/encounter.ts) whose result -- round, current turn,
//     order, everything -- is committed as ONE revision row. There is no
//     second write that could land half of it.
//
//  2. NO LOST OR STALE WRITES. Every manager command carries the
//     `expectedRevision` it was composed against. The new revision is
//     INSERTed as N+1; revision_key is UNIQUE, so if anyone else committed N+1
//     first the database refuses it and the caller gets 409 plus the fresh
//     view. Nothing is silently replayed on top of a newer state.
//     Remove, reorder, set-initiative and turn commands are NOT treated as
//     commutative: a stale one is a conflict, not a retry.
//     The single exception is a repeated Add of a combatant that is already
//     present: that is a no-op success. A stale Add of a combatant that has
//     since been REMOVED is not -- it conflicts, so a removed combatant can
//     never be resurrected by an old client.
//
//  3. EXACTLY-ONCE. Every command carries a client `requestId`, scoped to the
//     encounter by the UNIQUE request_key. If the response was lost -- or the
//     app restarted -- the retry finds its own committed row and returns it
//     instead of advancing twice. A requestId reused for a DIFFERENT
//     operation (or by a different account) is rejected, never replayed.
//
//  4. ONE ACTIVE ENCOUNTER PER WORLD, enforced by a unique-key INSERT
//     (encounter-active-slot.ts), not by a UI check.
//
// PLAYERS never hold a revision (a raw counter would leak hidden activity).
// A Player may do exactly one thing: submit the initiative of a character they
// control, while it is unset. That command carries the `viewDigest` of the
// projection they were shown instead, and the server re-projects the latest
// state for them and compares.
//
// NOTHING here resolves combat, restricts movement, or applies damage or
// conditions automatically.

import { createHash, randomBytes } from 'node:crypto'
import { rowOf, type DxOne } from './encounter-rows'
import {
  addCombatant, advanceTurn, applyCondition, characterKey, endEncounter, pauseEncounter, previousTurn, publishEncounter,
  removeCombatant, removeCondition, reopenEncounter, reorderCombatant, resumeEncounter, setEncounterMap, setEncounterTitle,
  setInitiative, sortByInitiative, startEncounter, tickConditionDuration, tokenKey, unpublishEncounter,
  type EncounterMutation, type StoredEncounterState
} from '../../app/lib/encounters/encounter'
import { can, type Principal } from './authorization'
import { canControlCharacter } from './character-authorization'
import { markCharacterChanged } from './character-change-scope'
import { directusServiceRequest } from './directus'
import { acquireActiveSlot, listLiveEncounters, releaseActiveSlot } from './encounter-active-slot'
import {
  insertRevision, loadCurrentEncounter, readRevisionByRequest, type CurrentEncounter
} from './encounter-persistence'
import { buildEncounterView, mayViewEncounter, publicProjectionDigest, publicTokenIdsForMap } from './encounter-view'
import { getPartyRail } from './map-tokens'
import { readTokenRowFresh } from './map-token-store'
import { broadcastMapVisibilityChanged } from './map-realtime-bridge'

// Every entity type a character sheet can belong to (PCs AND NPC sheets), the
// same list character-deletion.ts uses.
const CHARACTER_ENTITY_TYPES = ['character', 'npc', 'npc_sheet', 'pc', 'player_character']

export const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/

type Target = { combatantId?: string; characterId?: string }

export type EncounterOp =
  // `initiative` keeps the Character Sheet's old `join { initiative }` working.
  | { type: 'add-character'; characterId: string; initiative?: number }
  | { type: 'add-token'; tokenId: string }
  | { type: 'add-party'; partyKey: string }
  | ({ type: 'remove' } & Target)
  // `rollEventId` is set ONLY by the server-side initiative roll below; the
  // request parser never accepts it from a client.
  | ({ type: 'set-initiative'; initiative: number | null; rollEventId?: string } & Target)
  // Server-owned roll through the Roll Service; resolved to a set-initiative.
  | ({ type: 'roll-initiative'; visibility: 'private' | 'table' } & Target)
  | { type: 'move'; combatantId: string; toIndex: number }
  | { type: 'sort' }
  | { type: 'start' | 'pause' | 'resume' | 'end' | 'reopen' | 'advance' | 'previous' | 'unpublish' }
  | { type: 'set-title'; title: string }
  | { type: 'publish'; publicTitle: string }
  | { type: 'set-map'; mapId: string }
  | ({ type: 'apply-condition'; conditionId: string; duration?: number | null; source?: string } & Target)
  | ({ type: 'remove-condition'; conditionInstanceId: string } & Target)
  | ({ type: 'tick-condition'; conditionInstanceId: string; delta: number } & Target)

export type RolledInitiative = {
  initiative: number
  rollEventId: string
  // What the UI is told about the roll (never hidden-combatant detail).
  roll: { id: string; total: number; visibility: 'private' | 'table' }
}

export type EncounterCommand = {
  requestId: string
  expectedRevision?: number
  // Players only: the viewDigest of the projection they were shown.
  expectedView?: string
  op: EncounterOp
  // Required for `roll-initiative`. Called only AFTER authorization, replay
  // and stale-state checks have passed, so a rejected command never rolls.
  rollInitiative?: (context: { combatantId: string; state: StoredEncounterState; manager: boolean }) => Promise<RolledInitiative | CommandFailure>
}

export type CommandFailure = {
  ok: false
  status: 400 | 403 | 404 | 409 | 422
  code:
    | 'bad-request' | 'forbidden' | 'not-found' | 'stale' | 'request-reused' | 'another-encounter-active'
    | 'invalid' | 'wrong-status' | 'ended' | 'initiative-set' | 'legacy-conflict'
  message: string
}

export type CommandSuccess = {
  ok: true
  revision: number
  replayed: boolean
  changed: boolean
  current: CurrentEncounter
  roll?: RolledInitiative['roll']
}

export type CommandResult = CommandSuccess | CommandFailure

const fail = (status: CommandFailure['status'], code: CommandFailure['code'], message: string): CommandFailure =>
  ({ ok: false, status, code, message })

function newCombatantId(): string {
  return `cmb_${randomBytes(9).toString('base64url')}`
}

// A stable hash of WHAT was requested and by WHOM -- never of the revision it
// was composed against, so a retry (same operation, same actor) matches it.
export function fingerprintOf(principal: Principal, op: EncounterOp): string {
  const canonical = JSON.stringify(op, Object.keys(op).sort())
  return createHash('sha256').update(`${principal.accountId}|${canonical}`).digest('hex').slice(0, 32)
}

type AddSpec = { key: string; kind: 'character' | 'enemy'; ref: string; label: string }

// ---------------------------------------------------------------------------
// Resolving add targets (validated against live records, outside the CAS)
// ---------------------------------------------------------------------------

async function resolveCharacter(worldId: string, characterId: string): Promise<AddSpec | CommandFailure> {
  if (!/^\d+$/.test(characterId)) return fail(400, 'bad-request', 'A character id is required.')
  const res: DxOne = await directusServiceRequest(`/items/entities/${characterId}`, {
    method: 'GET', query: { fields: 'id,world_id,title,entity_type' }
  })
  const row = rowOf(res)
  if (!row || String(row.world_id) !== worldId) return fail(404, 'not-found', 'Character not found in this world')
  if (!CHARACTER_ENTITY_TYPES.includes(String(row.entity_type ?? '').toLowerCase())) return fail(422, 'invalid', 'Only characters can join an encounter this way.')
  return { key: characterKey(String(row.id)), kind: 'character', ref: String(row.id), label: String(row.title ?? '') }
}

async function resolveToken(worldId: string, mapId: string | null, tokenId: string): Promise<AddSpec | CommandFailure> {
  const row = await readTokenRowFresh(tokenId)
  // Same answer for "no such token", "another World" and "another map": the
  // message never reveals which, nor any other map's identity.
  const wrongPlace = fail(422, 'invalid', "That token is not on this encounter's map.")
  if (!row || row.worldId !== worldId || !mapId || row.mapId !== mapId) return wrongPlace
  if (row.sourceType === 'character') {
    return { key: characterKey(row.sourceRef), kind: 'character', ref: row.sourceRef, label: row.name }
  }
  return { key: tokenKey(row.id), kind: 'enemy', ref: row.id, label: row.name }
}

async function resolveAdds(
  principal: Principal, worldId: string, state: StoredEncounterState, op: EncounterOp
): Promise<AddSpec[] | CommandFailure | null> {
  if (op.type === 'add-character') {
    const spec = await resolveCharacter(worldId, op.characterId)
    return 'ok' in spec ? spec : [spec]
  }
  if (op.type === 'add-token') {
    const spec = await resolveToken(worldId, state.mapId, op.tokenId)
    return 'ok' in spec ? spec : [spec]
  }
  if (op.type === 'add-party') {
    const rail = await getPartyRail(principal, worldId, op.partyKey)
    if (!rail.selectedKey || rail.selectedKey !== op.partyKey) return fail(422, 'invalid', 'That party is not available.')
    return rail.members.map((member) => ({
      key: characterKey(member.entityId), kind: 'character' as const, ref: member.entityId, label: member.name
    }))
  }
  return null
}

function targetKeyOf(state: StoredEncounterState, target: Target): string | null {
  if (target.combatantId) return state.combatants.find((c) => c.id === target.combatantId)?.id ?? null
  if (target.characterId) return state.combatants.find((c) => c.key === characterKey(target.characterId!))?.id ?? null
  return null
}

function applyOp(state: StoredEncounterState, op: EncounterOp, adds: AddSpec[] | null): EncounterMutation {
  const target = (t: Target) => targetKeyOf(state, t)
  const missing: EncounterMutation = { ok: false, reason: 'not-found', message: 'That combatant is not in this encounter.' }

  switch (op.type) {
    case 'add-character':
    case 'add-token':
    case 'add-party': {
      let next = state
      let changed = false
      for (const spec of adds ?? []) {
        const result = addCombatant(next, {
          id: newCombatantId(),
          ...spec,
          ...(op.type === 'add-character' && op.initiative !== undefined ? { initiative: op.initiative } : {})
        })
        if (!result.ok) return result
        next = result.state
        changed = changed || result.changed
      }
      return { ok: true, state: next, changed }
    }
    case 'remove': {
      const id = target(op)
      return id ? removeCombatant(state, id) : { ok: true, state, changed: false }
    }
    case 'set-initiative': {
      const id = target(op)
      return id ? setInitiative(state, id, op.initiative, op.rollEventId) : missing
    }
    case 'roll-initiative': return { ok: false, reason: 'invalid', message: 'An initiative roll must be resolved first.' }
    case 'move': return reorderCombatant(state, op.combatantId, op.toIndex)
    case 'sort': return sortByInitiative(state)
    case 'start': return startEncounter(state)
    case 'pause': return pauseEncounter(state)
    case 'resume': return resumeEncounter(state)
    case 'end': return endEncounter(state)
    case 'reopen': return reopenEncounter(state)
    case 'advance': return advanceTurn(state)
    case 'previous': return previousTurn(state)
    case 'unpublish': return unpublishEncounter(state)
    case 'set-title': return setEncounterTitle(state, op.title)
    case 'publish': return publishEncounter(state, op.publicTitle)
    case 'set-map': return setEncounterMap(state, op.mapId)
    case 'apply-condition': {
      const id = target(op)
      return id ? applyCondition(state, id, op.conditionId, { duration: op.duration, source: op.source }) : missing
    }
    case 'remove-condition': {
      const id = target(op)
      return id ? removeCondition(state, id, op.conditionInstanceId) : missing
    }
    case 'tick-condition': {
      const id = target(op)
      return id ? tickConditionDuration(state, id, op.conditionInstanceId, op.delta) : missing
    }
  }
}

const REASON_STATUS: Record<string, { status: CommandFailure['status']; code: CommandFailure['code'] }> = {
  'not-found': { status: 404, code: 'not-found' },
  'wrong-status': { status: 409, code: 'wrong-status' },
  invalid: { status: 422, code: 'invalid' },
  'no-initiative': { status: 422, code: 'invalid' },
  'is-current': { status: 409, code: 'invalid' },
  ended: { status: 409, code: 'ended' }
}

// ---------------------------------------------------------------------------
// Authorization
// ---------------------------------------------------------------------------

async function authorizeOp(
  principal: Principal, worldId: string, current: CurrentEncounter, op: EncounterOp, manager: boolean
): Promise<CommandFailure | null> {
  if (manager) return null
  // A Player may only submit the initiative of a character they control.
  if (!(op.type === 'roll-initiative' || (op.type === 'set-initiative' && op.initiative !== null))) {
    return fail(403, 'forbidden', 'Only the GM can change an encounter.')
  }
  const combatant = current.state.combatants.find((c) =>
    (op.combatantId && c.id === op.combatantId) || (op.characterId && c.key === characterKey(op.characterId)))
  if (!combatant || combatant.kind !== 'character') return fail(403, 'forbidden', 'You can only set initiative for a character you control.')
  const res: DxOne = await directusServiceRequest(`/items/entities/${combatant.ref}`, {
    method: 'GET', query: { fields: 'id,world_id,entity_type,owner_account_id' }
  })
  const row = rowOf(res)
  if (!row || String(row.world_id) !== worldId
    || !canControlCharacter(principal, { worldId, entityType: String(row.entity_type ?? ''), ownerAccountId: row.owner_account_id ? String(row.owner_account_id) : null })) {
    return fail(403, 'forbidden', 'You can only set initiative for a character you control.')
  }
  return null
}

// ---------------------------------------------------------------------------
// The writer
// ---------------------------------------------------------------------------

export async function applyEncounterCommand(
  principal: Principal,
  worldId: string,
  encounterId: string,
  command: EncounterCommand
): Promise<CommandResult> {
  const { op } = command
  if (!REQUEST_ID_PATTERN.test(command.requestId ?? '')) {
    return fail(400, 'bad-request', 'requestId is required (8-64 letters, digits, - or _).')
  }

  const manager = can(principal, 'world.session.run', { kind: 'world', worldId })
  const current = await loadCurrentEncounter(worldId, encounterId)
  if (!current || !mayViewEncounter(principal, worldId, current)) return fail(404, 'not-found', 'Encounter not found in this world')

  const denied = await authorizeOp(principal, worldId, current, op, manager)
  if (denied) return denied

  const fingerprint = fingerprintOf(principal, op)

  // 3. EXACTLY-ONCE: has this request already committed?
  const replay = async (): Promise<CommandResult | null> => {
    const existing = await readRevisionByRequest(encounterId, command.requestId)
    if (!existing) return null
    if (existing.requestFingerprint !== fingerprint) {
      return fail(409, 'request-reused', 'That request id was already used for a different operation.')
    }
    const latest = await loadCurrentEncounter(worldId, encounterId)
    // A publish whose entity sync was interrupted is completed on retry.
    if (op.type === 'publish' || op.type === 'unpublish') await syncEntityVisibility(encounterId, existing.state)
    return { ok: true, revision: latest?.revision ?? existing.revision, replayed: true, changed: false, current: latest ?? current! }
  }
  const replayed = await replay()
  if (replayed) return replayed

  // 2. STALE CHECK.
  const adds = await resolveAdds(principal, worldId, current.state, op)
  if (adds && 'ok' in adds) return adds

  if (manager) {
    if (!Number.isInteger(command.expectedRevision)) return fail(400, 'bad-request', 'expectedRevision is required.')
    if (command.expectedRevision !== current.revision) {
      // Repeated Add of something already present is a no-op success -- but
      // ONLY if it is still present. Absent (removed since) => conflict.
      if (adds && adds.length && adds.every((spec) => current!.state.combatants.some((c) => c.key === spec.key))) {
        return { ok: true, revision: current.revision, replayed: false, changed: false, current }
      }
      return fail(409, 'stale', 'This encounter changed. Review the latest state and try again.')
    }
  } else {
    // A Player's guard is the digest of THEIR projection, never a revision.
    const view = await buildEncounterView(principal, worldId, current)
    if (!command.expectedView || command.expectedView !== view.viewDigest) {
      return fail(409, 'stale', 'This encounter changed. Review the latest state and try again.')
    }
  }

  // Players may fill an UNSET initiative only; the GM may override anything.
  if (!manager) {
    const combatant = current.state.combatants.find((c) =>
      ('combatantId' in op && op.combatantId && c.id === op.combatantId) || ('characterId' in op && op.characterId && c.key === characterKey(op.characterId)))
    if (!combatant || combatant.initiative !== null) return fail(409, 'initiative-set', 'That initiative is already set. Ask the GM to change it.')
  }

  const before = current.state
  let effectiveOp: EncounterOp = op
  let roll: RolledInitiative['roll'] | undefined
  if (op.type === 'roll-initiative') {
    const id = targetKeyOf(before, op)
    if (!id) return fail(404, 'not-found', 'That combatant is not in this encounter.')
    if (!command.rollInitiative) return fail(400, 'bad-request', 'Initiative rolling is not available on this route.')
    const rolled = await command.rollInitiative({ combatantId: id, state: before, manager })
    if ('ok' in rolled) return rolled
    effectiveOp = { type: 'set-initiative', combatantId: id, initiative: rolled.initiative, rollEventId: rolled.rollEventId }
    roll = rolled.roll
  }
  // LEGACY ADOPTION GUARD. A live encounter that has not been adopted by a
  // write yet (revision 0) holds no active slot. If any OTHER encounter in the
  // World is live (a second legacy one, or the slot holder), nothing here may
  // pick a winner silently: the only permitted write is an explicit End by the
  // GM. Nothing is ended, reset or overwritten on their behalf.
  if (current.revision === 0 && (before.status === 'running' || before.status === 'paused') && op.type !== 'end') {
    const others = (await listLiveEncounters(worldId)).filter((e) => e.id !== String(encounterId))
    if (others.length) {
      return fail(409, 'legacy-conflict',
        `This encounter predates the tracker update and another encounter is also running (${others.map((e) => e.title).join(', ')}). End the ones you do not want to keep; only End is available until then.`)
    }
  }

  const mutation = applyOp(before, effectiveOp, adds)
  if (!mutation.ok) {
    const mapped = REASON_STATUS[mutation.reason] ?? { status: 422 as const, code: 'invalid' as const }
    return fail(mapped.status, mapped.code, mutation.message)
  }
  if (!mutation.changed) return { ok: true, revision: current.revision, replayed: false, changed: false, current }

  // 4. ACTIVE-SLOT: starting, or reopening into a live state, takes the
  // World's single slot BEFORE the revision commits.
  const after = mutation.state
  const becomesActive = (after.status === 'running' || after.status === 'paused')
  const wasActive = before.status === 'running' || before.status === 'paused'
  let acquired = false
  if (becomesActive && !wasActive) {
    // Encounters from before the update that are still live hold no slot, so
    // the database cannot see them: refuse until the GM ends them explicitly.
    const legacy = (await listLiveEncounters(worldId)).filter((e) => e.legacy && e.id !== String(encounterId))
    if (legacy.length) {
      return fail(409, 'legacy-conflict',
        `Encounters from before the tracker update are still running: ${legacy.map((e) => e.title).join(', ')}. End them first; nothing was changed.`)
    }
  }
  if (becomesActive && (!wasActive || current.revision === 0)) {
    const slot = await acquireActiveSlot(worldId, encounterId)
    if (!slot.ok) {
      return fail(409, 'another-encounter-active', 'Another encounter is already running or paused. End it before starting this one.')
    } else {
      acquired = slot.acquired
    }
  }

  const nextRevision = current.revision + 1
  const inserted = await insertRevision({
    worldId, encounterId, revision: nextRevision, state: after,
    actorAccountId: principal.accountId, actionType: effectiveOp.type,
    requestId: command.requestId, requestFingerprint: fingerprint
  })

  if (!inserted.ok) {
    if (acquired) await releaseActiveSlot(worldId, encounterId)
    // Lost the race, or our own earlier attempt actually committed (lost
    // response): the request key tells them apart.
    const again = await replay()
    if (again) return again
    return fail(409, 'stale', 'This encounter changed. Review the latest state and try again.')
  }

  if (before.status !== 'ended' && after.status === 'ended') await releaseActiveSlot(worldId, encounterId)

  // Post-commit effects (the data is already durable; none of these can undo it).
  if (op.type === 'publish' || op.type === 'unpublish') await syncEntityVisibility(encounterId, after)
  await notifyCommitted(worldId, before, after)

  const committed: CurrentEncounter = { ...current, revision: nextRevision, state: after }
  return { ok: true, revision: nextRevision, replayed: false, changed: true, current: committed, ...(roll ? { roll } : {}) }
}

// The entity row only carries what generic listings/search show. Idempotent.
async function syncEntityVisibility(encounterId: string, state: StoredEncounterState): Promise<void> {
  await directusServiceRequest(`/items/entities/${encodeURIComponent(encounterId)}`, {
    method: 'PATCH',
    body: state.published
      ? { visibility: 'world', title: state.publicTitle || state.title }
      : { visibility: 'private' }
  })
}

async function notifyCommitted(worldId: string, before: StoredEncounterState, after: StoredEncounterState): Promise<void> {
  try {
    // Conditions/initiative appear on each combatant's own sheet.
    const ids = new Set<string>()
    for (const c of [...before.combatants, ...after.combatants]) if (c.kind === 'character') ids.add(c.ref)
    for (const id of ids) markCharacterChanged(id, 'conditions')

    // Only nudge Players when THEIR projection can have changed.
    const mapId = after.mapId ?? before.mapId
    const publicIds = await publicTokenIdsForMap(mapId)
    const visibleChange = publicProjectionDigest(before, publicIds) !== publicProjectionDigest(after, publicIds)
    broadcastMapVisibilityChanged(worldId, 'encounters', visibleChange ? 'all' : 'managers')
  } catch (error) {
    // Realtime is a convenience over already-committed data.
    console.error('[encounters] post-commit notification failed:', error)
  }
}
