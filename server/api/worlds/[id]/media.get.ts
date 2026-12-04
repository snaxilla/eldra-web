import { createError, defineEventHandler, getQuery, getRouterParam } from 'h3'
import { directusServiceRequest } from '../../../utils/directus'
import { requireCapability } from '../../../utils/authorization'

function assetUrl(id: any) {
  const value = String(id || '').trim()
  return value ? `/api/assets/${value}` : ''
}

function cleanText(value: any) {
  return String(value || '').trim()
}

function normalizeFile(file: any) {
  const id = cleanText(file?.id)

  return {
    id,
    title: cleanText(file?.title || file?.filename_download || file?.filename_disk || 'Untitled image'),
    filename: cleanText(file?.filename_download || file?.filename_disk || ''),
    type: cleanText(file?.type || ''),
    filesize: Number(file?.filesize || 0),
    uploadedOn: file?.uploaded_on || file?.created_on || null,
    modifiedOn: file?.modified_on || null,
    width: file?.width || null,
    height: file?.height || null,
    description: cleanText(file?.description || ''),
    tags: Array.isArray(file?.tags) ? file.tags : [],
    url: assetUrl(id),
    folderId: file?.folder_ref === null || file?.folder_ref === undefined ? null : String(file.folder_ref)
  }
}

// Unified Gallery Pass 2 (listing/pagination/search) -- a fixed,
// server-controlled page size. The OLD `limit: 240` silently ceilinged a
// World's media at 240 files with no way to see more at all -- replaced
// with real "Load More" pagination: the client passes `offset` (clamped
// below; never trusted as-is), the server always returns at most
// PAGE_SIZE rows, and `hasMore`/`nextOffset` tell the client whether
// another page exists. A client CANNOT request a bigger page by sending
// a larger `limit` -- there is no `limit` query param at all.
const PAGE_SIZE = 60

// A generous but explicit sanity ceiling on how far a client can page --
// not a realistic expectation (a World would need > 600,000 files to
// reach it), just a bound against an absurd offset value reaching
// Directus unchecked.
const MAX_OFFSET = 10_000_000

