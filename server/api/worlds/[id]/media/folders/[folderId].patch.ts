// PATCH /api/worlds/:id/media/folders/:folderId  { name }
// Unified Gallery Pass 2 (folders) -- Rename Folder. Name ONLY --
// reparenting is explicitly deferred (see media-folders.ts's own
// renameFolder header); there is no field here that could change a
// folder's parent even by accident.
import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { requireCapability } from '../../../../../utils/authorization'
import { renameFolder } from '../../../../../utils/media-folders'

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

  const body = await readBody(event)
  const folder = await renameFolder(worldId, folderId, body?.name)

  return {
    worldId,
    folder: {
      id: folder.id,
      parentFolderId: folder.parentFolderId,
      name: folder.name
    }
  }
})
