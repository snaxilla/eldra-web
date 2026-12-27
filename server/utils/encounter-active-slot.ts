// One running-or-paused encounter per World -- enforced by the database.
//
// MECHANISM (stated before it is claimed enforced):
//   `encounter_active_slots.slot_key` is UNIQUE and equals `world:<worldId>`.
//   An encounter must hold that row to be running/paused. Taking it is a plain
//   INSERT, so when two requests start two different encounters at the same
//   moment, Postgres lets exactly one insert succeed and refuses the other
//   with a unique violation -- no read-then-check window exists.
//
//   Ending an encounter deletes the row AFTER the ended revision commits.
//
// KNOWN WINDOW, AND ITS CLOSURE: if the process dies after taking the slot but
//   before the state revision commits (or after ending but before releasing),
//   the row outlives its encounter. A contender may reclaim a slot only when
//   (a) its holder's latest revision is NOT running/paused (or the holder no
//   longer exists) AND (b) the row is older than STALE_AFTER_MS, so a start
//   that is merely still in flight is never stolen. A genuinely stuck slot
//   therefore heals itself after at most STALE_AFTER_MS.
//
// LEGACY: an encounter adopted from the v1 block that was already
// running/paused holds no slot until its next start/reopen (opportunistic
// acquisition on its first write). Two legacy encounters can therefore still
// both read as active; ending one resolves it. This is documented, not hidden.
import { randomUUID } from 'node:crypto'
import { rowsOf, type DxList } from './encounter-rows'
import { directusServiceRequest } from './directus'
import { loadCurrentEncounter, loadEncounterEntity, readLatestRevision } from './encounter-persistence'

const SLOTS = 'encounter_active_slots'
export const SLOT_STALE_AFTER_MS = 30_000

export type SlotResult =
  | { ok: true; acquired: boolean }
  | { ok: false; heldBy: string }

function slotKey(worldId: string | number): string {
  return `world:${worldId}`
}

async function readSlot(worldId: string | number): Promise<{ id: string; encounterId: string; acquiredAt: number } | null> {
  const res: DxList = await directusServiceRequest(`/items/${SLOTS}`, {
    method: 'GET',
    query: {
      // The second clause matches every row but is unique per call, so this
      // read always misses Directus's response cache.
      filter: { _and: [{ slot_key: { _eq: slotKey(worldId) } }, { slot_key: { _neq: `uncached:${randomUUID()}` } }] },
      limit: 1
    }
  })
  const row = rowsOf(res)[0] ?? null
  if (!row) return null
  return { id: String(row.id), encounterId: String(row.encounter_id), acquiredAt: Date.parse(String(row.acquired_at ?? '')) || 0 }
}

async function tryInsert(worldId: string | number, encounterId: string | number): Promise<boolean> {
  try {
    await directusServiceRequest(`/items/${SLOTS}`, {
      method: 'POST',
      body: {
        slot_key: slotKey(worldId),
        world_id: Number(worldId),
        encounter_id: Number(encounterId),
        acquired_at: new Date().toISOString()
      }
    })
    return true
  } catch (error) {
    // Only a refused unique key means "someone holds it"; an outage rethrows.
    if (await readSlot(worldId)) return false
    throw error
  }
}

// Takes (or confirms) the World's active slot for `encounterId`.
export async function acquireActiveSlot(worldId: string | number, encounterId: string | number): Promise<SlotResult> {
  if (await tryInsert(worldId, encounterId)) return { ok: true, acquired: true }

  for (let attempt = 0; attempt < 2; attempt++) {
    const holder = await readSlot(worldId)
    if (!holder) {
      if (await tryInsert(worldId, encounterId)) return { ok: true, acquired: true }
      continue
    }
    if (holder.encounterId === String(encounterId)) return { ok: true, acquired: false }

    // A holder whose entity no longer exists (removed outside the app) is not
    // active: nothing can ever release its row, and it must not block the World.
    const holderEntity = await loadEncounterEntity(worldId, holder.encounterId)
    const latest = holderEntity ? await readLatestRevision(holder.encounterId) : null
    const active = latest?.state.status === 'running' || latest?.state.status === 'paused'
    const stale = Date.now() - holder.acquiredAt > SLOT_STALE_AFTER_MS
    if (active || !stale) return { ok: false, heldBy: holder.encounterId }

    // Stale leftover: delete exactly the row that was read, then retry.
    try { await directusServiceRequest(`/items/${SLOTS}/${encodeURIComponent(holder.id)}`, { method: 'DELETE' }) } catch { /* best effort */ }
    if (await tryInsert(worldId, encounterId)) return { ok: true, acquired: true }
  }
  const holder = await readSlot(worldId)
  return { ok: false, heldBy: holder?.encounterId ?? '' }
}

// Releases the slot only if THIS encounter holds it.
export async function releaseActiveSlot(worldId: string | number, encounterId: string | number): Promise<void> {
  const holder = await readSlot(worldId)
  if (!holder || holder.encounterId !== String(encounterId)) return
  try { await directusServiceRequest(`/items/${SLOTS}/${encodeURIComponent(holder.id)}`, { method: 'DELETE' }) } catch { /* best effort */ }
}

// The encounters of this World that are live RIGHT NOW as far as the active-
// encounter limit is concerned: the slot holder (if it really is running or
// paused), plus every LEGACY live encounter -- one never adopted by a write
// (revision 0), which holds no slot and so is invisible to the database
// constraint. Reading only; nothing here ends, resets or rewrites anything.
export type LiveEncounter = { id: string; title: string; status: 'running' | 'paused'; legacy: boolean }

export async function listLiveEncounters(worldId: string | number): Promise<LiveEncounter[]> {
  const res: DxList = await directusServiceRequest('/items/entities', {
    method: 'GET',
    query: {
      filter: { world_id: { _eq: Number(worldId) }, entity_type: { _eq: 'encounter' } },
      fields: 'id',
      sort: '-id',
      limit: 100
    }
  })
  const ids = rowsOf(res).map((row) => String(row.id))
  const holder = await readSlot(worldId)
  const loaded = await Promise.all(ids.map((id) => loadCurrentEncounter(worldId, id).catch(() => null)))
  const live: LiveEncounter[] = []
  for (const current of loaded) {
    if (!current) continue
    const status = current.state.status
    if (status !== 'running' && status !== 'paused') continue
    const legacy = current.revision === 0
    if (!legacy && holder?.encounterId !== current.entity.id) continue
    live.push({ id: current.entity.id, title: current.state.title || current.entity.title, status, legacy })
  }
  return live
}
