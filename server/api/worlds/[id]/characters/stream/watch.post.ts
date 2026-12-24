// POST /api/worlds/:id/characters/stream/watch
// body: { streamId: string, characterIds: string[] }
//
// Replaces the set of characters ONE open stream wants invalidations for.
// Authorization happens here, per character, with the same read check the
// character read routes use (world.read + record visibility/ownership); ids
// the caller may not read are silently left out of `accepted` -- the response
// is indistinguishable from "character does not exist", so guessing ids
// reveals nothing. The stream itself must belong to this Account and World.
import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { requireCapability } from '../../../../../utils/authorization'
import { setWatchedCharacters } from '../../../../../utils/character-sync-bridge'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  if (!worldId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id' })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.read', { kind: 'world', worldId })

  const body = await readBody(event).catch(() => null)
  const streamId = typeof body?.streamId === 'string' ? body.streamId : ''
  const characterIds: string[] = Array.isArray(body?.characterIds)
    ? body.characterIds.filter((id: unknown) => typeof id === 'string' || typeof id === 'number').map(String)
    : []

  if (!streamId) {
    throw createError({ statusCode: 400, statusMessage: 'Expected { streamId, characterIds }' })
  }

  const result = await setWatchedCharacters({
    streamId,
    accountId: principal.accountId,
    worldId,
    characterIds
  })

  if (!result.ok) {
    // `unknown-stream` covers a closed stream AND someone else's stream id:
    // same answer either way, so a probe learns nothing.
    throw createError({
      statusCode: result.reason === 'too-many' ? 413 : 404,
      statusMessage: result.reason === 'too-many' ? 'Too many characters watched' : 'Stream not found'
    })
  }

  return { accepted: result.accepted, changedAgoMs: result.changedAgoMs }
})
