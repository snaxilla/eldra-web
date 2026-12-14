// Media Gallery usage tracking -- shared implementation.
//
// Background: .github/docs/architecture/media-gallery-usage-tracking-trace-and-plan.md
// (the investigation pass that preceded this one) traced every place a
// `directus_files` id can be stored as a reference, found the existing
// pre-delete usage check (`collectWorldFileUsage`, formerly private to
// the delete route) covered only 4 of 10 World-scoped surfaces, and found
// two live correctness bugs: `world_page_presentations` was filtered by
// `world_id` instead of the real `world_key` column, and a failed
// sub-query was silently treated as "no usage found" instead of "unknown"
// (`safeList`'s `catch { return [] }`). Both are fixed here, not
// preserved -- they are corrections to already-shipped behavior, not a
// new restriction invented from nothing (trace doc §0/§8).
//
// This module is the ONE place that answers "is this file referenced,
// and by what" for a World's Media Gallery. It backs three call sites
// (batched Gallery indicators, an on-demand single-file detail endpoint,
// and the pre-delete guard) so none of them can drift into a different
// idea of "used." A future bulk-delete reuses `checkFileUsage` per file,
// exactly like the single-delete route does today.
//
// COST MODEL: one Directus query per surface per call, scoped to the
// whole World (or, for the two unscoped platform/workspace surfaces,
// the whole instance), never one query per file. `checkFilesUsageBatch`
// loads that shared context once, then matches every requested file id
// against it in memory -- the batch Gallery-listing case this is
// actually built for. `checkFileUsage` is the same function with a
// one-element id list; it does not re-query per call site, only per
// invocation (fresh is intentional here -- see FRESHNESS below).
//
// FRESHNESS: no caching, anywhere in this module. Every call re-queries
// Directus. The pre-delete call in particular must never trust an
// earlier Gallery-listing snapshot -- a reference added between the
// Gallery loading and the delete button being pressed must still block
// the delete. This is still not atomic protection (see the delete
// route's own comment): the usage check and the actual file delete are
// two separate, non-transactional requests, so a reference created in
// the gap between this check returning and the delete actually running
// would not be caught. Documented, not solved -- Directus has no
// cross-collection transaction (established precedent: worlds.ts's own
// createWorld, reset-rules-platform.mjs's design notes).
//
// FAIL-CLOSED ON PARTIAL FAILURE: if ANY per-surface query throws, the
// overall result for every file that did not already have a confirmed
// CURRENT reference is `'unknown'`, never silently `'none'` or
// `'history-only'`. A confirmed CURRENT reference from a surface that DID
// succeed still reports `'in-use'` even if an unrelated surface failed --
// a found current reference is a stronger fact than an unrelated outage.
// A confirmed HISTORY-only reference does NOT get this same override: an
// incomplete scan can never be confident enough to call a file
// "history only," since the surface that failed to report might have
// held a current reference this file never got to see -- see the status
// computation in checkFilesUsageBatch, where `anyFailed` is always
// checked before the history-only branch.
//
// CURRENT VS. HISTORY-ONLY (Unified Gallery Pass 2): every surface in
// this module reports a live, current reference (`kind: 'current'`)
// EXCEPT `content_entity_revisions` (`kind: 'history'`), the ONLY
// append-only history surface here. `'history-only'` is reported when
// the scan completed in full, found zero current references, and found
// at least one history reference -- the Gallery then offers deletion
// with an explicit "this will not affect the file itself, only
// restoring an old revision may show missing artwork" acknowledgement
// (`index.delete.ts`'s `acknowledgeHistoryOnly`). A file with ANY current
// reference is never offered that path, no matter how much history also
// references it.
//
// PRIVACY: a reference is detected and counted (and blocks deletion)
// even when the caller cannot read its details. `places[].label` is the
// literal string `'Protected reference'` and `protected: true` whenever
// the caller lacks read access to the underlying record -- entity/block
// references respect the SAME `mayReadRecord` policy used everywhere
// else in this codebase for record-level visibility; World Banner/
// sidebar image and per-page backgrounds (gated by `world.settings.edit`
// on write, see index.patch.ts/presentation/[pageKey].post.ts) are
// labelled generically for a caller who only holds `world.entity.edit`
// (Worldbuilder role) and not `world.settings.edit` (GM/Owner only); the
// two unscoped surfaces (Content Workspace overrides, the platform
// `app_settings` background) are ALWAYS generic, by design (trace doc
// §4) -- confirming "referenced somewhere" reveals nothing about another
// World's or the platform's content, but naming it would.
//
// No internal record id is ever included in a client-facing usage
// result -- see `toClientPlace` at each call site. `UsagePlace.recordId`
// here exists only for server-side dedup-by-place and is never returned.

import { directusServiceRequest } from './directus'
import { can, type Principal } from './authorization'
import { mayReadRecord } from './record-visibility'
import { CONTENT_ENTITY_REVISIONS_COLLECTION, CONTENT_WORKSPACE_ENTITIES_COLLECTION } from './content-workspaces'
import { ContentWorkspaceSchemaError, withWorkspaceSchema } from './content-workspace-schema'

// Unified Gallery Pass 2 (current vs. history-only usage) -- `kind`
// distinguishes a LIVE reference (the image is actually used by
// something a GM would see/render today) from a HISTORY-only one (the
// image is mentioned only inside append-only revision history --
// `content_entity_revisions.diff`/`.snapshot`, the ONLY surface this
// module treats as history; every other surface is a live row by
// construction, never a historical copy). A file with ONLY history
// references is safe to delete with the owner's explicit acknowledgement
// (restoring an old revision may then show missing artwork -- the
// revision row itself is never touched); a file with ANY current
// reference is never offered that path, regardless of how much history
// also references it.
export type UsagePlaceKind = 'current' | 'history'

export type UsagePlace = {
  surface: string
  recordId: string
  label: string
  protected: boolean
  kind: UsagePlaceKind
}

// 'history-only' is reported ONLY when the scan actually completed
// (every surface `ok: true`) and found zero CURRENT references -- never
// as a best-effort guess from a partial scan. An incomplete scan with
// only history matches so far still reports 'unknown', exactly like an
// incomplete scan with zero matches so far -- see the status computation
// in checkFilesUsageBatch below, where the `anyFailed` check always
// precedes the history-only branch.
export type FileUsageStatus = 'in-use' | 'history-only' | 'none' | 'unknown'

