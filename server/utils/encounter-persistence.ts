// Encounter persistence -- the tracker's stored half.
//
// An Encounter is still an `entities` row (`entity_type: 'encounter'`): it
// keeps its identity, its slot in generic listings/search, and its
// visibility (`entities.visibility`, which is how a GM-only encounter stays
// out of every generic read). Its STATE now lives in an append-only revision
// log, `encounter_revisions` (scripts/directus/create-encounter-revisions-schema.mjs).
//
// ---------------------------------------------------------------------------
// WHY A REVISION LOG, AND WHAT THE DATABASE ENFORCES
// ---------------------------------------------------------------------------
// The previous design kept one `encounter_state` block and rewrote it
// read-modify-write: two concurrent edits lost an update, a retried
// "advance" advanced twice, a stale client restored a removed combatant.
// Directus filtered PATCH is not an atomic compare-and-set (see
// map-layer-stack-atomic.ts), so a guard column is not enough. INSERT with a
// UNIQUE key IS atomic, and that is all this module relies on:
//
//   revision_key  "<encounterId>:<revision>"  UNIQUE -- exactly one writer can
//                 create revision N+1; the loser gets a unique violation.
//   request_key   "<encounterId>:<requestId>" UNIQUE -- a retried request can
//                 never commit twice, across processes and restarts.
//
// No new database role, connection string or service is involved: both rules
// are ordinary unique constraints enforced by Postgres through the Directus
// items API the app already uses.
//
// CURRENT STATE = the row with the highest `revision`. It is always read past
// Directus's response cache (a per-call unique `_neq` clause, the same
// technique map-token-store.ts uses), because a cached "latest revision"
// would turn every write into a spurious conflict or, worse, a stale read.
//
// LEGACY: an encounter with no revision rows is read through its old
// `encounter_state` block (adoptLegacyEncounterState) as revision 0 -- never
// written again. The first write creates revision 1 from that adoption, so a
// legacy encounter keeps its conditions, round and current turn. NOTHING
// writes the legacy block any more.
//
// NO PRUNING in this first pass: rows are small (a few KB) and written once
// per command. Growth and the retention/checkpoint follow-up (which must keep
// the latest state AND the request_key dedupe window) are documented in
// .github/docs/architecture/encounter-tracker.md.

import { randomUUID } from 'node:crypto'
import { createEntityRecord, dxFetch } from './entity-factory'
import { rowsOf, type DxList, type DxRow } from './encounter-rows'
import { directusServiceRequest } from './directus'
import {
  adoptLegacyEncounterState,
  emptyEncounterState,
  normalizeStoredEncounterState,
  type StoredEncounterState
} from '../../app/lib/encounters/encounter'

export const ENCOUNTER_ENTITY_TYPE = 'encounter'
// READ-ONLY legacy block; nothing writes it any more.
export const ENCOUNTER_LEGACY_STATE_BLOCK_KEY = 'encounter_state'
const REVISIONS = 'encounter_revisions'

export type EncounterEntity = {
  id: string
  worldId: string
  // The PUBLIC title (what generic listings show once the encounter is visible).
  title: string
  visibility: unknown
  ownerAccountId: string | null
}

export type { StoredEncounterState }

export type CurrentEncounter = {
  entity: EncounterEntity
  // 0 = legacy/virtual (no revision row yet).
  revision: number
  state: StoredEncounterState
  // The recorded operation of the latest revision (for replay detection).
  requestKey: string | null
}

export type RevisionRow = {
  revision: number
  state: StoredEncounterState
  actionType: string
  actorAccountId: string
  requestKey: string | null
  requestFingerprint: string | null
  createdAt: string
}

function uncached() {
  return { revision_key: { _neq: `uncached:${randomUUID()}` } }
}

function toRevision(row: DxRow): RevisionRow | null {
  const state = normalizeStoredEncounterState(row.state)
  if (!state) return null
  return {
    revision: Number(row.revision),
    state,
    actionType: String(row.action_type ?? ''),
    actorAccountId: String(row.actor_account_id ?? ''),
    requestKey: row.request_key ? String(row.request_key) : null,
    requestFingerprint: row.request_fingerprint ? String(row.request_fingerprint) : null,
    createdAt: String(row.created_at ?? '')
  }
}

export async function readLatestRevision(encounterId: string | number): Promise<RevisionRow | null> {
  const res: DxList = await directusServiceRequest(`/items/${REVISIONS}`, {
    method: 'GET',
    query: {
      filter: { _and: [{ encounter_id: { _eq: Number(encounterId) } }, uncached()] },
      sort: '-revision',
      limit: 1
    }
  })
  const row = rowsOf(res)[0] ?? null
  return row ? toRevision(row) : null
}

export async function readRevisionByRequest(encounterId: string | number, requestId: string): Promise<RevisionRow | null> {
  const res: DxList = await directusServiceRequest(`/items/${REVISIONS}`, {
    method: 'GET',
    query: {
      filter: { _and: [{ request_key: { _eq: requestKeyOf(encounterId, requestId) } }, uncached()] },
      limit: 1
    }
  })
  const row = rowsOf(res)[0] ?? null
  return row ? toRevision(row) : null
}

