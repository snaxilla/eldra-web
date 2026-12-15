// Shared asset-serving proxy -- the ONLY route ~80 call sites across this
// app build an image URL against (`/api/assets/:id`), from portraits to
// map pins to Content Pack asset refs. Authorization is unchanged by this
// pass: like every other non-public `/api/**` route, `server/middleware/
// authorize.ts` already requires a resolved Principal; this route itself
// has never called `requireCapability` beyond that, for any caller, for
// any file id -- "knowing a file id" has never been treated as a secret
// here, only Gallery ENUMERATION is (`world.entity.edit` on
// GET /api/worlds/:id/media). This pass does not change that posture.
//
// Media Gallery Thumbnail Performance pass -- adds ONE optional query
// param, `preset`. Omitted or unrecognized: behaves byte-for-byte as
// before this pass (plain original proxy) -- every existing bare-URL
// caller is unaffected. `preset=card` is the new path, used only by the
// Media Gallery grid and WorldMediaPicker (see those components):
//
// 1. First, ask DIRECTUS's own on-the-fly asset transform for a small
//    WebP (see THUMBNAIL_MAX_DIMENSION/THUMBNAIL_QUALITY below, kept
//    identical to media-thumbnails.ts's own fallback output so a card
//    never visibly changes size/quality depending on which path served
//    it). This is the PREFERRED path per this task's own instruction
//    ("prefer existing supported derivative infrastructure") -- zero new
//    storage, zero new code beyond this query string, and it is already
//    proven working in this deployment's own Directus version for any
//    image under its own transform size ceiling.
// 2. Directus 11.12.0 refuses to transform a source image wider or taller
//    than its own `ASSETS_TRANSFORM_IMAGE_MAX_DIMENSION` (default 6000px),
//    responding 400 `ILLEGAL_ASSET_TRANSFORMATION` -- confirmed
//    empirically against a disposable instance, not assumed. This is
//    exactly the reported Caldera case (~146MB, consistent with an
//    8K-class source). Raising that Directus-side limit is explicitly out
//    of scope ("do not increase global limits blindly," and it would let
//    Directus itself decode+resize an arbitrarily large image on every
//    cold request -- the very risk that limit exists to bound). Detected
//    by that error code AND (`isIllegalAssetTransformation`'s own header
//    has the full verification) the response's own `invalidTransformations`
//    actually naming `width`/`height` -- never by the code alone, and
//    never by a blanket "any failure falls back" -- this route falls back
//    to `media-thumbnails.ts`'s own bounded, cached, sharp-based generator
//    instead -- still never the original.
// 3. Any OTHER failure (file not found, auth failure, a genuinely corrupt
//    file) propagates exactly as it always has -- never silently
//    swallowed into a fallback that could mask an unrelated problem.
import {
  createError,
  defineEventHandler,
  getHeader,
  getQuery,
  getRouterParam,
  setHeader,
  setResponseStatus
} from 'h3'
import {
  fetchPresetAsset,
  THUMBNAIL_PRESETS
} from '../../utils/asset-preset-transform'
import { classifyMapOwnedAsset } from '../../utils/map-visibility'

// `mapOwnedEtag`, when given, replaces BOTH of Directus's own caching
// headers with a revalidate-before-reuse policy -- see the call site's
// own comment for why a map/overlay-used file may not be reused from
// cache without asking again. Every other file keeps exactly the
// headers this function has always forwarded.
function forwardDirectusHeaders(
  event: Parameters<typeof setHeader>[0],
  res: Response,
  mapOwnedEtag?: string
): void {
  const contentType = res.headers.get('content-type')
  const contentLength = res.headers.get('content-length')
  const cacheControl = res.headers.get('cache-control')
  const etag = res.headers.get('etag')

  if (contentType) setHeader(event, 'content-type', contentType)
  if (contentLength) setHeader(event, 'content-length', Number(contentLength))

  if (mapOwnedEtag) {
    setHeader(event, 'cache-control', 'private, no-cache, must-revalidate')
    setHeader(event, 'etag', mapOwnedEtag)
    return
  }

  setHeader(event, 'cache-control', cacheControl || 'public, max-age=3600')
  if (etag) setHeader(event, 'etag', etag)
}

