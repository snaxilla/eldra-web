// POST /api/worlds/:id/media/delete-batch  { fileIds: string[], acknowledgeHistoryOnly?: boolean }
//
// Gallery Final Pass -- Delete Selected. Mirrors usage-batch.post.ts's own
// id-shape/ownership validation (same MAX cap as the Gallery's own
// selection limit, same FILE_ID_SHAPE guard, same verifyFilesBelongToWorld
// ownership check before any scan), but this route actually deletes:
// everything else about it is new.
//
// Per the task's own requirement, this issues exactly ONE fresh, admitted
// batch usage scan for the whole request (never one scan per file, and
// never reusing whatever status the client's dialog displayed when it
// opened) -- if admission is denied, nothing in this request is deleted,
// full stop, same "deny before any destructive action" rule
// index.delete.ts already follows for the single-file case.
//
// `acknowledgeHistoryOnly` is one flag for the WHOLE request (the
// Gallery's own bulk confirmation dialog shows one combined checkbox
// covering every history-only file currently selected, rather than a
// per-file checkbox) -- it only ever applies to files THIS fresh scan
// itself found to be 'history-only'; a file that turned out 'in-use' or
// 'unknown' is blocked regardless of this flag.
import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { directusServiceRequest } from '../../../../utils/directus'
import { requireCapability } from '../../../../utils/authorization'
import { clearCachedThumbnail } from '../../../../utils/media-thumbnails'
import {
  checkFilesUsageBatch,
  verifyFilesBelongToWorld,
  withUsageScanAdmission,
  UsageScanBusyError
} from '../../../../utils/media-usage'

// Matches the Gallery's own selection cap (media.vue) -- this endpoint
// exists only to serve that one caller, so it enforces the same limit
// server-side rather than trusting the client to have respected it.
const MAX_DELETE_FILE_IDS = 20

const FILE_ID_SHAPE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

function cleanText(value: any) {
  return String(value || '').trim()
}

type DeleteOutcome =
  | { status: 'deleted' }
  | { status: 'blocked'; reason: string; usageStatus: string; failedSurfaces?: string[] }
  | { status: 'failed'; error: string }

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
  const acknowledgeHistoryOnly = body?.acknowledgeHistoryOnly === true

  if (requestedIds.length > MAX_DELETE_FILE_IDS) {
    throw createError({
      statusCode: 400,
      statusMessage: `Too many files selected at once (max ${MAX_DELETE_FILE_IDS}).`
    })
  }

  // Same malformed-id isolation as usage-batch.post.ts's own
  // FILE_ID_SHAPE comment -- a non-UUID value must never reach
  // verifyFilesBelongToWorld's shared `_in` filter, where it would
  // poison the whole query for every other, valid id in the same
  // request.
  const fileIds = Array.from(new Set(requestedIds)).filter((id) => FILE_ID_SHAPE.test(id))

  if (!fileIds.length) {
    return { worldId, results: {} }
  }

  const ownedIds = await verifyFilesBelongToWorld(worldId, fileIds)

  const results: Record<string, DeleteOutcome> = {}
  // An id that doesn't belong to this World is treated identically to
  // "not found," same 404-not-403 convention used everywhere else in
  // this module -- never a distinct status that would confirm the id
  // exists somewhere else.
  for (const id of requestedIds) {
    if (!FILE_ID_SHAPE.test(id) || !ownedIds.has(id)) {
      results[id] = { status: 'failed', error: 'File not found in this world.' }
    }
  }

  const scopedIds = fileIds.filter((id) => ownedIds.has(id))
  if (!scopedIds.length) {
    return { worldId, results }
  }

  // One fresh, admitted scan covering the whole scoped set -- never a
  // per-file scan, and never the status the client's own confirmation
  // dialog displayed when it first opened (that status may now be
  // stale; this call is the authority).
  let usageByFile
  try {
    usageByFile = await withUsageScanAdmission(() => checkFilesUsageBatch(worldId, scopedIds, principal))
  } catch (error) {
    if (error instanceof UsageScanBusyError) {
      // Admission denied -- delete NOTHING in this request, including
      // ids already marked 'failed' above for ownership reasons (those
      // are reported as-is; this just means none of the scoped ids get
      // a 'deleted' outcome either).
      throw createError({ statusCode: 503, statusMessage: error.message })
    }
    throw error
  }

  for (const id of scopedIds) {
    const usage = usageByFile.get(id)
    const status = usage?.status || 'unknown'

    if (status === 'in-use') {
      const labels = (usage?.places || []).map((place) => place.label)
      results[id] = {
        status: 'blocked',
        usageStatus: status,
        reason: `Still used by: ${labels.slice(0, 6).join(', ')}${labels.length > 6 ? ', ...' : ''}`
      }
      continue
    }

    if (status === 'unknown') {
      const failedSurfaces = usage?.diagnostics?.failedSurfaces || []
      const detail = failedSurfaces.length ? ` (unable to check: ${failedSurfaces.join(', ')})` : ''
      results[id] = {
        status: 'blocked',
        usageStatus: status,
        reason: `Usage could not be fully verified${detail}.`,
        failedSurfaces
      }
      continue
    }

    if (status === 'history-only' && !acknowledgeHistoryOnly) {
      const labels = (usage?.places || []).map((place) => place.label)
      results[id] = {
        status: 'blocked',
        usageStatus: status,
        reason: `Only referenced by saved revision history (${labels.join(', ')}). Acknowledge to delete anyway.`
      }
      continue
    }

    try {
      await directusServiceRequest(`/files/${encodeURIComponent(id)}`, { method: 'DELETE' })
      clearCachedThumbnail(id)
      results[id] = { status: 'deleted' }
    } catch (error: any) {
      results[id] = { status: 'failed', error: error?.data?.statusMessage || error?.message || 'Delete failed.' }
    }
  }

  return { worldId, results }
})
