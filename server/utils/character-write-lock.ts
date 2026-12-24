// Per-key FIFO serialization for character read-modify-write paths.
//
// WHAT THIS FIXES. Health (and the spell-slot ledger) are stored as one JSON
// block each, written through Directus's REST API, which has no
// compare-and-set. Applying damage is "read current -> compute -> write
// whole block": two requests that interleave (a player and the GM both
// pressing Damage, or Damage landing during a Long Rest) both read the same
// starting value and the later write silently erases the earlier one. That
// is reproducible without any realtime code at all -- see
// tests/server/utils/character-write-lock.test.ts and the integration
// test in tests/integration/character-health-concurrency.integration.test.ts.
//
// WHAT IT GUARANTEES, AND WHAT IT DOES NOT. Operations that take the same
// key run one at a time, in arrival order, within THIS process. Eldra runs as
// a single server process (the same assumption the realtime bridges make),
// so that closes the race for the deployed topology. It is NOT a database
// guarantee: a second server process, or a writer that bypasses these
// helpers (a script, Directus's own admin UI), is not serialized. Making
// the guarantee durable across processes means either a Postgres advisory
// lock held for the whole operation or a revision column with a conditional
// UPDATE; both need a persistence decision (a held pool connection per
// in-flight operation, or a schema change) that this change deliberately
// does not make. Resource spending does not need this: it is already a
// single atomic SQL statement (character-resource-atomic.ts).
//
// A rejected/throwing operation releases the key; it never wedges the queue.

const tails = new Map<string, Promise<unknown>>()

export async function withCharacterLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = tails.get(key) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const tail = previous.then(() => gate)
  tails.set(key, tail)

  await previous.catch(() => {})
  try {
    return await fn()
  } finally {
    release()
    if (tails.get(key) === tail) tails.delete(key)
  }
}

export const healthLockKey = (characterId: string | number) => `character-health:${characterId}`
export const spellcastingLockKey = (characterId: string | number) => `character-spellcasting:${characterId}`
export const inventoryLockKey = (characterId: string | number) => `character-inventory:${characterId}`
export const notesLockKey = (characterId: string | number) => `character-notes:${characterId}`

export function __pendingLockCountForTesting(): number {
  return tails.size
}
