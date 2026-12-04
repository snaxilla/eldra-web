// Explicit h3 imports (rather than relying on Nitro's auto-imports) --
// Media Gallery Thumbnail Performance pass's own new regression test for
// this route needs that, matching the established convention this
// codebase already uses elsewhere for exactly this reason (e.g.
// server/api/worlds/[id]/media.get.ts's own header). h3's exports are the
// exact functions Nitro auto-imports at runtime, so this changes nothing
// about production behavior.
import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { directusServiceRequest } from '../../../../../utils/directus'
import { requireCapability } from '../../../../../utils/authorization'
import { clearCachedThumbnail } from '../../../../../utils/media-thumbnails'
import {
  checkFileUsage,
  verifyFileBelongsToWorld,
  withUsageScanAdmission,
  UsageScanBusyError
} from '../../../../../utils/media-usage'

function cleanText(value: any) {
  return String(value || '').trim()
}

export default defineEventHandler(async (event) => {
  const worldId = cleanText(getRouterParam(event, 'id'))
  const fileId = cleanText(getRouterParam(event, 'fileId'))

  if (!worldId || !fileId) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Missing world or file id'
    })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.entity.edit', { kind: 'world', worldId })

  // Unified Gallery Pass 2 (current vs. history-only usage) -- the ONLY
  // new input this route accepts. A history-only file requires the
  // caller's EXPLICIT acknowledgement (set by the styled confirmation
  // dialog's own checkbox, never defaulted true) before deletion
  // proceeds; a request with no body at all (or a body missing this
  // flag) is treated exactly like `false` -- never an implicit "yes."
  const body = await readBody(event).catch(() => ({}))
  const acknowledgeHistoryOnly = body?.acknowledgeHistoryOnly === true

  // Media Gallery Usage Indicators pass -- `world.entity.edit` authorizes
  // acting within THIS World; it says nothing about whether `fileId` is
  // actually one of this World's own files. Without this check, a caller
  // with edit rights on World A could delete an arbitrary file id
  // belonging to World B. Same 404 convention used elsewhere in this
  // codebase for "not available to you," never a 403 that would confirm
  // the id exists at all.
  const belongsToWorld = await verifyFileBelongsToWorld(worldId, fileId)
  if (!belongsToWorld) {
    throw createError({ statusCode: 404, statusMessage: 'File not found in this world' })
  }

  // Media Gallery Usage Indicators pass -- always a FRESH check, never
  // trusting a Gallery-listing snapshot the caller may have loaded
  // seconds or minutes ago (server/utils/media-usage.ts's own FRESHNESS
  // note). `checkFileUsage` is the SAME shared implementation the
  // Gallery listing and the on-demand usage-detail endpoint use -- this
  // route no longer has its own private usage-check logic.
  //
  // Scan-admission bypass fix -- this call now goes through the SAME
  // process-local admission bound as the batch-listing and usage-detail
  // endpoints (media-usage.ts's withUsageScanAdmission). The earlier
  // choice to exempt deletion from the bound was wrong: it meant an
  // unbounded number of concurrent delete attempts could each kick off a
  // full, un-gated scan, defeating the bound's entire purpose for the
  // most expensive, most consequential caller of checkFileUsage. A
  // caller denied admission gets a controlled 503 -- never a queued
  // wait, and critically, NEVER a fall-through to the actual Directus
  // DELETE call below: this is the one real check that gate must not be
  // skipped for, so admission denial throws before this function reaches
  // line `directusServiceRequest(.../files/:id, DELETE)` at all.
  let usage
  try {
    usage = await withUsageScanAdmission(() => checkFileUsage(worldId, fileId, principal))
  } catch (error) {
    if (error instanceof UsageScanBusyError) {
      throw createError({ statusCode: 503, statusMessage: error.message })
    }
    throw error
  }

  if (usage.status === 'unknown') {
    // Production acceptance follow-up -- name WHICH surface(s) the scan
    // could not complete, rather than a single opaque message
    // indistinguishable from every other cause. `diagnostics.failedSurfaces`
    // is only ever present on a genuinely incomplete scan (media-usage.ts's
    // own fail-closed computation) -- friendly names only, same labels
    // already used for a found reference, never a raw Directus error.
    const failedSurfaces = usage.diagnostics?.failedSurfaces || []
    const detail = failedSurfaces.length ? ` (unable to check: ${failedSurfaces.join(', ')})` : ''

    throw createError({
      statusCode: 409,
      statusMessage: `Could not fully verify this image's usage${detail} -- try again.`,
      data: { code: 'usage-unknown', failedSurfaces }
    })
  }

  if (usage.status === 'in-use') {
    const labels = usage.places.map((place) => place.label)
    throw createError({
      statusCode: 409,
      statusMessage: `This image is still used by: ${labels.slice(0, 6).join(', ')}${labels.length > 6 ? ', ...' : ''}`
    })
  }

  // Unified Gallery Pass 2 (current vs. history-only usage) -- a
  // history-only file is deletable, but ONLY with the caller's explicit
  // acknowledgement, re-checked against this SAME fresh `usage` result
  // (never a stale value from when the confirmation dialog first opened).
  // This is exactly the "if new current usage appears after dialog
  // opening, reject deletion" requirement: if the file genuinely became
  // 'in-use' or 'unknown' since the dialog opened, THAT branch above
  // already fired and this line is never reached; if it is still
  // 'history-only' right now but the caller never checked the
  // acknowledgement box (or replayed an old request), this blocks with a
  // distinct message, never silently falling through to delete.
  if (usage.status === 'history-only' && !acknowledgeHistoryOnly) {
    const labels = usage.places.map((place) => place.label)
    throw createError({
      statusCode: 409,
      statusMessage: `This image is only referenced by saved revision history (${labels.join(', ')}). Deleting it will not change that history, but restoring an old revision may then show missing artwork. Confirm to delete anyway.`
    })
  }

  await directusServiceRequest(`/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE'
  })

  // Media Gallery Thumbnail Performance pass -- this id is never reused
  // (Directus assigns a fresh UUID per upload), so there is no real
  // staleness risk here; this is strictly hygiene, so a deleted large
  // image's cached thumbnail buffer does not linger in process memory
  // (server/utils/media-thumbnails.ts) indefinitely.
  clearCachedThumbnail(fileId)

  return {
    success: true,
    id: fileId
  }
})
