// PATCH /api/worlds/:id  { name, bannerFileId? }
//
// World Properties -- Game Admin -> World Properties -> change name
// and/or World Banner -> Save. Renames a World's display `name`; see
// renameWorld's own header (server/utils/worlds.ts) for the identity/scope
// guarantees this preserves (slug, id, every foreign-keyed relationship
// untouched). `bannerFileId` is OPTIONAL and, when omitted, has zero
// effect -- every existing caller/test that only ever sent `{ name }`
// keeps working unchanged (World-first sidebar header + custom World
// banner pass; see renameWorld's own header for the omitted/null/string
// three-way split this route's `bannerFileId` handling mirrors).
//
// Authorization: `world.settings.edit`, the SAME capability this World's
// Page Presentation settings already use (presentation-settings.patch.ts,
// presentation/[pageKey].post.ts, presentation/upload-background.post.ts)
// -- this is "World settings" authority (owner/gm), deliberately never
// `world.entity.edit` (worldbuilder/player-reachable content editing,
// a different axis entirely). The SAME capability now also gates the
// banner write -- there is no separate "banner" capability to invent.
//
// Banner validation mirrors presentation/[pageKey].post.ts's existing
// background-file flow exactly, reusing the SAME pure checks
// (needsBackgroundFileLookup/validateBackgroundFile from
// world-page-presentation.ts) rather than a second, parallel media
// system -- a banner is just another file reference on a World-scoped
// collection, same as a page's background_file_id.
//
// createError/defineEventHandler/getRouterParam/readBody are imported
// explicitly (the same reason server/middleware/authorize.ts does) so
// this route is directly unit-testable under plain Vitest.
import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { requireCapability } from '../../../utils/authorization'
import { directusServiceRequest } from '../../../utils/directus'
import { needsBackgroundFileLookup, validateBackgroundFile } from '../../../utils/world-page-presentation'
import { renameWorld } from '../../../utils/worlds'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')

  if (!worldId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id' })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.settings.edit', { kind: 'world', worldId })

  const body = await readBody(event).catch(() => ({}))
  const name = typeof body?.name === 'string' ? body.name : ''

  // Omitted entirely (key absent from the body) -> leave the stored
  // banner untouched, the same "never forwarded" guarantee the rename
  // path already gives a non-string `name`. Explicit `null`/empty string
  // -> Remove. Anything else (string) -> Choose/Change, validated below
  // before it ever reaches renameWorld's write.
  const bannerKeyPresent = Object.prototype.hasOwnProperty.call(body ?? {}, 'bannerFileId')
  const rawBannerFileId = bannerKeyPresent ? body.bannerFileId : undefined
  const bannerFileId: string | null | undefined =
    rawBannerFileId === undefined
      ? undefined
      : rawBannerFileId === null || rawBannerFileId === '' || rawBannerFileId === 'null'
        ? null
        : String(rawBannerFileId)

  if (needsBackgroundFileLookup(bannerFileId ?? null)) {
    const fileCheck = await directusServiceRequest(
      `/files/${encodeURIComponent(bannerFileId as string)}`,
      { method: 'GET', query: { fields: 'id,world_id,type' } }
    ).catch(() => null) as { data?: { id?: unknown; world_id?: unknown; type?: unknown } | null } | null

    const validation = validateBackgroundFile(fileCheck?.data, worldId)
    if (!validation.ok) {
      throw createError({ statusCode: validation.statusCode, statusMessage: validation.statusMessage })
    }
  }

  const result = await renameWorld(worldId, name, { bannerFileId })

  if (!result.ok) {
    if (result.stage === 'not-found') {
      throw createError({ statusCode: 404, statusMessage: 'World not found' })
    }
    if (result.reason === 'empty') {
      throw createError({ statusCode: 400, statusMessage: 'World name is required' })
    }
    throw createError({ statusCode: 400, statusMessage: 'World name is too long' })
  }

  return { world: result.world, changed: result.changed }
})
