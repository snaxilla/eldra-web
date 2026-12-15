// Map Card Thumbnail pass -- shared `?preset=card` policy, extracted out
// of server/api/assets/[id].get.ts so server/api/worlds/[id]/maps/
// [mapId]/asset/[fileId].get.ts can reuse it instead of duplicating it.
//
// Kept in its OWN module, importing getOrGenerateThumbnail/
// toNodeReadable/etc. from media-thumbnails.ts (rather than living
// inside that module directly), specifically so existing tests that mock
// `getOrGenerateThumbnail` at the media-thumbnails.ts module boundary
// (tests/server/api/assets/[id].get.test.ts) keep working unchanged --
// an internal same-module call from a sibling function would bind
// directly to the real implementation regardless of any external mock
// of that module's exports, since ESM mocking only intercepts
// cross-module imports, not a module's own internal function-to-function
// calls.
//
// The policy itself: ask Directus's own on-the-fly transform first (zero
// new storage, proven working for anything under its own
// ASSETS_TRANSFORM_IMAGE_MAX_DIMENSION ceiling -- see
// media-thumbnails.ts's own header); if THAT specific, verified failure
// mode (and only that one) comes back, fall back to media-thumbnails.ts's
// own bounded, cached, sharp-based generator -- still never the
// original, and never a blanket "any failure falls back." Callers own
// their own authorization checks (this function assumes the caller has
// already decided `fileId` is readable by the current Principal) and
// their own response headers/caching -- this only resolves the bytes.
import { Readable } from 'node:stream'
import { createError } from 'h3'
import {
  getOrGenerateThumbnail,
  THUMBNAIL_CONTENT_TYPE,
  THUMBNAIL_MAX_DIMENSION,
  THUMBNAIL_QUALITY,
  ThumbnailGenerationOverloadedError,
  toNodeReadable
} from './media-thumbnails'
import { trimTransparentPadding } from './image-alpha-trim'

// A small, fixed, named set -- never an arbitrary caller-supplied
// width/height. `card` is the gallery/picker/map-card size; `pin-icon`
// (Custom Marker Artwork pass) is a second, much smaller preset for a
// Marker Style's custom artwork -- the map pin's own inner glyph area
// never renders larger than a few dozen CSS pixels even at max zoom on a
// retina display (see WorldMapLeaflet.client.vue's PIN_ZOOM_TUNING), so
// 128x128 is generous headroom for sharpness without fetching anything
// close to a full-size original for every marker. Both presets share the
// same quality/transform policy (THUMBNAIL_QUALITY, fetchPresetAsset's
// Directus-transform-then-sharp-fallback below) -- only the target
// dimensions differ.
export const THUMBNAIL_PRESETS: Record<string, { width: number; height: number }> = {
  card: { width: THUMBNAIL_MAX_DIMENSION, height: THUMBNAIL_MAX_DIMENSION },
  'pin-icon': { width: 128, height: 128 }
}

// Verified against Directus 11.12.0's own source
// (@directus/api/dist/services/assets.js, AssetsService.getAsset):
// `IllegalAssetTransformationError` has exactly ONE throw site in that
// file, always with the literal `{ invalidTransformations: ['width',
// 'height'] }`, guarding exactly `!width || !height ||
// width > ASSETS_TRANSFORM_IMAGE_MAX_DIMENSION ||
// height > ASSETS_TRANSFORM_IMAGE_MAX_DIMENSION`. Confirmed empirically
// too, against a disposable instance: `storage_asset_transform: 'none'`,
// `'presets'` with no matching preset, an invalid `fit`/`format`/
// `quality`/negative-`width` query all respond with a DIFFERENT code
// (`INVALID_QUERY`) -- never this one. So today, this code is never
// shared with another transformation-policy failure. Checked anyway
// (require verified oversized-source evidence through the actual
// response, not the bare code alone) by also requiring
// `invalidTransformations` to actually name a dimension field --
// defense in depth against a future Directus version ever reusing this
// same code for an unrelated field (e.g. an invalid `fit`), which this
// additional check would then correctly NOT treat as "oversized."
export function isIllegalAssetTransformation(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false
  const errors = (body as { errors?: unknown }).errors
  if (!Array.isArray(errors)) return false
  return errors.some((entry) => {
    if (!entry || typeof entry !== 'object') return false
    const extensions = (entry as { extensions?: unknown }).extensions
    if (!extensions || typeof extensions !== 'object') return false
    const { code, invalidTransformations } = extensions as { code?: unknown; invalidTransformations?: unknown }
    if (code !== 'ILLEGAL_ASSET_TRANSFORMATION') return false
    return Array.isArray(invalidTransformations) && invalidTransformations.some((field) => field === 'width' || field === 'height')
  })
}

export type PresetAssetResult =
  | { kind: 'transform'; response: Response }
  | { kind: 'fallback'; buffer: Buffer; contentType: string }

