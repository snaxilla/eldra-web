// GM Visibility Controls pass -- tile URL versioning.
//
// The map-tiles route used to send `Cache-Control: public,
// max-age=31536000, immutable`; a browser holding a tile response under
// THAT policy keeps serving it from its own cache for up to a year,
// never asking the server again, regardless of what the server's
// authorization now says (the route has since moved to a
// revalidate-before-reuse policy -- see
// server/api/map-tiles/[mapId]/[z]/[x]/[y].get.ts's own header -- but
// that only governs requests that actually REACH it). Appending a
// static query string changes the URL itself, so a tile cached under
// the OLD policy is simply a cache miss for the new, versioned URL and
// is re-fetched -- from then on under the new policy.
//
// A FIXED constant, not a timestamp generated on each render: Leaflet
// treats the url template as a cache key for its own internal tile
// cache too, so a value that changed on every render would defeat
// Leaflet's own tile reuse while panning/zooming the SAME map, not just
// force one fresh fetch after a deploy. Bump this only for a deliberate
// future cache-busting event (e.g. this policy changing again); every
// client stops reusing previously-cached tile responses the next time
// they load a map, exactly once per bump.
export const TILE_CACHE_VERSION = '1'

export function versionedTileUrlTemplate(template: string): string {
  if (!template) return template
  const separator = template.includes('?') ? '&' : '?'
  return `${template}${separator}v=${TILE_CACHE_VERSION}`
}