const UNFILED = 'unfiled'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '').trim()

  if (!worldId) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Missing world id'
    })
  }

  // Media Gallery World-scope fix (Phase 0, Area 1). Media upload/delete
  // have always required `world.entity.edit`; this listing route never
  // did, and never scoped its Directus query to the requesting World
  // either -- it returned every image file in the instance to any
  // authenticated caller. There is no separate "world not found" branch:
  // a nonexistent worldId resolves to no membership row, so
  // requireCapability throws the same 403 it would for any World this
  // Principal holds no role in (server/utils/authorization.ts's `can()`,
  // design decision already established there) -- the same behavior
  // every other world-scoped write route in this file's own directory
  // already relies on.
  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.entity.edit', { kind: 'world', worldId })

  const query = getQuery(event)
  const search = cleanText(query.search)

  // `world_id` is the authoritative, queryable field media/upload.post.ts
  // now writes (directus_files has no built-in World association --
  // see scripts/directus/create-media-world-scope-schema.mjs's own
  // header). A file uploaded before that field existed has `world_id:
  // null` and is therefore excluded here for every World -- a known,
  // reported limitation, not a bug: the only other signal on those rows
  // is a free-text description, which is not authoritative proof of
  // ownership and must not be treated as such.
  const filter: any = {
    world_id: { _eq: Number(worldId) },
    type: { _starts_with: 'image/' }
  }

  // Unified Gallery Pass 2 (folder scoping) -- `folder` has three
  // distinct meanings, matching exactly what the UI label says, never
  // silently broadening scope:
  //   - omitted or 'all'  -> "All Media": every file in this World,
  //     regardless of folder. NOT the same as Unfiled.
  //   - 'unfiled'          -> only files with no folder at all.
  //   - any other value    -> files directly inside THAT folder only
  //     (non-recursive -- a nested folder's files are never silently
  //     included when browsing its parent).
  const folderParam = cleanText(query.folder)
  let folderFilterApplied = false
  if (folderParam === UNFILED) {
    filter.folder_ref = { _null: true }
    folderFilterApplied = true
  } else if (folderParam && folderParam !== 'all') {
    filter.folder_ref = { _eq: Number(folderParam) }
    folderFilterApplied = true
  }

  if (search) {
    filter._or = [
      { title: { _icontains: search } },
      { filename_download: { _icontains: search } },
      { filename_disk: { _icontains: search } },
      { description: { _icontains: search } }
    ]
  }

  // Unified Gallery Pass 2 (listing/pagination/search) -- real
  // offset-based pagination replacing the old silent 240-file ceiling.
  // `offset` is client-supplied. Boundary review correction: the ORIGINAL
  // version of this clamped any offset above MAX_OFFSET DOWN to
  // MAX_OFFSET and queried anyway -- which does not behave like a ceiling
  // at all. Once a client's own `nextOffset` first exceeds MAX_OFFSET,
  // every subsequent "Load More" would clamp back down to the SAME
  // MAX_OFFSET value, re-fetching the identical page forever: `hasMore`
  // would stay `true` (a full page keeps coming back), so the client
  // never learns anything is wrong, and every file at or past that offset
  // becomes permanently unreachable -- silently, with no distinguishable
  // symptom from "a slow network." Fixed below: a requested offset beyond
  // MAX_OFFSET is rejected outright with an explicit `limitReached` signal
  // and `hasMore: false`, never clamped-and-silently-reused.
  //
  // `-uploaded_on,id` is a DETERMINISTIC sort: `uploaded_on` alone is not
  // unique (two files can upload in the same instant), so `id` is an
  // explicit tie-breaker, not relying on Directus's own unspecified
  // default row order across pages.
  const rawOffset = Number(query.offset)
  const requestedOffset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0

  if (requestedOffset > MAX_OFFSET) {
    return {
      worldId,
      files: [],
      hasMore: false,
      nextOffset: requestedOffset,
      limitReached: true
    }
  }

  const offset = requestedOffset

  const baseFields = [
    'id',
    'title',
    'filename_download',
    'filename_disk',
    'type',
    'filesize',
    'uploaded_on',
    'created_on',
    'modified_on',
    'width',
    'height',
    'description',
    'tags'
  ]

  async function queryFiles(fields: string[]) {
    return directusServiceRequest('/files', {
      method: 'GET',
      query: {
        filter,
        sort: '-uploaded_on,id',
        limit: PAGE_SIZE,
        offset,
        fields: fields.join(',')
      }
    })
  }

  // Boundary review correction (pre-migration compatibility) -- this
  // route unconditionally asked Directus for `folder_ref` in `fields`,
  // even for a plain "All Media" request with no folder filter at all.
  // `folder_ref` does not exist on an instance where
  // scripts/directus/create-media-folders-schema.mjs has not yet run
  // (see CLAUDE.md's Deployment Checklist -- schema migration is a
  // manual, separate step from deploying this code), so EVERY ordinary
  // listing call -- the one request shape that already worked before
  // this pass -- would start failing the moment this code deploys, ahead
  // of whenever the migration script actually runs. Directus does not
  // reveal a specific "unknown field" signal distinguishable from a
  // generic permission failure (confirmed for an unknown COLLECTION
  // against the live instance in world-rules-config.ts's own header
  // comment: a 403 "You don't have permission to access this," identical
  // regardless of cause, deliberately ambiguous to avoid enumeration;
  // the same ambiguity is assumed, not separately re-verified, to extend
  // to an unknown FIELD on an existing collection) -- so this does not
  // try to pattern-match the error at all. It retries WITHOUT
  // `folder_ref` -- the one thing this pass added to this query's
  // `fields` list -- but ONLY for the plain "All Media" shape
  // (`folderFilterApplied` false; a folder-scoped `filter.folder_ref`
  // clause would still reference the field and fail identically on
  // retry, so there is nothing to gain by retrying that case). If the
  // retry ALSO fails, removing `folder_ref` did not help, so the failure
  // is NOT about `folder_ref` -- it is rethrown unchanged, never
  // mislabeled as "schema absent" when it might be a real auth/network
  // failure (CLAUDE.md's own standing warning against exactly that).
  let filesRes: any
  try {
    filesRes = await queryFiles([...baseFields, 'folder_ref'])
  } catch (error: any) {
    if (folderFilterApplied) throw error
    filesRes = await queryFiles(baseFields)
  }

  const files = Array.isArray(filesRes?.data) ? filesRes.data : []
  const normalized = files.map(normalizeFile)

  // Unified Gallery Pass 1 (responsive browsing + batched usage) -- this
  // route used to run a full checkFilesUsageBatch scan (every usage
  // surface, World-wide) inline on EVERY listing load, blocking the file
  // list itself behind it. That scan is genuinely expensive (see
  // media-usage.ts's own COST MODEL note) and is NOT something a per-card
  // or per-request pattern can make cheap by batching alone -- the fix is
  // to not run it here at all. Usage is now a separate, explicit request
  // the client makes for whichever files it is actually displaying --
  // see POST /api/worlds/:id/media/usage-batch. This route returns file
  // metadata only, and is correspondingly now just the one `/files` call
  // below, independent of World size or scan cost.
  return {
    worldId,
    files: normalized,
    // A full page came back -- there MAY be more; a short page is the
    // only way this route is confident there is nothing further (same
    // "full page at the bound is inconclusive" principle media-usage.ts's
    // own pagination already uses).
    hasMore: normalized.length === PAGE_SIZE,
    nextOffset: offset + normalized.length
  }
})
