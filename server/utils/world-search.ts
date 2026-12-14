// World-Wide Search -- server-side source queries, classification, and
// orchestration. See .github/docs/architecture/world-wide-search-trace-and-plan.md
// for the full trace; this module implements its §3 (result contract),
// §4.2 (bounded, minimal-field, server-filtered queries), and §5.5 (per-
// source failure isolation).
//
// Every source below is ALREADY authorized the same way the list routes
// this plan traced are: the caller (server/api/worlds/[id]/search.get.ts)
// calls `requireCapability(principal, 'world.read', ...)` once, before any
// of these functions runs; each legacy/Directus-backed source here then
// additionally filters by `mayReadRecord` per row, the SAME shared policy
// entities.get.ts/enemies.get.ts/timelines already apply -- never a
// second, search-specific visibility rule.
import { directusServiceRequest } from './directus'
import type { Principal } from './authorization'
import { buildReadableVisibilityFilter, mayReadRecord } from './record-visibility'
import { mayReadWorldArticle } from './world-article-visibility'
import { buildMapReadableVisibilityFilter } from './map-visibility'
import { getCatalogueBackedEntityRows, getCatalogueBackedEnemyRows } from './catalogue-entity-bridge'
import { buildCollectionTextFields, resolveLegacyOrFluffImageUrl } from '../api/worlds/[id]/entities.get'
import { resolveDerivedImageUrl } from '../../app/lib/content-presentation/effective-image'
import {
  matchRank,
  rankAndCapSearchResults,
  tokenizeSearchText,
  DEFAULT_PER_TYPE_CAP,
  MAX_QUERY_TOKENS,
  type RankedSearchCandidate,
  type WorldSearchResponse,
  type WorldSearchResultType,
  type CatalogueResultType
} from '../../app/lib/eldra/world-search'

