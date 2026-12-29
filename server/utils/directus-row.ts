// Minimal typed shapes for a Directus REST `/items/**` response, scoped to
// the Campaigns & Parties modules (campaigns.ts / parties.ts /
// character-campaign-placements.ts). `directusServiceRequest` itself stays
// untyped (`options: any`, no return-type annotation) -- that is the
// existing codebase-wide convention (CLAUDE.md's own Technical Debt
// section) and retyping it is a separate, cross-cutting concern this
// feature does not take on. These three types let call sites in this
// feature cast the response instead of writing `const res: any = ...`.
export type DirectusRow = Record<string, unknown>
export type DirectusItemResponse = { data?: DirectusRow | null }
export type DirectusListResponse = { data?: DirectusRow[] | null }

// A DirectusRow field is `unknown`, so `row?.field ?? null` alone does not
// type-check against a `string | null` record field (TS narrows `unknown ??
// null` to `{} | null`, not `string | null`). Used for passthrough
// nullable string fields (timestamps, free-text reason codes) where no
// other coercion already applies.
//
// Also consumed by character-campaign-placement-atomic.ts's raw-SQL reads
// (character-campaign-placements.ts normalizes rows from either source
// through the same path) -- `pg` returns `timestamptz` columns as native
// `Date` objects, not strings, unlike Directus's own REST responses. Without
// this branch, a Postgres-sourced row's timestamp fields would all
// silently normalize to `null`.
export function asStringOrNull(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (value instanceof Date) return value.toISOString()
  return null
}

// Read-time revalidation asks Directus for ONE record by id. Only a 404 on
// that by-id read is an authoritative "no such record". Everything else is a
// failed lookup, not an answer: a 5xx, a timeout, a dropped connection, and a
// 403 (the lookup was REFUSED -- that says nothing about whether the record
// exists). Treating a failed lookup as "absent" ended valid Campaign placements
// during a Directus outage. Callers `.catch(absentOrThrow)`: a 404 becomes null,
// anything else propagates so the read fails loudly without changing any stored
// placement or Party history. Business-rule invalidation (owner not a member,
// Campaign archived, wrong World, no longer an ownable type) stays separate, in
// the callers.
export function absentOrThrow(error: unknown): null {
  const e = error as { statusCode?: unknown, status?: unknown, response?: { status?: unknown } } | null
  const status = Number(e?.statusCode ?? e?.status ?? e?.response?.status)
  if (status === 404) return null
  throw error
}
