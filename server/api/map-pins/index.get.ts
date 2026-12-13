// READ-VISIBILITY POLICY pass. This route carries no World id in its own
// URL at all (only `mapId`) -- the absence of a World id parameter is NOT
// itself proof of exposure (it could legitimately derive one from the
// referenced map), but tracing confirmed it previously did not: no
// `requireCapability` call, no read of `event.context.principal`, and no
// lookup of which World the map even belongs to. Any authenticated
// account could list any map's pins.
//
// Fix: derive the owning World from the `maps` row the same way
// `layer-objects/index.get.ts` already does for the identical reason,
// then gate on `world.read` before calling `listPinsForMap`. Pins
// themselves carry no visibility/ownership concept (GM/Worldbuilder
// -authored map content, never player-owned -- same conclusion
// maps.get.ts's own trace reached) -- `world.read` is the complete gate
// for a pin's OWN fields.
//
// A pin's LINKED ENTITY preview is a separate, narrower concern (Round F
// boundary review): a pin can reference an `entities` row, whose own
// title/summary/image used to be embedded with NO visibility check at
// all -- a private entity linked to a pin was visible to every World
// member via the pin preview. `listPinsForMap` is now given `principal`
// and applies the shared policy per linked entity -- see map-pins.ts's
// own `loadEntityPreview` comment.
//
// GM-only MAP visibility pass (server/utils/map-visibility.ts): if the MAP
// itself is GM-only, its pins must not leak through this separate route
// just because its mapId is known. `requireMapReadAccess` is the same
// shared check maps.get.ts/layer-objects/index.get.ts now use.
//
// Player World Map pass: pins now carry their own `visibility` too (the
// "GM Only"/"Visible to Players" per-pin control) -- `listPinsForMap` is
// given the `MapVisibilityInfo` this call already produced (no second
// lookup) so it can filter out any pin this principal may not read,
// exactly mirroring how `layer-objects/index.get.ts` filters overlays/
// roads.
import { requireMapReadAccess } from '../../utils/map-visibility'
import { listPinsForMap } from '../../utils/map-pins'

export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const mapId = String(query.mapId || '')

  if (!mapId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing mapId query param' })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  const mapInfo = await requireMapReadAccess(principal, mapId)

  return await listPinsForMap(mapId, principal, mapInfo)
})
