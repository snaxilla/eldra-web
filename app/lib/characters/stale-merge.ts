// Three-way merge for whole-record character writes.
//
// PROBLEM. health / inventory / spellcasting / notes are saved by PUT as a
// full replacement of one JSON block. A view that was still holding an older
// copy (a live update had not arrived yet, or the tab was offline) writes that
// whole older copy back and silently erases whatever else changed meanwhile:
// a death-save mark saved from a stale view restores the HP it last saw.
//
// FIX. A client may send the record it was LOOKING AT (`base`) next to the
// record it wants (`next`). The server, inside the write lock, reads the
// current stored record (`server`) and merges per field/item:
//   next == base      -> the client did not touch it: keep `server`
//   server == base    -> only the client changed it: take `next`
//   server == next    -> both arrived at the same value: fine
//   otherwise         -> both changed it differently: CONFLICT (409), nothing
//                        is written
//
// A request without `base` is the legacy contract and is unchanged: the whole
// record replaces the stored one (last write wins). That path stays so older
// clients keep working; it is documented, not removed.
//
// Pure: no I/O, so the server routes and tests share one implementation.
import { valuesEqual } from './live-sync'

export type MergeResult<T> =
  | { ok: true; merged: T }
  | { ok: false; conflicts: string[] }

function pickThreeWay<V>(
  base: V,
  next: V,
  server: V
): { value: V; conflict: boolean } {
  if (valuesEqual(next, base)) return { value: server, conflict: false }
  if (valuesEqual(server, base)) return { value: next, conflict: false }
  if (valuesEqual(server, next)) return { value: server, conflict: false }
  return { value: server, conflict: true }
}

// Flat records: a fixed list of dotted field paths ('deathSaves.successes').
type Bag = Record<string, unknown>

function getPath(record: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, key) => (acc == null ? undefined : (acc as Bag)[key]), record)
}

function setPath(record: Bag, path: string, value: unknown) {
  const keys = path.split('.')
  let cursor = record
  for (const key of keys.slice(0, -1)) {
    const next = cursor[key]
    cursor[key] = next && typeof next === 'object' ? { ...(next as Bag) } : {}
    cursor = cursor[key] as Bag
  }
  cursor[keys[keys.length - 1]!] = value
}

export function mergeFields<T extends object>(
  base: T,
  next: T,
  server: T,
  paths: readonly string[]
): MergeResult<T> {
  const merged = JSON.parse(JSON.stringify(server)) as Bag
  const conflicts: string[] = []
  for (const path of paths) {
    const picked = pickThreeWay(getPath(base, path), getPath(next, path), getPath(server, path))
    if (picked.conflict) conflicts.push(path)
    else setPath(merged, path, picked.value)
  }
  return conflicts.length ? { ok: false, conflicts } : { ok: true, merged: merged as T }
}

// Keyed maps (spell slots: level -> expended count). An absent key reads as
// 0, the same way the stored record reads it everywhere else.
export function mergeNumberMap(
  base: Record<string, number>,
  next: Record<string, number>,
  server: Record<string, number>
): MergeResult<Record<string, number>> {
  const merged: Record<string, number> = {}
  const conflicts: string[] = []
  const keys = new Set([...Object.keys(base), ...Object.keys(next), ...Object.keys(server)])
  for (const key of keys) {
    const picked = pickThreeWay(base[key] ?? 0, next[key] ?? 0, server[key] ?? 0)
    if (picked.conflict) conflicts.push(`expendedSlots.${key}`)
    else if (picked.value) merged[key] = picked.value as number
  }
  return conflicts.length ? { ok: false, conflicts } : { ok: true, merged }
}

// Lists of items identified by `instanceId`. The merged list keeps the SERVER's
// order, drops what the client removed (unless someone else changed it), and
// appends what the client added.
export function mergeKeyedList<T extends { instanceId: string }>(
  base: readonly T[],
  next: readonly T[],
  server: readonly T[],
  label: string
): MergeResult<T[]> {
  const byId = (list: readonly T[]) => new Map(list.map((item) => [item.instanceId, item]))
  const baseMap = byId(base)
  const nextMap = byId(next)
  const serverMap = byId(server)
  const conflicts: string[] = []
  const merged: T[] = []

  for (const item of server) {
    const id = item.instanceId
    const inBase = baseMap.get(id)
    const inNext = nextMap.get(id)
    if (!inBase) {
      // Added by someone else after the client's snapshot: keep it, unless the
      // client independently added the same id (identical ids are one item).
      merged.push(item)
      continue
    }
    if (!inNext) {
      // The client removed it. Honour that only if nobody else touched it.
      if (valuesEqual(item, inBase)) continue
      conflicts.push(`${label}.${id}`)
      merged.push(item)
      continue
    }
    const picked = pickThreeWay<T>(inBase, inNext, item)
    if (picked.conflict) conflicts.push(`${label}.${id}`)
    merged.push(picked.value)
  }

  for (const item of next) {
    if (serverMap.has(item.instanceId)) continue
    // Not on the server: either the client added it, or someone else deleted it.
    if (baseMap.has(item.instanceId)) {
      const original = baseMap.get(item.instanceId)!
      if (!valuesEqual(item, original)) conflicts.push(`${label}.${item.instanceId}`)
      // Unchanged by the client and deleted by someone else: stay deleted.
      continue
    }
    merged.push(item)
  }

  return conflicts.length ? { ok: false, conflicts } : { ok: true, merged }
}

export const HEALTH_MERGE_PATHS = [
  'currentHp',
  'temporaryHp',
  'hitDiceSpent',
  'deathSaves.successes',
  'deathSaves.failures'
] as const

export const NOTES_MERGE_PATHS = [
  'general',
  'appearance',
  'personality',
  'backstory',
  'goals',
  'secrets'
] as const
