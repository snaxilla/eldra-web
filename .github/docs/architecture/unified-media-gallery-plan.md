# Unified Media Gallery — Recovery, UX Trace, and Delivery Plan

Investigation/documentation only. Nothing in this pass changes Gallery behavior, schema, or
deletion policy. This document is the **single combined plan** for the three pieces the owner
approved as one coordinated project — media usage tracking (already shipped, recovered below),
a file-browser-style Gallery/picker overhaul (not started), and multi-select/delete (not
started) — so that work proceeds as bounded passes on one system, not a parallel rebuild next to
the one described in
[media-gallery-usage-tracking-trace-and-plan.md](media-gallery-usage-tracking-trace-and-plan.md).
That document is NOT superseded — it remains the authoritative, line-level trace of every
usage-tracking surface, its privacy rules, and its scan-cost accounting. This document assumes it
and builds the browser/organization/multi-select layer on top.

**The external `Eldra_Lets_Role_Backlog_Handoff(1).md` was not available in this session** —
searched the filesystem directly (home directory, `/opt/eldra`, `/tmp`); no match. Section 6 below
proceeds entirely from the task's own written requirements, per the task's explicit instruction
not to invent its contents.

## 1. Recovered current state

### 1.1 Usage tracking — committed, matches its own trace doc exactly

Commit `4101225` (`feat(media): Media Gallery usage tracking and single-delete protection`) is the
tip of `main` as of this pass (one unrelated commit, `dfa9732`, an authentication fix, sits on top
of it — unrelated to Gallery). `git status` shows nothing uncommitted under `server/utils/media-usage.ts`,
`server/api/worlds/[id]/media**`, or `app/pages/worlds/[id]/media.vue` — this feature is fully
committed, not in-progress.

Read directly against the code (not assumed from the doc):

- [server/utils/media-usage.ts](../../../server/utils/media-usage.ts) — matches §11 of the trace
  doc exactly: 10 World-scoped + 2 unscoped-platform surfaces, explicit `SCAN_PAGE_SIZE=500`/
  `SCAN_MAX_PAGES=200` pagination (§11.4), fail-closed-to-`'unknown'` on any sub-query failure,
  the `world_key`/`world`-not-`world_id` filter fixes (§0, §11.5), the origin-verified
  `stringContainsAssetReference` URL-identity check (§11.3), privacy-safe `'Protected reference'`
  labels gated by `mayReadRecord`/`can(principal, 'world.settings.edit', ...)`.
- [server/api/worlds/[id]/media.get.ts](../../../server/api/worlds/%5Bid%5D/media.get.ts) —
  batched usage via `checkFilesUsageBatch`, one call per listing request, `requireCapability(principal,
  'world.entity.edit', ...)` gating the whole route, `limit: 240` fixed page size (no cursor/offset
  param exposed to the client at all — see §3 below).
  Confirmed: the `/files` query filters `type: { _starts_with: 'image/' }` — **audio or any other
  media type is not merely unsupported in the UI, it is excluded at the Directus query itself.**
- [server/api/worlds/[id]/media/[fileId]/index.delete.ts](../../../server/api/worlds/%5Bid%5D/media/%5BfileId%5D/index.delete.ts) —
  fresh `checkFileUsage` call (never trusts the listing snapshot), `verifyFileBelongsToWorld` guard,
  `'unknown'`→409 and `'in-use'`→409 with labels, only then the real Directus delete, then
  `clearCachedThumbnail`. **Single-file only — there is no bulk-delete endpoint today.**
- [server/api/worlds/[id]/media/[fileId]/usage.get.ts](../../../server/api/worlds/%5Bid%5D/media/%5BfileId%5D/usage.get.ts) —
  on-demand re-check, same shared function, same capability gate.
- [app/pages/worlds/[id]/media.vue](../../../app/pages/worlds/%5Bid%5D/media.vue) — the current
  full-page Gallery. Grid only (no list view, no thumbnail-size control), single native
  `<input type=file>` upload, server-side search (the `search` ref is a `useFetch` query param,
  not client-side filtering — confirmed line 74-82: `filteredFiles` is a pass-through computed,
  no `.filter()` anywhere), per-card usage badge + `<details>` disclosure, single-select preview
  modal, `window.confirm`-gated single delete. No checkboxes, no folders, no type filter chips (moot
  today since only images are ever returned), no New Folder action.
