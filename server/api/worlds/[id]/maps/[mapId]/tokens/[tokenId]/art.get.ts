// A token's portrait, authorized by the token rather than by the source.
import { tokenArtUrl } from '../../../../../../../utils/map-tokens'

export default defineEventHandler(async (event) => {
  const principal = event.context.principal ?? null
  const worldId = String(getRouterParam(event, 'id') || '')
  const mapId = String(getRouterParam(event, 'mapId') || '')
  const url = await tokenArtUrl(principal, worldId, mapId, String(getRouterParam(event, 'tokenId') || ''))
  const response = await event.fetch(url.startsWith('/api/assets/') ? `${url}?preset=card` : url)
  if (!response.ok) throw createError({ statusCode: 404, statusMessage: 'Artwork not found' })
  setHeader(event, 'content-type', response.headers.get('content-type') || 'application/octet-stream')
  setHeader(event, 'cache-control', 'private, no-cache')
  return response.body
})
