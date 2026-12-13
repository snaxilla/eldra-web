import { classifyMapOwnedAsset } from '../../utils/map-visibility'

export default defineEventHandler(async (event) => {
  const id = String(getRouterParam(event, 'id') || '')

  if (!id) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Missing asset id'
    })
  }

  // Map-visibility pass (server/utils/map-visibility.ts) -- see the
  // identical check and rationale in server/api/assets/[id].get.ts, this
  // route's near-duplicate twin (still used by map-data.ts/media-usage.ts).
  const principal = event.context.principal ?? null
  const mapAsset = await classifyMapOwnedAsset(principal, id)

  if (mapAsset.hidden) {
    setHeader(event, 'cache-control', 'no-store')
    throw createError({ statusCode: 404, statusMessage: `Failed to load asset ${id}` })
  }

  // A map/overlay-used file must revalidate before reuse, so hiding the
  // map (or hiding the last visible pin/article keeping a shared file
  // readable) takes effect on the viewer's NEXT request instead of
  // whenever their cached copy happens to expire. The file id is the
  // validator: a Directus file's bytes never change in place, so this
  // still costs no image bytes on a revalidation hit. Files with no
  // map/overlay use skip all of this and keep the cache headers they
  // have always had.
  const mapOwnedEtag = `"${id}"`

  if (mapAsset.mapOwned && getHeader(event, 'if-none-match') === mapOwnedEtag) {
    setHeader(event, 'cache-control', 'private, no-cache, must-revalidate')
    setHeader(event, 'etag', mapOwnedEtag)
    setResponseStatus(event, 304)
    return null
  }

  const baseUrl = (process.env.DIRECTUS_URL || process.env.NUXT_PUBLIC_DIRECTUS_URL || '').replace(/\/$/, '')
  const token = process.env.DIRECTUS_TOKEN || ''

  if (!baseUrl || !token) {
    throw createError({
      statusCode: 500,
      statusMessage: 'Missing Directus configuration'
    })
  }

  const res = await fetch(`${baseUrl}/assets/${encodeURIComponent(id)}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: '*/*'
    }
  })

  if (!res.ok) {
    const text = await res.text()
    throw createError({
      statusCode: res.status,
      statusMessage: text || `Failed to load asset ${id}`
    })
  }

  const contentType = res.headers.get('content-type')
  const contentLength = res.headers.get('content-length')
  const cacheControl = res.headers.get('cache-control')
  const etag = res.headers.get('etag')

  if (contentType) setHeader(event, 'content-type', contentType)
  if (contentLength) setHeader(event, 'content-length', contentLength)

  if (mapAsset.mapOwned) {
    setHeader(event, 'cache-control', 'private, no-cache, must-revalidate')
    setHeader(event, 'etag', mapOwnedEtag)
  } else {
    if (cacheControl) setHeader(event, 'cache-control', cacheControl)
    else setHeader(event, 'cache-control', 'public, max-age=3600')
    if (etag) setHeader(event, 'etag', etag)
  }

  return res.body
})