- [app/components/world/WorldMediaPicker.vue](../../../app/components/world/WorldMediaPicker.vue) —
  the current contextual picker. Confirms the "browsing must not save the caller's draft" contract
  is already correctly implemented: `pickFile` only sets local `selectedFile.value`; the actual
  `emit('select', file)` fires only from an explicit "Use This Image"-style button or a deliberate
  double-click (`selectFile`), never from merely clicking/highlighting a card. Upload, Escape,
  focus-trap-while-nested (via Reka-UI's `FocusScope`), and cancellation are all implemented and
  already correct — do not re-litigate these when building the new shared core; the main gap here is
  **organization** (search-only, no folders/filters) and **code duplication** with `media.vue`
  (near-identical thumbnail/upload/search logic maintained twice — see §4).

Three of the four limitations listed in the task's own "Known limitations to preserve
accurately" are confirmed still true by reading the current code: localStorage-only Sheet theme
images (trace doc §11.2, confirmed again at `app/components/characters/SheetManageCharacterRail.vue`'s
`selectSheetThemeMedia`/`sheetThemeStorageKey`), copied-external-URL blind spots (§11.6), and the
TOCTOU gap between usage-check and delete (media-usage.ts's own header comment, unchanged). Token
rotation remains explicitly out of scope and untouched, per standing instruction.

**Correction (Unified Gallery Pass 1 pass, superseding the claim this document originally made
here):** the hardcoded-Directus-credential finding from trace doc §0 was **already fixed and
committed** before this document's own investigation pass began — `git log` shows
`c006c0b fix(security): remove hardcoded Directus credential from app-settings route` already on
`main`. [server/api/admin/app-settings.get.ts](../../../server/api/admin/app-settings.get.ts) now
reads `useRuntimeConfig()` for both the base URL and the service token, matching its `.patch.ts`
sibling — no credential is hardcoded there today. This document's original claim that it was
"confirmed still present" was stale at the time it was written; not touched by this pass either
way, since there was nothing left to touch.

### 1.2 Consumer inventory — 11 real integration points, one confirmed contract break

`grep` for `<WorldMediaPicker` (not just the string, which also appears in explanatory comments in
4 other files with no actual usage) finds exactly 11 real consumers:

| Consumer | Purpose | Selection handling |
|---|---|---|
| `EldraRichTextEditor.vue` | Insert image into article/rich-text body | inserts `/api/assets/{id}` into Tiptap body |
| `AdminWorldPropertiesPanel.vue` | World Banner | sets `worlds.banner_image` |
| `AdminHomebrewDraftImagePicker.vue` | Homebrew draft image | sets a draft's image field |
| `StudioEntityEditor.vue` | Admin Studio entity image | sets an entity's image field |
| `SheetManageCharacterRail.vue` | Sheet background theme | **localStorage only** — not server-trackable (§1.1) |
| `WorldEntityInteractivePage.vue` | Location image | sets `entities.image` |
| `WorldPagePresentationPanel.vue` | Page background | sets `world_page_presentations.background_file_id` |
| `MapImageOverlayEditor.vue` | Image Overlay | sets `scene_layer_objects.properties.imageFileId` |
| `entities/[entityId]/index.vue` | Article cover image | sets `entities.image` |
| `maps.vue` | Map image | **re-uploads a NEW file**, see below — does not reference the picked id directly |
| `timelines/[timelineId].vue` | Timeline event image | sets the event-meta HTML comment |

**Integration risk #1 (confirmed, real): `timelines/[timelineId].vue` binds the picker with `:open`
(one-way) + `@close="eventImagePickerOpen = false"`, but `WorldMediaPicker.vue` has no `close` event
— it only emits `update:open` (every other consumer uses `v-model:open`).** Selecting an image still
works (`pickEventImage` itself sets `eventImagePickerOpen.value = false`), but Escape or clicking the
backdrop while this specific picker is open calls the component's internal `close()`, which sets the
internal `isOpen` computed via its setter — that setter only *emits* `update:open`; since this
consumer never listens for it, `eventImagePickerOpen` never flips to `false`, and the picker's own
`v-if="isOpen"` re-reads `props.open` (still `true`) on the next reactivity pass. **Net effect: in
this one consumer, Escape/backdrop-click does not close the dialog.** Fix is a one-line contract
correction (`@update:open="eventImagePickerOpen = $event"` or switch to `v-model:open`), not a redesign
— flagged here because any shared-core rewrite must not silently re-introduce or paper over this, and
because it's a concrete example of exactly the integration risk section 4 of the task asked to find.

**Integration risk #2 (confirmed, real): picking an existing Gallery image for a Map does not
reference the original file — it re-downloads and re-uploads it as a brand-new Directus file.**
`maps.vue`'s `selectGalleryImage` (line 138) calls
[app/lib/maps/gallery-selection.ts](../../../app/lib/maps/gallery-selection.ts)'s
`buildFileFromGallerySelection`, which fetches the picked file's own blob and constructs a new `File`
object, fed through the same `uploadMap()` path a fresh upload would use. Consequences: (a) every
"reuse this Gallery image as a Map" action silently doubles storage for that image under two distinct
`directus_files` rows; (b) `media-usage.ts`'s `maps.image_file` surface will correctly report the
*new* file as used, but the *originally picked* Gallery file shows no reference from this action at
all — which is correct given what actually got referenced, but will likely surprise a GM who expects
"Usage: Map X" on the file they picked. This is Maps-specific (confirmed only here; the other 10
consumers set a field directly to the picked file's id, which is the only pattern `media-usage.ts`'s
surfaces are built to recognize) — not something to silently "fix" as part of folder/multi-select work,
but real enough to name as a pre-existing behavior a shared browser core must not assume away.

## 2. Target experience — gap against what exists today

Section 2 of the task's requirements, checked individually against §1:

| Desired | Status today |
|---|---|
| Folder navigation + New Folder | **Does not exist at all** — see §3 |
| Search | Exists (server-side, both surfaces) |
| Media-type filters | **Does not exist** — not meaningfully needed today since only `image/*` is ever returned, but the architecture must not hardcode that (§4) |
| Thumbnails + filenames | Exists (`card`-preset thumbnails, both surfaces) |
| Grid/list views, adjustable thumbnail size | **Grid only, fixed size, both surfaces** |
| Upload action | Exists, both surfaces |
| Storage usage display | **Does not exist** — no aggregate/World-level size shown anywhere today, only per-file `filesize` |
| Usage badges + expandable details | Exists (`media.vue` only — `WorldMediaPicker.vue` has none) |
| Multi-select + bulk delete | **Does not exist** — single-select, single confirm, single delete only |
| Picker: type restriction by field | Not applicable yet (only images exist); must be a real parameter once audio is added |
| Picker: explicit selection action, no draft-save on browse | **Already correct** (§1.1) |
| Picker: admin-only ops gated | Delete/New-Folder don't exist in the picker at all today to gate |

## 3. Folder / storage support trace

**Directus's own built-in folder system (`directus_folders`, `directus_files.folder`) is never
referenced anywhere in this codebase** — confirmed by an explicit grep across `server/`, `scripts/directus/`,
and `app/` for `directus_folders`/`folder_id`/`.folder` with zero hits outside node_modules. There is no
application-specific folder table either. Organization today is exactly one dimension: the integer
`world_id` column added by
[scripts/directus/create-media-world-scope-schema.mjs](../../../scripts/directus/create-media-world-scope-schema.mjs)
onto the system `directus_files` collection — flat, one level, World-scoped only. No parent-child
structure, no move/rename semantics (there is nothing to move between), no root/unfiled distinction
(every listed file IS the root, there is no other level).

**Recommendation: do not adopt Directus's built-in `directus_folders`.** It is a real, hierarchical
collection Directus ships, but nothing in this codebase's authorization model (`requireCapability`,
`can()`, World-scoped capabilities) has any way to attach World ownership to a `directus_folders` row
— the task's own instruction not to assume Directus folders enforce World authorization is correct
and is the deciding factor: adopting them would require building a parallel ownership/scoping layer
for a Directus-native collection this app does not otherwise touch, duplicating exactly the kind of
scoping work `world_id` on `directus_files` already solved once. **Smallest appropriate model:** a
new, application-owned `media_folders` collection — `id`, `world_id` (same integer-FK convention as
every other per-World collection), `parent_folder_id` (nullable self-reference, one level of nesting
is enough for the stated use case but a self-reference costs nothing extra to support more), `name`,
`created_at`. Add `directus_files.folder_ref` (a new, app-owned field — deliberately NOT reusing
Directus's own system `folder` field, to avoid any ambiguity with Directus's native folder UI/behavior
this app does not otherwise use) as a nullable foreign key to it. `NULL` = root/unfiled, matching
today's implicit "everything is root" behavior with zero migration needed for existing files.

**Required invariant, concretely:** moving a file is an update to `folder_ref` alone — the file's `id`
never changes, so every usage-tracking surface in `media-usage.ts` (which all key on file id, never on
a derived path) is unaffected by a move. Renaming a folder is an update to `media_folders.name` alone.
**Deleting a folder must never cascade-delete its files** — on folder delete, every file whose
`folder_ref` pointed at it must be re-parented to `NULL` (root) in the same operation, never deleted;
this needs its own explicit route logic, since Directus's default FK behavior for a dropped reference
with no `on_delete` policy specified is implementation-specific and must not be relied upon implicitly.

**Original-file bytes vs. actual disk usage, concretely (corrected in the Unified Gallery Pass 1
pass — this section originally overclaimed `Σ filesize` as "physical storage"):**
`directus_files.filesize` (already read today, `media.get.ts`'s `normalizeFile`) is the byte count
of the ORIGINAL uploaded file only. It does NOT represent actual disk usage for that file: it
excludes any derivatives (the `card`-preset thumbnails `media-thumbnails.ts` generates and caches),
Directus/filesystem storage overhead, and any replication the deployment's storage backend applies
underneath Directus. A "World storage usage" figure built from `Σ filesize` is therefore a derived,
original-file-bytes total, not a disk-usage measurement — it must be labeled as exactly that
("Original file size used by this World's media," not "storage used" or "disk usage"), must NOT be
presented as or compared against total server disk usage, and no quota should be invented; nothing
in this codebase configures or reads a Directus storage quota today.

## 4. Shared architecture

**Component/state boundary**, following this codebase's own "Business logic in composables, presentation
in components" convention (CLAUDE.md) and reusing `app/lib/maps/gallery-selection.ts`'s own precedent for
extracting non-trivial logic out of a `.vue` file so it is independently testable:

- **`useMediaBrowser(worldId, options)` composable** — the reusable core. Owns: folder navigation state
  (current `folderId`, breadcrumb trail), filters (search text, `mediaType: 'image' | 'audio' | 'all'`,
  future-proofed even though only `'image'` does anything yet), view mode (`grid | list`), thumbnail
  size, selection state (a `Set<string>` of selected file ids — multi-select-ready from day one, a
  single-select picker is just a `Set` capped at size 1), and the actual data fetch
  (`$fetch`/`useFetch` against `/api/worlds/:id/media`, extended per §3/§6 below). Returns reactive state
  + actions (`openFolder`, `setFilter`, `toggleSelect`, `selectAll(scope)`, `upload`, `requestDelete`,
  `refreshUsage`) — no DOM, no dialog chrome, directly unit-testable the same way
  `buildFileFromGallerySelection` already is.
- **`MediaBrowserGrid.vue` / `MediaBrowserToolbar.vue`** — presentation-only, consume the composable's
  state via props, emit the same actions back up. This is where grid/list layout, thumbnail-size control,
  folder breadcrumbs, and the usage badge/details disclosure (already-correct markup from `media.vue`,
  moved here rather than duplicated) live.
- **Full-page host** (`media.vue`, rewritten to a thin host): mounts `useMediaBrowser` + the shared
  components, adds page chrome (the ornate panel header, `WorldSearchFallbackDrawer`), and the
  bulk-delete confirmation dialog (§6).
- **Picker host** (`WorldMediaPicker.vue`, rewritten to a thin host): mounts the SAME composable +
  components inside its existing Teleport/FocusScope/Escape-handling shell (§1.1 — that shell is
  already correct, keep it as-is), restricts `mediaType` to whatever the caller passes (new, optional
  prop — defaults to `'image'`, preserving every current consumer's behavior with zero caller changes),
  and keeps its own explicit "Use This Image" emit — never auto-emitting on mere selection, preserving
  the already-correct no-draft-save contract from §1.1.
- **Capability checks**: unchanged gate (`world.entity.edit` for browse/upload/delete, per media-usage.ts's
  own existing §9 decision #3) at the API layer; New Folder/Move/Rename/bulk-delete gated the same way —
  no new capability invented, consistent with "Administrative operations must only appear with appropriate
  permissions" by hiding those specific controls client-side when `useAuth`'s current World-role check
  fails `world.entity.edit`, same pattern `media.vue`'s Upload button already uses implicitly.
- **Usage loading kept independent of basic browsing — IMPLEMENTED in Pass 1 (see §8), correcting
  this section's own original wording.** This section originally proposed resolving usage "lazily,
  only for files actually visible," implying a per-visible-file request would be cheap. That was
  wrong and was corrected before implementation: `checkFileUsage`/`checkFilesUsageBatch` always run
  the FULL `loadWorldUsageContext` scan (every usage surface, World-wide) regardless of how many
  file ids are requested — a single-file call costs the same as a 240-file batch call. One request
  per visible CARD would therefore multiply the existing "9–2,002 sequential Directus requests per
  scan" cost (trace doc §11.7) by however many cards are on screen, making things dramatically
  WORSE, not better. The only correct pattern, and the one actually built: `GET .../media` returns
  file rows only (no usage, no scan at all); the client then issues exactly ONE batch request
  (`POST .../media/usage-batch`) for the whole currently-displayed set. See §8/§5 below for the
  implemented mechanics (admission bound, client scheduling, staleness/World-switch guards).
- **Audio, future**: `mediaType` as a first-class filter/prop (above) and the Directus query's
  `type: { _starts_with: ... }` becoming parameterized rather than hardcoded to `image/` is the entire
  seam needed to add audio browsing later — no core redesign required, confirming the task's "support
  image and future audio browsing in the design" without building playback/sync/YouTube/Spotify (explicitly
  out of scope) now.

## 5. Usage-scan cost and freshness — IMPLEMENTED in Pass 1

Corrected cost model (see §4's own correction note): a usage scan's cost is per-CALL, not
per-file-id — `checkFileUsage`/`checkFilesUsageBatch` both run the identical full
`loadWorldUsageContext` (every surface, World-wide) regardless of whether 1 or 240 ids are
requested. The only lever that actually reduces cost is reducing the NUMBER OF CALLS, never the
ids-per-call. This is exactly what Pass 1 implements:

| Trigger | Before Pass 1 | After Pass 1 (implemented) |
|---|---|---|
| Gallery load | `GET .../media` ran a full scan inline, blocking the file list behind it | `GET .../media` returns file rows only, zero scans (confirmed by this pass's own regression test: `media.get.test.ts`'s "zero usage scans on listing" describe block asserts no usage-surface Directus call happens). The client then issues exactly ONE `POST .../media/usage-batch` call for the displayed page. |
| Picker open | **Correction**: BEFORE Pass 1, opening the picker DID indirectly run a full scan — `WorldMediaPicker.vue`'s `loadMedia` calls the same `GET .../media` listing endpoint `media.vue` uses, and that endpoint used to run the inline scan on every call, regardless of caller. The picker never *displayed* that usage data, but it still paid the cost. | After Pass 1 removed the inline scan from `media.get.ts`, opening the picker performs **zero** usage scans. What did NOT change: the picker never explicitly requested a scan of its own (no `usage-batch` call) and still doesn't — it never displayed usage and must not start scanning just to let a caller select artwork. |
| Filter/search change | Re-fetched `/media` → re-ran the full scan every time | File-list-only re-fetch is cheap (no scan); the files-watcher fires exactly one new `usage-batch` call for the new result set, aborting/superseding any still-in-flight older one (never two concurrent batches racing). |
| Retry/details (single file) | Already single-file (`usage.get.ts`), already "one call" — but that one call is still a FULL scan, same cost as a batch | Unchanged in shape, but now routed through the SAME process-local admission bound as the batch endpoint, so a burst of retries cannot stack unboundedly alongside batch traffic. |
| Delete | Single fresh `checkFileUsage` call, fail-closed, never cached | **Correction (scan-admission-bypass follow-up):** also now routed through the SAME admission bound as batch/detail — see below for why the earlier "exempt deletion" design was wrong. |

**Server-side admission bound** (`server/utils/media-usage.ts`'s `withUsageScanAdmission`/
`UsageScanBusyError`/`MAX_CONCURRENT_USAGE_SCANS = 3`): a small, explicit, in-process counter.
`POST .../media/usage-batch`, `GET .../media/:fileId/usage`, **and now `DELETE .../media/:fileId`**
all opt into it; a call beyond the bound fails immediately with a `UsageScanBusyError`, mapped to an
HTTP 503 — never queued, never silently dropped, never folded into a `'none'`/`'unknown'` result
(proven by `usage-batch.post.test.ts`'s, `usage.get.test.ts`'s, `index.delete.test.ts`'s, and the new
`usage-admission-shared.test.ts`'s own concurrency tests: an overflow request rejects with 503 while
genuinely-pending slots are still occupied, a fresh request succeeds again once a slot frees, and a
MIX of batch/detail/delete requests together never exceed the cap, because they share one pool, not
three). **This bound is PROCESS-LOCAL** — a plain in-memory counter with no visibility into any other
replica this deployment may run behind a load balancer; it protects one server process from unbounded
concurrent scan work, not the aggregate load across a multi-replica deployment.

**Correction (scan-admission-bypass follow-up, superseding this document's own earlier design):**
the pre-delete check (`index.delete.ts`) was originally built as a deliberate carve-out from this
bound, reasoning that a delete's fresh, fail-closed check must never be blocked by unrelated
Gallery browsing/retry traffic. That reasoning was backwards: exempting the single most
consequential caller — the one that gates an actual file deletion — from the ONLY concurrency bound
in this module meant an unbounded number of concurrent delete attempts could each still kick off a
full, un-gated scan, defeating the bound's purpose for exactly the traffic it most needs to cover.
Deletion now goes through `withUsageScanAdmission` like every other full-scan caller: a denied
delete returns a controlled 503 and makes **zero** Directus DELETE calls (no fall-through to
deletion without a completed, fresh check) — degrading availability under load is the correct
tradeoff here, not a correctness bypass. The admission slot is acquired exactly once per logical
scan (`checkFilesUsageBatch`/`checkFileUsage` are not wrapped internally, only by each caller, so
there is no risk of nested acquisition/deadlock), and released only once the underlying scan promise
actually settles (the `try/finally` wraps the full `await`, not just the synchronous call that starts
it).

**Client-side scheduling** (`app/pages/worlds/[id]/media.vue`'s `runUsageBatch`): at most one batch
request in flight per component instance — starting a new one aborts (via `AbortController`) and
supersedes (via a monotonically increasing `usageRequestSeq`) whatever previous one was still
pending, so a slow/stale response can never be applied after a newer request has already started
("coalesce to the newest displayed set," never a queue of stale requests). Every displayed file
starts in a client-only `'checking'` state; a 503 from the admission bound resolves to a distinct
client-only `'busy'` state — both render visibly distinct from `'none'`/`'unknown'`, and neither
is ever presented as "No references found" (enforced in the template's `<details>` disclosure,
which now branches on all five states explicitly rather than falling through a catch-all `v-else`).
Switching Worlds aborts any in-flight batch and bumps the sequence counter, so a slow response from
a World the user has since navigated away from is discarded, never applied to the new World's
cards — this is read-the-code verification (no live browser session was driven for this), since
this repo has no component-level browser test harness; the guard itself is a plain sequence/World-id
comparison on the response path, not timing-dependent.

No production scans, no load tests were run to produce any of the above — the cost claims come
from reading `loadWorldUsageContext`'s own call sequence (trace doc §11.7, confirmed unchanged by
this pass) and the new admission/scheduling code's own logic, verified by the test suite referenced
above. **The Gallery's causal role in the earlier production incident remains unproven** — this
plan does not claim it, consistent with the standing instruction; that incident's request-volume
path was authentication/authorization (`resolvePrincipal` and its dependents), a separate,
already-addressed body of work.

Stale-usage handling is unchanged: a file never reports `'unknown'` as `'none'` (fail-closed,
§1.1), and the final pre-delete check is always a fresh, uncached, non-admission-gated call —
multi-select delete (§6, still not built) must keep that same guarantee per batch, not relax it for
throughput.

## 6. Multi-select / delete contract — proposed, not yet built

- **Selection model**: an explicit checkbox per card (not preview-click, which stays reserved for
  "open this file's detail/preview" — matching the task's own "checkbox versus preview/select"
  distinction). A visible selection count and a "Clear selection" action appear once ≥1 file is selected.
- **Select All, explicit scope**: a single control labeled with its exact scope at all times — "Select
  all N visible" (current page) by default; if/when folders (§3) ship, a second explicit option, "Select
  all in this folder," is a distinct, separately-labeled action — never an ambiguous bare "Select All."
  Never silently "all files in this World" without a scope word in the control's own label.
- **Selection lifetime**: cleared on folder change and on World switch (same `watch(worldId, ...)` pattern
  `media.vue` already uses for `usageOverrides`, §1.1) — carried over across filter/search changes only
  for ids still present in the filtered result; an id no longer visible is dropped from the selection
  silently (not an error, just no longer offerable).
- **Bounded batch**: a fixed cap (recommend reusing the existing single-listing page cap, 240, as the
  max selectable/deletable per request — no reason to invent a different number) enforced client-side
  (selection stops accruing past the cap, with a visible message) AND server-side (the bulk endpoint
  rejects a request naming more ids than the cap, never silently truncating the list it acts on).
- **One batch usage pass, not N scans**: the bulk-delete endpoint must call `checkFilesUsageBatch` ONCE
  with the full requested id list (exactly the shape that function already exists for, §1.1's media.get.ts
  precedent) immediately before acting — never one `checkFileUsage` per selected file, which would
  multiply `loadWorldUsageContext`'s own 9–2,002-request cost by however many files are selected.
- **Confirmation dialog**: shows three buckets before any deletion happens — deletable (no reference
  found), referenced (blocked, with the same labels `media-usage.ts` already produces), and unknown
  (blocked, same "could not verify" message `index.delete.ts` already uses) — reusing those exact
  existing strings (§1.1's own established precedent), not inventing new copy.
- **Execution and partial failure**: delete only the "deletable" bucket; each file gets its own real
  Directus delete call and its own per-file outcome (succeeded / failed-with-reason); a results screen
  lists both. **Retry acts only on the failed subset** — never re-issues a delete for an id already
  reported succeeded, even if the user retries the whole batch (track succeeded ids client-side for the
  duration of the one results screen, and server-side the delete is naturally idempotent-safe since a
  second delete of an already-gone Directus file id simply 404s, which the retry UI should surface as
  "already deleted," not as a fresh failure to retry again).
- **Freshness**: the one batch usage pass happens immediately before deletion starts, not reused from
  whatever the Gallery grid showed on load (§5) — same non-negotiable freshness rule as today's
  single-delete path, just batched instead of per-file.
- **Ownership/capability**: `requireCapability(principal, 'world.entity.edit', ...)` gates the whole
  bulk endpoint, same as every other media route; `verifyFileBelongsToWorld` must still run per id (a
  caller could submit ids mixing two Worlds) — failure for one id in the batch reports that specific id
  as failed/not-found, never aborts or silently drops the rest of the batch, and never reveals whether
  the id exists in a DIFFERENT World (same "404, not 403" convention `index.delete.ts` already follows).
- **Thumbnail invalidation**: `clearCachedThumbnail(fileId)` runs only for ids that actually succeeded,
  mirroring the single-delete route's own existing call exactly — not for ids that were blocked or failed.
- **No force-delete bypass**: there is no path, in this proposal, for a caller to override a `'referenced'`
  or `'unknown'` result for any file, bulk or single. If that is ever needed, it is a distinct, explicitly
  owner-approved product decision, not a checkbox in this feature.
- **Transactionality — stated, not promised**: deleting N files is N independent Directus delete calls,
  not one transaction; a crash mid-batch leaves whichever deletes already completed as completed, exactly
  like today's single-delete path, just with more opportunities for a partial outcome. The per-file results
  screen above is the mitigation — accurate reporting, not atomicity.

## 7. Backlog — recorded separately

The broader future items from the task's section 7 (Let's Role dice-renderer prototype, QR/browser table
invitations, GM audio/YouTube/Spotify, freely movable tokens + grid calibration, Party tab, shared
search-ranking reuse, Actions-tab artwork, World Map political polygons, editable text overlays) span many
unrelated subsystems, not the Media Gallery itself, and none had any prior mention anywhere in
`.github/docs/` to enrich (checked directly — zero hits for "Let's Role," "QR," "Spotify," "YouTube," "grid
calibration," "Party tab," "political," "text overlay," "action icon," or "shared search" before this pass).
Recorded as a new document following this repo's own existing per-axis backlog convention (see
[character-decisions-presentation-backlog.md](character-decisions-presentation-backlog.md) and
[content-publishing-backlog.md](content-publishing-backlog.md) for the established shape):
[future-vtt-and-collaboration-backlog.md](future-vtt-and-collaboration-backlog.md). No implementation
order beyond the current Gallery work is authorized by recording them.

## 8. Bounded implementation passes

**Pass 1 — IMPLEMENTED (responsive browsing + batched usage), with a follow-up correction
(scan-admission-bypass close-out).** Supersedes this document's original Pass 1 sketch (a
zero-behavior-change `useMediaBrowser` extraction) — the owner's follow-up task redirected the
first real pass toward the single highest-leverage fix instead: removing the usage scan from
`GET .../media` entirely, adding a dedicated, capability-and-ownership-gated
`POST .../media/usage-batch` endpoint (one `checkFilesUsageBatch` call for the whole requested
set, never per-id), a process-local scan-concurrency admission bound, and client-side scheduling
in `media.vue` (single in-flight batch, abort-and-supersede on a new displayed set, explicit
`'checking'`/`'busy'` states, World-switch invalidation). Also fixed the Timeline picker's
`:open`/`@close` contract break (integration risk #1, §1.2).

A second, immediate follow-up closed three gaps a review of that first cut found: (1) the
admission bound originally excluded `index.delete.ts` as a deliberate carve-out — reversed, see
§5's correction note, since exempting deletion defeated the bound's purpose for its most
consequential caller; (2) `usage-batch.post.ts` bounded input COUNT but not id FORMAT — a
malformed id reaching `verifyFilesBelongToWorld`'s shared `_in` filter risked a Postgres
"invalid input syntax for type uuid" error poisoning the whole batch (the same failure class
documented elsewhere in this codebase for a different `uuid` column), so a `FILE_ID_SHAPE` regex
now filters non-UUID-shaped ids out before any backend call, giving them the same silent-omission
treatment as a foreign id (checked: the client already correctly treated an omitted id as
`'unknown'`, never `'none'` — no client bug was found there); (3) the picker's own comment claiming
it "never trigger[ed] a usage scan" was imprecise about history — corrected to state the real
before/after (see §5's Picker-open row). See §5 for the full, current mechanics.

**Delivered:** `server/utils/media-usage.ts` (`verifyFilesBelongToWorld`, `withUsageScanAdmission`,
`UsageScanBusyError`, `MAX_CONCURRENT_USAGE_SCANS` — now applied uniformly, no exemption),
`server/api/worlds/[id]/media.get.ts` (usage scan removed), `server/api/worlds/[id]/media/usage-batch.post.ts`
(new; input-count bound, UUID-shape validation, dedup, all before any backend call),
`server/api/worlds/[id]/media/[fileId]/usage.get.ts` (admission-gated),
`server/api/worlds/[id]/media/[fileId]/index.delete.ts` (now also admission-gated — no exemption),
`app/pages/worlds/[id]/media.vue` (client scheduling), `app/components/world/WorldMediaPicker.vue`
(corrected doc-only comment), `app/pages/worlds/[id]/timelines/[timelineId].vue` (contract fix).
New/updated tests: `usage-batch.post.test.ts` (UUID fixtures, malformed-id-rejection group),
`index.delete.test.ts` (admission-bound group), and a new `usage-admission-shared.test.ts` proving
batch/detail/delete requests draw from one shared pool, not three. **Explicitly NOT done in this
pass** (left for later passes, per the owner's own scope cut): no `useMediaBrowser` extraction, no
folders/schema, no bulk delete, no Maps re-upload-on-reuse change — only the code needed for the
batching boundary itself was touched.

**Pass 2:** Extract `useMediaBrowser` from the overlapping logic still duplicated between
`media.vue` and `WorldMediaPicker.vue` (thumbnail state, search, upload, and now the usage-batch
scheduling Pass 1 just added to `media.vue` alone) — pure extraction, matching "Prefer
extraction/moving code over rewriting it" (CLAUDE.md), no new behavior. This is the original Pass
1 sketch, deferred rather than dropped: Pass 1's own client-scheduling code is a reasonable second
candidate for this extraction once a second real consumer (the picker, if it ever needs usage
display) or folders (Pass 4) make the duplication costly enough to justify it.

**Pass 3:** Multi-select + bulk delete (§6), reusing Pass 1's batch-usage endpoint and admission
bound directly (`checkFilesUsageBatch` already supports an arbitrary id list — bulk delete's own
"one batch usage pass per selection" requirement is the same call shape, just driven by a delete
intent instead of a listing). Acceptance: every bullet in §6 has a passing unit test (selection
scope labeling, bounded batch enforcement, one-batch-usage-pass, partial-failure reporting,
no-double-delete-on-retry, thumbnail invalidation scoped to successes only).

**Pass 4:** Folders (§3) — new `media_folders` collection + `directus_files.folder_ref`, folder
navigation/breadcrumbs/New Folder (ideally on Pass 2's shared core, if built by then). Acceptance:
moving/renaming a file or folder never changes a file's id or breaks any existing usage reference
(regression-tested against `media-usage.ts`'s existing surfaces, none of which read folder
location); deleting a folder re-parents its files to root, never deletes them (explicit test).

**Pass 5:** Grid/list toggle, thumbnail size control, World storage-usage display (§3's `Σ filesize`,
correctly labeled as original-file bytes, not disk usage). Lowest-risk, purely additive UI.

Each pass is independently shippable and reviewable; none requires the next to be useful on its own
— Pass 1 alone is a perceptible performance and correctness fix (shipped), Pass 2 alone is a pure
refactor with zero user-visible change, Pass 3 alone ships the owner-requested bulk-delete feature,
Pass 4/5 are additive.

## 9. Migration / compatibility requirements

- **Usage-loading split (Pass 1, shipped)**: `GET /api/worlds/:id/media`'s response shape changed —
  `usage` no longer appears on any row at all. Both consumers of that response (`media.vue`,
  `WorldMediaPicker.vue` — confirmed no other caller of this route exists) were updated in the same
  pass, so there was no external contract left unaddressed across a deploy boundary. The picker
  never read `usage` in the first place, so it required no functional change, only a documentation
  comment.
- **New endpoint (Pass 1, shipped)**: `POST /api/worlds/:id/media/usage-batch` is purely additive;
  nothing depended on its absence.
- **Folders (Pass 4, not yet built)**: additive schema only (`media_folders` new collection,
  `directus_files.folder_ref` new nullable field) — every existing file has `folder_ref: NULL`
  (root), requiring no backfill and no behavior change for any file until a GM explicitly files it
  into a folder.
- **Bulk delete (Pass 3, not yet built)**: purely additive new endpoint; the existing single-delete
  endpoint (`index.delete.ts`) is unchanged and keeps working for any caller that still uses it
  directly.
- **Picker prop (`mediaType`, §4, not yet built)**: optional, defaults to today's only behavior
  (`'image'`) — zero changes required in any of the 11 existing consumers (§1.2); only a future
  audio-adding pass would set it explicitly on new call sites.

## 10. Open product decisions (genuine, not manufactured)

1. **Folder depth**: is one level of folders sufficient, or should GMs expect arbitrary nesting (e.g.
   "Maps / Region A / Region A — Detail")? §3's schema supports either via `parent_folder_id`'s
   self-reference at no extra migration cost either way — this is a UX/scope call, not a technical
   constraint, so it's listed here rather than decided.
2. **Maps' re-upload-on-reuse behavior (§1.2, integration risk #2)**: leave as-is (accept the storage
   duplication as a known, narrow quirk) or change Maps to reference the picked file's id directly like
   every other consumer? The latter is a real behavior change to how Map images persist and was explicitly
   out of scope for this investigation-only pass to decide or implement.
3. **Select-All-in-folder vs. Select-All-everywhere**: §6 recommends per-scope, explicitly labeled
   controls and recommends against a bare "select everything in this World" option at all (to keep the
   bounded-batch cap meaningful) — confirm that recommendation, since "bulk delete across folders in one
   action" is a real capability some GMs may expect and explicitly want.
4. **Thumbnail-size persistence**: should the adjustable thumbnail size (§2/§8 Pass 5) persist per-user
   (e.g. `localStorage`, matching the Sheet-theme precedent at §1.1) or reset per session? Pure UX
   preference, no architectural consequence either way.

## 11. Unified Gallery Pass 2 — shared browser, folders, current/history-only usage, styled delete (this pass)

**Correction to §Status below (now stale):** Pass 1 is no longer "implemented, not committed" —
it is `dbeff32` on `main` (`feat(media): Gallery Pass 1 — batched usage scanning, admission bound,
picker fix`), confirmed by `git log`. This pass (Pass 2) was built on top of that commit, in the
working tree, per the task's own "stop for review, no commit" instruction — nothing in this
section is pushed or committed either.

**Recovered vs. newly completed, precisely:** the handoff task arrived mid-session. Recovered
(already done in working-tree state before this continuation): the `media_folders`/`folder_ref`
schema script and its `bootstrap.mjs` registration, `server/utils/media-folders.ts` (create/
rename/move/depth/cycle/duplicate-name validation), the four new folder/move API routes and their
tests, and the full current-vs-history-only usage policy in `server/utils/media-usage.ts` plus the
`acknowledgeHistoryOnly` body/409 branch in `index.delete.ts`. Newly completed in this
continuation: Section C's real pagination/folder-scoping on `media.get.ts` (replacing the old
`limit: 240` ceiling) and its tests; the `useMediaBrowser` composable (Section A) and the full
rewrite of `media.vue` and `WorldMediaPicker.vue` on top of it, including folder navigation/tree/
breadcrumbs/New Folder/Rename Folder/Move-to-folder UI, the `'history-only'` status chip + grouped-
summary + restoration-consequence UI, and the `UModal`-based delete confirmation dialog replacing
`window.confirm` (Section E's UI half — its server half, the fresh-check/acknowledgement logic in
`index.delete.ts`, was already recovered).

### 11.1 Section A — shared browser foundation

`app/composables/useMediaBrowser.ts` (new) is the reusable core, superseding §4's original sketch
in one material way: **usage scheduling and delete confirmation deliberately stay OUT of it**,
living only in `media.vue`. That sketch had proposed folding usage-batch scheduling into the shared
core; the handoff task's own explicit "keep host-specific responsibilities explicit" instruction
overrides it. What the composable DOES own, shared by both hosts: listing (search/folder-scoped,
paginated), folder list/breadcrumbs/child-folder computeds, upload (destination-aware), thumbnail
retry bookkeeping (`failedThumbnails`/`retryTokens`/`thumbnailUrl`), and the folder management
actions (`createFolder`/`renameFolder`/`moveFile`) as plain callable functions — a host simply
chooses whether to render any UI calling them. `WorldMediaPicker.vue` renders folder *navigation*
(breadcrumbs + child-folder chips) but no New/Rename/Move controls, which is what keeps it
management-free without the composable needing a mode flag.

**Zero-work-while-closed, preserved without a new composable option:** the picker passes
`computed(() => props.open ? worldId : '')` as the composable's `worldId` ref. The composable's
existing "falsy worldId early-returns before any fetch" guard (needed anyway for SSR/pre-mount
safety) means a worldId change while the picker is closed resets local state but makes zero
requests — reusing an existing guard rather than adding a `shouldAutoLoad` flag. Opening the picker
(worldId flipping from `''` to the real id) is what triggers the first load, matching the
previous `watch(() => props.open, ..., { immediate: true })` behavior exactly.

**Preserved, verified against the current code, not assumed:**
- Original selected file object/id — `selectFile`'s own emit is unchanged; the composable never
  wraps or re-shapes a file object inside `upload`/listing (it only adds `folderId`, read below).
- Explicit "Use This Image" / deliberate double-click — `pickFile` (single click → local
  `selectedFile` only) vs. `selectFile` (double-click or the button) is unchanged in
  `WorldMediaPicker.vue`; browsing/highlighting never emits `select` and never touches any calling
  form's own draft state.
- Teleport/FocusScope/Escape/focus-return — untouched; `WorldMediaPicker.vue`'s capture-phase
  Escape handler, `FocusScope` wrapping, and Teleport-to-body shell are byte-identical to before
  this pass except for the folder-navigation strip inserted into the header.
- Preview/Copy URL/upload/single-file deletion — Copy URL and the full-screen preview in
  `media.vue` are unchanged; upload now routes through `browser.upload()` (same multipart contract,
  `folderId` appended before `file`, matching `upload.post.ts`'s "field order is load-bearing" note);
  single-file deletion is the new styled dialog (§11.4 below), not removed, just restyled.
- Thumbnail derivatives only — `browser.thumbnailUrl()` is the exact extracted
  `buildCardThumbnailUrl` call both hosts always used; no path anywhere requests a full original for
  a passive preview.

**11 consumers audited against the preserved contract, not rewritten:** `grep -rn "<WorldMediaPicker"
app/` finds exactly 11 real usages (confirmed count, matching the plan's own §1.2 inventory). None
of their `@select` handlers were touched — `EldraRichTextEditor.vue`, `AdminWorldPropertiesPanel.vue`,
`StudioEntityEditor.vue`, `WorldEntityInteractivePage.vue`, `WorldPagePresentationPanel.vue`,
`AdminHomebrewDraftImagePicker.vue`, `MapImageOverlayEditor.vue`,
`entities/[entityId]/index.vue`, `maps.vue`, and `timelines/[timelineId].vue` all destructure the
selected file loosely (`{ id, url }`, `{ id }`, or `any`) — none assert an exact shape, so the one
new field every listing/upload response row now carries (`folderId`) is inert to every consumer.
The `open`/`update:open`/`select` prop-and-emit contract (including the Timeline picker's
Pass‑1‑fixed `v-model:open` usage) is byte-identical; zero consumer files were edited.

**Known, accepted tradeoff — SSR prefetch on the Gallery page is now equivalent to the Picker's
(client-first-load) behavior.** The original `media.vue` used `await useFetch(...)` at the
top level, which pre-rendered the file grid during SSR. The rewrite keeps the SAME top-level
`await Promise.all([browser.loadFolders(), browser.refresh()])` pattern (Nuxt's `$fetch` is
universal, so this still runs during SSR) — so this is **not actually a regression**: first-visit
behavior is unchanged. What DID change is that folder/search/pagination navigation AFTER that
initial load is plain client-side `$fetch`, same as the Picker always was — not a new risk, since
that's also what every other Pass‑1‑era interactive control (search, Refresh) already did.

### 11.2 Section B — folders (schema recovered; UI newly completed)

Schema/backend (recovered, already committed to the working tree before this continuation, not
re-verified line-by-line again here beyond re-running its tests — see §3 above for the full
reasoning, unchanged): `media_folders` (id, `world_id` integer required, `parent_folder_id`
integer nullable self-reference, `name` string required ≤80 chars, `created_at` timestamp
required) + `directus_files.folder_ref` (integer, nullable). `MAX_FOLDER_DEPTH = 5` (explicit,
not arbitrary — deep enough for "Maps / Region A / Region A – Detail," shallow enough no
recursive op risks unbounded work). Same-parent duplicate names rejected case-insensitively.
Cross-World folder access is "404, not 403," matching `index.delete.ts`'s own convention. Folder
deletion and reparenting remain unimplemented, exactly as scoped.

**New in this continuation — the UI.** `media.vue` gained: a left-hand folder tree (indented,
built client-side from the flat `GET .../media/folders` response — no N+1 per-level requests), a
breadcrumb strip (`All Media` / `Unfiled` / nested path), a "New Folder" button (creates as a
child of the current folder scope, or top-level from `All Media`/`Unfiled`), a "Rename Folder"
button (visible only when the current scope is a real folder), and a per-card "Folder" `<select>`
that calls `moveFile`. All four folder-management actions are **Gallery-only** — `WorldMediaPicker.vue`
renders the breadcrumb strip and child-folder chips (read navigation) but none of the
create/rename/move controls, per §11.1's "management stays out of the picker" decision. Moving a
file is confirmed, by code (not just by the pre-existing `moveFileToFolder` implementation), to be
metadata-only: `move.post.ts`'s own test (`move.post.test.ts`, recovered, re-run clean) asserts the
file id in the response equals the id in the request, and no byte transfer, re-upload, or
`/api/assets/{id}` URL change is reachable from that code path.

### 11.3 Section C — listing/pagination/search (newly completed this continuation)

`server/api/worlds/[id]/media.get.ts`: the old hardcoded `limit: 240` (silent ceiling, no client
visibility past it) is replaced with real offset pagination — `PAGE_SIZE = 60` (fixed server-side;
there is no client-adjustable `limit` param at all), `MAX_OFFSET = 10_000_000` (sanity bound on a
client-supplied offset, not a realistic expectation), sort `'-uploaded_on,id'` (an explicit `id`
tie-breaker — `uploaded_on` alone is not unique). Response now carries `hasMore` (true only when a
full page came back — "a full page is inconclusive, a short page is the only confident signal
there's nothing further," the same principle `media-usage.ts`'s own pagination already uses) and
`nextOffset`. `folder` query param has exactly three meanings, matching the UI labels one-to-one:
omitted/`'all'` → whole World, no folder filter; `'unfiled'` → `folder_ref IS NULL`; any other value
→ `folder_ref = that id`, **non-recursive** (a nested folder's files are never silently pulled into
its parent's view). Search (`_or` over title/filename/description) is applied inside whichever
folder filter is already active, so a search while browsing a specific folder or Unfiled never
broadens scope to descendants or to the whole World — exactly matching "search scope must match
visible labels."

21 tests cover this (`media.get.test.ts`: 11 pre-existing + 10 new covering folder scoping — all/
unfiled/specific-folder/folder+search-combined — and pagination — fixed sort+limit+offset-0 by
default, offset forwarding, negative/non-numeric offset clamped to 0, `hasMore`/`nextOffset`
correctness on both a full and a short page). `useMediaBrowser.test.ts` (new, 10 tests) covers the
client side of the same contract: folder-scope changes re-query with the right `folder` value and
reset to offset 0; search changes are debounced into one reload; `loadMore` appends using
`nextOffset` rather than replacing the list and is a no-op once `hasMore` is false; a stale
(superseded) response is discarded, never applied over a newer one; a World switch resets folder
scope/search and reloads from the new World; upload correctly appends/omits `folderId` before
`file` depending on destination.

### 11.4 Section D — current vs. history-only usage (backend recovered; UI newly completed)

Backend (recovered, re-verified by re-running its tests clean): `UsagePlace.kind: 'current' |
'history'`; only the `content_entity_revisions` surface produces `kind: 'history'`, and it is
grouped into exactly ONE place per file (`"Referenced by N saved revisions"`), never one place per
matching row; every other surface is `'current'`. Status priority: `hasCurrent → 'in-use'`, else
`anyFailed → 'unknown'`, else `hasHistory → 'history-only'`, else `'none'` — an incomplete scan can
never report `'history-only'`, even if every surface that DID finish found only history matches
(enforced by a dedicated test: `media-usage.test.ts`'s incomplete-scan-with-history case).

**New in this continuation — the UI.** `media.vue`'s per-card usage chip gained a fifth state,
`'History only'` (distinct styling, a sky-toned border rather than the amber `'in-use'` or red
`'unknown'` treatments), and its `<details>` disclosure renders the grouped place labels as-is
(already pre-summarized server-side, so no client-side grouping logic was needed). The delete
dialog (§11.5) is where the owner's reported acceptance gap actually gets fixed end-to-end: a
history-only file's dialog explicitly states the restoration consequence — *"Revision history
itself is never deleted or rewritten. If an old revision is ever restored afterward, it may show
missing artwork where this image used to be — the image itself will not be recoverable from that
reference once deleted"* — and requires a checkbox acknowledgement before Delete enables.
Protected/shared/cross-World confidentiality is unchanged (grouped labels never expose a record id,
title, or owner — confirmed by `media-usage.test.ts`'s existing privacy-label tests, untouched by
this pass). Documented blind spots (localStorage-only Sheet themes, external/copied-URL uses) are
restated verbatim in the dialog's own "No references found" branch, same wording `media.vue`
already used before this pass — "No references found" is never presented as a universal safety
guarantee.

### 11.5 Section E — styled single-delete confirmation (server recovered; dialog UI newly completed)

Server (recovered, re-verified clean): `DELETE .../media/:fileId` reads `{ acknowledgeHistoryOnly
?: boolean }` from the body (missing body/field = `false`, never an implicit yes), runs a FRESH
`checkFileUsage` (never the listing/dialog's own earlier snapshot) through the same
`withUsageScanAdmission` bound batch/detail already use, and blocks on `'unknown'`, `'in-use'`, or
(`'history-only'` AND not acknowledged) — in that order, before any real Directus DELETE call.
Because acknowledgement is checked against this SAME fresh result, "new current usage appeared
after the dialog opened" is handled for free: that case is already `'in-use'` by the time this
runs, so the `'in-use'` branch fires first and acknowledgement never reaches the bypass path — there
is no second, separate "did it change" check needed.

**New in this continuation — the dialog itself.** `media.vue`'s Delete button now opens a `UModal`
(this codebase's established dialog primitive, `v-model:open`/`title`/`description`/`#body`,
confirmed against `CharacterSpellcastingPanel.vue`'s own usage) instead of calling
`window.confirm`. Opening it fires one fresh `GET .../media/:fileId/usage` call (never trusts the
card's own batch/cached status) and shows: filename + thumbnail, a "Checking usage..." state while
that call is in flight, then exactly one of — blocked (in-use/unknown/busy, with the reason spelled
out and no Delete path at all), history-only (the restoration-consequence text + a required
acknowledgement checkbox), or none (a plain "No references found" notice with the same blind-spot
caveat). Cancel and the backdrop/Escape path (`UModal`'s own `@update:open`) both route through one
`closeDeleteDialog()` that resets all dialog state — neither ever deletes. The Delete button is
disabled while checking, while busy/blocked, while an unacknowledged history-only file sits unchecked,
and while a delete request is already in flight (`deleting` ref) — the last of these is also
re-checked at the top of `confirmDelete()` itself, not just via the disabled attribute, so a queued
duplicate submit (e.g. an Enter-key repeat) cannot slip through. A failed delete (the server
rejecting with a fresh 409 the dialog's own earlier check didn't see — e.g. a race) shows its
message inline and leaves the dialog open, exactly as required — it never silently closes on
failure.

### 11.6 Section F — schema/permissions/compatibility

**Idempotent provisioning, registered:** `scripts/directus/create-media-folders-schema.mjs`
(check-before-create for the collection and both new fields) is registered in
`scripts/directus/bootstrap.mjs`'s `SCRIPTS` array, immediately after
`create-media-world-scope-schema.mjs`.

**Exact migration order (boundary-review correction — supersedes the deploy-first order this
section previously gave):** `media.get.ts`'s plain "All Media" listing now has its own
pre-migration-compatibility fallback (removes `folder_ref` from the query and retries once if the
first attempt fails — see this file's own Section C notes), so deploying this code ahead of
migration would not actually break ordinary browsing/upload. The order below is still the
deliberately *stricter* one, chosen to remove even that window rather than rely on the fallback in
production:

```
# 1. Push the code (merge/push this branch to main).
# 2. Run the STANDALONE schema script -- not the full bootstrap -- against the real deployment's
#    Directus, using a SCHEMA-privileged credential (DIRECTUS_SCHEMA_TOKEN, falling back to
#    DIRECTUS_TOKEN if unset -- see the script's own header):
node scripts/directus/create-media-folders-schema.mjs
#    (idempotent; the full bootstrap.mjs also works but is not required for just this schema.)
# 3. Verify RUNTIME service-role permissions -- NOT the schema token's access, which proves
#    nothing about the token the deployed app actually uses (server/utils/directus.ts only ever
#    reads DIRECTUS_TOKEN, never DIRECTUS_SCHEMA_TOKEN). A bare GET only proves read access.
#    Required runtime grants: media_folders -- create, read, update (no delete; folder
#    deletion/reparenting isn't implemented by the app). directus_files -- read, update,
#    specifically covering the new folder_ref field. Verify with a DISPOSABLE create -> update ->
#    read cycle against media_folders, plus a disposable directus_files.folder_ref write/revert,
#    using the runtime token -- then clean up the disposable row. A 403 despite step 2 succeeding
#    means permissions, not schema, are missing (CLAUDE.md's own standing warning, confirmed again
#    directly against this script: it does not grant permissions itself).
# 4. Deploy the application build (unchanged Dokploy flow).
# 5. Verify application functionality: open the Gallery, confirm "All Media"/"Unfiled" both load,
#    create a disposable folder, upload into it, move a file via its Folder dropdown, rename the
#    folder, refresh and confirm the folder/file still show correctly.
```

**Pre-migration behavior (before step 2 has ever run on a given deployment):** every
folder-aware route and the composable's own `folderBelongsToWorld`/`listFolders` calls hit
`directus_files`/`media_folders` fields or a collection that do not exist yet on that instance —
Directus's own behavior for an unknown field/collection (a 400/403 from Directus itself, not a
silently-empty result) propagates as a real error, which is the CORRECT behavior per CLAUDE.md's
own standing instruction ("do not silently break existing browsing/upload by ... swallowing
unrelated backend failures as 'schema absent'"). **This does mean the Gallery's folder UI and the
new pagination fields are not safely callable until migration runs** — but `GET .../media` itself
still degrades to "every file looks Unfiled" only once `folder_ref` exists and is queried; before
that, this same route's EXISTING `world_id`-scoping query (already a hard dependency since Pass 0)
would already be failing identically if that migration had never run either, so this is not a new
class of pre-migration fragility, just the same one extended to one more field.

**Ownership validation, confirmed end-to-end:** `upload.post.ts` validates the destination folder
via `folderBelongsToWorld` before accepting a file into it (404 if not this World's folder);
`move.post.ts` validates FILE ownership via the existing `verifyFileBelongsToWorld` (media-usage.ts)
and FOLDER ownership via `media-folders.ts`'s own `getFolder` — the two checks are deliberately
split across two modules rather than duplicated, since each module already owned exactly one half
of that check. Directus's own native folder system is confirmed, again, not to be touched anywhere
in this pass (no `directus_folders`/`.folder` reference exists outside `node_modules` — re-checked
by grep, unchanged from §3's original finding).

### 11.7 Verification evidence (this continuation)

- **Unit/integration tests**: full suite, 7115 tests, 7112 passing — the only 3 failures are the
  pre-existing, already-documented Rules Engine decision-discovery drift failures
  (`tests/rules/mandatory-decision-discovery.test.ts`), unrelated to Media Gallery work and
  explicitly out of scope for this pass. New/changed test files this continuation:
  `media.get.test.ts` (+10), `useMediaBrowser.test.ts` (new, 10 tests) — all passing.
- **Typecheck**: `nuxt typecheck` run both on this working tree and, separately, in a detached
  `git worktree` pinned to committed HEAD (`dbeff32`) for a true before/after diff (per the task's
  own "compare diagnostics against isolated committed HEAD, verify exact differences, not just
  totals" instruction). Baseline: 895 errors. Current: **894** errors — one FEWER, not more. The
  one file-level difference between the two runs is `app/pages/worlds/[id]/media.vue` (1 error at
  baseline → 0 now); every other file's error count is byte-identical between the two runs. None of
  this pass's new files (`useMediaBrowser.ts`, the four new folder/move routes, `media-folders.ts`)
  appear in either error list at all.
- **Lint**: same before/after worktree comparison via `eslint . --format json`. Baseline: 5956
  errors / 290 warnings (confirming CLAUDE.md's own note that `no-explicit-any` is pervasive,
  pre-existing debt across ~530 files, not a clean gate today). Current: 5998 errors (+42), all
  `@typescript-eslint/no-explicit-any` in this pass's own new files, consistent with the dominant
  existing pattern at Directus response boundaries (`server/utils/*.ts` already uses `any`
  extensively for the same reason, per CLAUDE.md's own "Loose typing at the Directus boundary" debt
  note) — not a new category of lint failure, and not something this pass's scope calls for fixing
  project-wide. One file-level IMPROVEMENT: `WorldMediaPicker.vue` dropped from 5 baseline errors to
  1. The one delta NOT attributable to this pass: `app/pages/worlds/[id]/enemies.vue` moved from 33
  to 34 errors — that file was never touched in this session; it is part of the unrelated,
  pre-existing dirty work already in the tree (confirmed via `git status`) and is called out here
  only so it is not mistaken for something this pass introduced.
- **Build**: `nuxt build` run against the full working tree (see this report's own build-log
  evidence) — exit code and warnings recorded in the Final Report, not duplicated here.
- **`git diff --check`**: clean (zero whitespace errors) across every file this pass touched.
- **MemAvailable**: checked before each heavy step (typecheck/build/full-suite), never dropped
  below ~7.4GB of ~16GB total — no resource pressure at any point, nothing stopped or throttled.
- **Browser acceptance: NOT performed.** No disposable Directus instance with real
  `DIRECTUS_URL`/`DIRECTUS_TOKEN` was available in this session to drive a real browser against (per
  CLAUDE.md's own "Local dev/testing requires a running Directus instance" note) — this is a gap,
  not a finding of safety. **Explicit remaining acceptance gaps**, each needing a disposable
  instance + real browser pass before this ships: (1) Gallery → create folder → upload → move →
  rename → refresh, observed visually; (2) Picker → navigate/search → select → confirm/cancel,
  including the nested-modal case (picker opened from inside `WorldPagePresentationPanel.vue`'s own
  `UModal`) and the Timeline caller specifically; (3) the history-only styled dialog's
  acknowledgement/cancel/successful-delete flow against a real file with real revision history; (4)
  a genuinely current-referenced file's deletion actually blocked in the real UI, not just by unit
  test; (5) a visual check at desktop width and at ~390×844. Everything in §11.1–§11.6 above is
  code-level/unit-test-level verification only, clearly distinguished from browser evidence, per the
  task's own explicit "separate observed browser evidence from code/unit/API checks" instruction.

### 11.8 Exact files changed, this continuation

New: `app/composables/useMediaBrowser.ts`, `tests/composables/useMediaBrowser.test.ts`.
Rewritten (same external contract, internals replaced): `app/pages/worlds/[id]/media.vue`,
`app/components/world/WorldMediaPicker.vue`. Modified:
`server/api/worlds/[id]/media.get.ts` (pagination/folder-scoping), `tests/server/api/worlds/[id]/media.get.test.ts`
(+10 tests), this document.

Recovered this session but predating this specific continuation (already in the working tree when
it began, re-verified not re-written): `scripts/directus/create-media-folders-schema.mjs`,
`scripts/directus/bootstrap.mjs`, `server/utils/media-folders.ts`,
`server/api/worlds/[id]/media/folders.get.ts`, `server/api/worlds/[id]/media/folders.post.ts`,
`server/api/worlds/[id]/media/folders/[folderId].patch.ts`,
`server/api/worlds/[id]/media/[fileId]/move.post.ts`, `server/utils/media-usage.ts`
(current/history-only policy), `server/api/worlds/[id]/media/[fileId]/index.delete.ts`
(acknowledgement body/409 branch), `server/api/worlds/[id]/media/[fileId]/usage.get.ts` and
`server/api/worlds/[id]/media/usage-batch.post.ts` (`kind` passthrough), plus their respective test
files (`media-folders.test.ts`, `folders.get.test.ts`, `folders.post.test.ts`,
`[folderId].patch.test.ts`, `move.post.test.ts`, `media-usage.test.ts`, `index.delete.test.ts`,
`usage.get.test.ts`).

**Not done, explicitly out of scope for this pass** (per the task's own scope cut and §10's open
decisions): no multi-select/bulk delete (§6, still just a proposal), no folder deletion or
reparenting, no audio playback/upload, no grid/list toggle or adjustable thumbnail size (Pass 3 per
§8's numbering, "Grid/list controls..." in the handoff's own "Current Delivery Order"), no original-
file byte totals/storage-usage display, no change to Maps' re-upload-on-reuse behavior (§1.2 risk
#2, still open decision #2 in §10), no production provisioning, no real credential/token work.

## 12. Production acceptance repair (owner acceptance pass, post-Pass-2)

Pass 2 (`35afe7a`) shipped and was committed, but the owner's own acceptance pass on the real
deployment found three problems §11's code/unit coverage could not catch, because none of them are
wrong *logic* — they are wrong *shape* (two different UIs built on the same data layer) and one
genuinely new regression in error handling. This section records root cause and fix for each; it does
not re-litigate anything already decided in §1–§11.

### 12.1 Root cause — delete blocked with "usage could not be fully verified"

Not a Directus permission/schema gap (the task explicitly warned against assuming that, and no
production evidence was available to confirm or rule one out either way regardless). The actual,
demonstrated bug was entirely client-side: `useMediaDeleteDialog.ts`'s usage-check catch block
collapsed **every** thrown error — a network failure, an expired-session 401, a transient 500, a
malformed response, anything — into the exact same `usageStatus.value = 'unknown'` that a genuine
*server-computed, scan-genuinely-incomplete* result also produces. The owner's dialog text ("usage
could not be fully verified") was therefore indistinguishable between "Directus truly could not be
scanned" and "the client's own HTTP request to `/usage` simply failed," which made the block
undiagnosable and, per the owner's report, permanent-looking.

Fix: a new, distinct `'error'` status (client request/HTTP failure) separate from `'unknown'`
(server completed a scan and explicitly reported it incomplete), both in
`useMediaDeleteDialog.ts` and in the on-demand single-file usage check now in `media.vue`. Server
side, `server/utils/media-usage.ts` gained `classifyUsageError`/`UsageFailureCategory` and
`collectSurfaceFailures`, so a genuine `'unknown'` now names which friendly surface(s) failed
(`diagnostics.failedSurfaces`, e.g. `"Maps"`, `"Content Workspace overrides"` — never a raw
collection name, record body, or error message) and logs one bounded `console.warn` server-side per
`loadWorldUsageContext` call. Both `'busy'` and the new `'error'`/`'unknown'` states now expose an
explicit `canRetry`/`retryCheck()` (never an automatic retry loop) in both the delete dialog and the
details-panel usage check. A genuinely missing/un-permissioned Content Workspace collection
(`content-workspace-schema.ts`'s `isDirectusForbidden`) still can't be distinguished from "exists but
no permission" — noted as a **pre-existing, separate, latent risk in the opposite direction** (could
under-block a still-referenced file), out of scope for this repair since it isn't the bug reported.

If the owner still sees deletion blocked in production after this fix ships, the actionable next step
is to open the delete dialog, let the check resolve, and read the exact blocked-reason text: an
`'error'` message means the request itself is failing (check session/auth, server logs for the
specific route); an `'unknown'` message now names the actual failed surface(s) directly in the UI, and
the same names appear in the server's own `console.warn` line for that World — no credential access
or reproduction steps beyond that are needed to tell the two apart.

### 12.2 Root cause — moving a file into a folder "refreshes the whole page"

`useMediaBrowser.ts`'s `moveFile()` previously called `await refresh()` unconditionally after a
successful move. `refresh()` replaces `files.value` wholesale and sets `loading.value = true`, and
every host template renders a full "Loading images..." panel in place of the grid while that flag is
true — visually indistinguishable from a page reload, and it discarded scroll position, search text,
folder-tree expansion, and the current selection along the way.

Fix: `moveFile` now mutates `files.value` in place after the server call succeeds — updating the
moved file's `folderId` if it is still visible under the *current* `folderScope` (`'all'` always;
`'unfiled'` iff the new folder is `null`; a real folder iff it equals that folder's id), otherwise
removing it from the current list (it remains visible in "All Media" regardless). A failed move
leaves `files.value` — and the bound Folder `<select>` — completely untouched automatically, since
nothing is applied until the request resolves.

### 12.3 Shared components and UI changes

New `app/components/world/media/MediaBrowserPanel.vue` owns the entire browsing layout — compact
toolbar (search + upload), a left folder tree with "All Media"/"Unfiled" as fixed virtual scopes
visually separate from real folders, a compact center thumbnail grid, and a right details panel for
the selected file (metadata, Copy URL, Move, Delete, usage) — used by **both** the standalone Gallery
(`media.vue`) and the modal Picker (`WorldMediaPicker.vue`), so they now look and behave identically
per the owner's first complaint. New `MediaFolderTreeItem.vue` is the recursive, expandable tree node
it renders. Below `lg`, the folder tree and details panel become deliberate `Teleport` overlay
drawers rather than squeezing three columns.

Mode-specific capability is expressed entirely through props/slots/events on the shared panel, never
through branching inside it: `mode: 'manager' | 'picker'`, a `toolbar-extra` slot (Manager: New/Rename
Folder triggers; Picker: Close), a `details-actions` scoped slot (Manager: usage status + Folder move
`<select>` + Copy URL + Delete; Picker: the Select/`selectLabel` confirm button), an `empty-details`
slot, and an `activate` emit on double-click (Picker: immediate select+close, its pre-existing
contract; Manager: opens a full-screen lightbox preview). Usage scanning and the delete dialog stay
Manager-only and outside the shared panel entirely, so Picker browsing can never trigger a usage scan.

The breadcrumb bug visible in the owner's own screenshot ("All Media / Unfiled / Icons" for a real
top-level folder named Icons) was purely template-level in both old hosts — `useMediaBrowser.ts`'s own
`breadcrumbs` computed was already correct. Fixed in the shared panel by only rendering "Unfiled" when
the scope itself *is* `'unfiled'`, never alongside a real folder's ancestry chain.

`media.vue`'s old per-card usage **batch** scan (every listed file scanned on every page load) is
removed; usage is now resolved on demand for only the one *selected* file, shown in its details panel
— matching "detailed usage ... in the selected-file details panel rather than repeating every control
on every thumbnail," and reusing the same `'checking'/'busy'/'error'/'in-use'/'unknown'
(+failedSurfaces)/'history-only'/'none'` vocabulary as the delete dialog.

### 12.4 Verification and remaining gaps

Code-level: `nuxt typecheck` run against an isolated `git worktree add --detach HEAD` baseline —
**zero new diagnostics** (890 errors before and after; 4 new errors were introduced mid-pass by
`ListOutcome`'s new `category` field conflicting with pre-existing literal-widening fallbacks in
`loadWorldUsageContext`, found and fixed with `as const`, not left in). Scoped `eslint` on every
touched/new file, same baseline-diff method for `media.vue`/`WorldMediaPicker.vue` specifically (old
files had 8/1 pre-existing `no-explicit-any` errors; the rewrites have 5/1 — strictly fewer, no new
rule categories); the two new shared components (`MediaBrowserPanel.vue`, `MediaFolderTreeItem.vue`)
are fully lint-clean. `vitest run tests/` — 7149/7152 passing, the same 3 pre-existing unrelated
failures in `tests/rules/mandatory-decision-discovery.test.ts`. `nuxt build` succeeds. `git diff
--check` clean. New/extended regression coverage: the actual delete bug (`'error'` vs `'unknown'`,
`failedSurfaces`, `canRetry`/`retryCheck`, staleness) in `useMediaDeleteDialog.test.ts`;
`collectSurfaceFailures`/`classifyUsageError` in `media-usage.test.ts`; `moveFile`'s in-place update
across all three scopes (`'all'`, a real folder, and — newly added this pass — `'unfiled'`
specifically) plus the failed-move-leaves-state-untouched case in `useMediaBrowser.test.ts`.

**No safe browser environment was available this session** — none of the above proves the Manager and
Picker actually render identically, that a move visibly preserves scroll/search/selection, that mobile
drawers behave correctly, or that nested-modal focus/Escape still work from inside the Picker. Source
reading confirms both hosts now delegate to the same `MediaBrowserPanel.vue`, and
`WorldMediaPicker.vue`'s own `FocusScope`/capture-phase Escape handling and public prop/emit contract
were preserved verbatim around the new shared panel — but this is static verification, not a
substitute for an actual walkthrough. The owner-run acceptance walkthrough from §11.7, items 1–5,
remains the outstanding step, now also covering: Manager/Picker visual parity, a move viewed while
scrolled/searched/mid-selection, the delete dialog's new Retry button on a forced failure, and mobile
width (~390×844) for both the folder and details drawers.

### 12.5 Deployment requirements

None beyond what §11.6 already documents — this pass changed no Directus schema, no persisted field,
and no server route's external contract (the `usage`/`usage-batch` endpoints gained an additive,
optional `diagnostics` field; existing consumers ignoring unknown JSON keys are unaffected). Nothing
here requires `bootstrap.mjs` or any new permission grant.

## 13. Final delete-and-scan-check follow-up (§12's own owner re-review)

A second owner pass asked four specific things about §12: (1) separate the confirmed catch-all bug
from what actually happened in production; (2) trace whether a denied/ambiguous Content Workspace
read could pass as "no references"; (3) stop the per-selection usage check from scanning on every
click/arrow-key; (4) demonstrate the real outcomes through actual routes. All four are addressed here;
none of §12's other findings changed.

### 13.1 The catch-all fix vs. the original production failure

These are genuinely two different questions, and only the first is answered with confidence. The
catch-all bug (§12.1) is a confirmed, demonstrated defect in `useMediaDeleteDialog.ts` independent of
any production evidence — fixing it was correct regardless of what actually happened to the owner.
But its existence does not prove it was *the* cause: a genuine server-reported `'unknown'` (a real,
completed-but-incomplete scan) reaches the client in a normal 200 response and was **already**
correctly surfaced before this repair — it never passed through the buggy catch block at all, since
that block only ever ran on an HTTP-level failure (a thrown/non-2xx request). So the fact that the
owner saw "usage could not be fully verified" is consistent with either: (a) a real, completed scan
that found a genuinely inaccessible surface (most consistent with existing evidence — CLAUDE.md's own
documented precedent that `scene_layer_objects` was once live-broken in production from exactly this
schema/permission gap, and §13.2 below independently confirms Content Workspace item-read permission
is a real, plausible gap class in this codebase), or (b) an HTTP-level failure (a route bug, an
expired session, a transient 500) that the old client collapsed into the same text. **Static reading
cannot distinguish these for certain — no server logs or production Directus state were available
this session, and none were accessed.**

**One precise, disposable owner-run check**, now that the diagnostics this repair added are live:
1. In the Gallery, upload a brand-new, disposable test image (guaranteed zero real references).
2. Open its Delete dialog immediately (fresh check, per `openFor`'s own contract).
3. Record the exact status shown:
   - **"Could not check this image's usage — the request failed"** → candidate (b). Check the
     browser's network tab for the `/usage` request's actual HTTP status at that moment, and the
     server process's own request log for that same timestamp/route.
   - **"This image's usage could not be fully verified (unable to check: X, Y)"** → candidate (a), a
     genuine incomplete scan. The named surfaces (X, Y) are the exact `SURFACE_LABELS` friendly names
     from `media-usage.ts`. In the server's own logs for that same request, search for
     `[media-usage] usage scan incomplete for world <id> -- failed surfaces:` — the SAME line names
     each surface together with its `UsageFailureCategory` (`forbidden`/`not-found`/`server-error`/
     `network`/`scan-incomplete`), which the client response deliberately never includes. `forbidden`
     on a named surface is the single most actionable result: it means the service token's item-read
     permission on that specific collection, not its schema, is the next thing to check (CLAUDE.md's
     own "verify both if a newly-provisioned collection still 403s" — schema and item CRUD are
     separate grants).
   - A clean **"No references found"** means the scan completed fully and found nothing — if the
     owner was seeing the blocked message before this repair shipped and now sees this, the bug is
     fixed; no further diagnosis needed.

No credential access or reproduction steps beyond this single check are required — the correlation is
by timestamp between the owner's own browser action and the server's own log line.

### 13.2 Content Workspace ambiguous-403 — traced and fixed, not just noted

§12.1 had flagged this as a *separate, pre-existing, opposite-direction* risk and left it out of
scope. This follow-up traced it fully: `loadWorkspaceSchemaRows` (the shared loader behind both
`content_workspace_entities` and `content_entity_revisions`) caught `ContentWorkspaceSchemaError` —
thrown by `withWorkspaceSchema` for **every** 403, per `content-workspace-schema.ts`'s own
empirically-observed header comment ("a collection that does not exist answers 403 FORBIDDEN, on both
`/items/<collection>` and `/collections/<collection>`") — and reported `{ ok: true, data: [] }`,
"genuinely nothing to find," unconditionally. Confirmed this is a real fail-*open* bug: a service token
with schema-level access but no item-read grant on either collection (CLAUDE.md's own standing
warning that these are separate Directus permissions) would 403 on the item query, get swallowed into
"nothing to find," and could let a file still referenced by a live Content Workspace override or its
revision history pass as unreferenced.

No cheap API call resolves the ambiguity — the same header comment already established that the
obvious alternative (`/collections/<collection>`) answers 403 identically for a missing collection on
this deployment's Directus version, so querying it would not establish absence either. Per "skip an
optional collection only when its absence can be established," and since absence is never establishable
from a bare 403 here, **the skip was removed entirely**: `loadWorkspaceSchemaRows` now reports
`{ ok: false, category: 'forbidden' }` for a `ContentWorkspaceSchemaError`, exactly like every other
surface's failure path. A deployment that genuinely never installed Content Workspaces will now see
this surface as permanently `'unknown'` rather than silently `'none'` — Gallery availability loses to
deletion safety when the two states can't be told apart, which is the explicit, deliberate trade here.
This does **not** touch `withWorkspaceSchema`'s behavior for the actual Content Workspace CRUD routes
elsewhere (`content-workspace-entities.ts`, `content-workspaces.ts`, etc.) — those still fail open to a
visible 503 "schema not provisioned," which is a UX/availability question for a non-destructive read,
not a deletion-safety one, and changing it was out of scope here.

Regression coverage: `tests/server/utils/media-usage.test.ts` — a 403 on `content_entity_revisions`
and, separately, on `content_workspace_entities` (the live row) each now assert `'unknown'` with the
correct `failedSurfaces` label (previously asserted `'none'` for the first case — that assertion was
the bug, now corrected to match the fixed behavior), plus a test confirming a confirmed `in-use` result
from an unrelated, successfully-scanned surface still wins outright over an ambiguous 403 elsewhere.
Route-level: three new tests in `tests/server/api/worlds/[id]/media/[fileId]/index.delete.test.ts`
using the **real** `checkFileUsage` (via `vi.importActual`, bypassing the file's usual module mock)
prove a 403 on either Content Workspace collection results in a 409 and **zero** calls to the real
Directus file DELETE, through the actual route handler — not just a correct value from the usage
module tested in isolation — plus a clean sanity-check proving the real wiring still allows a normal
delete when nothing fails.

### 13.3 Cheap browsing path restored

The on-demand per-selection usage check added in §12.3 was itself a regression against "cheap
browsing": it fired automatically on every selection change, meaning clicking or arrow-keying across
the grid silently triggered one full `loadWorldUsageContext` scan (8–10 Directus queries) per file
landed on, sharing the same bounded admission pool Delete/Retry depend on — a short burst of browsing
could exhaust that pool for every other concurrent user.

Fixed in `media.vue`: a new selection now resets to an **`'idle'`** status ("Usage not checked")
instead of auto-firing a check. The details panel shows an explicit **"Check usage"** button; usage is
only ever fetched when that button (or a subsequent "Retry") is clicked. Deletion safety is completely
unaffected by this change either way — `useMediaDeleteDialog.ts`'s `openFor()` always runs its own
fresh check the moment the Delete dialog opens, and `index.delete.ts` always runs its own fresh
`checkFileUsage` again at the moment of the actual delete call — neither has ever depended on, or been
skipped by, this on-demand display-only check. Picker browsing already triggered zero usage scans
(§12.3) and still does — `MediaBrowserPanel.vue` itself never calls a usage endpoint. The shared
admission cap, the distinct `busy`/`error`/`unknown` states, and manual (never automatic-loop) Retry
are all unchanged.

### 13.4 Outcomes demonstrated, and what remains browser-only

Exercised through the real routes/modules this session (not just asserted by a mocked return value):
a completed scan finding nothing allows deletion (13.2's sanity-check test, and the pre-existing
`'none'` delete test); history-only requires explicit acknowledgement (pre-existing
`requiresAcknowledgement`/`acknowledgeHistoryOnly` coverage in `useMediaDeleteDialog.test.ts` and the
route's own acknowledgement-body test); a current reference blocks deletion with zero DELETE calls
(pre-existing `'in-use'` test, and 13.2's "confirmed in-use wins over an ambiguous 403" test); an
incomplete/unknown scan blocks deletion with zero DELETE calls (13.2's two new real-`checkFileUsage`
tests); denied admission (the scan-concurrency pool genuinely full) blocks deletion with zero DELETE
calls (pre-existing admission-bound tests, unchanged by this pass). All of the above ran as real
Vitest route/unit tests against this repo's actual code paths (mocking only `directusServiceRequest`,
never `checkFileUsage` itself, for the Content Workspace cases specifically) — not browser-observed.

**Still browser-only / not exercised this session**: whether the Manager's new "Check usage"/Retry
buttons render and behave correctly in an actual browser; whether a real, disposable Directus instance
with a genuinely permission-denied (not just absent) Content Workspace collection produces the exact
`'forbidden'`-categorized log line in practice; and everything already listed as outstanding in
§12.4's last paragraph (Manager/Picker visual parity, mobile drawers, nested-modal focus). No safe
browser environment or disposable Directus instance was available this session for any of these —
source/unit/route-level verification is not a substitute, and is not presented as one.

## Status

Pass 1 (`dbeff32`) and Pass 2 (`35afe7a`) are committed on `main`. **The production acceptance repair
and this final delete-and-scan-check follow-up (this document's §12–§13) are implemented in the
working tree and stopped for review, per their own tasks' explicit "Stop for review. No commit, push,
deployment, credential changes, or production mutations" instruction.** No production Directus access
was used, needed, or attempted; no schema changed (the Content Workspace fix in §13.2 changes only
this module's own error classification, not any collection, field, or permission). The one genuinely
open verification gap remains browser acceptance (§13.4's last paragraph) — code/unit/route-level
coverage is complete and passing, but no disposable Directus instance or browser environment was
available this session to drive an actual visual/interactive pass.
