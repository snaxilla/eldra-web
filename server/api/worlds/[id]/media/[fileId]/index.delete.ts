// Explicit h3 imports (rather than relying on Nitro's auto-imports) --
// Media Gallery Thumbnail Performance pass's own new regression test for
// this route needs that, matching the established convention this
// codebase already uses elsewhere for exactly this reason (e.g.
// server/api/worlds/[id]/media.get.ts's own header). h3's exports are the
// exact functions Nitro auto-imports at runtime, so this changes nothing
// about production behavior.
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { directusServiceRequest } from '../../../../../utils/directus'
import { requireCapability } from '../../../../../utils/authorization'
import { clearCachedThumbnail } from '../../../../../utils/media-thumbnails'
import { checkFileUsage, verifyFileBelongsToWorld } from '../../../../../utils/media-usage'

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
  const usage = await checkFileUsage(worldId, fileId, principal)

  if (usage.status === 'unknown') {
    throw createError({
      statusCode: 409,
      statusMessage: "Could not fully verify this image's usage -- try again."
    })
  }

  if (usage.status === 'in-use') {
    const labels = usage.places.map((place) => place.label)
    throw createError({
      statusCode: 409,
      statusMessage: `This image is still used by: ${labels.slice(0, 6).join(', ')}${labels.length > 6 ? ', ...' : ''}`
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