// Production acceptance follow-up -- "usage could not be fully verified"
// was reaching the owner with zero detail on WHICH of the ~10 scanned
// surfaces actually failed or why, collapsing "a genuinely incomplete
// scan" and "the client's own request never completed" into the exact
// same opaque message. `diagnostics.failedSurfaces` (friendly names only,
// e.g. "Content Workspace overrides" -- never a raw error message, a
// collection name, a record id, or anything from the error's own body)
// is attached whenever `status` is 'unknown', so the Gallery can show
// something actionable, and so a server log line (see
// collectSurfaceFailures's own call site in checkFilesUsageBatch) is
// enough to diagnose a stuck World from outside a browser, without
// needing production credentials to reproduce it.
export type FileUsageResult = {
  status: FileUsageStatus
  places: UsagePlace[]
  diagnostics?: { failedSurfaces: string[] }
}

// Coarse, content-agnostic categories for a failed surface query -- never
// the raw Directus error body (which can carry collection/field detail
// not meant for a client, even an authorized one). Distinguishes the
// classes of failure the owner asked to be told apart: a real
// request/permission problem (forbidden/not-found/server-error/network)
// versus the scan's own explicit pagination bound being hit (genuinely
// too much data to finish in one check, not a request failure at all).
export type UsageFailureCategory = 'forbidden' | 'not-found' | 'server-error' | 'network' | 'scan-incomplete' | 'unknown'

function classifyUsageError(error: unknown): UsageFailureCategory {
  const e = error as { statusCode?: number; status?: number; response?: { status?: number } } | null
  const status = e?.statusCode ?? e?.status ?? e?.response?.status ?? null

  if (status === 403) return 'forbidden'
  if (status === 404) return 'not-found'
  if (typeof status === 'number' && status >= 500) return 'server-error'
  if (status === null || status === undefined) return 'network'
  return 'unknown'
}

type ListOutcome =
  | { ok: true; data: any[] }
  | { ok: false; data: never[]; category: UsageFailureCategory }
type OneOutcome =
  | { ok: true; data: any | null }
  | { ok: false; data: null; category: UsageFailureCategory }

// Real offset/limit pagination, not `limit: -1`. Directus interprets
// `-1` as "no limit" only when the instance's own `QUERY_LIMIT_MAX`
// environment variable is unset/`-1` -- an operator-configured cap
// (Directus's own documented escape hatch for exactly this "someone
// requests everything" case) would otherwise silently truncate a
// `limit: -1` request with NO error and NO signal that fewer rows came
// back than actually exist. This module cannot inspect that setting
// (there is no API for it, and it is deployment configuration, not
// something `directusServiceRequest` exposes) and must not assume
// either value -- so it paginates explicitly instead, with its own
// known page size, and treats "a full page came back AND the scan
// bound was reached" as an INCOMPLETE scan (`ok: false`), never a
// confident "that was everything."
export const SCAN_PAGE_SIZE = 500

// Caps a single surface at SCAN_PAGE_SIZE * SCAN_MAX_PAGES rows (100,000
// at the values above) per usage check. This is a circuit breaker
// against unbounded work on a pathological World, not an expected
// outcome -- every surface here is scoped to one World (or, for the two
// genuinely unscoped surfaces, is append-only platform history), and
// hitting this bound in practice would itself be a signal worth
// investigating. If it IS hit, the surface reports `ok: false`
// (incomplete), which this module's own fail-closed rule turns into
// `'unknown'`, never a silently truncated `'none'`.
const SCAN_MAX_PAGES = 200

// `sort` by the primary key -- every collection this module queries uses
// a plain `id` primary key (confirmed per-collection: entities, maps,
// map_pins, scene_layer_objects, eras, events, content_workspace_entities,
// content_entity_revisions all declare/write a literal `id` column) --
// so pagination is deterministic (a stable total order across pages)
// rather than relying on Directus's unspecified default ordering, which
// is not guaranteed stable across requests.
async function safeList(path: string, query: Record<string, unknown>): Promise<ListOutcome> {
  const rows: any[] = []

  try {
    for (let page = 0; page < SCAN_MAX_PAGES; page++) {
      const res: any = await directusServiceRequest(path, {
        method: 'GET',
        query: { ...query, sort: 'id', limit: SCAN_PAGE_SIZE, offset: page * SCAN_PAGE_SIZE }
      })

      const data = Array.isArray(res?.data) ? res.data : []
      rows.push(...data)

      if (data.length < SCAN_PAGE_SIZE) return { ok: true, data: rows }

      if (page === SCAN_MAX_PAGES - 1) {
        // Still a full page at the last allowed page -- there may be
        // MORE rows beyond it. Incomplete, not "done."
        return { ok: false, data: [] as never[], category: 'scan-incomplete' }
      }
    }

    return { ok: true, data: rows }
  } catch (error) {
    return { ok: false, data: [] as never[], category: classifyUsageError(error) }
  }
}

async function safeOne(path: string, query: Record<string, unknown>): Promise<OneOutcome> {
  try {
    const res: any = await directusServiceRequest(path, { method: 'GET', query })
    return { ok: true, data: res?.data ?? null }
  } catch (error) {
    return { ok: false, data: null, category: classifyUsageError(error) }
  }
}

const RELATIVE_ASSET_PATH_PREFIX = '/api/assets/'

// A future canonical public origin, IF this deployment ever configures
// one. None exists today -- confirmed: nuxt.config.ts's
// `runtimeConfig.public` has no `siteUrl`/`appUrl` key, and no
// `NUXT_PUBLIC_SITE_URL`/`APP_URL`/`ORIGIN` env var appears anywhere in
// this repo's source, scripts, or Dockerfile. `DIRECTUS_URL` is NOT a
// substitute -- `/api/assets/` is this Nuxt app's OWN route, which does
// not exist on Directus's own origin at all. Reading from the
// environment (rather than hardcoding) means a future configured origin
// activates this automatically, with no code change here -- but today
// this always returns an empty list, which is the point: zero absolute
// origins are trusted by default.
function verifiedLocalOrigins(): string[] {
  const configured = String(process.env.NUXT_PUBLIC_SITE_URL || '').trim().replace(/\/$/, '')
  return configured ? [configured] : []
}

