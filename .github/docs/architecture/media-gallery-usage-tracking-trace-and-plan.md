# Media Gallery Usage Tracking — Trace and Implementation Plan

Investigation only. Nothing in this pass changes Gallery behavior, schema, or deletion policy.
Pass one of two: (1) usage indicators and reference details (this plan), (2) multi-select/bulk
delete reusing the same checks (future, separate task).

## 0. Two findings surfaced during this trace that are NOT part of the Media Gallery feature itself

These were found incidentally while tracing every place a `directus_files` id is stored, and are
flagged here because they're real and present-tense, not because they're in scope to fix in this
pass.

- **Live, plaintext Directus production credential checked into source control.**
  [server/api/admin/app-settings.get.ts](../../../server/api/admin/app-settings.get.ts) hardcodes
  `baseUrl = 'https://directus.theledouxs.com'` and a bearer token directly in the file, bypassing
  this app's own env-var/service-token convention entirely. Present on `main`, across 3 commits
  (`34b50cb`, `3315c40`, `813aa44`). Recommend rotating the token in Directus and converting this
  route to `directusServiceRequest` — not done here, per this task's "no credential discovery,
  resets, or auth bypasses" boundary; this was found by reading the file, not by searching for
  secrets.
- **The existing single-file delete's usage check is already broken for one of its four surfaces.**
  `collectWorldFileUsage` (in the delete route, see §3 below) filters
  `world_page_presentations` by `world_id`, but that collection's real scoping column is
  `world_key` (confirmed in
  [presentation/[pageKey].get.ts:39](../../../server/api/worlds/%5Bid%5D/presentation/%5BpageKey%5D.get.ts#L39)
  and the sibling `.post.ts`). The filter never matches anything, so deleting a file currently set
  as any page's background override succeeds today with no 409 — a live correctness bug in shipped
  code, independent of whether this Gallery feature is ever built. Flagged for a fix (see §6); not
  fixed in this investigation-only pass.

## 1. Reference inventory

Every place a `directus_files` id (or a URL derived from one) can be stored as a reference,
traced directly against the current code (not assumed from memory or prior docs).

| # | Surface | Collection.field / path | Representation | World scope | Trackable? |
|---|---|---|---|---|---|
| 1 | World sidebar banner | `worlds.banner_image` | plain uuid column | direct (`worlds.id`) | Yes |
| 2 | World sidebar image (legacy/alt) | `worlds.sidebar_image` | plain uuid column — **real, writable, read live by `index.get.ts:63`, but hardcoded to `null` by `normalizeWorld()` in `worlds.ts`** | direct | Yes — see §2 note |
| 3 | Per-page background override | `world_page_presentations.background_file_id` | plain uuid column | `world_page_presentations.world_key` | Yes |
| 4 | Entity cover image / character portrait / homebrew item/spell/enemy image | `entities.image` | plain column, single id | `entities.world_id` (direct) | Yes — one column covers all of these; characters/homebrew are `entities` rows, no separate column exists |
| 5 | Entity block instance image | `block_instances.data` (jsonb) | bare file id nested under `image`/`portrait`/`avatar`/`image_url`, no fixed key | via `block_instances.entity_id` → `entities.world_id` | Yes, but only via a **deep JSON scan** (no fixed key name), already implemented as `findFileReferencesDeep()` |
| 6 | Rich text / Markdown body images (article/entity description) | entity/article body text (Tiptap-authored HTML/markdown) | `<img src="/api/assets/{id}...">` baked into free text | n/a | **No** — no FK/JSON key, only a best-effort text scan for the URL substring; see Blind Spots |
| 7 | Map original image | `maps.image_file` (primary writer); `maps.image` appears defensively in 3 other call sites with no confirmed writer — likely dead/legacy | plain column | `maps.world` (direct, confirmed field name) | Yes |
| 8 | Map tiles (tiled derivative) | local disk, keyed by `mapId`/`z`/`x`/`y` | no `directus_files` id at all | n/a | **No** — not a Gallery-manageable asset to begin with |
| 9 | Image Overlay layer objects | `scene_layer_objects.properties.imageFileId` (+ parallel `.imageUrl`, not guaranteed derived from the id) | jsonb, fixed-by-convention key (not a typed column) | **indirect**: `scene_layer_objects.map_id` → `maps.world` (2-hop; `scene_layer_objects` has no `world_id` of its own) | Yes, primarily by id; `.imageUrl` should also be pattern-matched as a fallback |
| 10 | Pin custom image | `map_pins.image` (distinct from `icon`, a preset string enum — not a file) | plain column | indirect: `map_pins.map_id` → `maps.world` | Yes |
| 11 | Road layer objects | — | no image reference of any kind | n/a | N/A |
| 12 | Timeline (era) | — | no image field at all | n/a | N/A |
| 13 | Timeline event image | `events.body` — a `<!--eldra:event-meta {"imageFileId":...}-->` HTML comment **prepended to a plain text column**, not a real field | opaque to any field filter | via the event's parent timeline → world | Yes, but **only via a regex scan** of `events.body`, never a Directus field filter |
| 14 | Content Workspace authored-image override | `content_workspace_entities.authored_presentation` (jsonb array of field overrides) → `{kind:'media', fileId}` at the `image` key | jsonb | **none at the row level** — Content Workspaces are platform-scoped (`workspace_id` only, no `world_id` column); a workspace is bound into a World by a separate mechanism | Yes, by JSON-contains query, but unscoped (see §4) |
| 15 | Platform background setting | `app_settings.sidebar_image` | plain column on a **different, non-world-scoped** collection; same field name as #2, unrelated system | none (platform-wide) | Yes, unscoped |
| 16 | 5etools-imported catalogue art (species/class/monster/item/spell/background fluff images) | external href or `/api/5etools-img/...` static proxy path | never a `directus_files` id | n/a | **N/A — out of scope**: these are not uploads and can never appear in a World's Media Gallery to begin with |

Corrections to the task's own starting assumption: `world_presentation_settings` (the per-World
theme selector) was checked directly and stores only `theme_key`/`theme_options` — no image
reference exists there today; it does not belong in this inventory.

