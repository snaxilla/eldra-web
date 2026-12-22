// Persistence for map tokens. Directus items API only (never raw SQL), so
// Directus purges its response cache on every write.
import { randomUUID } from 'node:crypto'
import { directusServiceRequest } from './directus'
import { asStringOrNull, type DirectusItemResponse, type DirectusListResponse, type DirectusRow } from './directus-row'
import type { TokenSourceType, TokenVisibility } from '../../app/lib/eldra/map-token'
import { normalizeStoredHealth, type TokenHealthState } from '../../app/lib/eldra/map-token-health'

const COLLECTION = 'map_tokens'

export type MapTokenRow = {
  id: string
  worldId: string
  mapId: string
  sourceType: TokenSourceType
  sourceRef: string
  slotKey: string
  name: string
  x: number
  y: number
  size: number
  visibility: TokenVisibility
  layerId: string
  createdAt: string | null
  // Enemy placements only. Never part of a token view; read through the
  // dedicated health service.
  health: TokenHealthState
  hpRevision: number
  hpRequestIds: string[]
}

export type MapTokenInsert = Omit<MapTokenRow, 'id' | 'createdAt' | 'health' | 'hpRevision' | 'hpRequestIds'> & {
  createdByAccountId: string
  // Initial health for an enemy placement; omitted (uninitialized) otherwise.
  health?: TokenHealthState
}
export type MapTokenPatch = Partial<Pick<MapTokenRow, 'name' | 'x' | 'y' | 'size' | 'visibility'>>

function toToken(row: DirectusRow): MapTokenRow {
  return {
    id: String(row.id),
    worldId: String(row.world_id),
    mapId: String(row.map_id),
    sourceType: row.source_type === 'character' ? 'character' : 'enemy',
    sourceRef: String(row.source_ref),
    slotKey: String(row.slot_key),
    name: String(row.name ?? ''),
    x: Number(row.x),
    y: Number(row.y),
    size: Number(row.size),
    // Anything unrecognized stays hidden from Players.
    visibility: row.visibility === 'world' ? 'world' : 'private',
    layerId: String(row.layer_id ?? ''),
    createdAt: asStringOrNull(row.created_at),
    health: normalizeStoredHealth({ maxHp: row.max_hp, currentHp: row.current_hp, tempHp: row.temp_hp }),
    hpRevision: Number.isInteger(row.hp_revision) && Number(row.hp_revision) >= 0 ? Number(row.hp_revision) : 0,
    hpRequestIds: Array.isArray(row.hp_request_ids) ? row.hp_request_ids.filter((id: unknown): id is string => typeof id === 'string') : []
  }
}

export async function listTokenRows(mapId: string): Promise<MapTokenRow[]> {
  const res = await directusServiceRequest(`/items/${COLLECTION}`, {
    method: 'GET',
    query: {
      // The second clause matches every row. It is unique per call so that the
      // read always misses Directus's response cache: a list that was running
      // while a token was deleted can otherwise be cached after the purge and
      // keep showing the deleted token until the next write.
      filter: { _and: [{ map_id: { _eq: mapId } }, { slot_key: { _neq: `uncached:${randomUUID()}` } }] },
      limit: -1
    }
  }) as DirectusListResponse
  return (res?.data ?? []).map(toToken)
}

// Null when the database refuses the slot (someone else took it first).
export async function insertTokenRow(input: MapTokenInsert): Promise<MapTokenRow | null> {
  const now = new Date().toISOString()
  try {
    const res = await directusServiceRequest(`/items/${COLLECTION}`, {
      method: 'POST',
      body: {
        world_id: Number(input.worldId),
        map_id: input.mapId,
        source_type: input.sourceType,
        source_ref: input.sourceRef,
        slot_key: input.slotKey,
        name: input.name,
        x: input.x,
        y: input.y,
        size: input.size,
        visibility: input.visibility,
        layer_id: input.layerId,
        // Only enemy placements carry health fields, so a character token never
        // depends on them existing.
        ...(input.health
          ? { max_hp: input.health.maxHp, current_hp: input.health.currentHp, temp_hp: input.health.tempHp, hp_revision: 0, hp_request_ids: [] }
          : {}),
        created_by_account_id: input.createdByAccountId,
        created_at: now,
        updated_at: now
      }
    }) as DirectusItemResponse
    return toToken(res.data as DirectusRow)
  } catch (error) {
    const taken = (await listTokenRows(input.mapId)).some(row => row.slotKey === input.slotKey)
    if (taken) return null
    throw error
  }
}

// PATCH by id only: a token removed in the meantime stays removed.
export async function updateTokenRow(id: string, patch: MapTokenPatch): Promise<MapTokenRow> {
  const res = await directusServiceRequest(`/items/${COLLECTION}/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: { ...patch, updated_at: new Date().toISOString() }
  }) as DirectusItemResponse
  return toToken(res.data as DirectusRow)
}

export async function deleteTokenRow(mapId: string, id: string): Promise<void> {
  const row = (await listTokenRows(mapId)).find(item => item.id === id)
  if (!row) return
  await directusServiceRequest(`/items/${COLLECTION}/${encodeURIComponent(row.id)}`, { method: 'DELETE' })
}

// One token, read past Directus's response cache (same reasoning as
// listTokenRows). Null when it no longer exists.
export async function readTokenRowFresh(id: string): Promise<MapTokenRow | null> {
  const res = await directusServiceRequest(`/items/${COLLECTION}`, {
    method: 'GET',
    query: {
      filter: { _and: [{ id: { _eq: id } }, { slot_key: { _neq: `uncached:${randomUUID()}` } }] },
      limit: 1
    }
  }) as DirectusListResponse
  const row = (res?.data ?? [])[0]
  return row ? toToken(row) : null
}

export type TokenHealthWrite = {
  health: TokenHealthState
  hpRequestIds: string[]
}

// Writes health only if the row is still at `expectedRevision`. Returns the new
// row, or null when the guard no longer matched (someone else wrote first, or
// the token was removed). Never creates a row.
export async function writeTokenHealthGuarded(id: string, expectedRevision: number, next: TokenHealthWrite): Promise<MapTokenRow | null> {
  const revisionGuard = expectedRevision === 0
    ? { _or: [{ hp_revision: { _eq: 0 } }, { hp_revision: { _null: true } }] }
    : { hp_revision: { _eq: expectedRevision } }
  const res = await directusServiceRequest(`/items/${COLLECTION}`, {
    method: 'PATCH',
    body: {
      query: { filter: { _and: [{ id: { _eq: id } }, revisionGuard] }, limit: 1 },
      data: {
        max_hp: next.health.maxHp,
        current_hp: next.health.currentHp,
        temp_hp: next.health.tempHp,
        hp_revision: expectedRevision + 1,
        hp_request_ids: next.hpRequestIds,
        updated_at: new Date().toISOString()
      }
    }
  }) as DirectusListResponse
  const row = Array.isArray(res?.data) ? res.data[0] : null
  return row ? toToken(row) : null
}
