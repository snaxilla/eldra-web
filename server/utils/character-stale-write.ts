// Shared plumbing for the optional `base` field on whole-record character
// PUTs (see app/lib/characters/stale-merge.ts for the merge rules).
//
// COMPATIBILITY CONTRACT
//   - Body WITHOUT `base`: legacy behaviour, unchanged. The sent record
//     replaces the stored one (last write wins).
//   - Body WITH a valid `base`: three-way merge inside the write lock;
//     fields the client did not change never overwrite newer server values;
//     a field changed differently on both sides answers 409 and writes nothing.
//   - Body with a `base` that is present but unreadable: 400. A client that
//     tried to opt in must not silently fall back to last-write-wins.
import { createError } from 'h3'

export function readBaseField<T>(body: unknown, normalize: (value: unknown) => T | null): T | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined
  const raw = (body as Record<string, unknown>).base
  if (raw === undefined) return undefined
  const base = normalize(raw)
  if (!base) {
    throw createError({ statusCode: 400, statusMessage: 'The `base` snapshot is not a valid record' })
  }
  return base
}

export function staleWriteConflict(conflicts: string[], current: unknown) {
  return createError({
    statusCode: 409,
    statusMessage: 'This changed somewhere else while you were editing. Reloaded the latest values.',
    data: { code: 'character-write-conflict', conflicts, current }
  })
}