## 2. The `sidebar_image` discrepancy (#2 above)

`server/utils/worlds.ts`'s `normalizeWorld()` hardcodes `sidebar_image_url: null` with a comment
calling it out-of-scope/dead. It is not dead: `server/api/worlds/[id]/index.get.ts` — the actual
route the sidebar and World Properties page both fetch through — does not call `normalizeWorld()`
at all, reads the raw row with `fields=*`, and derives `sidebar_image_url` from the real
`worlds.sidebar_image` column directly (line 63). If this column is ever populated (direct Directus
edit, or a future UI), the sidebar would show it live while `worlds.ts`'s own type believes it's
always null. This should be included as a trackable World-level surface for the usage feature
regardless of whether/when the apparent dead-code shadow in `normalizeWorld()` is ever reconciled
(a separate, unrequested fix — not attempted here).

## 3. What already exists — build on this, don't duplicate it

`server/api/worlds/[id]/media/[fileId]/index.delete.ts` already implements a usage check,
`collectWorldFileUsage(worldId, fileId)`, used as a pre-delete guard today. It currently checks only
4 of the 10 world-scoped trackable surfaces above: `entities.image`, `block_instances.data` (full
deep scan, via `findFileReferencesDeep`), `maps.image_file`/`maps.image`, and the broken
`world_page_presentations` check (§0). Missing: `worlds.banner_image`, `worlds.sidebar_image`,
`map_pins.image`, `scene_layer_objects.properties` (Image Overlays), `events.body` (timeline
events), `content_workspace_entities.authored_presentation`, `app_settings.sidebar_image`.

A second, separate, read-only operator script exists —
[scripts/directus/inventory-unowned-media.mjs](../../../scripts/directus/inventory-unowned-media.mjs)
— for a different purpose (finding which World an *unowned* file probably belongs to, for manual
backfill). It covers a slightly different, overlapping set of surfaces and explicitly documents
that it does *not* deep-scan `block_instances.data` (unlike the delete route), to avoid false
positives from an unrelated JSON key. The two already disagree on coverage; worth reconciling their
shared knowledge (not necessarily their code) if either is extended.

Other infrastructure to reuse as-is, no redesign needed:
- `server/utils/media-thumbnails.ts`'s `clearCachedThumbnail(fileId)` — already correctly wired to
  the single-delete path, including the deletion-during-in-flight-generation race. A future bulk
  delete just calls it per deleted id.
- `buildCardThumbnailUrl` / `/api/assets/:id?preset=card` — reuse for any new usage-status UI; no
  new derivative/preset needed, a status badge is text/icon, not a new image size.
- The delete route's own existing usage-message strings (e.g. `Entity image: ${title}`) — reuse
  these exact labels for the Gallery's "Usage details" view rather than inventing new copy.

## 4. Scoping nuance unique to two surfaces

