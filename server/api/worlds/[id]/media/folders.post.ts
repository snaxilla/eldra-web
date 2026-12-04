// POST /api/worlds/:id/media/folders  { name, parentFolderId? }
// Unified Gallery Pass 2 (folders) -- New Folder. Same capability gate as
// every other media-management route (`world.entity.edit`); validation
// (name, parent ownership, depth, sibling-name collision) lives in
// server/utils/media-folders.ts's own createFolder.
import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { requireCapability } from '../../../../utils/authorization'
import { createFolder } from '../../../../utils/media-folders'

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

  const body = await readBody(event)
  const folder = await createFolder(worldId, {
    name: body?.name,
    parentFolderId: body?.parentFolderId ? cleanText(body.parentFolderId) : null
  })

  return {
    worldId,
    folder: {
      id: folder.id,
      parentFolderId: folder.parentFolderId,
      name: folder.name
    }
  }
})