function isIdentifierBoundary(char: string | undefined): boolean {
  return char === undefined || !/[a-zA-Z0-9-]/.test(char)
}

// Recognizes THIS app's own asset-proxy reference to `fileId` inside an
// arbitrary string (a rich-text/Markdown body, an Image Overlay's
// `imageUrl`, etc.) -- never a loose "does this UUID appear anywhere"
// scan. Two, and only two, forms count:
//
//   1. The RELATIVE form, `/api/assets/{id}` (optionally followed by a
//      `?query` string), wherever it appears as a URL in its own right
//      -- this is the only form the app itself ever generates
//      (media.get.ts's `assetUrl`/EldraRichTextEditor.vue's
//      `insertImageFromMedia` both always write a bare relative path).
//   2. The ABSOLUTE form, `{origin}/api/assets/{id}`, but ONLY against a
//      verified local origin (see verifiedLocalOrigins above).
//
// Specifically EXCLUDED: `https://foreign.example/api/assets/{id}` --
// a boundary-safe substring match on the path alone would still match
// this, which is exactly wrong: a foreign site's path merely resembling
// this app's own route must never count as a local reference. Detected
// by checking what immediately precedes the match for a `://host`
// sequence with no intervening whitespace/quote/bracket (i.e. "this is
// the path component of SOME absolute URL") -- if so, it counts only
// when that preceding origin is a verified local one.
// Exported for direct unit testing of the URL-identity logic in
// isolation (query strings, encoded forms, UUID-prefix collisions,
// foreign-origin exclusion) -- see tests/server/utils/media-usage.test.ts's
// own "URL identity" describe block -- rather than only exercising it
// indirectly through a full checkFileUsage call.
export function stringContainsAssetReference(value: string, fileId: string): boolean {
  const needle = `${RELATIVE_ASSET_PATH_PREFIX}${fileId}`
  const origins = verifiedLocalOrigins()
  let fromIndex = 0

  while (true) {
    const index = value.indexOf(needle, fromIndex)
    if (index === -1) return false

    if (!isIdentifierBoundary(value[index + needle.length])) {
      fromIndex = index + 1
      continue
    }

    const preceding = value.slice(0, index)
    const absoluteUrlMatch = preceding.match(/:\/\/[^\s"'()<>]*$/)

    if (!absoluteUrlMatch) return true // relative form -- always trusted
    if (origins.some((origin) => preceding.endsWith(origin))) return true // verified absolute origin

    fromIndex = index + 1 // path component of an UNVERIFIED absolute URL -- keep scanning past it
  }
}

function stringReferencesFile(value: string, fileId: string): boolean {
  return value === fileId || stringContainsAssetReference(value, fileId)
}

// Generic deep scan over an arbitrary JSON value, used for every jsonb
// surface in this module (`block_instances.data`, `scene_layer_objects.
// properties`, `content_workspace_entities.authored_presentation`). Two
// ways a leaf can reference a file: the leaf IS the file id (covers a
// bare `imageFileId`/`fileId` key, and a `PortableAssetRef` like
// `{kind:'media', fileId}` -- the recursion walks into that object and
// compares its `fileId` leaf directly, so no PortableAssetRef-specific
// parsing is needed here), or the leaf is a STRING that CONTAINS an
// `/api/assets/{id}` reference (covers Tiptap-authored HTML/markdown with
// an `<img src="/api/assets/{id}...">` baked into free text -- there is
// no FK or fixed JSON key for this case, so this is the only way to find
// it, per this feature's own instruction to parse supported embedded
// references rather than declaring all rich text untrackable).
function findFileReferencesDeep(value: unknown, fileId: string, path = 'data'): string[] {
  const refs: string[] = []

  if (value === null || value === undefined) return refs

  if (typeof value === 'string') {
    if (stringReferencesFile(value, fileId)) refs.push(path)
    return refs
  }

  if (typeof value === 'number') {
    if (String(value) === fileId) refs.push(path)
    return refs
  }

  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      refs.push(...findFileReferencesDeep(item, fileId, `${path}[${index}]`))
    })
    return refs
  }

  if (typeof value === 'object') {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      refs.push(...findFileReferencesDeep(nested, fileId, `${path}.${key}`))
    }
  }

  return refs
}

// Timeline events store structured metadata as an HTML comment PREPENDED
// to the plain-text `body` column (`<!--eldra:event-meta {...}-->`), not
// a real field -- see server/api/worlds/[id]/timelines/[timelineId].get.ts's
// own `parseEventMeta`, whose regex this mirrors exactly so a future
// change to that serialization format breaks both together, loudly, via
// the pinned unit test, rather than this scan silently stopping to find
// anything. `imageUrl` is rarely actually stored (the read route usually
// DERIVES it from `imageFileId` at render time, never writing it back),
// so this is compared by exact id, not pattern.
function parseEventMetaImageFileId(body: unknown): string | null {
  const raw = String(body || '')
  const match = raw.match(/<!--eldra:event-meta\s+({[\s\S]*?})\s*-->/)
  if (!match?.[1]) return null

  try {
    const parsed = JSON.parse(match[1])
    const imageFileId = String(parsed?.imageFileId || '').trim()
    return imageFileId || null
  } catch {
    return null
  }
}

