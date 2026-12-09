// DELETE /api/worlds/:id/media/folders/:folderId
// GALLERY -- safe folder Delete (Part B). Empty-folder delete only --
// recursive delete and automatic unfiling are out of scope (see
// media-folders.ts's own header for why, and for the DB-level FK this
// relies on).
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { requireCapability } from '../../../../../utils/authorization'
import { deleteFolder } from '../../../../../utils/media-folders'

function cleanText(value: any) {
  return String(value || '').trim()
}

export default defineEventHandler(async (event) => {
  const worldId = cleanText(getRouterParam(event, 'id'))
  const folderId = cleanText(getRouterParam(event, 'folderId'))

  if (!worldId || !folderId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world or folder id' })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.entity.edit', { kind: 'world', worldId })

  await deleteFolder(worldId, folderId)

  return { worldId, folderId, deleted: true }
})
