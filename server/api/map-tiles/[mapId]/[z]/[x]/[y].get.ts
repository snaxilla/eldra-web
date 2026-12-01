// READ-VISIBILITY POLICY pass. This route carries no World id in its own
// URL (only `mapId`/`z`/`x`/`y`) -- the absence of a World id parameter is
// NOT itself proof of exposure, but tracing confirmed an actual gap here:
// no `requireCapability` call, no read of `event.context.principal`, no
// lookup of which World the map belongs to. Any authenticated account
// could request any map's tile bytes by id.
//
// Fix: derive the owning World from the `maps` row (same lookup
// map-pins/index.get.ts and layer-objects/index.get.ts already use for
// the identical reason), gate on `world.read`, THEN read the tile file.
// Tiles carry no visibility/ownership concept of their own -- same
// conclusion as maps.get.ts/map-pins -- `world.read` is the complete
// gate.
//
// CACHE-CONTROL CORRECTION: `public` was changed to `private`. A `public`
// directive permits ANY shared/intermediate cache (a CDN, a reverse
// proxy, even a different user's browser sharing a proxy) to serve a
// cached tile WITHOUT this authorization check ever running again for a
// second, differently-authorized caller -- exactly the "cached responses
// must not bypass authorization" risk. `private` still allows the
// REQUESTING user's own browser to cache the byte-identical,
// content-addressed tile for the full year (tiles never change in place;
// a changed map gets a new mapId per the existing tiling pipeline), so
// the real-world caching benefit this header exists for is unaffected --
// only cross-user/shared-cache reuse is removed.
//
// No new cross-request cache is introduced for the mapId -> World lookup
// itself, despite this route being called once per tile (potentially
// many times per map view): the browser's own cache (still `private`,
// still long-lived) absorbs repeat requests for the same tile after the
// first load, so the per-request Directus cost here is not multiplied by
// every pan/zoom the way it would be without Cache-Control at all. If
// this is ever measured to matter in practice, a small immutable
// mapId -> worldId cache would be the natural, bounded fix -- not added
// here without that evidence.
import { readFile } from 'node:fs/promises'
import { requireCapability } from '../../../../../utils/authorization'
import { directusServiceRequest } from '../../../../../utils/directus'

function safePart(value: any) {
  return String(value || '').replace(/[^a-zA-Z0-9_-]/g, '')
}

export default defineEventHandler(async (event) => {
  const mapId = safePart(getRouterParam(event, 'mapId'))
  const z = safePart(getRouterParam(event, 'z'))
  const x = safePart(getRouterParam(event, 'x'))
  const yRaw = String(getRouterParam(event, 'y') || '')
  const y = safePart(yRaw.replace(/\.webp$/i, ''))

  if (!mapId || !z || !x || !y) {
    throw createError({ statusCode: 400, statusMessage: 'Missing tile path' })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }

  const mapRes: any = await directusServiceRequest('/items/maps', {
    method: 'GET',
    query: {
      filter: { id: { _eq: mapId } },
      fields: 'id,world',
      limit: 1
    }
  })
  const mapRow = Array.isArray(mapRes?.data) ? mapRes.data[0] : null

  if (!mapRow) {
    throw createError({ statusCode: 404, statusMessage: 'Tile not found' })
  }

  requireCapability(principal, 'world.read', { kind: 'world', worldId: String(mapRow.world) })

  const path = `/opt/eldra/maps/tiles/${mapId}/${z}/${x}/${y}.webp`

  try {
    const file = await readFile(path)
    setHeader(event, 'Content-Type', 'image/webp')
    setHeader(event, 'Cache-Control', 'private, max-age=31536000, immutable')
    return file
  } catch {
    throw createError({ statusCode: 404, statusMessage: 'Tile not found' })
  }
})
