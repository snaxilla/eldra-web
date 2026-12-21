// Persistence for map tokens. Directus items API only (never raw SQL), so
// Directus purges its response cache on every write.
import { randomUUID } from 'node:crypto'
import { directusServiceRequest } from './directus'
import { asStringOrNull, type DirectusItemResponse, type DirectusListResponse, type DirectusRow } from './directus-row'
import type { TokenSourceType, TokenVisibility } from '../../app/lib/eldra/map-token'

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
}

export type MapTokenInsert = Omit<MapTokenRow, 'id' | 'createdAt'> & { createdByAccountId: string }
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
    createdAt: asStringOrNull(row.created_at)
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
