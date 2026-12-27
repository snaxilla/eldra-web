// POST /api/worlds/:id/encounters  { title, mapId }
// Creates a new Encounter in PREPARATION: a PRIVATE (GM-only) `entities` row
// plus its first revision (see encounter-persistence.ts). It is invisible to
// every non-manager -- in generic listings and search too -- until the GM
// explicitly uses "Show to Players" with a public title.
//
// AUTHORIZATION: `world.session.run` (Owner and GM both hold it).
//
// One encounter map in this first pass: `mapId` must be a map the creator can
// read in this World.
import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { requireCapability } from '../../../utils/authorization'
import { createEncounter } from '../../../utils/encounter-persistence'
import { requireMapReadAccess } from '../../../utils/map-visibility'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  if (!worldId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id' })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.session.run', { kind: 'world', worldId })

  const body = await readBody(event)
  const title = typeof body?.title === 'string' ? body.title.trim() : ''
  if (!title) {
    throw createError({ statusCode: 400, statusMessage: 'title is required' })
  }
  const mapId = typeof body?.mapId === 'string' ? body.mapId.trim() : ''
  if (!mapId) {
    throw createError({ statusCode: 400, statusMessage: 'mapId is required' })
  }
  await requireMapReadAccess(principal, mapId, worldId)

  const encounter = await createEncounter(worldId, title.slice(0, 120), mapId, principal.accountId)
  return { success: true, encounter }
})
