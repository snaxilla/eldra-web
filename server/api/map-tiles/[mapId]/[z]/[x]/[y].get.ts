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
//
// GM-only map visibility pass (server/utils/map-visibility.ts):
// "tiles carry no visibility/ownership concept of their own, world.read
// is the complete gate" was this route's own conclusion BEFORE maps had
// any visibility column at all -- now stale. A map's raster tiles ARE
// its artwork; a GM-only map's tiles must not be fetchable by tile byte
// range just because its mapId is known. `requireMapReadAccess` is the
// same shared check every other map-content route now uses.
//
// CACHE-CONTROL CORRECTION: `public` was changed to `private`. A `public`
// directive permits ANY shared/intermediate cache (a CDN, a reverse
// proxy, even a different user's browser sharing a proxy) to serve a
// cached tile WITHOUT this authorization check ever running again for a
// second, differently-authorized caller -- exactly the "cached responses
// must not bypass authorization" risk.
//
// REVOCATION CORRECTION (this pass): `private, max-age=31536000,
// immutable` was ALSO wrong, for a different reason than `public` was.
// Tile BYTES are immutable, but a tile's AUTHORIZATION is not: the
// moment a GM hides a previously-visible map, every tile that viewer
// already loaded stays readable from their own browser cache for up to
// a year, without this route (or `requireMapReadAccess`) ever running
// again -- so hiding a map would not actually take artwork away from
// anyone who had already looked at it. `no-cache, must-revalidate` keeps
// the stored copy but forces a conditional request before each reuse,
// so a visibility change takes effect on the very next request. The
// bandwidth benefit is preserved via ETag/304: a still-authorized viewer
// re-sends no tile bytes, and a no-longer-authorized one gets a 404
// instead of their cached copy. The ETag is content-derived (size +
// mtime) and stable for an unchanged tile file.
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
import { readFile, stat } from 'node:fs/promises'
import { requireMapReadAccess } from '../../../../../utils/map-visibility'
import { mapTileFilePath } from '../../../../../utils/map-tiles'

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

  try {
    await requireMapReadAccess(principal, mapId)
  } catch (error) {
    // A bare 404 is heuristically cacheable, which would make the
    // REVERSE direction (a GM revealing a map) fail to take effect for a
    // viewer who had already been refused.
    setHeader(event, 'Cache-Control', 'no-store')
    throw error
  }

  const path = mapTileFilePath(mapId, z, x, y)

  // Each filesystem call is guarded on its own rather than wrapping the
  // whole success path: a single broad catch here would turn ANY error
  // raised while building the response -- including a programming error
  // -- into a misleading "Tile not found".
  let stats
  try {
    stats = await stat(path)
  } catch {
    throw createError({ statusCode: 404, statusMessage: 'Tile not found' })
  }

  const etag = `"${stats.size}-${Math.floor(stats.mtimeMs)}"`

  setHeader(event, 'Content-Type', 'image/webp')
  setHeader(event, 'Cache-Control', 'private, no-cache, must-revalidate')
  setHeader(event, 'ETag', etag)

  // Revalidation hit -- authorization above has already passed for THIS
  // request, so reusing the viewer's stored copy is safe, and no tile
  // bytes are re-sent.
  if (getHeader(event, 'if-none-match') === etag) {
    setResponseStatus(event, 304)
    return null
  }

  try {
    return await readFile(path)
  } catch {
    throw createError({ statusCode: 404, statusMessage: 'Tile not found' })
  }
})
