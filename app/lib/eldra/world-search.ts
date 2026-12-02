// World-Wide Search -- shared result/identity contract and pure ranking.
// See .github/docs/architecture/world-wide-search-trace-and-plan.md for the
// full trace this implements. Types live here (not server-only) because
// the client needs the identical `WorldSearchResult`/`WorldSearchResultRef`
// shapes to resolve a selected result's full context -- the same reason
// app/lib/eldra/scene.ts is the one shared module both the server and the
// World Map page import, per this codebase's own established convention.
//
// `mayReadRecord`-style visibility filtering happens ONLY on the server
// (server/utils/record-visibility.ts) -- nothing here makes an access
// decision; this module is pure data shape + deterministic ranking, safe
// to import from either side.

// Catalogue-backed types share one `preview5eTools*` -> `.blocks` shape
// (catalogue-entity-bridge.ts's PREVIEWER_BY_ENTITY_TYPE) plus `enemy`
// (its own bespoke statblock/actions shape, same module's
// getCatalogueBackedEnemyRows). `background` is traced and confirmed NOT
// catalogue-backed today -- app/lib/importers/5etools-backgrounds.ts
// exists but is never wired into PREVIEWER_BY_ENTITY_TYPE, so a Background
// is legacy/homebrew-authored only (a real, corrected gap in this task's
// own source plan, which never named 'background' in its result-type
// union at all despite the task instruction explicitly listing it).
export type CatalogueResultType = 'spell' | 'item' | 'species' | 'class' | 'feat' | 'enemy'

export type WorldSearchResultType =
  | CatalogueResultType
  | 'character' | 'npc'
  | 'background'
  | 'location' | 'entity' // generic legacy entity types (anything not classified above)
  | 'map'
  | 'timeline'
  | 'timeline_event'

// CORRECTED from the plan's own first draft: `collection` gains `'events'`
// (timeline events are real `events` rows, distinct from their parent
// `eras` row and from `entities`/`maps` -- the plan's original union
// omitted it despite the task naming "timeline events" as a category to
// search). An event ref also carries `parentId` (the owning era's id) --
// unlike entities/maps/eras, there is no standalone per-event GET route;
// resolving one means re-fetching its PARENT timeline (the existing
// GET /api/worlds/:id/timelines/:timelineId, already visibility-checked)
// and finding the event inside it, exactly how timelines/[timelineId].vue
// already works today. `parentId` makes that possible without a second,
// new server route.
export type WorldSearchResultRef =
  | { kind: 'catalogue'; packageId: string; entityType: CatalogueResultType; slug: string }
  | { kind: 'row'; collection: 'entities' | 'maps' | 'eras'; id: string }
  | { kind: 'row'; collection: 'events'; id: string; parentId: string }

export type WorldSearchResult = {
  ref: WorldSearchResultRef
  type: WorldSearchResultType
  title: string
  sourceLabel: string
  summary: string
  thumbnailUrl: string | null
  customized?: boolean
}

export type WorldSearchResponse = {
  query: string
  results: WorldSearchResult[]
  partialFailures: WorldSearchResultType[]
}

// Deterministic match rank for one candidate title against the (already
// trimmed, already lowercased) query: 0 = exact match, 1 = title starts
// with the query, 2 = title contains the query elsewhere, `null` = no
// match at all (caller excludes it). Pure, and the ONLY place "deterministic
// ranking: exact name, name prefix, then other name matches" (the task's
// own wording) is decided -- every source below calls this one function
// rather than each inventing its own comparison.
export function matchRank(normalizedQuery: string, title: string): 0 | 1 | 2 | null {
  const normalizedTitle = String(title || '').trim().toLowerCase()
  if (!normalizedQuery || !normalizedTitle) return null

  if (normalizedTitle === normalizedQuery) return 0
  if (normalizedTitle.startsWith(normalizedQuery)) return 1
  if (normalizedTitle.includes(normalizedQuery)) return 2
  return null
}

export type RankedSearchCandidate = WorldSearchResult & { __rank: 0 | 1 | 2 }

// The final per-type result cap -- exported so server/utils/world-search.ts
// can size its own per-type DB query tiers to EXACTLY this number rather
// than an independently-chosen constant that could silently drift out of
// sync with it. Any source-side tier capped at >= this value is provably
// sufficient for this cap (see that module's own fetchTieredTitleMatches
// header for the proof); a tier cap smaller than this constant would not
// be.
export const DEFAULT_PER_TYPE_CAP = 5

// Caps and final ordering, applied ONCE across every source's already-
// matched candidates -- never per source. Per-type cap keeps one noisy
// category (hundreds of bound-pack spells) from crowding out every other
// category; the overall cap keeps the whole response small regardless of
// how many types matched. Ties within the same rank are broken
// alphabetically by title for a stable, deterministic order (never
// insertion order, which would depend on which source resolved first).
export function rankAndCapSearchResults(
  candidates: RankedSearchCandidate[],
  options: { perTypeCap?: number; overallCap?: number } = {}
): WorldSearchResult[] {
  const perTypeCap = options.perTypeCap ?? DEFAULT_PER_TYPE_CAP
  const overallCap = options.overallCap ?? 20

  const sorted = [...candidates].sort((a, b) => {
    if (a.__rank !== b.__rank) return a.__rank - b.__rank
    const titleDiff = a.title.localeCompare(b.title)
    if (titleDiff !== 0) return titleDiff
    // Final, fully deterministic tiebreak when rank AND title are both
    // identical (e.g. a title collision across two bound packs) -- sort
    // key is stable across requests, never Math.random()/object identity.
    return JSON.stringify(a.ref).localeCompare(JSON.stringify(b.ref))
  })

  const perTypeCount = new Map<WorldSearchResultType, number>()
  const capped: WorldSearchResult[] = []

  for (const candidate of sorted) {
    if (capped.length >= overallCap) break

    const countSoFar = perTypeCount.get(candidate.type) || 0
    if (countSoFar >= perTypeCap) continue

    perTypeCount.set(candidate.type, countSoFar + 1)
    const { __rank, ...result } = candidate
    capped.push(result)
  }

  return capped
}

// The minimum query length before any request should fire -- shared so
// the client's own debounce guard and (defensively) the server route
// agree on the same number rather than each hardcoding "2" independently.
export const WORLD_SEARCH_MIN_QUERY_LENGTH = 2

export function isSearchableQuery(rawQuery: string): boolean {
  return String(rawQuery || '').trim().length >= WORLD_SEARCH_MIN_QUERY_LENGTH
}
