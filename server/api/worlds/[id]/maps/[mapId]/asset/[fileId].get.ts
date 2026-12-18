// Map-scoped, visibility-gated asset proxy -- the map/layer-visibility
// twin of the generic, shared `/api/assets/:id` route. That route is
// intentionally, pre-existingly permissive (any resolved Principal, no
// per-record check -- see its own header comment); fine for ~80
// unrelated call sites, but wrong for map background images and
// image-overlay artwork, which must respect the SAME requireMapReadAccess/
// isLayerReadable policy as the map/layer/pin/tile routes.
//
// This is now the URL maps.get.ts (map background) and
// layer-objects/index.get.ts (image-overlay artwork) actually hand to
// the client -- see those files. An optional `layerId` query param
// additionally checks that specific layer's own visibility (for an
// image-overlay object on an otherwise-readable map).
import {
  createError,
  defineEventHandler,
  getHeader,
  getQuery,
  getRouterParam,
  setHeader,
  setResponseStatus
} from 'h3'
import { getMapImageFileId, isOverlayArtworkReadable, requireMapReadAccess } from '../../../../../../utils/map-visibility'
import { indexOverlayPlacements, overlayFileId } from '../../../../../../utils/map-overlay-placement'
import { fetchPresetAsset, THUMBNAIL_PRESETS } from '../../../../../../utils/asset-preset-transform'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const mapId = String(getRouterParam(event, 'mapId') || '')
  const fileId = String(getRouterParam(event, 'fileId') || '')

  if (!worldId || !mapId || !fileId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id, map id, or file id' })
  }

  const principal = event.context.principal ?? null

  // A denial is marked `no-store` so it is never reused either: a bare
  // 404 is heuristically cacheable, which would make the REVERSE
  // direction (a GM revealing a map) fail to take effect for a viewer
  // who had already been refused.
  const denyUncached = (error: unknown) => {
    setHeader(event, 'cache-control', 'no-store')
    return error
  }

  let mapInfo
  try {
    mapInfo = await requireMapReadAccess(principal, mapId, worldId)
  } catch (error) {
    throw denyUncached(error)
  }

  // The file must actually BELONG to this map and be readable through the
  // full map -> layer -> object chain. Before the authored layer stack this
  // route only checked that `layerId` (an overlay's own key) was readable,
  // never that `fileId` was that overlay's file, so any Directus file id
  // could be fetched through any readable overlay key. Now:
  //   * with `?layerId=<overlayObjectId>`: the object must exist on THIS map,
  //     be an image overlay whose file is `fileId`, and its resolved stack
  //     layer AND its own key must both be readable;
  //   * without it: `fileId` must be this map's own background image.
  // Every refusal is the same uncached 404, so nothing is confirmed about
  // hidden overlays/layers.
  const overlayObjectId = String(getQuery(event).layerId || '')
  if (overlayObjectId) {
    const index = await indexOverlayPlacements(mapId)
    const entry = index.overlays.find((candidate) => candidate.object.objectId === overlayObjectId)
    const resolvedLayerId = entry ? index.layerIdByObjectId.get(overlayObjectId) : undefined

    if (
      !entry
      || overlayFileId(entry) !== fileId
      || !resolvedLayerId
      || !isOverlayArtworkReadable(principal, mapInfo, resolvedLayerId, overlayObjectId)
    ) {
      throw denyUncached(createError({ statusCode: 404, statusMessage: 'Map not found' }))
    }
  } else if ((await getMapImageFileId(mapId)) !== fileId) {
    throw denyUncached(createError({ statusCode: 404, statusMessage: 'Map not found' }))
  }

  const baseUrl = (process.env.DIRECTUS_URL || process.env.NUXT_PUBLIC_DIRECTUS_URL || '').replace(/\/$/, '')
  const token = process.env.DIRECTUS_TOKEN || ''

  if (!baseUrl || !token) {
    throw createError({ statusCode: 500, statusMessage: 'Missing Directus configuration' })
  }

  // Map Card Thumbnail pass -- same `?preset=card` mechanism as the
  // generic `/api/assets/[id].get.ts` (Directus on-the-fly transform
  // first, falling back to media-thumbnails.ts's own bounded sharp
  // generator only for the verified oversized-source case -- see that
  // module's own header), reused via fetchPresetAsset rather than
  // duplicated here. Kept entirely BEHIND this route's own
  // requireMapReadAccess/isLayerReadable checks above, which already ran
  // -- never the generic route's weaker "any resolved Principal" posture.
  // A caller with no/unrecognized preset falls through to the existing,
  // byte-for-byte-unchanged code below.
  const presetKey = String(getQuery(event).preset || '')
  const preset = THUMBNAIL_PRESETS[presetKey]

  if (preset) {
    // `?preset=card` serves different bytes than the plain original for
    // the same file id, so the validator must include the preset --
    // same reasoning as the generic route's own mapOwnedEtag.
    const presetEtag = `"${fileId}-${presetKey}"`

    // This response always varies by Principal (same as the plain-asset
    // path below), so a match is served as a revalidation hit without
    // ever re-fetching or re-generating anything.
    if (getHeader(event, 'if-none-match') === presetEtag) {
      setHeader(event, 'cache-control', 'private, no-cache, must-revalidate')
      setHeader(event, 'etag', presetEtag)
      setResponseStatus(event, 304)
      return null
    }

    const authHeaders = { Authorization: `Bearer ${token}`, Accept: '*/*' }
    const result = await fetchPresetAsset({ baseUrl, authHeaders, fileId, presetKey })

    setHeader(event, 'cache-control', 'private, no-cache, must-revalidate')
    setHeader(event, 'etag', presetEtag)

    if (result.kind === 'transform') {
      const contentType = result.response.headers.get('content-type')
      const contentLength = result.response.headers.get('content-length')
      if (contentType) setHeader(event, 'content-type', contentType)
      if (contentLength) setHeader(event, 'content-length', Number(contentLength))
      return result.response.body
    }

    setHeader(event, 'content-type', result.contentType)
    setHeader(event, 'content-length', result.buffer.length)
    return result.buffer
  }

  const ifNoneMatch = getHeader(event, 'if-none-match')

  // Directus 11.12.0 serves `/assets/:id` with NO ETag (confirmed
  // empirically, not assumed), so without a validator of our own every
  // revalidation would re-send the full image. A Directus file's bytes
  // never change in place -- there is no replace-in-place path for a
  // file id anywhere in this codebase, the same fact
  // server/api/assets/[id].get.ts already relies on for its own
  // long-lived caching -- so the file id itself is a sound strong
  // validator. Upstream's own ETag still wins if a future version
  // supplies one.
  const syntheticEtag = `"${fileId}"`

  // Only a validator we did NOT invent is worth forwarding upstream.
  const forwardValidator = ifNoneMatch && ifNoneMatch !== syntheticEtag

  const res = await fetch(`${baseUrl}/assets/${encodeURIComponent(fileId)}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: '*/*',
      ...(forwardValidator ? { 'If-None-Match': ifNoneMatch } : {})
    }
  })

  if (res.status === 304) {
    setHeader(event, 'cache-control', 'private, no-cache, must-revalidate')
    const upstreamEtag = res.headers.get('etag')
    if (upstreamEtag) setHeader(event, 'etag', upstreamEtag)
    setResponseStatus(event, 304)
    return null
  }

  if (!res.ok) {
    const text = await res.text()
    throw createError({ statusCode: res.status, statusMessage: text || `Failed to load asset ${fileId}` })
  }

  const contentType = res.headers.get('content-type')
  const contentLength = res.headers.get('content-length')
  const etag = res.headers.get('etag') || syntheticEtag

  if (contentType) setHeader(event, 'content-type', contentType)
  // This response varies by Principal (the same URL 404s for one caller
  // and serves bytes for another), so: `private` keeps any shared cache
  // from serving one caller's copy to another, and `no-cache,
  // must-revalidate` forces a conditional request before the viewer's
  // OWN stored copy is reused -- without it, hiding a map or layer would
  // not take already-loaded artwork away from anyone who had looked at
  // it while it was visible. See the same correction (and its fuller
  // rationale) in server/api/map-tiles/[mapId]/[z]/[x]/[y].get.ts.
  setHeader(event, 'cache-control', 'private, no-cache, must-revalidate')
  if (etag) setHeader(event, 'etag', etag)

  // Revalidation hit -- authorization above has already passed for THIS
  // request, so reusing the viewer's stored copy is safe, and no image
  // bytes are re-sent.
  if (etag && getHeader(event, 'if-none-match') === etag) {
    setResponseStatus(event, 304)
    return null
  }

  if (contentLength) setHeader(event, 'content-length', Number(contentLength))

  return res.body
})
