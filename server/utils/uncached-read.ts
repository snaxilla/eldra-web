// Cache-bypass clause for authorization reads. Directus's response cache is
// purged only by Directus's own REST writes; rows written straight through
// Postgres (invite acceptance, placement) are invisible to it, so a cached
// "no membership" can outlive a committed join on EVERY app instance.
// Authorization reads therefore add a clause that matches every row but is
// unique per call, so the read always reaches the database (the same
// technique as scene-layer-objects.ts). Nothing positive is cached, so
// removing a membership is effective immediately too.
// `field` must be a non-null string column (not a uuid column).
import { randomUUID } from 'node:crypto'

export function uncachedReadClause(field: string): Record<string, unknown> {
  return { [field]: { _neq: `uncached:${randomUUID()}` } }
}
