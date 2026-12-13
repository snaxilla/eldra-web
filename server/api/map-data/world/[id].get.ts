// READ-VISIBILITY POLICY pass. This route had NO authorization check of any
// kind beyond the global middleware's bare "is authenticated at all" gate --
// no `requireCapability` call, no `world.read` check, nothing. Any
// authenticated account (from any world, or no world at all) could list any
// other world's maps, including file ids and tile metadata, just by
// supplying its numeric id. This is a separate, more severe finding than
// the GM-only visibility gap this pass was scoped to fix -- it is a missing
// world-membership check entirely, not merely a missing visibility
// refinement on top of an existing one. Confirmed dead/unreferenced from the
// current client (`app/**` has no caller), but still a live, reachable
// `/api/**` endpoint, so it is fixed here rather than left open.
import { requireCapability } from '../../../utils/authorization'
import { mayReadRecord } from '../../../utils/record-visibility'
import { listWorldMaps, type MapRecord } from '../../../utils/map-data'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')

  if (!worldId) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Missing world id'
    })
  }

  const principal = event.context.principal ?? null
  requireCapability(principal, 'world.read', { kind: 'world', worldId })

  const maps: MapRecord[] = await listWorldMaps(worldId)
  return maps.filter((map: MapRecord) => mayReadRecord(principal, { worldId, visibility: map.visibility }))
})