export function requestKeyOf(encounterId: string | number, requestId: string): string {
  return `${encounterId}:${requestId}`
}

export type InsertRevisionInput = {
  worldId: string | number
  encounterId: string | number
  revision: number
  state: StoredEncounterState
  actorAccountId: string
  actionType: string
  requestId?: string
  requestFingerprint?: string
}

// Inserts revision `input.revision`. `revision-taken` / `request-taken` mean the
// DATABASE refused a unique key (someone else committed first); anything else
// is rethrown so a genuine outage is never mistaken for a conflict.
export async function insertRevision(
  input: InsertRevisionInput
): Promise<{ ok: true } | { ok: false; reason: 'revision-taken' | 'request-taken' }> {
  const revisionKey = `${input.encounterId}:${input.revision}`
  try {
    await directusServiceRequest(`/items/${REVISIONS}`, {
      method: 'POST',
      body: {
        world_id: Number(input.worldId),
        encounter_id: Number(input.encounterId),
        revision: input.revision,
        revision_key: revisionKey,
        request_key: input.requestId ? requestKeyOf(input.encounterId, input.requestId) : null,
        request_fingerprint: input.requestFingerprint ?? null,
        action_type: input.actionType,
        actor_account_id: input.actorAccountId,
        state: input.state,
        created_at: new Date().toISOString()
      }
    })
    return { ok: true }
  } catch (error) {
    // Distinguish a unique-key refusal from an outage by asking the database.
    const latest = await readLatestRevision(input.encounterId)
    if (latest && latest.revision >= input.revision) return { ok: false, reason: 'revision-taken' }
    if (input.requestId && (await readRevisionByRequest(input.encounterId, input.requestId))) {
      return { ok: false, reason: 'request-taken' }
    }
    throw error
  }
}

// Creates the encounter entity (PRIVATE -- GM-only until explicitly shown to
// players) and its first revision. If the process dies between the two, the
// entity simply has no revision yet and reads as an empty preparing state.
export async function createEncounter(
  worldId: string | number,
  title: string,
  mapId: string,
  actorAccountId: string
): Promise<EncounterEntity> {
  const entity = await createEntityRecord({
    worldId: String(worldId),
    title,
    entityType: ENCOUNTER_ENTITY_TYPE,
    extra: { visibility: 'private' }
  })

  const state = emptyEncounterState({ title, mapId })
  await insertRevision({
    worldId, encounterId: entity.id, revision: 1, state, actorAccountId, actionType: 'create'
  })

  return { id: String(entity.id), worldId: String(worldId), title: entity.title, visibility: 'private', ownerAccountId: null }
}

// The entity row, or null when it does not exist, belongs to another World, or
// is not an Encounter (the same three-way "not found" collapse every other
// World-scoped route performs).
export async function loadEncounterEntity(
  worldId: string | number,
  encounterId: string | number
): Promise<EncounterEntity | null> {
  // A filtered list, not `/items/entities/:id`: Directus answers a MISSING item
  // with 403, which would surface as a server error instead of "not found".
  const res: DxList = await dxFetch(
    `/items/entities?filter[id][_eq]=${encodeURIComponent(String(encounterId))}`
    + '&fields=id,world_id,title,entity_type,visibility,owner_account_id&limit=1'
  )
  const entity = rowsOf(res)[0] ?? null
  if (!entity) return null
  if (String(entity.world_id) !== String(worldId)) return null
  if (String(entity.entity_type) !== ENCOUNTER_ENTITY_TYPE) return null
  return {
    id: String(entity.id),
    worldId: String(worldId),
    title: String(entity.title || ''),
    visibility: entity.visibility,
    ownerAccountId: entity.owner_account_id ? String(entity.owner_account_id) : null
  }
}

async function readLegacyBlock(encounterId: string | number): Promise<unknown | null> {
  const res: DxList = await dxFetch(
    `/items/block_instances?filter[entity_id][_eq]=${encodeURIComponent(String(encounterId))}`
    + `&filter[block_key][_eq]=${ENCOUNTER_LEGACY_STATE_BLOCK_KEY}&fields[]=data&limit=1`
  )
  return rowsOf(res)[0]?.data ?? null
}

// The current state, read fresh. Latest revision, else the adopted legacy
// block (revision 0), else an empty preparing state (revision 0).
export async function loadCurrentEncounter(
  worldId: string | number,
  encounterId: string | number
): Promise<CurrentEncounter | null> {
  const entity = await loadEncounterEntity(worldId, encounterId)
  if (!entity) return null

  const latest = await readLatestRevision(encounterId)
  if (latest) return { entity, revision: latest.revision, state: latest.state, requestKey: latest.requestKey }

  const published = String(entity.visibility ?? '') === 'world'
  const adopted = adoptLegacyEncounterState(await readLegacyBlock(encounterId), { title: entity.title, published })
  const state = adopted ?? emptyEncounterState({ title: entity.title })
  return { entity, revision: 0, state: { ...state, published: adopted ? state.published : false }, requestKey: null }
}

