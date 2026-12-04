// GET /api/worlds/:id/media/:fileId/usage -- Media Gallery Usage
// Indicators pass. On-demand single-file usage detail: the Gallery
// listing already returns a `usage` snapshot per file for the status
// badge, but that snapshot is only as fresh as the page load that
// fetched it. Expanding a card's "Usage details" (or retrying a card
// stuck on "Usage unknown") re-runs the SAME shared check
// (server/utils/media-usage.ts's `checkFileUsage`) instead of trusting
// that snapshot -- see this route's own "shared usage implementation"
// requirement.
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { requireCapability } from '../../../../../utils/authorization'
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
    throw createError({ statusCode: 400, statusMessage: 'Missing world or file id' })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  // Same capability the Gallery listing/delete already require -- see
  // media-usage.ts's own header and the trace doc's decision #3: no
  // reason to invent a narrower one for a read-only detail view of the
  // same information the listing already exposes per-card.
  requireCapability(principal, 'world.entity.edit', { kind: 'world', worldId })

  const belongsToWorld = await verifyFileBelongsToWorld(worldId, fileId)
  if (!belongsToWorld) {
    throw createError({ statusCode: 404, statusMessage: 'File not found in this world' })
  }

  // Unified Gallery Pass 1 -- this on-demand detail/retry call shares the
  // SAME process-local admission bound as the batch listing endpoint
  // (media-usage.ts's own comment) -- a burst of "Retry" clicks is the
  // same kind of concurrent-scan risk as a burst of Gallery page loads.
  let usage
  try {
    usage = await withUsageScanAdmission(() => checkFileUsage(worldId, fileId, principal))
  } catch (error) {
    if (error instanceof UsageScanBusyError) {
      throw createError({ statusCode: 503, statusMessage: error.message })
    }
    throw error
  }

  return {
    worldId,
    fileId,
    usage: {
      status: usage.status,
      places: usage.places.map((place) => ({
        surface: place.surface,
        label: place.label,
        protected: place.protected,
        kind: place.kind
      })),
      // Production acceptance follow-up -- only present alongside a
      // genuinely incomplete scan (status 'unknown'); friendly surface
      // names only, see media-usage.ts's own SURFACE_LABELS.
      ...(usage.diagnostics ? { diagnostics: usage.diagnostics } : {})
    }
  }
})