function cleanShortText(value: any, limit = 200): string {
  const text = String(value || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  return text.length > limit ? `${text.slice(0, limit).trim()}...` : text
}

function titleCase(value: string): string {
  return value
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

// Legacy `entities.entity_type` -> this feature's own result-type
// vocabulary. Every value this World's Homebrew Forge or 5etools importer
// has ever written is covered explicitly; anything else (a future type,
// or a generic authored entity with no narrower category) falls through
// to 'entity' -- the plan's own "Location (and other generic entity
// types)" bucket, never dropped from search results.
const LEGACY_TYPE_MAP: Record<string, WorldSearchResultType> = {
  character: 'character',
  pc: 'character',
  player_character: 'character',
  npc: 'npc',
  npc_sheet: 'npc',
  location: 'location',
  background: 'background',
  item: 'item',
  spell: 'spell',
  species: 'species',
  race: 'species',
  class: 'class',
  feat: 'feat',
  enemy: 'enemy'
}

function classifyEntityType(entityType: string): WorldSearchResultType {
  return LEGACY_TYPE_MAP[String(entityType || '').trim().toLowerCase()] || 'entity'
}

function legacySourceLabel(type: WorldSearchResultType): string {
  return `${titleCase(type)} — Homebrew`
}

// Explicit response shape for every `/items/<collection>` GET below --
// `directusServiceRequest` has no generic parameter (247 existing call
// sites across server/ rely on its current untyped signature; adding one
// there is a larger, cross-cutting change this task's own scope excludes),
// so each call here casts to this one small local shape instead of
// touching shared infrastructure for a fix six diagnostics in THIS file
// need. `T` is supplied explicitly at each call site below (never
// inferred as `any`), so a caller that forgets a row shape gets a real
// compile error here, not a silently-untyped `{}`.
interface DirectusListResponse<T> {
  data?: T[]
}

async function fetchDirectusRows<T>(
  collection: string,
  filter: Record<string, unknown>,
  fields: string,
  limit: number,
  sort?: string
): Promise<T[]> {
  const res = (await directusServiceRequest(`/items/${collection}`, {
    method: 'GET',
    query: { filter, fields, limit, ...(sort ? { sort } : {}) }
  })) as DirectusListResponse<T>

  return Array.isArray(res?.data) ? res.data : []
}

interface EntityTypeCountRow {
  entity_type: string | null
  count: { id: string }
}

// The shared per-type candidate cap -- MUST equal
// `rankAndCapSearchResults`'s own `perTypeCap` (imported, not a second,
// independently-chosen number) for the correctness proof below to hold.
// `searchWorld` calls `rankAndCapSearchResults` with no override, so this
// is the live value in production, not merely a plausible default.
const TIER_CAP = DEFAULT_PER_TYPE_CAP

// Three mutually EXCLUSIVE, filter-level title tiers -- exact / prefix-
// excluding-exact / contains-excluding-both. This replaces the prior
// two-tier, post-fetch-id-Set-dedup design, which a "FINAL CORRECTNESS
// CHECK" pass found insufficient on two counts this design fixes:
//
// 1. Exact-match ranking was only correct WITHIN one already-built
//    candidate list; it relied on `matchRank` to re-sort rank 0 out of a
//    tier that was really "prefix, cap N" -- fine for ranking, but gave
//    exact matches no DEDICATED query/budget of their own, so nothing
//    protected an exact match from being the (N+1)th-or-later row in that
//    shared prefix tier if enough OTHER prefix matches (or, worse, enough
//    duplicate-titled rows -- see point 2) sorted before it.
// 2. A post-fetch `Set`-based dedup (drop rows the earlier tier's RETURNED
//    set already contains) does not stop an UNBOUNDED number of same-
//    titled duplicate rows (homebrew/catalogue title collisions,
//    explicitly named in this task) from consuming an entire later tier's
//    own capped query window -- a title equal to the query sorts
//    lexicographically no later than any genuinely longer prefix match of
//    the same query, so N duplicate exact-titled rows can fill the first
//    N positions of a `_istarts_with`-sorted query for ANY N, leaving zero
//    room for real (non-duplicate) prefix matches that exist later in the
//    alphabet, however large N is chosen.
//
// This design closes both gaps by excluding at the DATABASE FILTER level,
// not after fetch, using Directus's `_nistarts_with`/`_niends_with`
// (confirmed, against the live instance, to be true complements of
// `_istarts_with`/`_iends_with` -- a matching-count's complement summed to
// the collection's full row total in both directions, not silently
// ignored): the exact tier is `_istarts_with q AND _iends_with q` (a
// SOUND OVER-approximation of true string equality -- can admit e.g.
// query "ab" against title "abab", never excludes a genuine exact match;
// `matchRank`, after fetch, is still the sole authority on the row's
// actual rank). The prefix tier adds `_niends_with q`, excluding that
// exact over-approximation ENTIRELY at the filter -- an unbounded number
// of exact-duplicate rows now cannot consume so much as one slot of the
// prefix tier's own query, because they never match its filter at all.
// The contains tier adds `_nistarts_with q`, excluding anything prefix-
// matching (which, by construction, already excludes exact matches too).
// Every row that matches `q` at all satisfies EXACTLY ONE of these three
// filters -- a true partition, needing no dedup of any kind afterward.
//
// Capping each tier at exactly TIER_CAP (== the final per-type cap) is
// provably sufficient, not merely generous: `rankAndCapSearchResults`
// never needs more than TIER_CAP results of one type regardless of which
// tier(s) they came from. Each tier's own "sorted by title ascending,
// capped at TIER_CAP" result is guaranteed to contain that tier's TRUE
// top-TIER_CAP-by-title rows (ascending sort + take-first-N can never
// exclude the first K of them, for any N >= K); and because the tiers are
// mutually exclusive, whatever share of the final TIER_CAP slots a given
// tier ends up contributing (anywhere from 0 to all of them, depending on
// how many true matches the earlier tiers had) is always a SUBSET of that
// tier's own already-correct top-TIER_CAP window, in the same sorted
// order -- so truncating a correct top-K list to fewer than K elements
// can never make it incorrect.
function exactTitleFilter(q: string) {
  return { _istarts_with: q, _iends_with: q }
}
function prefixExcludingExactTitleFilter(q: string) {
  return { _istarts_with: q, _niends_with: q }
}
function containsExcludingPrefixTitleFilter(q: string) {
  return { _icontains: q, _nistarts_with: q }
}

// Word-order-independent 4th tier ("Healing Potion" finds "Potion of
// Healing"). Each DISTINCT, bounded-count query token (see
// MAX_QUERY_TOKENS) must appear SOMEWHERE in the title -- one `_and`
// clause per token, each its own `_icontains` (Directus has no single
// operator for "contains every one of these substrings," so this is N
// clauses, not N operators under one key).
//
// PARTIAL DB-level phrase exclusion, confirmed against the live disposable
// instance (not merely reasoned about): `title: { _nistarts_with: q,
// _niends_with: q }` is added as a sibling of the `_and` token clauses,
// which excludes every tier-1 (exact) and tier-2 (prefix) phrase match --
// true complements, same as the other three tiers already rely on -- for
// FREE, before the row is even fetched. This was verified directly: a
// 4-row fixture (`verify-filter2.mjs`, run against this disposable
// instance) confirmed a prefix-phrase row ("Healing Potion Prefix") and a
// suffix-phrase row ("Ends with Healing Potion") were excluded by this
// filter, while a genuine word-order-only row ("A Potion of Healing
// Ends") passed it -- the filter never excludes a true word-order match,
// only tier-1/2-shaped phrase matches.
//
// What this filter CANNOT exclude: a MIDDLE occurrence of the phrase
// (neither a prefix nor a suffix -- e.g. "Old Healing Potion Set" visibly
// contains "healing potion" in the middle, confirmed admitted by this
// exact filter in the same live verification run). Excluding that would
// require a case-insensitive "not contains," which this Directus version
// genuinely does not have: confirmed, via this live disposable instance's
// own GraphQL schema introspection (`{ __type(name:
// "string_filter_operators") { inputFields { name } } }`), that v11.12.0's
// string operator set is exactly `_eq _neq _contains _icontains _ncontains
// _starts_with _nstarts_with _istarts_with _nistarts_with _ends_with
// _nends_with _iends_with _niends_with _in _nin _null _nnull _empty
// _nempty` -- no case-insensitive "not contains" exists at all
// (`_ncontains` IS valid, but is case-SENSITIVE, confirmed empirically: it
// did not exclude a same-text row typed in a different case). This is a
// genuine Directus capability gap, not an assumption -- the same "if
// existing facilities genuinely cannot support that, report the concrete
// limitation" situation the era-truncation bound (MAX_ERAS_PER_WORLD)
// above already accepts for an analogous reason.
//
// The remaining gap is closed the same way as before for this narrower
// residual case: fetch a GENEROUS, EXPLICIT, bounded TOKEN_TIER_FETCH_CAP
// of (already partially DB-filtered) rows, then exclude any row that is
// STILL a phrase match -- checked directly in application code, the same
// `includes(trimmedQuery)` check `matchRank` itself uses -- before taking
// the first TIER_CAP of what remains.
//
// This is NOT a mathematical proof of completeness (unlike tiers 1-3's DB-
// level mutual exclusion): a CONCRETE adversarial case has been
// constructed and demonstrated (see
// "searchWorld -- word-order-independent matching (4th tier)" ->
// "a flood of more than TOKEN_TIER_FETCH_CAP middle-phrase matches..." in
// tests/server/utils/world-search.test.ts) where more than
// TOKEN_TIER_FETCH_CAP same-type rows all contain the full phrase in the
// MIDDLE of their title, and all sort (by title, ascending) before the one
// genuine word-order-only match: the fetch is entirely consumed by rows
// that are excluded afterward, and the genuine match is never fetched at
// all, so it is absent from the response. UNLIKE the first version of this
// gap, this is NOT silent: `fetchTieredTitleMatches` over-fetches by one
// row past TOKEN_TIER_FETCH_CAP purely to detect this exact condition
// (same probe-row technique MAX_ERAS_PER_WORLD already uses), and the
// affected type is raised through the existing `partialFailures` channel
// -- see `tokenTierTruncated` below and its three call sites
// (searchLegacyEntities/searchMaps/searchTimelinesAndEvents). This is a
// DOCUMENTED RELEASE LIMITATION, not something an owner has signed off on
// as acceptable, and not a hypothetical: it requires an adversarial volume
// of near-duplicate titles sharing the exact two-plus-token phrase in the
// middle of their title, which is an unlikely real-world authoring
// pattern, but it is real and demonstrated. The cap is NOT increased and
// unbounded pagination is NOT introduced to chase a complete fix for this
// remaining, narrower case -- recovering the specific missing row would
// require one of those two, which stays out of scope.
const TOKEN_TIER_FETCH_CAP = TIER_CAP * 20

function tokenTierExclusionFilter(q: string) {
  return { _nistarts_with: q, _niends_with: q }
}

function allTokensTitleFilter(tokens: string[]) {
  return { _and: tokens.map((token) => ({ title: { _icontains: token } })) }
}

interface TieredTitleMatches<T> {
  rows: T[]
  // True only when the 4th tier's own bounded fetch came back AT the
  // (over-)fetch limit -- i.e. there may be MORE token-matching rows this
  // request never even saw, not merely that more than TIER_CAP of them
  // were found. Mirrors `searchTimelinesAndEvents`'s own era-truncation
  // detection one row below exactly: fetch one row PAST
  // TOKEN_TIER_FETCH_CAP purely to detect truncation, never processed as
  // data, so the signal is exact (no off-by-one false positive at exactly
  // TOKEN_TIER_FETCH_CAP real matches) rather than a guess from hitting
  // the cap itself.
  tokenTierTruncated: boolean
}

async function fetchTieredTitleMatches<T extends { title: string }>(
  collection: string,
  baseFilter: Record<string, unknown>,
  q: string,
  fields: string
): Promise<TieredTitleMatches<T>> {
  const [exactRows, prefixRows, containsRows] = await Promise.all([
    fetchDirectusRows<T>(collection, { ...baseFilter, title: exactTitleFilter(q) }, fields, TIER_CAP, 'title'),
    fetchDirectusRows<T>(collection, { ...baseFilter, title: prefixExcludingExactTitleFilter(q) }, fields, TIER_CAP, 'title'),
    fetchDirectusRows<T>(collection, { ...baseFilter, title: containsExcludingPrefixTitleFilter(q) }, fields, TIER_CAP, 'title')
  ])

  const phraseTierRows = [...exactRows, ...prefixRows, ...containsRows]

  // A single-token query has nothing this 4th tier could ever find beyond
  // what the contains-phrase tier above already fetches (one token IS
  // the whole phrase) -- see matchRank's own identical
  // `queryTokens.length < 2` short-circuit. Skipping the query entirely
  // for that case, rather than issuing one that could only ever return
  // rows already fetched above, keeps a single-word search at today's
  // three requests per type, not four.
  const queryTokens = Array.from(new Set(tokenizeSearchText(q))).slice(0, MAX_QUERY_TOKENS)
  if (queryTokens.length < 2) return { rows: phraseTierRows, tokenTierTruncated: false }

  // Fetch one row PAST TOKEN_TIER_FETCH_CAP purely to detect truncation --
  // this is NOT raising the cap (TIER_CAP of actual word-order-tier
  // results is still the most this function ever returns from this
  // tier); it is the same probe-row technique MAX_ERAS_PER_WORLD already
  // uses, applied here so a caller can raise a conservative "this type's
  // word-order matches may be incomplete" signal instead of silently
  // guessing from the fetch size alone.
  const tokenTierRows = await fetchDirectusRows<T>(
    collection,
    { ...baseFilter, title: tokenTierExclusionFilter(q), ...allTokensTitleFilter(queryTokens) },
    fields,
    TOKEN_TIER_FETCH_CAP + 1,
    'title'
  )
  const tokenTierTruncated = tokenTierRows.length > TOKEN_TIER_FETCH_CAP
  const boundedTokenTierRows = tokenTierTruncated ? tokenTierRows.slice(0, TOKEN_TIER_FETCH_CAP) : tokenTierRows

  const trimmedQuery = q.trim().toLowerCase()
  const newTokenTierRows = boundedTokenTierRows
    .filter((row) => !String(row.title || '').trim().toLowerCase().includes(trimmedQuery))
    .slice(0, TIER_CAP)

  return { rows: [...phraseTierRows, ...newTokenTierRows], tokenTierTruncated }
}

// Discovery step for `searchLegacyEntities` below: ONE cheap
// `aggregate`/`groupBy` query finds every DISTINCT `entity_type` value
// with at least one READABLE `_icontains` match (the broadest of the
// three tiers above, a superset of the other two -- so "no icontains
// match" correctly implies "no match in any tier"). This is what bounds
// the per-type fan-out below by this World's own authored TYPE
// VOCABULARY, never by row/data volume: a World with thousands of
// homebrew Locations still produces exactly one 'location' fan-out, not
// thousands, and an entity_type outside the known LEGACY_TYPE_MAP
// vocabulary (anything classified as the 'entity' fallback) is still
// discovered correctly, since this groups by the RAW column value, not
// by anything this module has to enumerate in advance.
// Discovery's own match clause must stay a superset of EVERY tier
// `fetchTieredTitleMatches` can fetch below, word-order tier included --
// otherwise a type whose ONLY match is a word-order one would never be
// discovered, and `searchLegacyEntities` would silently fan out to zero
// types for it. Wrapped in a top-level `_and: [{ _or: [...] }]` (never a
// bare top-level `_or`) specifically because `baseFilter` already owns
// its OWN top-level `_or` key (the visibility predicate,
// buildReadableVisibilityFilter) -- a bare `_or` sibling here would spread
// OVER that key (`{...baseFilter, _or: [...]}` silently drops
// baseFilter's own `_or` entry; same-named object-spread keys, last one
// wins) and remove the visibility scoping entirely. `_and` never
// collides: baseFilter is confirmed to carry no top-level `_and` of its
// own (see buildReadableVisibilityFilter's header).
function discoveryMatchFilter(q: string, queryTokens: string[]) {
  const phraseClause = { title: { _icontains: q } }
  if (queryTokens.length < 2) return phraseClause

  const tokensClause = { _and: queryTokens.map((token) => ({ title: { _icontains: token } })) }
  return { _and: [{ _or: [phraseClause, tokensClause] }] }
}

async function discoverMatchingEntityTypes(baseFilter: Record<string, unknown>, q: string): Promise<string[]> {
  const queryTokens = Array.from(new Set(tokenizeSearchText(q))).slice(0, MAX_QUERY_TOKENS)

  const res = (await directusServiceRequest('/items/entities', {
    method: 'GET',
    query: {
      filter: { ...baseFilter, ...discoveryMatchFilter(q, queryTokens) },
      aggregate: { count: 'id' },
      groupBy: ['entity_type']
    }
  })) as DirectusListResponse<EntityTypeCountRow>

  const rows = Array.isArray(res?.data) ? res.data : []
  return rows.map((row) => String(row.entity_type || '').trim()).filter(Boolean)
}

interface LegacyEntitySearchRow {
  id: string | number
  title: string
  slug: string
  entity_type: string
  summary: string | null
  image: unknown
  world_id: string | number
  visibility: unknown
  owner_account_id?: string | null
}

async function searchLegacyEntities(worldId: string | number, principal: Principal, q: string): Promise<SourceResult> {
  // The visibility predicate is applied AT THE DATABASE LEVEL, before any
  // tier's own row cap -- `buildReadableVisibilityFilter` is the
  // Directus-filter twin of `mayReadRecord` (record-visibility.ts, with
  // its own equivalence test suite). This is what actually fixes "an
  // inaccessible row crowds an accessible match out of a bounded query":
  // the cap now only ever consumes rows this principal could read in the
  // first place. `mayReadRecord` is still called on every row below --
  // this DB filter is a bounding PRE-filter, never the sole authority.
  const worldFilter = { world_id: { _eq: worldId } }
  const visibilityFilter = buildReadableVisibilityFilter(principal, worldId)
  const baseFilter = visibilityFilter ? { ...worldFilter, ...visibilityFilter } : worldFilter

  // Per-TYPE-scoped fan-out (§item 1 of the final correctness pass): a
  // query capped per SOURCE (the prior design) cannot guarantee a type's
  // own top-5 survives when a DIFFERENT type has more than enough rows to
  // fill the entire shared cap by itself -- proven by construction (a
  // type with enough alphabetically-earlier rows can crowd every other
  // type out of any global title-sorted cap, no matter how generous).
  // Scoping each of the three tiers by `entity_type` as well closes this:
  // every type gets its OWN cap, so types never compete for one budget.
  // Bounded on request count by `discoverMatchingEntityTypes` (ONE query)
  // finding the finite, small set of types that have any match at all --
  // never by a hardcoded type list, and never by row volume.
  const fields = 'id,title,slug,world_id,entity_type,summary,visibility,owner_account_id,image'
  const matchingTypes = await discoverMatchingEntityTypes(baseFilter, q)
  const resultsPerType = await Promise.all(
    matchingTypes.map((entityType) =>
      fetchTieredTitleMatches<LegacyEntitySearchRow>(
        'entities',
        { ...baseFilter, entity_type: { _eq: entityType } },
        q,
        fields
      ).then((result) => ({ entityType, ...result }))
    )
  )
  const rows = resultsPerType.flatMap((result) => result.rows)

  // A type whose OWN word-order tier hit TOKEN_TIER_FETCH_CAP is reported
  // through `partialTypes` using THIS type's own classification -- never
  // a blanket flag across every discovered type -- so a truncated
  // 'item' search does not make an unrelated, non-truncated 'location'
  // result look incomplete too.
  const partialTypes = resultsPerType
    .filter((result) => result.tokenTierTruncated)
    .map((result) => classifyEntityType(result.entityType))

  const readableRows = rows.filter((row) =>
    mayReadRecord(principal, { worldId: row.world_id, visibility: row.visibility, ownerAccountId: row.owner_account_id })
  )

  // GM-only articles by default pass. A targeted, batched lookup -- this
  // source has no other reason to fetch `block_instances` at all (unlike
  // entities.get.ts/entities/[entityId].get.ts, which already fetch blocks
  // for other reasons) -- scoped to the bounded `readableRows` candidate
  // set (never unbounded) and to `article_override` only (the one block
  // key that can ever carry `data.audience`).
  const readableEntityIds = readableRows.map((row) => row.id).filter(Boolean)
  const articleAudienceByEntityId = new Map<string, unknown>()

  if (readableEntityIds.length) {
    let articleBlocks: Array<{ entity_id: unknown; data?: { audience?: unknown } }> = []

    try {
      const articleBlocksRes = await directusServiceRequest('/items/block_instances', {
        method: 'GET',
        query: {
          filter: { entity_id: { _in: readableEntityIds }, block_key: { _eq: 'article_override' } },
          limit: -1,
          fields: 'entity_id,data'
        }
      })
      articleBlocks = Array.isArray((articleBlocksRes as { data?: unknown })?.data)
        ? (articleBlocksRes as { data: Array<{ entity_id: unknown; data?: { audience?: unknown } }> }).data
        : []
    } catch {
      articleBlocks = []
    }

    for (const block of articleBlocks) {
      articleAudienceByEntityId.set(String(block.entity_id), block.data?.audience)
    }
  }

  const candidates: RankedSearchCandidate[] = []
  for (const row of readableRows) {
    if (!mayReadWorldArticle(principal, row.world_id, row.entity_type, [
      { block_key: 'article_override', data: { audience: articleAudienceByEntityId.get(String(row.id)) } }
    ])) continue

    const rank = matchRank(q, row.title)
    if (rank === null) continue

    const type = classifyEntityType(row.entity_type)
    const imageUrl = resolveLegacyOrFluffImageUrl(row, [])

    candidates.push({
      __rank: rank,
      ref: { kind: 'row', collection: 'entities', id: String(row.id) },
      type,
      title: row.title,
      sourceLabel: legacySourceLabel(type),
      summary: cleanShortText(row.summary),
      thumbnailUrl: imageUrl,
      customized: undefined
    })
  }

  return { candidates, partialTypes }
}

interface MapSearchRow {
  id: string | number
  title: string
  slug: string
  image_file: unknown
  visibility: unknown
}

function mapImageUrl(row: MapSearchRow): string | null {
  const image = row.image_file
  const fileId = typeof image === 'object' && image ? (image as any).id : image
  return fileId ? `/api/assets/${fileId}` : null
}

// READ-VISIBILITY POLICY pass: `maps` now carries a `visibility` column
// (GM-only map/layer visibility, server/utils/map-visibility.ts) -- the
// prior "World-membership alone is this source's complete pre-filter"
// conclusion is stale. Same DB-filter-pre-filter + per-row `mayReadRecord`
// re-check pattern as searchLegacyEntities/searchTimelinesAndEvents above:
// the DB filter bounds the tiered query so an unreadable map never crowds
// a readable one out of the cap, and `mayReadRecord` is still the final
// authority per row.
async function searchMaps(worldId: string | number, principal: Principal, q: string): Promise<SourceResult> {
  const worldFilter = { world: { _eq: worldId } }
  // NOT buildReadableVisibilityFilter -- that helper's private+owned
  // clause references `owner_account_id`, a column `maps` does not have.
  // See buildMapReadableVisibilityFilter's own header.
  const visibilityFilter = buildMapReadableVisibilityFilter(principal, worldId)
  const baseFilter = visibilityFilter ? { ...worldFilter, ...visibilityFilter } : worldFilter

  const { rows, tokenTierTruncated } = await fetchTieredTitleMatches<MapSearchRow>(
    'maps',
    baseFilter,
    q,
    'id,title,slug,image_file,image_file.id,visibility'
  )

  const candidates: RankedSearchCandidate[] = []
  for (const row of rows) {
    if (!mayReadRecord(principal, { worldId, visibility: row.visibility })) continue

    const rank = matchRank(q, row.title)
    if (rank === null) continue

    candidates.push({
      __rank: rank,
      ref: { kind: 'row', collection: 'maps', id: String(row.id) },
      type: 'map',
      title: row.title,
      sourceLabel: 'Map',
      summary: '',
      thumbnailUrl: mapImageUrl(row)
    })
  }

  return { candidates, partialTypes: tokenTierTruncated ? ['map'] : [] }
}

interface EraSearchRow {
  id: string | number
  name: string
  slug: string
  visibility: unknown
}

interface EventSearchRow {
  id: string | number
  title: string
  era: string | number
  summary: string | null
  visibility: unknown
}

function worldSlugPrefix(worldId: string | number): string {
  return `w${worldId}-`
}

// Timelines (`eras`) and their Events, both -- one `eras` query (world-
// scoped by the SAME `w<id>-` slug-prefix convention timelines/index.get.ts
// already uses, since `eras` carries no `world_id` column) feeds both the
// Timeline results below AND the readable-era-id set Events are filtered
// against, so a private era's events are excluded even before their OWN
// visibility is checked -- "prevent related records from exposing an
// unreadable parent," the same rule timelines/[timelineId].get.ts already
// applies.
// Eras are not put through `fetchTieredTitleMatches`'s own title-tier
// split: this read's job is not only "find Timeline results" but also
// "produce the readable-era-id set Events are scoped against" -- it
// needs every READABLE era regardless of whether its name matches `q` at
// all, so a title filter at this layer would incorrectly narrow the
// events-scoping set too, not just the Timeline-type results. The
// visibility predicate IS applied at the DB level (same
// `buildReadableVisibilityFilter` twin of `mayReadRecord`, re-checked
// per row below) so this read's own bound only ever consumes readable
// rows. `MAX_ERAS_PER_WORLD` is a deliberately generous, explicitly
// documented finite bound (never `-1`) rather than a tiered query: unlike
// entities/items (which can scale into the thousands via bulk 5etools
// imports), a World's own Timelines are a human-curated, GM-authored
// structure -- hundreds of distinct eras in one World is not a realistic
// shape this feature needs to optimize for.
//
// This bound cannot be upgraded to a relational/deep Directus filter
// (e.g. scoping Events directly off a parent-era visibility predicate
// instead of enumerating readable era ids first) -- confirmed, not
// assumed: the `eras`/`events` collections do not exist AT ALL on the
// disposable verification instance this pass's queries were run against,
// and no schema-provisioning script for either one exists anywhere in
// this repo's `scripts/directus/*.mjs`/shell scripts, so whether
// `events.era` is even configured as a real Directus M2O relation (which
// deep filtering requires) is NOT verifiable in this environment. Per
// this task's own instruction ("if existing facilities genuinely cannot
// support that, report the concrete limitation and visibly mark
// incomplete results"), the fix below is TRUNCATION DETECTION, not a
// silent cap: the query asks for one row PAST the cap, and if it gets
// one, both `timeline` and `timeline_event` are reported through the
// EXISTING `partialFailures` channel (already a visible UI banner, see
// WorldSearchResultsList.vue) -- a World with more than
// `MAX_ERAS_PER_WORLD` readable eras gets a visibly incomplete Timeline
// section, never a falsely-complete empty-looking one.
const MAX_ERAS_PER_WORLD = 500

async function searchTimelinesAndEvents(worldId: string | number, principal: Principal, q: string): Promise<SourceResult> {
  const prefix = worldSlugPrefix(worldId)
  const eraWorldFilter = { slug: { _starts_with: prefix } }
  const eraVisibilityFilter = buildReadableVisibilityFilter(principal, worldId)
  const eraBaseFilter = eraVisibilityFilter ? { ...eraWorldFilter, ...eraVisibilityFilter } : eraWorldFilter

  // Fetch one row PAST the cap purely to detect truncation -- never
  // processed as data (sliced back off immediately below).
  const fetchedEras = await fetchDirectusRows<EraSearchRow>(
    'eras',
    eraBaseFilter,
    'id,name,slug,visibility',
    MAX_ERAS_PER_WORLD + 1
  )
  const erasTruncated = fetchedEras.length > MAX_ERAS_PER_WORLD
  const allEras = erasTruncated ? fetchedEras.slice(0, MAX_ERAS_PER_WORLD) : fetchedEras

  // `mayReadRecord` is still the final authority -- the DB filter above
  // is a bounding pre-filter (same reasoning as every other source here),
  // never trusted alone.
  const readableEras = allEras.filter((era) => mayReadRecord(principal, { worldId, visibility: era.visibility }))
  const readableEraIds = readableEras.map((era) => String(era.id))

  const candidates: RankedSearchCandidate[] = []
  const partialTypes: WorldSearchResultType[] = erasTruncated ? ['timeline', 'timeline_event'] : []

  for (const era of readableEras) {
    const rank = matchRank(q, era.name)
    if (rank === null) continue

    candidates.push({
      __rank: rank,
      ref: { kind: 'row', collection: 'eras', id: String(era.id) },
      type: 'timeline',
      title: era.name,
      sourceLabel: 'Timeline',
      summary: '',
      thumbnailUrl: null
    })
  }

  if (!readableEraIds.length) return { candidates, partialTypes }

  // Events DO have their own `visibility` column (distinct from their
  // parent era's), so the same DB-level `buildReadableVisibilityFilter`
  // twin applies here too, merged with the `era: { _in: readableEraIds }`
  // scoping -- a private event under an otherwise-readable era is
  // excluded by this clause, not only by the per-row `mayReadRecord`
  // re-check below. Note `readableEraIds` already reflects the
  // truncation slice above, so Events are only ever scoped against the
  // eras this request actually kept -- consistent with the
  // `partialTypes` flag raised for this same reason.
  const eventVisibilityFilter = buildReadableVisibilityFilter(principal, worldId)
  const eventBaseFilter = eventVisibilityFilter
    ? { era: { _in: readableEraIds }, ...eventVisibilityFilter }
    : { era: { _in: readableEraIds } }

  const { rows: eventRows, tokenTierTruncated: eventsTokenTierTruncated } = await fetchTieredTitleMatches<EventSearchRow>(
    'events',
    eventBaseFilter,
    q,
    'id,title,era,summary,visibility'
  )
  // Merge with the era-truncation flag above rather than overwrite it --
  // either reason ('timeline' is already incomplete because an era itself
  // was cut off, or 'timeline_event' specifically because ITS OWN
  // word-order tier hit TOKEN_TIER_FETCH_CAP) must still surface.
  if (eventsTokenTierTruncated && !partialTypes.includes('timeline_event')) partialTypes.push('timeline_event')
  const eraById = new Map(readableEras.map((era) => [String(era.id), era]))

  for (const eventRow of eventRows) {
    if (!mayReadRecord(principal, { worldId, visibility: eventRow.visibility })) continue

    const rank = matchRank(q, eventRow.title)
    if (rank === null) continue

    const era = eraById.get(String(eventRow.era))

    candidates.push({
      __rank: rank,
      ref: { kind: 'row', collection: 'events', id: String(eventRow.id), parentId: String(eventRow.era) },
      type: 'timeline_event',
      title: eventRow.title,
      sourceLabel: era ? `Timeline Event — ${era.name}` : 'Timeline Event',
      summary: cleanShortText(eventRow.summary),
      thumbnailUrl: null
    })
  }

  return { candidates, partialTypes }
}

// Catalogue content (species/class/item/spell/feat) -- the one source
// kind with no Directus row to push a server-side filter into (§4.2's own
// correction). `getCatalogueBackedEntityRows` is called ONCE for every
// wanted type together (request-local reuse, §4.1) -- it already resolves
// the World's bound/effective content a single time internally and
// dispatches per entityType from that one resolution, not once per type.
const CATALOGUE_ENTITY_TYPES: CatalogueResultType[] = ['species', 'class', 'item', 'spell', 'feat']

async function searchCatalogueEntities(worldId: string | number, q: string): Promise<SourceResult> {
  const rows = await getCatalogueBackedEntityRows(worldId, CATALOGUE_ENTITY_TYPES)

  const candidates: RankedSearchCandidate[] = []
  for (const row of rows) {
    const rank = matchRank(q, row.title)
    if (rank === null) continue

    const type = classifyEntityType(row.entity_type) as WorldSearchResultType
    const { summary, articleText, overviewText, coreText } = buildCollectionTextFields(row, row.blocks)
    const teaser = cleanShortText(summary || articleText || overviewText || coreText)

    const imageUrl = resolveDerivedImageUrl(row.effectiveImageOverride, () => resolveLegacyOrFluffImageUrl(row, row.blocks))

    candidates.push({
      __rank: rank,
      ref: { kind: 'catalogue', packageId: row.packageId || '', entityType: type as CatalogueResultType, slug: row.slug },
      type,
      title: row.title,
      sourceLabel: titleCase(type),
      summary: teaser,
      thumbnailUrl: imageUrl,
      customized: row.customized
    })
  }

  return { candidates }
}

// Enemies -- the one catalogue category with its own bespoke
// statblock/actions shape (§2.2's documented, pre-existing inconsistency:
// `getCatalogueBackedEnemyRows` never applies effective-content
// shadowing, flag or no flag). Surfaced through search exactly as it
// already is in the Enemies browser, not silently "fixed" here as a side
// effect of adding search (per the plan's own §6 item 3).
async function searchCatalogueEnemies(worldId: string | number, q: string): Promise<SourceResult> {
  const rows = await getCatalogueBackedEnemyRows(worldId)

  const candidates: RankedSearchCandidate[] = []
  for (const row of rows) {
    const rank = matchRank(q, row.title)
    if (rank === null) continue

    candidates.push({
      __rank: rank,
      ref: { kind: 'catalogue', packageId: row.packageId, entityType: 'enemy', slug: row.slug },
      type: 'enemy',
      title: row.title,
      sourceLabel: 'Enemy',
      summary: cleanShortText(row.summary),
      thumbnailUrl: row.imageUrl
    })
  }

  return { candidates }
}

// Every source's uniform return shape -- `partialTypes` is for a source
// that completed WITHOUT throwing but still knows its own result for one
// or more types is incomplete (today: `searchTimelinesAndEvents`'s era-
// truncation detection, item 2 of the final correctness pass). This is
// deliberately a SEPARATE signal from `affects`/the try/catch below: a
// thrown error means "this type has NO results at all, source never
// finished"; `partialTypes` means "this type has SOME results, but they
// are known-incomplete" -- both land in the same `partialFailures`
// response field (and therefore the same existing UI banner,
// WorldSearchResultsList.vue), because a caller only needs to know
// "don't treat this as exhaustive," not which of the two reasons applies.
type SourceResult = { candidates: RankedSearchCandidate[]; partialTypes?: WorldSearchResultType[] }

// Each source isolated behind its own try/catch (§5.5): one source
// throwing (a malformed bound pack, a transient Directus error) must never
// empty or fail the others. `affects` lists EVERY WorldSearchResultType a
// source's failure actually degrades -- `searchCatalogueEntities` covers
// five types in one request-local resolution (§4.1), so a single throw
// there must report all five, not just one misleadingly specific type.
// `entity`/`timeline` sources can themselves surface several of this
// feature's result types (any legacy entity_type; both timelines AND
// their events) -- `affects` lists every type each source's own result
// building can ever emit, so a reported failure never implies "this
// specific type is fine" when the source that would have produced it
// never ran at all.
const SOURCES: Array<{
  affects: WorldSearchResultType[]
  run: (worldId: string | number, principal: Principal, q: string) => Promise<SourceResult>
}> = [
  { affects: ['character', 'npc', 'background', 'location', 'entity', 'item', 'spell', 'species', 'class', 'feat', 'enemy'], run: (worldId, principal, q) => searchLegacyEntities(worldId, principal, q) },
  { affects: ['map'], run: (worldId, principal, q) => searchMaps(worldId, principal, q) },
  { affects: ['timeline', 'timeline_event'], run: (worldId, principal, q) => searchTimelinesAndEvents(worldId, principal, q) },
  { affects: CATALOGUE_ENTITY_TYPES, run: (worldId, _principal, q) => searchCatalogueEntities(worldId, q) },
  { affects: ['enemy'], run: (worldId, _principal, q) => searchCatalogueEnemies(worldId, q) }
]

export async function searchWorld(worldId: string | number, principal: Principal, rawQuery: string): Promise<WorldSearchResponse> {
  const q = String(rawQuery || '').trim().toLowerCase()

  const allCandidates: RankedSearchCandidate[] = []
  const failedTypes = new Set<WorldSearchResultType>()

  for (const source of SOURCES) {
    try {
      const { candidates, partialTypes } = await source.run(worldId, principal, q)
      allCandidates.push(...candidates)
      for (const type of partialTypes || []) failedTypes.add(type)
    } catch {
      for (const type of source.affects) failedTypes.add(type)
    }
  }

  const partialFailures = Array.from(failedTypes)

  const results = rankAndCapSearchResults(allCandidates)

  return { query: q, results, partialFailures }
}

export const __internal = {
  classifyEntityType,
  cleanShortText
}