Content Workspace overrides (#14) and the platform background setting (#15) have no `world_id` to
filter by — they are not World-owned rows. A usage check against them must be **unscoped** (does
*any* row, anywhere, reference this file?), not filtered to the World whose Gallery is open. This
is still safe to surface without leaking anything: label them generically ("Used in a Content
Workspace override" / "Used as the platform background") and never show which workspace, World, or
setting detail — the file itself is already confined to the viewer's own World via
`directus_files.world_id`, so knowing *that* it's referenced elsewhere reveals nothing about another
World's content.

## 5. Blind spots (explicit, per the task's own requirement)

- **Rich text/Markdown body content (#6)**: images are baked into free text as
  `<img src="/api/assets/{id}...">`, with no FK or structured key. A regex scan for that URL
  substring across body-text columns could catch the common case, but cannot distinguish "the
  author embedded this image" from any other incidental occurrence of the string, cannot catch a
  copied non-Eldra URL, and costs a text scan over every body row rather than an indexed lookup —
  materially more expensive than every other surface here. Recommend treating this surface as
  **"Usage unknown — article text and shared links aren't checked"** rather than attempting precise
  counting, consistent with "a failed or incomplete scan must never say unused."
- **Copied/shared URLs outside the app entirely** (pasted into Discord, screenshotted, saved by a
  player) are structurally undetectable by any scan this app could run. State this directly in the
  UI copy, not just in this doc.
- **Draft vs. published / history**: no separate draft-vs-published duplication gap was found for
  Gallery-file usage specifically — Content Workspace entities are read live (no frozen snapshot
  distinct from the current row), and 5etools-imported catalogue content never references Directus
  files at all. If this feature is later extended to a new persistence surface, re-verify this; it
  is not asserted as permanently safe, only true for the surfaces found today.
- **Timeline event regex (#13)**: fragile by construction — if the `<!--eldra:event-meta ...-->`
  serialization format ever changes, the scan silently stops finding these references. Needs a unit
  test pinned to the current real format, not just a one-time manual check.
- **Pre-ownership files** (`world_id IS NULL`, the backlog you're independently working through via
  `backfill-media-world-scope.mjs`) are already invisible to the Gallery listing itself — they can
  never be the subject of a usage check from this UI in the first place. Inherited scope, not a new
  gap.

## 6. Proposed design — UI contract

Each Gallery card gets one of three states, computed server-side as part of the listing response
(never one request per card):

- **In use** — ≥1 confirmed reference. Expandable "Usage details" lists real destinations using the
  delete route's own existing label strings (World Banner, Map: *name* (original image), Pin: *name*,
  Entity: *name* (portrait), Timeline event: *name*, or the generic unscoped labels from §4).
- **No references found** — every surface the scan actually covers came back empty. Phrased exactly
  that way, not "Unused," with a low-emphasis note that article text and external shared links
  aren't checked (§5).
- **Usage unknown** — any sub-check failed or was incomplete for this specific file. Never silently
  collapsed into "No references found."

Also required: show **distinct places**, not raw reference count (dedupe by surface + owning record
id, mirroring the delete route's own existing `Array.from(new Set(usage))`); never count a generated
`?preset=card` thumbnail or the sharp fallback derivative as a second "use" — they're renderings of
the same original, not a separate reference, and the scan logic never looks at the asset-proxy's own
request path anyway, so this needs no special-casing, only stating as an invariant so it isn't
"fixed" later by someone scanning access logs.

## 7. Proposed design — server contract

- New shared module, `server/utils/media-usage.ts`, exporting:
  - `checkFileUsage(worldId, fileId): Promise<UsageResult>` — single-file form, replaces the delete
    route's private `collectWorldFileUsage` (same behavior, fixed, expanded — see §8).
  - `checkFilesUsageBatch(worldId, fileIds: string[]): Promise<Map<string, UsageResult>>` — the
    shape the Gallery listing actually needs.
- Batch cost: for a Gallery page (currently capped at 240 files), every per-surface query
  (`entities`, `block_instances`, `maps`, `world_page_presentations`, `scene_layer_objects` via
  `maps`, `map_pins`, `events`, `content_workspace_entities`, `app_settings`) runs **once per
  listing request**, each pulling minimal fields for the whole World, then matched in-memory against
  the requested file ids — not once per file. That's roughly 8-10 Directus queries per Gallery page
  load, mirroring this codebase's own established "one bulk pass, not N per-selection fetches"
  convention (seen elsewhere in `entities.get.ts`'s `collectionMetaLines`).
- No new persistent reference index for this pass — nothing in this trace shows write volume high
  enough to justify the staleness/consistency cost of a materialized index; revisit only if real
  usage shows the batch-query approach is actually slow.
- Freshness: recomputed live, not cached, at both points the task names — after an assignment/removal
  (driving a Gallery refresh via the same `refreshNuxtData`/local-state patterns already used
  elsewhere in this app) and immediately before an actual deletion (the existing single-delete check
  is already live; bulk delete in pass 2 must run the same live check per file right before each
  delete, never trusting a Gallery-listing snapshot that could be stale by even a few seconds).
- No image downloading anywhere in this design — every surface is a field/JSON query or a text scan
  of a column already fetched for other reasons, never a fetch of image bytes.

## 8. Deletion policy — recommendation, not a decision made here

- **Referenced files**: keep the existing hard block (409, refuse). Already shipped, already
  correct in direction — just complete the check (§3) and fix the broken `world_key` filter (§0).
- **Unreferenced files**: keep allowing deletion once the check passes, matching today's model —
  but see the TOCTOU caveat below; this is not a stronger guarantee than it sounds like.
- **Unknown/incomplete usage**: should block deletion — and this is a real, present-tense fix, not
  a new restriction invented from nothing. Today's `safeList()` helper in the delete route does
  `catch { return [] }` on any sub-query failure, which silently treats "I couldn't check" as "found
  nothing" — backwards from what you want. A transient Directus error on, say, the `maps` query
  today could let a referenced map image be deleted. Recommend: a failed sub-check marks the overall
  result "unknown," and "unknown" blocks deletion the same way a found reference does, with its own
  distinct message ("Could not fully verify this image's usage — try again" vs. "This image is
  still used by: ..."). Flagging explicitly because "do not silently change deletion policy" was
  explicit in the task, even though this specific change is a correctness fix to already-broken
  behavior, not a new policy.
- **References the caller cannot inspect** (Content Workspace / platform settings, §4): show the
  generic label, block deletion on it anyway — "I can't fully explain this reference" is not the
  same as "safe to delete."
- **Files becoming referenced between checking and deletion**: explicitly, per the task's own
  instruction, this is **not** atomic protection, today or in this proposal. The usage check and the
  actual Directus file-delete are two separate, non-transactional requests; a reference created in
  between (e.g. someone picks this file as a new World Banner right after the check passes) would
  not be caught, and the delete would proceed, leaving that brand-new reference dangling. A true
  guarantee would need a single-writer lock/transaction mechanism this app doesn't have for Directus
  writes (Directus itself has no cross-collection transactions, per this codebase's own repeated
  precedent elsewhere — e.g. `createWorld`'s own non-atomic row+membership write). Recommend
  documenting this risk explicitly in the UI/API rather than building a lock speculatively for
  either pass.

## 9. Product decisions needing your input

1. Should "No references found" always show the "article text / external links aren't checked"
   caveat, or only when plausible for that file's own usage pattern? (Leaning: always show it,
   low-emphasis, for honesty — but it's a UX call.)
2. Should Content Workspace / platform-settings usage (§4) be shown at all to a World-level user, or
   suppressed since they're outside that user's own authority/visibility? (Leaning: show the
   generic, non-revealing label rather than omit silently — but confirm.)
3. Capability for a future Gallery-usage-check endpoint: reuse `world.entity.edit` (today's existing
   Gallery list/upload/delete capability) — no reason found to invent a new one, but worth an
   explicit nod now that a `world.settings.edit`-gated World Banner is also checkable from here.
4. Accept the TOCTOU race (§8) as a documented, low-probability risk for both passes, or invest in a
   real coordination mechanism now? (Leaning: accept and document; revisit only on an actual
   incident.)
5. The `safeList()` fail-to-unknown fix (§8) and the `world_key` filter fix (§0) are both corrections
   to already-shipped behavior, surfaced by this trace — confirm you want both folded into the same
   implementation pass that builds the new usage feature, rather than shipped as their own, smaller,
   earlier fix.

## 10. Implementation / test / browser-acceptance plan (for a later, separate pass)

- Extract + expand `collectWorldFileUsage` into `server/utils/media-usage.ts`; add the 7 missing
  surfaces from §3; fix the `world_key` filter (§0) and `safeList`'s fail-to-unknown behavior (§8);
  add `checkFilesUsageBatch`.
- Add a per-file `usage: { status: 'in-use' | 'none' | 'unknown', places: [...] }` field to
  `GET /api/worlds/:id/media`'s response, computed via the batch function.
- Repoint `server/api/worlds/[id]/media/[fileId]/index.delete.ts` at the shared module (behavior
  change limited to the two fixes above, nothing else).
- Gallery UI: per-card status badge, an expandable "Usage details" panel reusing this repo's
  existing `<details>` disclosure convention, confidentiality-safe generic labels for §4's two
  surfaces.
- Unit tests, one per surface (banner, sidebar, page presentation, entity image, block-data deep
  scan, map image, pin image, image overlay properties, timeline event regex pinned to the real
  serialization format, content workspace override, app-settings background), plus
  batch-vs-single-file equivalence, the fail-to-unknown path, and dedup-by-place.
- Browser acceptance (same tool limitation as prior passes this session — no browser automation
  available here): a banner-only file shows "In use" with the right label; a never-referenced file
  shows "No references found" with the caveat note; a multiply-referenced file shows a correct
  distinct-place count; a simulated sub-query failure (if a test seam allows it) shows "Usage
  unknown," never a false "No references found."

## Status (superseded by the Implementation Addendum below)

Investigation complete. No code, schema, or Gallery behavior changed in this pass. Two
pre-existing, present-tense issues were found and flagged (§0) but not fixed, per this task's own
scope. Five product decisions are open for owner input (§9) before an implementation pass begins.

## 11. Implementation Addendum — what was actually built

§10's plan was implemented in a follow-up pass (`server/utils/media-usage.ts`,
`server/api/worlds/[id]/media.get.ts`, `.../media/[fileId]/index.delete.ts`,
`.../media/[fileId]/usage.get.ts` (new), `app/pages/worlds/[id]/media.vue`), then corrected again
after a completeness/coverage review found three real gaps in that first pass. This section
records the actual shipped coverage, bounds, and remaining gaps — not the plan, the result.

### 11.1 Coverage beyond the original §1 inventory

Two additional reference stores were found during the completeness review, neither named in §1:

- **Content Workspace revision history** (`content_entity_revisions.diff`/`.snapshot`) — genuinely
  distinct rows from the live `content_workspace_entities.authored_presentation` row §1 already
  covered. `diff` (required on every autosave/checkpoint/publish/revert/disable/adopt/slug-change
  event) carries the raw before/after `PortableAssetRef` for any changed `image` path; `snapshot`
  (checkpoint events only) carries a full verbatim copy of `authoredPresentation` at that point in
  time (confirmed: `content-workspace-entities.ts`'s `diffOverrides`-produced diff entries and
  `createEntityCheckpoint`'s `snapshot.authoredPresentation`; schema:
  `scripts/directus/lib/content-workspace-schema-spec.mjs`'s `content_entity_revisions` entry, both
  columns plain `json`). This is append-only, platform-scoped history — **this is the "drafts and
  history" surface §1 should have named explicitly** and did not. Now scanned the same generic,
  unscoped, always-protected way as its live counterpart (label: "Used in a Content Workspace
  revision history").
- **Published Content Pack snapshots** (`content_packs.content`, `content_pack_assets.file`) — the
  mechanism exists (`ContentPublicationCandidate[]` stored verbatim as `content_packs.content`;
  `content_pack_assets.file` is a schema-only `uuid` column for a future portable-asset release
  mechanism) but **neither currently ever stores a Media-Gallery `directus_files` id**:
  `ContentPublicationCandidate.data` is always the raw 5etools/import payload (confirmed: every
  `publishContentPack` caller builds candidates via `toContentPublicationCandidate(s)`, which sets
  `data: entity.raw`), and `content_pack_assets` has zero read/write call sites anywhere in
  `server/`/`scripts/` today (confirmed by its own schema `note` field: "Schema only; no code reads
  or writes it before Phase 8"). Deliberately **not scanned** — there is nothing to find yet. Revisit
  when the catalogue starts consuming `authored_presentation` (architecture doc Phase 5/6) or
  `content_pack_assets` gets a first writer (Phase 8); until then this is a documented future
  watch-item, not a gap.

### 11.2 A permanent, out-of-DB blind spot: per-character Sheet theme images

**Character theme images are a REAL per-character (not per-World) concept, and they DO carry a
`directus_files` id — but storage is 100% browser `localStorage`, never a Directus row.** Confirmed:
`app/pages/worlds/[id]/entities/[entityId]/sheet.vue`'s `sheetThemeStorageKey`
(`eldra:sheet-theme:{worldId}:{entityId}`) and a separate shared preset library key
(`eldra:sheet-theme-presets:v1`), both holding a `backgroundFileId` set via
`SheetManageCharacterRail.vue`'s `selectSheetThemeMedia` (wired directly to the Media Gallery
picker). No server-side usage check — this one or any future one — can see this reference; there is
no query to run. This is now stated explicitly in the Gallery UI's own "No references found" caveat
copy, alongside external links and copies, rather than silently omitted. Closing this gap for real
would mean persisting this preference server-side, which is an unrequested, separate product
decision, not attempted here.

### 11.3 URL identity — relative vs. verified-absolute only

The first implementation's `/api/assets/{id}` matcher was a boundary-safe substring scan with no
origin awareness — it would have counted `https://foreign.example/api/assets/{id}` as a local
reference purely because the PATH looked identical. Corrected
(`stringContainsAssetReference`, exported for direct unit testing): only two forms count now —

1. The **relative** form, `/api/assets/{id}`, wherever it appears as a URL in its own right. This is
   the only form the app itself ever generates (`media.get.ts`'s `assetUrl`,
   `EldraRichTextEditor.vue`'s `insertImageFromMedia` — both always write a bare relative path, never
   an absolute one).
2. The **absolute** form, but only against a **verified local origin** — read from
   `NUXT_PUBLIC_SITE_URL` if one is ever configured. None is configured in this codebase today
   (confirmed: `nuxt.config.ts`'s `runtimeConfig.public` has no `siteUrl`/`appUrl` key; no
   `NUXT_PUBLIC_SITE_URL`/`APP_URL`/`ORIGIN` appears anywhere in source, scripts, or the Dockerfile),
   so this branch matches nothing today — it exists so a future configured origin activates
   automatically, with no further code change.

A string is checked for "is this match actually the path component of SOME absolute URL" by
scanning backward for a `://host` sequence with no intervening whitespace/quote/bracket; if found,
the match only counts when that origin is on the verified list. Query strings the app actually
generates (`?preset=card`, `&retry=...`) and UUID-prefix collisions (a different, longer or shorter
id that merely shares a prefix) are both covered by the existing identifier-boundary check, tested
directly.

### 11.4 Pagination and explicit scan bounds

The first implementation used `limit: -1` ("no limit") on every list query, copying this
codebase's own widespread convention for "give me everything" — but this trusts Directus's
own `QUERY_LIMIT_MAX` instance setting to also be unbounded, which this module has no way to verify
and must not assume either way. Corrected: every list surface now paginates explicitly through
`safeList`/`loadWorkspaceSchemaRows`, with:

- **Page size**: `SCAN_PAGE_SIZE = 500` rows per request (exported for direct testing).
- **Ordering**: every page is sorted by `id` (confirmed a plain primary key on every collection this
  module queries), so pagination is a deterministic, stable total order — not Directus's
  unspecified default row order, which is not guaranteed stable across requests.
- **Maximum scan work**: `SCAN_MAX_PAGES = 200` pages per surface per check — 100,000 rows. This is
  a circuit breaker against unbounded work on a pathological World, not an expected outcome.
- **Behavior at the bound**: if the last allowed page is STILL a full page (meaning there may be
  more rows beyond it), that surface reports incomplete (`ok: false`) — this module's existing
  fail-closed rule then reports the overall file status `'unknown'`, never a confident `'none'`
  built on a partial read. A page shorter than `SCAN_PAGE_SIZE` ends pagination immediately (the
  common case: one request per surface for any World of realistic size).
- **Absent-collection vs. failed-query, distinguished where it matters**: only the two Content
  Workspace surfaces have a genuine "this whole feature may not be provisioned on this deployment"
  state (`ContentWorkspaceSchemaError`, a 403 on an unprovisioned collection) — reported as `ok:
  true, data: []` ("genuinely nothing to find," not incomplete). Every other surface here queries a
  collection that is either always-core (`entities`, `maps`, `worlds`, …) or already handled via
  `fields: '*'` for an additive-but-likely-present column (`worlds.banner_image`) — there is no
  "maybe this doesn't exist" branch for them, so any failure on those surfaces is a genuine query
  failure (wrong field, permissions, network) and reports `ok: false` (incomplete/unknown)
  unconditionally.
- **Unscoped surfaces are unconditional**: the two Content Workspace surfaces and the platform
  `app_settings` row are queried regardless of which World's Gallery is asking — a cross-World or
  platform-level reference can never be missed merely because the file itself belongs to the
  requesting World. Confirmed by a direct test (`checkFileUsage` called with two different
  `worldId`s against the same unscoped mock data, same result both times).

### 11.5 A second broken filter found and fixed (beyond the one named in §0)

While rebuilding the `maps` query against the real field names (not copying the prior
`collectWorldFileUsage` query verbatim), the `maps` surface itself was found to have the SAME bug
class as §0's `world_page_presentations` fix: the pre-existing delete-route check filtered
`maps` by `world_id`, but the real, only-ever-used scoping column on that collection is `world`
(confirmed: `directus-maps.ts`'s `listMaps`/`createMap`, `maps.get.ts`, and every other
`maps/**` route all filter/write `world`). This check had silently never matched anything either.
Fixed alongside the `world_key` fix, as the same class of correction to already-shipped behavior.

### 11.6 Copy URL traced end-to-end — and the real absolute-URL paste path it does NOT cover

Traced the Gallery's "Copy URL" button (`media.vue`'s `copyUrl(file)`) through to a persisted
rich-text body, as this task required, rather than assuming its behavior:

- `copyUrl` does `navigator.clipboard.writeText(file.url)`, where `file.url` is always the
  **relative** `/api/assets/{id}` produced by `media.get.ts`'s `assetUrl()`. Pasted into
  `EldraRichTextEditor.vue`, that plain text stays plain text — there is no paste rule anywhere in
  this editor (confirmed: zero matches for `paste`/`PasteRule`/`handlePaste` in the file, and the
  installed `@tiptap/extension-image@3.29.2` itself ships no `addPasteRules` at all) that would turn
  a bare pasted URL string into an `<img>`. So the literal "Copy URL" button output can only ever
  reach a persisted body as the relative form already covered by §11.3's case 1 — no gap there.
- The **real** absolute-URL path is different: `EldraImage` (`EldraRichTextEditor.vue`'s
  `Image.extend({...})`) adds custom attributes/`renderHTML` but never overrides `parseHTML`, so it
  inherits the base extension's rule unmodified — confirmed from source
  (`@tiptap/extension-image`'s `parseHTML() { return [{ tag: 'img[src]:not([src^="data:"])' }] }`).
  That rule matches **any** pasted HTML containing an `<img src="...">`, from anywhere — including a
  browser's native "Copy image" / copy-a-selection-containing-an-image action on this app's own
  rendered `<img>` elements (the Gallery preview, an already-embedded article image, …). A DOM
  `<img>`'s `.src` IDL property is always the browser-resolved **absolute** URL, and that is what
  gets serialized into the HTML such an action places on the clipboard — not the literal relative
  attribute string. Pasting that HTML hits the same unmodified `img[src]` rule, and
  `editor.getHTML()` (the editor's actual save path, `EldraRichTextEditor.vue` line 376) round-trips
  that absolute `src` verbatim into the persisted body via `EldraImage`'s own `renderHTML`. So an
  absolute URL under this app's **real, currently-deployed** origin — not a hypothetical foreign one
  — can legitimately appear in saved content today, with no admin action beyond an ordinary
  copy-paste.
- **No existing trusted-origin configuration was found to reuse.** Searched explicitly for
  `window.location.origin`, `useRequestURL`, and `APP_URL`/`SITE_URL`/`PUBLIC_URL`/`BASE_URL`/
  `ORIGIN`/`APP_ORIGIN`/`NUXT_HOST`/`NUXT_ORIGIN` across the app/server source, scripts, and config —
  zero hits. `nuxt.config.ts`'s `runtimeConfig.public` has exactly one entry, `directusUrl`, which is
  Directus's own origin (a different host entirely from this Nuxt app) and cannot substitute.
  `NUXT_PUBLIC_SITE_URL` (§11.3's `verifiedLocalOrigins()`) is therefore genuinely new configuration,
  not a duplicate of something already established.
- **Deriving the origin from the inbound request's own Host header was considered and rejected.**
  It would make the fix work with zero new configuration, but was explicitly ruled out: this task's
  own instructions forbid trusting an arbitrary caller-supplied Host header, and a request-derived
  value is exactly that — a Host header reaching the Nitro server is not guaranteed to reflect the
  real deployment origin (e.g. a server exposed without a trusted terminating proxy in front of it).
- **Conclusion: under today's default, unconfigured deployment, this specific case — an absolute
  URL produced by copying a rendered image element rather than the Copy URL button — is NOT
  recognized by the scanner.** This is a real, acknowledged gap, not an oversight: pinned directly by
  a failing-if-fixed-silently test
  (`tests/server/utils/media-usage.test.ts`'s "does NOT recognize an absolute-origin `<img>` … under
  the default, unconfigured deployment"), and closed only once the deployment requirement below is
  met.

**Deployment requirement (new, not previously documented):** set `NUXT_PUBLIC_SITE_URL` to this
deployment's real public origin (e.g. `https://eldra.example.com`, no trailing slash) for the usage
scanner to recognize absolute-origin `/api/assets/{id}` references under that origin. Until set, a
file referenced only via a copied-image-element absolute URL will show "No references found" in the
Gallery and can be deleted even though it is still in use — the relative form (the Copy URL button,
and everything the app itself generates) is unaffected either way and is always recognized. A
regression test pins both the configured and unconfigured behavior using the actual
`EldraImage`-rendered `<img>` shape (`data-size`/`data-align`/class list), not a synthetic tag.

### 11.7 Scan cost — exact request counts, Gallery-load blocking, and what remains unmeasured

Precise numbers, not the earlier report's "roughly 8-10 queries" estimate — counted directly against
`loadWorldUsageContext`'s own 12 per-surface calls:

- **Minimum requests per call** (an empty World — no entities, maps, or eras): **9** Directus
  requests — `world` (1, `safeOne`) + `pagePresentations` (≥1) + `entities` (≥1) + `maps` (≥1) +
  `eras` (≥1) + `contentWorkspace` (≥1) + `contentEntityRevisions` (≥1) + `appSettings` (1,
  `safeOne`); `blocks`/`sceneLayerObjects`/`mapPins`/`events` are skipped entirely (0 requests, not 1)
  when their parent id list is empty.
- **Typical case** (a World with at least one entity, one map, and one era, each fitting in a single
  500-row page): **13** requests — the 9 above plus `blocks`, `sceneLayerObjects`, `mapPins`, and
  `events`, one request each.
- **Absolute worst case**: 10 of the 12 surfaces paginate (`pagePresentations`, `entities`, `blocks`,
  `maps`, `sceneLayerObjects`, `mapPins`, `eras`, `events`, `contentWorkspace`,
  `contentEntityRevisions`); each can issue up to `SCAN_MAX_PAGES = 200` requests before giving up
  incomplete. `world` and `appSettings` are always exactly 1 request each (`safeOne`, never
  paginated). Worst case: `10 × 200 + 2 = **2,002** Directus requests for a single
  `checkFileUsage`/`checkFilesUsageBatch` call — regardless of how many file ids are in the batch,
  since the World context is loaded once and matched in memory per id. **The existing
  100,000-rows-per-surface ceiling (§11.4) bounds row count only — it says nothing about this request
  count, about latency, or about response payload size**, which is exactly the distinction this task
  asked to make explicit:
  - **Latency**: every one of these requests runs **sequentially** (`loadWorldUsageContext` is a
    straight-line sequence of `await`s, not `Promise.all`) — there is no parallelization across
    surfaces today. Per-request Directus latency in this environment was not measured, so no
    end-to-end time estimate is given here; what can be stated precisely is that total latency scales
    linearly with however many of the 9–2,002 requests above actually execute, with zero concurrency
    to offset it.
  - **Payload size**: `SCAN_PAGE_SIZE = 500` bounds row *count* per page, not row *size*. Several
    surfaces fetch full, unbounded jsonb columns per row — `block_instances.data`,
    `content_workspace_entities.authored_presentation`, `content_entity_revisions.diff`/`snapshot` —
    so a page of 500 rows on any of those surfaces could still be a large JSON response; this was not
    measured against any real-World data and is not bounded by anything in this module.
- **Gallery loading blocks on the full batch.** `server/api/worlds/[id]/media.get.ts` `await`s
  `checkFilesUsageBatch` before returning its response at all — the Gallery listing request does not
  return file rows first and stream usage status in afterward; a slow or large-World usage batch
  delays the entire file listing, not just the status chips.
- **Not redesigned in this pass**, per this task's own instruction — no batching/parallelization
  change, no payload-size limiting. Recorded here as an explicit, unmeasured, large-World performance
  limitation for a future pass to address, not as something fixed now.

### Status

Implemented, reviewed, and corrected per the completeness check above, including the Copy URL /
absolute-origin paste trace (§11.6) and the scan-cost accounting (§11.7). All verification (54
`media-usage.ts` unit tests, plus route-level tests for the listing/delete/usage-detail endpoints,
full suite, typecheck/lint diff, and a production build) is unit/API-level only — no browser
automation was available in this environment. A real browser walkthrough, including verifying the
`NUXT_PUBLIC_SITE_URL` deployment requirement in §11.6 once it is actually configured in a real
environment, is still the owner's outstanding acceptance step.