function dedupePlaces(places: UsagePlace[]): UsagePlace[] {
  const seen = new Set<string>()
  const result: UsagePlace[] = []

  for (const place of places) {
    const key = `${place.surface}:${place.recordId}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(place)
  }

  return result
}

type WorldUsageContext = {
  world: OneOutcome
  pagePresentations: ListOutcome
  entities: ListOutcome
  blocks: ListOutcome
  maps: ListOutcome
  sceneLayerObjects: ListOutcome
  mapPins: ListOutcome
  // Custom Marker Artwork pass -- a World's `world_map_pin_settings` row
  // (Map Pin Configuration pass) can now reference a file as a Marker
  // Style's `artworkFileId`. Tracked here so (1) the Gallery shows it as
  // in-use, and (2) the pre-delete guard blocks deleting artwork a Marker
  // Style still references -- even one not yet applied to any pin, since
  // deleting it out from under the catalog entry would be surprising and
  // is cheap to prevent. This is INDEPENDENT of classifyMapOwnedAsset's
  // own pin-reachability check (map-visibility.ts), which answers a
  // different question (can THIS viewer see a pin using this artwork
  // right now) for the generic asset-serving routes.
  mapPinSettings: ListOutcome
  events: ListOutcome
  contentWorkspace: ListOutcome
  contentEntityRevisions: ListOutcome
  appSettings: OneOutcome
}

// Shared by both Content Workspace surfaces below.
//
// Owner acceptance follow-up #2 -- this used to treat ANY
// `ContentWorkspaceSchemaError` (thrown by `withWorkspaceSchema` for
// EVERY 403, per content-workspace-schema.ts's own observed-behavior
// header: "a collection that does not exist answers 403 FORBIDDEN, on
// both /items/<collection> and /collections/<collection>") as proof the
// collection simply isn't installed on this deployment, reporting
// `ok: true, data: []` ("genuinely nothing to find here"). That
// conflates two states a bare 403 on THIS Directus version cannot tell
// apart: the collection never provisioned (a legal, common "feature not
// installed" state) versus the collection EXISTING but the service token
// lacking item-read permission on it -- CLAUDE.md's own standing
// deployment warning: "Collection schema permission and collection item
// CRUD permission are separate Directus concerns -- creating a
// collection does not by itself guarantee the service account can
// read/write items in it." A silent "nothing found" in the second case
// could let a file still referenced by a Content Workspace override or
// its revision history be deleted.
//
// No cheap API call distinguishes the two cases here (the same header
// comment above also tried the obvious alternative, `/collections/
// <collection>`, and found it answers 403 identically for a missing
// collection on this deployment's Directus version) -- so absence is
// never INFERRED from a 403 for this surface. Every error here,
// including a schema-absence 403, now fails CLOSED exactly like every
// other surface in this module ('forbidden' for the former
// ContentWorkspaceSchemaError case, since the underlying HTTP status was
// always a 403 even though the wrapped error object itself no longer
// carries it). A deployment that genuinely never installed Content
// Workspaces will see this surface as permanently 'unknown' (forcing the
// explicit Retry path, never a silent "no references") -- the deliberate
// trade of Gallery availability for deletion safety when this specific
// ambiguity can't be resolved from here.
//
// This does NOT get the same `safeList` offset/limit pagination as every
// other surface -- `withWorkspaceSchema` wraps ONE Directus call, and
// `safeList` already owns its own `try`; wiring one inside the other
// would need its own helper. Both Content Workspace collections are
// bounded manually here with the SAME page size/bound constants instead.
async function loadWorkspaceSchemaRows(collection: string, query: Record<string, unknown>): Promise<ListOutcome> {
  const rows: any[] = []

  try {
    for (let page = 0; page < SCAN_MAX_PAGES; page++) {
      const res: any = await withWorkspaceSchema(collection, () =>
        directusServiceRequest(`/items/${collection}`, {
          method: 'GET',
          query: { ...query, sort: 'id', limit: SCAN_PAGE_SIZE, offset: page * SCAN_PAGE_SIZE }
        })
      )

      const data = Array.isArray(res?.data) ? res.data : []
      rows.push(...data)

      if (data.length < SCAN_PAGE_SIZE) return { ok: true, data: rows }
      if (page === SCAN_MAX_PAGES - 1) return { ok: false, data: [] as never[], category: 'scan-incomplete' }
    }

    return { ok: true, data: rows }
  } catch (error) {
    if (error instanceof ContentWorkspaceSchemaError) return { ok: false, data: [] as never[], category: 'forbidden' }
    return { ok: false, data: [] as never[], category: classifyUsageError(error) }
  }
}

function loadContentWorkspaceRows(): Promise<ListOutcome> {
  return loadWorkspaceSchemaRows(CONTENT_WORKSPACE_ENTITIES_COLLECTION, {
    filter: { authored_presentation: { _nnull: true } },
    fields: 'id,authored_presentation'
  })
}

// "Drafts and history" -- Content Workspace revisions are append-only
// history rows, genuinely distinct from the live `content_workspace_entities`
// row the surface above scans: `diff` (every autosave/checkpoint/publish/
// revert/disable/adopt/slug-change event; required on every row) and
// `snapshot` (a full `authoredPresentation` copy, only on `checkpoint`
// events) can each independently carry a `PortableAssetRef` for the
// `image` path, with its own `fileId` -- confirmed: content-workspace-
// entities.ts's `diffOverrides`-produced diff entries carry the raw
// before/after override value, and `createEntityCheckpoint`'s `snapshot.
// authoredPresentation` is a verbatim copy of the live row at checkpoint
// time (scripts/directus/lib/content-workspace-schema-spec.mjs's own
// schema: `diff` and `snapshot` are both plain `json` columns, no fixed
// shape Directus could filter on). Scanned the same generic way as the
// live row -- unscoped, same platform-wide "does ANY row reference this
// file" question, same non-revealing label -- since this is the SAME
// Content Workspace subsystem's own history, not a new concept.
function loadContentEntityRevisionRows(): Promise<ListOutcome> {
  return loadWorkspaceSchemaRows(CONTENT_ENTITY_REVISIONS_COLLECTION, {
    fields: 'id,diff,snapshot'
  })
}

// Loaded ONCE per `checkFilesUsageBatch`/`checkFileUsage` call, then
// matched against every requested file id in memory -- see this module's
// own COST MODEL note above.
async function loadWorldUsageContext(worldId: string): Promise<WorldUsageContext> {
  // Wildcard, not an itemized `fields` list -- `banner_image` is an
  // ADDITIVE column (scripts/directus/alter-worlds-banner-image.mjs) that
  // may not exist yet on a given Directus instance's schema, and Directus
  // rejects a `fields` request naming an unknown column outright (see
  // worlds.ts's own WORLD_FIELDS comment, the established precedent for
  // this exact hazard). A missing column just reads as undefined below,
  // resolved the same as "no banner/sidebar image set."
  const world = await safeOne(`/items/worlds/${encodeURIComponent(String(worldId))}`, {
    fields: '*'
  })

  // `world_key` -- NOT `world_id` -- is the real scoping column on this
  // collection (confirmed: presentation/[pageKey].get.ts's own fetch, and
  // its sibling .post.ts). The pre-existing delete-route check used
  // `world_id`, which never matches anything on this collection, so this
  // check has silently never caught a page-background usage until now
  // (trace doc §0).
  const pagePresentations = await safeList('/items/world_page_presentations', {
    filter: { world_key: { _eq: worldId } },
    fields: 'id,page_key,background_file_id'
  })

  const entities = await safeList('/items/entities', {
    filter: { world_id: { _eq: worldId } },
    fields: 'id,title,image,visibility,owner_account_id'
  })

  const entityIds = entities.ok ? entities.data.map((entity: any) => entity.id).filter(Boolean) : []

  // No entities to scan is not a failure of the block-instance surface --
  // it genuinely has nothing to check, distinct from a query that threw.
  const blocks = entityIds.length
    ? await safeList('/items/block_instances', {
        filter: { entity_id: { _in: entityIds } },
        fields: 'id,entity_id,block_key,data'
      })
    : { ok: true as const, data: [] }

  // `maps.world` -- NOT `maps.world_id` -- is the real scoping column
  // (confirmed: directus-maps.ts's listMaps/createMap, maps.get.ts, and
  // every other maps/** route in this directory all filter/write `world`).
  // The pre-existing delete-route check used `world_id` here too -- a
  // SECOND broken filter the investigation pass's own trace did not
  // separately flag, found while rebuilding this module against the real
  // field names rather than copying the prior query verbatim.
  //
  // Maps-forbidden hotfix -- this previously also requested `image`,
  // which 403'd the ENTIRE query (Directus's own ambiguous-403 behavior,
  // already documented elsewhere in this module for "a wrong field
  // name"), producing exactly the production symptom: "[media-usage]
  // usage scan incomplete for world 4 -- failed surfaces: Maps
  // (forbidden)". `image_file` is the only field any current code path
  // in this app ever reads or writes on `maps` -- confirmed against
  // directus-maps.ts's listMaps/normalize/createMap/updateMap and
  // maps.get.ts, none of which reference a plain `image` field at all.
  // Commit 39074cf ("Trim maps API to permitted fields only") already
  // removed `image` from maps.get.ts's OWN field list and its
  // `row?.image || row?.image_file` fallback for the exact same reason,
  // with no reported loss of map-image detection since -- this query
  // just never learned that lesson. Dropping it here does not drop
  // detection of a field the app actually stores map images in; `image`
  // was never a live data source for any map this app's own code created
  // or updated.
  const maps = await safeList('/items/maps', {
    filter: { world: { _eq: worldId } },
    fields: 'id,title,world,image_file'
  })

  const mapIds = maps.ok ? maps.data.map((map: any) => map.id).filter(Boolean) : []

  const sceneLayerObjects = mapIds.length
    ? await safeList('/items/scene_layer_objects', {
        filter: { map_id: { _in: mapIds }, object_type: { _eq: 'image-overlay' } },
        fields: 'id,map_id,name,properties'
      })
    : { ok: true as const, data: [] }

  const mapPins = mapIds.length
    ? await safeList('/items/map_pins', {
        filter: { map_id: { _in: mapIds } },
        fields: 'id,map_id,title,image'
      })
    : { ok: true as const, data: [] }

  // Custom Marker Artwork pass -- one row per World, same shape as
  // map-pin-settings.ts's own findRawRow. `marker_styles` is scanned
  // generically below via findFileReferencesDeep (an artworkFileId leaf
  // is a bare file id string, exactly the shape that function already
  // recognizes), rather than parsed into typed options here -- this
  // module only needs to know IF a reference exists, not resolve it.
  const mapPinSettings = await safeList('/items/world_map_pin_settings', {
    filter: { world_id: { _eq: Number(worldId) } },
    fields: 'id,marker_styles'
  })

  // `eras` (timelines) has NO `world_id` column at all -- World scoping
  // is purely a slug-prefix convention (`w${worldId}-...`), confirmed in
  // timelines/index.get.ts and [timelineId].get.ts, both of which scope
  // the exact same way. Not a workaround invented here -- the only
  // scoping mechanism that collection has ever had.
  const eras = await safeList('/items/eras', {
    filter: { slug: { _starts_with: `w${worldId}-` } },
    fields: 'id'
  })

  const eraIds = eras.ok ? eras.data.map((era: any) => era.id).filter(Boolean) : []

  const events = eraIds.length
    ? await safeList('/items/events', {
        filter: { era: { _in: eraIds } },
        fields: 'id,title,era,body,visibility'
      })
    : { ok: true as const, data: [] }

  // Unscoped by design (trace doc §4) -- Content Workspace entities/
  // revisions have no `world_id` column (platform-scoped, bound into a
  // World elsewhere), and `app_settings` is a single platform-wide row.
  // "Does ANY row, anywhere, reference this file" is the only question
  // any of the three can answer -- deliberately independent of which
  // World's Gallery is asking, since a cross-World/platform reference
  // must never be missed just because the file itself belongs to THIS
  // World. See the generic, non-revealing labels applied at match time.
  const contentWorkspace = await loadContentWorkspaceRows()
  const contentEntityRevisions = await loadContentEntityRevisionRows()
  const appSettings = await safeOne('/items/app_settings', { limit: 1, fields: 'id,sidebar_image' })

  return {
    world,
    pagePresentations,
    entities,
    blocks,
    maps,
    sceneLayerObjects,
    mapPins,
    mapPinSettings,
    events,
    contentWorkspace,
    contentEntityRevisions,
    appSettings
  }
}

function matchFile(
  ctx: WorldUsageContext,
  worldId: string,
  fileId: string,
  principal: Principal | null
): { places: UsagePlace[]; anyFailed: boolean } {
  const places: UsagePlace[] = []
  let anyFailed = false

  const mayEditWorldSettings = can(principal, 'world.settings.edit', { kind: 'world', worldId })

  if (ctx.world.ok) {
    const row = ctx.world.data
    if (row && String(row.banner_image || '') === fileId) {
      places.push({
        surface: 'world-banner',
        recordId: String(worldId),
        label: mayEditWorldSettings ? 'World Banner' : 'Protected reference',
        protected: !mayEditWorldSettings,
        kind: 'current'
      })
    }
    if (row && String(row.sidebar_image || '') === fileId) {
      places.push({
        surface: 'world-sidebar',
        recordId: String(worldId),
        label: mayEditWorldSettings ? 'World sidebar image' : 'Protected reference',
        protected: !mayEditWorldSettings,
        kind: 'current'
      })
    }
  } else {
    anyFailed = true
  }

  if (ctx.pagePresentations.ok) {
    for (const row of ctx.pagePresentations.data) {
      if (String(row?.background_file_id || '') === fileId) {
        places.push({
          surface: 'page-background',
          recordId: String(row.id),
          label: mayEditWorldSettings ? `Page background: ${row.page_key || row.id}` : 'Protected reference',
          protected: !mayEditWorldSettings,
          kind: 'current'
        })
      }
    }
  } else {
    anyFailed = true
  }

  const entityById = new Map<string, any>()

  if (ctx.entities.ok) {
    for (const entity of ctx.entities.data) entityById.set(String(entity.id), entity)

    for (const entity of ctx.entities.data) {
      if (String(entity?.image || '') === fileId) {
        const readable = mayReadRecord(principal, {
          worldId,
          visibility: entity.visibility,
          ownerAccountId: entity.owner_account_id
        })
        places.push({
          surface: 'entity-image',
          recordId: String(entity.id),
          label: readable ? `Entity image: ${entity.title || entity.id}` : 'Protected reference',
          protected: !readable,
          kind: 'current'
        })
      }
    }
  } else {
    anyFailed = true
  }

  if (ctx.blocks.ok) {
    for (const block of ctx.blocks.data) {
      const refs = findFileReferencesDeep(block?.data, fileId)
      if (!refs.length) continue

      const entity = entityById.get(String(block.entity_id))
      const readable = entity
        ? mayReadRecord(principal, { worldId, visibility: entity.visibility, ownerAccountId: entity.owner_account_id })
        : false

      places.push({
        surface: 'entity-block',
        recordId: String(block.id),
        label: readable
          ? `Entity block (${entity?.title || block.entity_id}): ${block.block_key || block.id}`
          : 'Protected reference',
        protected: !readable,
        kind: 'current'
      })
    }
  } else {
    anyFailed = true
  }

  const mapById = new Map<string, any>()

  if (ctx.maps.ok) {
    for (const map of ctx.maps.data) mapById.set(String(map.id), map)

    for (const map of ctx.maps.data) {
      // Maps-forbidden hotfix -- `image` removed, see loadWorldUsageContext's
      // own comment on the `maps` query above for why.
      if (String(map?.image_file || '') === fileId) {
        places.push({
          surface: 'map-image',
          recordId: String(map.id),
          label: `Map: ${map.title || map.id} (original image)`,
          protected: false,
          kind: 'current'
        })
      }
    }
  } else {
    anyFailed = true
  }

  if (ctx.sceneLayerObjects.ok) {
    for (const row of ctx.sceneLayerObjects.data) {
      const properties = (row?.properties && typeof row.properties === 'object') ? row.properties : {}
      const imageFileId = String(properties?.imageFileId || properties?.fileId || '')
      const imageUrl = String(properties?.imageUrl || '')
      const matches = imageFileId === fileId || (imageUrl && stringContainsAssetReference(imageUrl, fileId))

      if (matches) {
        const map = mapById.get(String(row.map_id))
        places.push({
          surface: 'image-overlay',
          recordId: String(row.id),
          label: `Image Overlay: ${row.name || row.id} (Map: ${map?.title || row.map_id})`,
          protected: false,
          kind: 'current'
        })
      }
    }
  } else {
    anyFailed = true
  }

  if (ctx.mapPins.ok) {
    for (const row of ctx.mapPins.data) {
      if (String(row?.image || '') === fileId) {
        const map = mapById.get(String(row.map_id))
        places.push({
          surface: 'map-pin',
          recordId: String(row.id),
          label: `Pin: ${row.title || row.id} (Map: ${map?.title || row.map_id})`,
          protected: false,
          kind: 'current'
        })
      }
    }
  } else {
    anyFailed = true
  }

  // Custom Marker Artwork pass -- not revealing: a World's Marker Styles
  // (labels, icon keys, and now artworkFileId) are already readable by
  // every World member via GET /map-pin-settings (world.read), so naming
  // one here tells a caller nothing they could not already see through
  // that route. `protected: false` matches 'map-pin'/'map-image'/
  // 'image-overlay' above for the same reason.
  if (ctx.mapPinSettings.ok) {
    for (const row of ctx.mapPinSettings.data) {
      const refs = findFileReferencesDeep(row?.marker_styles, fileId)
      if (refs.length) {
        places.push({
          surface: 'map-pin-marker-style',
          recordId: String(row.id),
          label: 'Used by a Marker Style (World Pin Catalog)',
          protected: false,
          kind: 'current'
        })
      }
    }
  } else {
    anyFailed = true
  }

  if (ctx.events.ok) {
    for (const row of ctx.events.data) {
      const metaImageFileId = parseEventMetaImageFileId(row?.body)
      const bodyHasAssetUrl = stringContainsAssetReference(String(row?.body || ''), fileId)

      if (metaImageFileId === fileId || bodyHasAssetUrl) {
        const readable = mayReadRecord(principal, { worldId, visibility: row.visibility })
        places.push({
          surface: 'timeline-event',
          recordId: String(row.id),
          label: readable ? `Timeline event: ${row.title || row.id}` : 'Protected reference',
          protected: !readable,
          kind: 'current'
        })
      }
    }
  } else {
    anyFailed = true
  }

  if (ctx.contentWorkspace.ok) {
    for (const row of ctx.contentWorkspace.data) {
      const refs = findFileReferencesDeep(row?.authored_presentation, fileId)
      if (refs.length) {
        places.push({
          surface: 'content-workspace',
          recordId: String(row.id),
          label: 'Used in a Content Workspace override',
          protected: true,
          // A LIVE override -- genuinely current, even though it is not
          // guaranteed to be the version currently rendered anywhere
          // (trace doc §4's own framing: unscoped, "does ANY row
          // reference this file"). Distinct from the history surface
          // below, which can ONLY ever be a past, append-only copy.
          kind: 'current'
        })
      }
    }
  } else {
    anyFailed = true
  }

  // Unified Gallery Pass 2 (current vs. history-only usage, owner
  // acceptance correction) -- the owner reported replaced artwork
  // staying permanently "In use" purely because saved revision history
  // referenced it, sometimes showing four identical "Used in a Content
  // Workspace revision history" labels (one per matching row). Two
  // corrections here, both approved: (1) `kind: 'history'`, so this
  // surface alone never contributes to an 'in-use' status by itself
  // (see the status computation in checkFilesUsageBatch below) -- a
  // file referenced ONLY here is eligible for "History only" deletion
  // with explicit acknowledgement, never silently blocked forever; (2)
  // every matching row is counted, not pushed as its own place -- a
  // single summarized place ("Referenced by N saved revisions") replaces
  // what used to be N near-identical entries, per the task's own
  // "group repeated historical matches into readable summaries"
  // requirement. Revision rows are never read/written/deleted here --
  // only counted.
  if (ctx.contentEntityRevisions.ok) {
    let historyMatchCount = 0
    for (const row of ctx.contentEntityRevisions.data) {
      const refs = [
        ...findFileReferencesDeep(row?.diff, fileId),
        ...findFileReferencesDeep(row?.snapshot, fileId)
      ]
      if (refs.length) historyMatchCount += 1
    }

    if (historyMatchCount > 0) {
      places.push({
        surface: 'content-workspace-history',
        recordId: 'content-workspace-history-group',
        label: `Referenced by ${historyMatchCount} saved revision${historyMatchCount === 1 ? '' : 's'}`,
        protected: true,
        kind: 'history'
      })
    }
  } else {
    anyFailed = true
  }

  if (ctx.appSettings.ok) {
    const row = ctx.appSettings.data
    if (row && String(row.sidebar_image || '') === fileId) {
      places.push({
        surface: 'app-settings',
        recordId: String(row.id),
        label: 'Used as the platform background',
        protected: true,
        kind: 'current'
      })
    }
  } else {
    anyFailed = true
  }

  return { places: dedupePlaces(places), anyFailed }
}

// Friendly, non-sensitive names for each surface in WorldUsageContext --
// used ONLY for diagnostics (a server log line, and the `failedSurfaces`
// list returned to an already-authorized caller alongside a genuinely
// incomplete scan). These are the same kind of plain English labels
// already sent to the client for a FOUND reference (UsagePlace.label),
// never a raw collection name, error message, or record id.
const SURFACE_LABELS: Record<keyof WorldUsageContext, string> = {
  world: 'World settings',
  pagePresentations: 'Page backgrounds',
  entities: 'Entities',
  blocks: 'Entity content blocks',
  maps: 'Maps',
  sceneLayerObjects: 'Map image overlays',
  mapPins: 'Map pins',
  mapPinSettings: 'Map Pin Marker Styles',
  events: 'Timeline events',
  contentWorkspace: 'Content Workspace overrides',
  contentEntityRevisions: 'Content Workspace history',
  appSettings: 'Platform settings'
}

// Production acceptance follow-up -- computed ONCE per `loadWorldUsageContext`
// call, not per file: every surface's `ok` flag is a property of the shared
// World-wide context, never of an individual fileId, so recomputing this
// inside the per-file loop below (as `matchFile`'s own `anyFailed` does,
// for the same boolean) would just repeat identical work N times. Reused
// for every file in the batch whose own status lands on 'unknown'.
function collectSurfaceFailures(ctx: WorldUsageContext): { surface: string; category: UsageFailureCategory }[] {
  const failures: { surface: string; category: UsageFailureCategory }[] = []

  for (const key of Object.keys(SURFACE_LABELS) as (keyof WorldUsageContext)[]) {
    const outcome = ctx[key]
    if (!outcome.ok) failures.push({ surface: SURFACE_LABELS[key], category: outcome.category })
  }

  return failures
}

// The Gallery-listing shape: one World context load, then every
// requested file id matched in memory against it. `fileIds` should be
// exactly the ids the caller is about to display -- there is no reason
// to request more.
export async function checkFilesUsageBatch(
  worldId: string,
  fileIds: string[],
  principal: Principal | null
): Promise<Map<string, FileUsageResult>> {
  // An empty Gallery page (no files, or a search with no matches) has
  // nothing to check -- skip the 8-10 Directus queries loadWorldUsageContext
  // would otherwise issue for zero files.
  if (!fileIds.length) return new Map()

  const ctx = await loadWorldUsageContext(worldId)
  const results = new Map<string, FileUsageResult>()

  const failures = collectSurfaceFailures(ctx)

  // Bounded, server-side-only diagnostic: surface names and error
  // categories, never a raw Directus error body, a record id, or
  // anything credential-shaped. This is the one thing an operator without
  // production Directus access can't get any other way -- the exact
  // surface a stuck "usage could not be verified" World is failing on.
  // Logged once per scan (not once per file) -- every file in a failed
  // batch shares the identical cause.
  if (failures.length) {
    console.warn(
      '[media-usage] usage scan incomplete for world', worldId,
      '-- failed surfaces:', failures.map((f) => `${f.surface} (${f.category})`).join(', ')
    )
  }

  const diagnostics = failures.length ? { failedSurfaces: failures.map((f) => f.surface) } : undefined

  for (const fileId of fileIds) {
    const { places, anyFailed } = matchFile(ctx, worldId, fileId, principal)
    const hasCurrent = places.some((place) => place.kind === 'current')
    const hasHistory = places.some((place) => place.kind === 'history')

    // Order matters: a CURRENT reference always wins regardless of what
    // else is true ("current + historical usage remains blocked"); an
    // incomplete scan (`anyFailed`) always reports 'unknown' before
    // history-only is ever considered, even if every surface that DID
    // complete found only history matches -- an incomplete scan can
    // never be confident enough to call something "history only," since
    // a surface that failed to report might have held a current
    // reference this file never got to see.
    const status: FileUsageStatus = hasCurrent
      ? 'in-use'
      : anyFailed
        ? 'unknown'
        : hasHistory
          ? 'history-only'
          : 'none'

    results.set(fileId, status === 'unknown' ? { status, places, diagnostics } : { status, places })
  }

  return results
}

// Single-file form -- used by the on-demand usage-detail endpoint and the
// pre-delete guard. Same freshness/fail-closed behavior as the batch
// form; this is not a cached read of it.
export async function checkFileUsage(
  worldId: string,
  fileId: string,
  principal: Principal | null
): Promise<FileUsageResult> {
  const results = await checkFilesUsageBatch(worldId, [fileId], principal)
  return results.get(fileId) ?? { status: 'unknown', places: [] }
}

// "Validate requested files belong to the intended World" -- a World's
// own capability check (`world.entity.edit`, etc.) authorizes acting
// within THAT World; it says nothing about whether a caller-supplied
// fileId is actually one of this World's own files. Mirrors
// content-presentation-assets.ts's own `loadFile`/world_id comparison
// exactly (the same question, same collection, same established
// pattern), rather than inventing a second way to ask it. Any failure to
// resolve the file (not found, a transient error) reports `false` --
// callers should treat that as "not confirmed to belong here," i.e. a
// 404, matching this codebase's own "don't reveal whether a record
// exists, only that it isn't available to you" convention used elsewhere
// (e.g. timelines/[timelineId].get.ts's World-mismatch 404).
export async function verifyFileBelongsToWorld(worldId: string, fileId: string): Promise<boolean> {
  try {
    const res: any = await directusServiceRequest(`/files/${encodeURIComponent(fileId)}`, {
      method: 'GET',
      query: { fields: 'id,world_id' }
    })
    const row = res?.data
    return !!row?.id && String(row.world_id ?? '') === String(worldId)
  } catch {
    return false
  }
}

// Unified Gallery Pass 1 (responsive browsing + batched usage) -- the
// batched sibling of verifyFileBelongsToWorld above. A batched usage
// endpoint cannot afford one `/files/:id` round trip PER requested id
// (that would reintroduce exactly the N-requests-for-N-cards problem
// this pass exists to remove, just on the ownership check instead of the
// usage scan) -- this asks Directus the same question for the WHOLE
// requested set in one call. Same fail-closed posture as the single-id
// form: any query failure returns an EMPTY set (nothing confirmed to
// belong here), never silently treated as "everything belongs."
export async function verifyFilesBelongToWorld(worldId: string, fileIds: string[]): Promise<Set<string>> {
  if (!fileIds.length) return new Set()

  try {
    const res: any = await directusServiceRequest('/files', {
      method: 'GET',
      query: {
        filter: { id: { _in: fileIds }, world_id: { _eq: Number(worldId) } },
        limit: fileIds.length,
        fields: 'id'
      }
    })

    const rows = Array.isArray(res?.data) ? res.data : []
    return new Set(rows.map((row: any) => String(row.id)))
  } catch {
    return new Set()
  }
}

// Unified Gallery Pass 1 -- server-side scan-concurrency admission bound.
//
// checkFilesUsageBatch/checkFileUsage are expensive: loadWorldUsageContext
// issues one query per usage surface (up to SCAN_MAX_PAGES paginated
// requests each) EVERY time either is called -- there is no cache to fall
// back on (see FRESHNESS above). Without a limit, a burst of Gallery
// opens/retries (one batch request each) or usage-detail retries (one
// request each) could each independently kick off that same full-surface
// scan concurrently, multiplying load with no bound.
//
// This is a small, explicit, PROCESS-LOCAL admission bound -- a plain
// in-memory counter, not a distributed limiter or queue. It has no
// visibility into any other replica/server process this app may be
// running behind a load balancer, so it protects THIS process from
// unbounded concurrent scan work; it does NOT bound the aggregate load
// across a multi-replica deployment. A request beyond the bound fails
// immediately with a controlled, typed error -- it is never queued
// (an unbounded wait queue would just move the pile-up from "concurrent
// scans" to "concurrent waiters," solving nothing) and never silently
// dropped.
//
// Applied uniformly to EVERY full-scan caller, including the pre-delete
// usage check -- batch-listing, on-demand detail, AND index.delete.ts
// all share this one pool. An earlier version of this pass deliberately
// exempted deletion from this gate, reasoning that a delete's own fresh
// check must never be blocked by unrelated Gallery browsing/retry
// traffic. That reasoning was wrong: exempting the single most
// consequential caller (the one that gates an actual file deletion) from
// the ONLY concurrency bound in this module meant an unbounded number of
// concurrent delete attempts could each still kick off a full, un-gated
// scan -- defeating the bound's purpose for exactly the traffic it most
// needs to cover. A denied delete fails closed with a controlled busy
// error (never proceeding to the actual delete without a completed
// check, and never silently bypassing this gate) -- it degrades
// availability under load, which is the correct tradeoff, not a
// correctness bypass. Applying this gate is still each CALLER's own
// explicit choice structurally (checkFilesUsageBatch/checkFileUsage
// themselves are not wrapped internally, to keep exactly one admission
// per logical scan and avoid any risk of nested acquisition) -- it is
// simply no longer optional in practice, since all three real callers
// now opt in.
export const MAX_CONCURRENT_USAGE_SCANS = 3

export class UsageScanBusyError extends Error {
  constructor() {
    super('Too many media usage checks are already running on this server process -- try again shortly.')
    this.name = 'UsageScanBusyError'
  }
}

let activeUsageScans = 0

export async function withUsageScanAdmission<T>(run: () => Promise<T>): Promise<T> {
  if (activeUsageScans >= MAX_CONCURRENT_USAGE_SCANS) {
    throw new UsageScanBusyError()
  }

  activeUsageScans += 1
  try {
    return await run()
  } finally {
    activeUsageScans -= 1
  }
}
