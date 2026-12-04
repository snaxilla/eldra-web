// POST /api/worlds/:id/media/usage-batch  { fileIds: string[] }
//
// Unified Gallery Pass 1 (responsive browsing + batched usage). Replaces
// the usage scan that used to run inline on every GET .../media listing
// request (server/api/worlds/[id]/media.get.ts) with an explicit,
// caller-driven batch check for exactly the file ids the client is
// currently displaying -- never more than that, and never one scan per
// file (server/utils/media-usage.ts's own cost model: one query per
// usage surface for the WHOLE requested set, not per id).
//
// Same capability gate as every other media route (`world.entity.edit`).
// Ownership is validated for the WHOLE requested id set in one Directus
// call (verifyFilesBelongToWorld) before any scan runs -- a caller
// holding edit rights on this World says nothing about whether a given
// fileId actually belongs to it; an id that does not is simply omitted
// from the response, never flagged or distinguished from "scan running,"
// so a caller cannot use this endpoint to learn whether a foreign id
// exists elsewhere (same convention as index.delete.ts's 404, just
// batched: omission here, not a 404 per id).
import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { requireCapability } from '../../../../utils/authorization'
import {
  checkFilesUsageBatch,
  verifyFilesBelongToWorld,
  withUsageScanAdmission,
  UsageScanBusyError,
  type FileUsageResult
} from '../../../../utils/media-usage'

// Reuses the existing listing page size (media.get.ts's own `limit: 240`)
// rather than inventing a second number -- there is no legitimate reason
// for a single batch request to ever need to cover more files than a
// single listing page can display.
const MAX_BATCH_FILE_IDS = 240

// Directus's own system `directus_files.id` is a `uuid`-typed primary
// key (every real file id is Directus-generated). A malformed id reaching
// verifyFilesBelongToWorld's single `_in` filter would not just fail to
// match -- Postgres rejects the WHOLE query with "invalid input syntax
// for type uuid" for a value that isn't UUID-shaped at all (the same
// failure class documented in world-memberships.ts/authorization.ts for
// exactly this reason on a different uuid column), and
// verifyFilesBelongToWorld's fail-closed catch would then treat that as
// "none of these ids belong here" -- silently degrading every OTHER,
// perfectly valid id in the same request because one malformed entry
// poisoned the shared query. Filtering malformed ids out here, before
// they ever reach that call, protects the valid ids in the request from
// a single bad one, and gives a malformed id exactly the same treatment
// as an id that simply doesn't belong to this World: omitted from the
// response, never distinguished, never reaching a backend query at all.
const FILE_ID_SHAPE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

function cleanText(value: any) {
  return String(value || '').trim()
}

// Duplicated from usage.get.ts's own inline shaping rather than extracted
// into media-usage.ts -- this repo already carries this exact duplication
// between media.get.ts (historically) and usage.get.ts; matching that
// existing convention keeps this pass's diff to the batching boundary
// itself, not a new shared abstraction for a few lines of field-stripping.
function toClientUsage(result: FileUsageResult | undefined) {
  if (!result) return { status: 'unknown' as const, places: [] }

  return {
    status: result.status,
    places: result.places.map((place) => ({
      surface: place.surface,
      label: place.label,
      protected: place.protected,
      kind: place.kind
    })),
    // Production acceptance follow-up -- see usage.get.ts's own identical
    // pass-through; only present alongside status 'unknown'.
    ...(result.diagnostics ? { diagnostics: result.diagnostics } : {})
  }
}

export default defineEventHandler(async (event) => {
  const worldId = cleanText(getRouterParam(event, 'id'))

  if (!worldId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id' })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.entity.edit', { kind: 'world', worldId })

  const body = await readBody(event)
  const requestedIds: string[] = Array.isArray(body?.fileIds) ? body.fileIds.map((id: any) => cleanText(id)).filter(Boolean) : []

  // Bound the RAW input count before any other work (including dedup,
  // which is itself O(n)) -- a caller sending an absurdly long array
  // should be rejected cleanly, not have its oversized list silently
  // truncated down to something workable.
  if (requestedIds.length > MAX_BATCH_FILE_IDS) {
    throw createError({
      statusCode: 400,
      statusMessage: `Too many files requested at once (max ${MAX_BATCH_FILE_IDS}).`
    })
  }

  // Dedupe, then drop anything that isn't UUID-shaped -- see
  // FILE_ID_SHAPE's own comment for why a malformed id must never reach
  // verifyFilesBelongToWorld's shared query. Order matters: dedup first
  // so a repeated malformed id doesn't need to be format-checked twice.
  const fileIds = Array.from(new Set(requestedIds)).filter((id) => FILE_ID_SHAPE.test(id))

  if (!fileIds.length) {
    return { worldId, usage: {} }
  }

  const ownedIds = await verifyFilesBelongToWorld(worldId, fileIds)
  const scopedIds = fileIds.filter((id) => ownedIds.has(id))

  if (!scopedIds.length) {
    return { worldId, usage: {} }
  }

  try {
    const usageByFile = await withUsageScanAdmission(() => checkFilesUsageBatch(worldId, scopedIds, principal))

    const usage: Record<string, ReturnType<typeof toClientUsage>> = {}
    for (const id of scopedIds) {
      usage[id] = toClientUsage(usageByFile.get(id))
    }

    return { worldId, usage }
  } catch (error) {
    if (error instanceof UsageScanBusyError) {
      // A controlled, explicit "try again" -- the client must never
      // treat this the same as a resolved `'none'`/`'unknown'` status
      // (see this pass's own plan doc, §5's busy-state requirement).
      throw createError({ statusCode: 503, statusMessage: error.message })
    }
    throw error
  }
})
