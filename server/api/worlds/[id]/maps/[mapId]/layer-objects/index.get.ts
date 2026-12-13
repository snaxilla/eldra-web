import { isLayerReadable, requireMapReadAccess } from '../../../../../../utils/map-visibility'
import { listLayerObjects } from '../../../../../../utils/scene-layer-objects'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const mapId = String(getRouterParam(event, 'mapId') || '')

  if (!worldId || !mapId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id or map id' })
  }

  // World Read + GM-only map/layer visibility pass -- this route
  // previously read neither the World id route param (present, simply
  // unused) nor `event.context.principal` at all, so any authenticated
  // account could request ANY mapId's layer objects regardless of which
  // World (if any) it belonged to. requireMapReadAccess (see
  // server/utils/map-visibility.ts) checks membership in the WORLD this
  // request claims, that the requested MAP actually belongs to that
  // World (so World A access cannot reach a World B map by id), AND the
  // map's own visibility (a GM-only map's layer objects must not be
  // readable just because its id is known).
  const principal = event.context.principal ?? null
  const mapInfo = await requireMapReadAccess(principal, mapId, worldId)

  const query = getQuery(event)
  const layerId = query.layerId ? String(query.layerId) : undefined

  const objects = await listLayerObjects(mapId, layerId)

  // Per-layer visibility, within an otherwise-readable map: a GM-only
  // layer (e.g. prep notes) on a map players can otherwise see must
  // still be excluded for an ordinary reader. A map/layer combination
  // with no override at all (every existing map today) passes every
  // object through unchanged.
  const readableObjects = objects.filter((entry) => isLayerReadable(principal, mapInfo, entry.layerId))

  // Rewrite any persisted image-overlay artwork URL to the map-scoped
  // gated route (server/utils/map-visibility.ts), not whatever the
  // client happened to store (historically the generic, ungated
  // /api/assets/:id proxy -- see that route's own header). Done here, at
  // serve time, so it applies uniformly to every existing persisted
  // object as well as new ones, without touching client-side authoring
  // code or the persisted row shape itself.
  const rewrittenObjects = readableObjects.map((entry) => {
    const properties = entry.object.properties as Record<string, unknown> | undefined
    const imageFileId = String(properties?.imageFileId || properties?.fileId || '').trim()
    if (entry.object.objectType !== 'image-overlay' || !imageFileId) return entry

    return {
      ...entry,
      object: {
        ...entry.object,
        properties: {
          ...properties,
          imageUrl: `/api/worlds/${worldId}/maps/${mapId}/asset/${imageFileId}?layerId=${encodeURIComponent(entry.layerId)}`
        }
      }
    }
  })

  return { objects: rewrittenObjects }
})
