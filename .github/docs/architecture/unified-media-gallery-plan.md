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

## Status

Initial investigation pass: documentation only, no code changed. Follow-up pass ("Unified Gallery
— Pass 1: Responsive Browsing + Batched Usage"): **implemented in the working tree, not yet
committed** — stopped for review per that task's own explicit instruction. No schema change in
either pass; no folders, bulk delete, or Maps re-upload behavior touched. Four product decisions
are still open for owner input (§10) before Pass 4 (folders) in particular should begin; Passes
2–3 can proceed on the recommendations above without further input.