export async function fetchPresetAsset(params: {
  baseUrl: string
  authHeaders: Record<string, string>
  fileId: string
  presetKey: string
  // Transparent-Padding Trim pass -- when true, the Directus-native
  // transform attempt below is skipped UNCONDITIONALLY (Directus's own
  // transform API has no trim capability -- there is nothing to "ask
  // first" here, unlike the oversized-source fallback above) and the
  // sharp-based path runs directly, pre-processing the original through
  // trimTransparentPadding before resizing. Defaults to false so every
  // existing call site (neither of which passes this) is byte-for-byte
  // unchanged.
  trim?: boolean
}): Promise<PresetAssetResult> {
  const { baseUrl, authHeaders, fileId, presetKey, trim = false } = params
  const preset = THUMBNAIL_PRESETS[presetKey]

  if (!preset) {
    throw createError({ statusCode: 400, statusMessage: `Unknown preset: ${presetKey}` })
  }

  const encodedId = encodeURIComponent(fileId)

  if (trim) {
    return fetchTrimmedFallback({ baseUrl, authHeaders, fileId, encodedId, presetKey, preset })
  }

  const transformUrl =
    `${baseUrl}/assets/${encodedId}?width=${preset.width}&height=${preset.height}` +
    `&fit=inside&format=webp&quality=${THUMBNAIL_QUALITY}`

  const transformRes = await fetch(transformUrl, { headers: authHeaders })

  if (transformRes.ok) return { kind: 'transform', response: transformRes }

  const rawBody = await transformRes.text()
  let parsedBody: unknown
  try {
    parsedBody = JSON.parse(rawBody)
  } catch {
    parsedBody = null
  }

  if (transformRes.status === 400 && isIllegalAssetTransformation(parsedBody)) {
    // Custom Marker Artwork pass -- preset-QUALIFIED cache key, now that
    // a second preset ('pin-icon', 128) exists alongside 'card' (640):
    // the bare fileId alone can no longer be the key, or a 'card'
    // request cached first would silently serve its 640x640 bytes back
    // to a LATER 'pin-icon' request for the same file (and vice versa)
    // -- see getOrGenerateThumbnail's own header. `preset.width` is
    // passed as the fallback's own target dimension so the generated
    // bytes actually match the REQUESTED preset's size, not always
    // 'card'’s.
    const buffer = await runThumbnailFallback(`${fileId}:${presetKey}`, preset.width, fileId, async () => {
      const originalRes = await fetch(`${baseUrl}/assets/${encodedId}`, { headers: authHeaders })
      if (!originalRes.ok) {
        const text = await originalRes.text()
        throw createError({ statusCode: originalRes.status, statusMessage: text || `Failed to load asset ${fileId}` })
      }
      return toNodeReadable(originalRes.body)
    })
    return { kind: 'fallback', buffer, contentType: THUMBNAIL_CONTENT_TYPE }
  }

  // Any other transform failure (not the oversized-image case) --
  // propagate exactly as the non-preset path already would, never
  // silently fall back to the original.
  throw createError({ statusCode: transformRes.status, statusMessage: rawBody || `Failed to load asset ${fileId}` })
}

// Shared sharp-fallback invocation + error translation, used by both the
// oversized-source fallback above and the unconditional trim path below
// -- same failure taxonomy either way (overload -> 503, an already-typed
// error rethrown as-is, anything else -> 502), so this is the one place
// that mapping is expressed.
async function runThumbnailFallback(
  cacheKey: string,
  maxDimension: number,
  fileId: string,
  openSource: () => Promise<NodeJS.ReadableStream>
): Promise<Buffer> {
  try {
    return await getOrGenerateThumbnail(cacheKey, openSource, maxDimension)
  } catch (error) {
    if (error instanceof ThumbnailGenerationOverloadedError) {
      // Explicit overload behavior -- never a silent hang, never a
      // fallback to the original.
      throw createError({ statusCode: 503, statusMessage: error.message })
    }
    const typed = error as { statusCode?: number; message?: string }
    if (typed?.statusCode) throw error
    throw createError({
      statusCode: 502,
      statusMessage: `Could not generate a preview for asset ${fileId}: ${typed?.message || error}`
    })
  }
}

// Transparent-Padding Trim pass -- fetches the ORIGINAL in full (trimming
// needs the whole image, not a partial stream), runs
// trimTransparentPadding against it (graceful no-op for a fully-opaque or
// fully-transparent source -- see that module's own header), then feeds
// the (possibly-trimmed) buffer into the SAME getOrGenerateThumbnail
// resize/cache path the oversized-source fallback above uses, via
// `Readable.from` so it still satisfies that function's
// stream-producing `openSource` contract. Cache key is trim-QUALIFIED
// (`:trim` suffix) -- a trimmed and untrimmed derivative of the same
// fileId/preset are different bytes and must never share a cache entry
// (see getOrGenerateThumbnail's own header on preset-qualified keys,
// same reasoning extended one level further).
async function fetchTrimmedFallback(params: {
  baseUrl: string
  authHeaders: Record<string, string>
  fileId: string
  encodedId: string
  presetKey: string
  preset: { width: number; height: number }
}): Promise<PresetAssetResult> {
  const { baseUrl, authHeaders, fileId, encodedId, presetKey, preset } = params
  const buffer = await runThumbnailFallback(`${fileId}:${presetKey}:trim`, preset.width, fileId, async () => {
    const originalRes = await fetch(`${baseUrl}/assets/${encodedId}`, { headers: authHeaders })
    if (!originalRes.ok) {
      const text = await originalRes.text()
      throw createError({ statusCode: originalRes.status, statusMessage: text || `Failed to load asset ${fileId}` })
    }
    const originalBuffer = Buffer.from(await originalRes.arrayBuffer())
    const trimmed = await trimTransparentPadding(originalBuffer)
    return Readable.from(trimmed)
  })
  return { kind: 'fallback', buffer, contentType: THUMBNAIL_CONTENT_TYPE }
}
