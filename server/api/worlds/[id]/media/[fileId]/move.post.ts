// POST /api/worlds/:id/media/:fileId/move  { folderId: string | null }
// Unified Gallery Pass 2 (folders) -- move ONE file to a folder, or back
// to Unfiled (`folderId: null`). Organization metadata only: this never
// issues a new file id, re-downloads/re-uploads bytes, changes the
// file's `/api/assets/{id}` URL, or touches any usage-tracking surface
// (every surface in media-usage.ts keys on file id, never folder
// location) -- moving a file cannot break an existing reference to it.
import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { requireCapability } from '../../../../../utils/authorization'
import { verifyFileBelongsToWorld } from '../../../../../utils/media-usage'
import { moveFileToFolder } from '../../../../../utils/media-folders'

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
  requireCapability(principal, 'world.entity.edit', { kind: 'world', worldId })

  // Same "404, not 403" cross-World convention index.delete.ts already
  // uses -- `world.entity.edit` authorizes acting within THIS World, not
  // whether `fileId` actually belongs to it.
  const belongsToWorld = await verifyFileBelongsToWorld(worldId, fileId)
  if (!belongsToWorld) {
    throw createError({ statusCode: 404, statusMessage: 'File not found in this world' })
  }

  const body = await readBody(event)
  const folderId = body?.folderId ? cleanText(body.folderId) : null

  await moveFileToFolder(worldId, fileId, folderId)

  return { success: true, id: fileId, folderId }
})
