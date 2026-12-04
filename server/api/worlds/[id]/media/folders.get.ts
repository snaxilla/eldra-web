// GET /api/worlds/:id/media/folders -- Unified Gallery Pass 2 (folders).
//
// Returns EVERY folder in this World, flat, in one call -- the client
// builds the tree/breadcrumbs from this single list rather than this
// route issuing one request per nesting level (a World's folder count is
// expected to be small; see media-folders.ts's own listFolders comment).
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { requireCapability } from '../../../../utils/authorization'
import { listFolders } from '../../../../utils/media-folders'

function cleanText(value: any) {
  return String(value || '').trim()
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

  const folders = await listFolders(worldId)

  return {
    worldId,
    folders: folders.map((folder) => ({
      id: folder.id,
      parentFolderId: folder.parentFolderId,
      name: folder.name
    }))
  }
})
