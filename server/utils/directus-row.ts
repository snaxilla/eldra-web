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
