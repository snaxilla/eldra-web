// PATCH /api/worlds/:id/media/folders/:folderId  { name } or { parentFolderId }
// Unified Gallery Pass 2 (folders) -- Rename Folder, name ONLY.
// Gallery Final Pass -- also accepts `parentFolderId` (string folder id,
// or `null` for top level) to Move the folder, now that moveFolder exists
// in media-folders.ts. The two fields are mutually exclusive per request
// (one call does exactly one of: rename, or reparent) rather than
// composing a single combined update -- keeps each operation's own
// validation/error messages distinct instead of one handler guessing
// which failure belongs to which intent.
import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { requireCapability } from '../../../../../utils/authorization'
import { renameFolder, moveFolder } from '../../../../../utils/media-folders'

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
  const hasParentField = body && Object.prototype.hasOwnProperty.call(body, 'parentFolderId')

  const folder = hasParentField
    ? await moveFolder(worldId, folderId, body.parentFolderId === null ? null : cleanText(body.parentFolderId) || null)
    : await renameFolder(worldId, folderId, body?.name)

  return {
    worldId,
    folder: {
      id: folder.id,
      parentFolderId: folder.parentFolderId,
      name: folder.name
    }
  }
})