export default defineEventHandler(async (event) => {
  const id = String(getRouterParam(event, 'id') || '')

  if (!id) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Missing asset id'
    })
  }

  // Map-visibility pass (server/utils/map-visibility.ts): the one
  // exception to this route's own "file id is not a secret" posture
  // documented above -- a file used ONLY as a hidden map's background
  // image or a hidden layer's overlay artwork, with no OTHER
  // principal-readable map/layer also using it, must not be servable
  // here either, since the client no longer leaks that file id but a
  // caller who already has it some other way (bypassing the app) could
  // still try this route directly. A no-op (two cheap, usually-empty
  // lookups) for the overwhelming majority of requests -- portraits,
  // pins, Content Pack refs -- that aren't map-related at all.
  const principal = event.context.principal ?? null
  const mapAsset = await classifyMapOwnedAsset(principal, id)

  if (mapAsset.hidden) {
    // `no-store` so the denial itself is never reused either: a bare 404
    // is heuristically cacheable, which would make the REVERSE direction
    // (a GM revealing a map, or restoring the visible pin/article that
    // kept a shared file readable) fail to take effect for a viewer who
    // had already been refused.
    setHeader(event, 'cache-control', 'no-store')
    throw createError({ statusCode: 404, statusMessage: `Failed to load asset ${id}` })
  }

  const baseUrl = (process.env.DIRECTUS_URL || process.env.NUXT_PUBLIC_DIRECTUS_URL || '').replace(/\/$/, '')
  const token = process.env.DIRECTUS_TOKEN || ''

  if (!baseUrl || !token) {
    throw createError({
      statusCode: 500,
      statusMessage: 'Missing Directus configuration'
    })
  }

  const encodedId = encodeURIComponent(id)
  const authHeaders = { Authorization: `Bearer ${token}`, Accept: '*/*' }

  const presetKey = String(getQuery(event).preset || '')
  const preset = THUMBNAIL_PRESETS[presetKey]
  // Transparent-Padding Trim pass -- a second, independent query param;
  // only meaningful alongside `preset` (there is no un-presetted "trim
  // the original" mode), and folded into the cache-key/etag below so a
  // trimmed and untrimmed derivative of the same file/preset are never
  // conflated.
  const trim = String(getQuery(event).trim || '') === '1'

  // A map/overlay-used file must revalidate before reuse, so hiding the
  // map (or hiding the last visible pin/article that was keeping a
  // shared file readable) takes effect on the viewer's NEXT request
  // rather than whenever their cached copy happens to expire. Directus
  // 11.12.0 sends no ETag of its own here, so the file id is the
  // validator -- sound because a Directus file's bytes never change in
  // place (the same fact this route's header already relies on for its
  // oversized-source fallback caching). The preset is part of the
  // validator because `?preset=card` serves DIFFERENT bytes for the same
  // file id. A revalidation hit costs no image bytes and no upstream
  // request at all. Files with no map/overlay use never reach any of
  // this and keep the headers they have always had.
  const mapOwnedEtag = mapAsset.mapOwned
    ? (preset ? `"${id}-${presetKey}${trim ? '-trim' : ''}"` : `"${id}"`)
    : undefined

  if (mapOwnedEtag && getHeader(event, 'if-none-match') === mapOwnedEtag) {
    setHeader(event, 'cache-control', 'private, no-cache, must-revalidate')
    setHeader(event, 'etag', mapOwnedEtag)
    setResponseStatus(event, 304)
    return null
  }

  if (preset) {
    // Shared Directus-transform-then-sharp-fallback policy -- see
    // media-thumbnails.ts's own header; kept in one place rather than
    // duplicated here and in the map-scoped twin route.
    const result = await fetchPresetAsset({ baseUrl, authHeaders, fileId: id, presetKey, trim })

    if (result.kind === 'transform') {
      forwardDirectusHeaders(event, result.response, mapOwnedEtag)
      return result.response.body
    }

    setHeader(event, 'content-type', result.contentType)
    setHeader(event, 'content-length', result.buffer.length)
    if (mapOwnedEtag) {
      // Map/overlay-used file: the BYTES are still immutable, but
      // the authorization to see them is not, so this derivative
      // revalidates like every other map-owned response rather than
      // being cached for a year.
      setHeader(event, 'cache-control', 'private, no-cache, must-revalidate')
      setHeader(event, 'etag', mapOwnedEtag)
    } else {
      // Content-addressed in effect: this exact fileId's bytes never
      // change in place (confirmed -- no PATCH/replace-in-place path
      // exists for Directus files anywhere in this codebase), so this
      // is safe to cache indefinitely, matching map-tiles.ts's own
      // convention for its own immutable derivative output.
      setHeader(event, 'cache-control', 'public, max-age=31536000, immutable')
    }
    return result.buffer
  }

  const res = await fetch(`${baseUrl}/assets/${encodedId}`, { headers: authHeaders })

  if (!res.ok) {
    const text = await res.text()
    throw createError({
      statusCode: res.status,
      statusMessage: text || `Failed to load asset ${id}`
    })
  }

  forwardDirectusHeaders(event, res, mapOwnedEtag)
  return res.body
})
