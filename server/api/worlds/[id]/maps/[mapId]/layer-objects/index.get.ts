import { isLayerReadable, requireMapReadAccess } from '../../../../../../utils/map-visibility'
import { listLayerObjects } from '../../../../../../utils/scene-layer-objects'
import { isWorldOwnerOrGM } from '../../../../../../utils/record-visibility'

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

  // GM Visibility Controls pass: per-OBJECT override, keyed by each
  // object's own `objectId` -- see map-visibility.ts's own header for why
  // that distinction is load-bearing (keying on the bucket id alone could
  // only ever hide or reveal every overlay/road/label together, never
  // "an individual" one). A map/object combination with no override at
  // all (every existing map today) passes every object through
  // unchanged, inheriting the map's own visibility.
  //
  // Text/Labels layer pass -- found while verifying the new 'labels'
  // layer actually participates in shared layer-level visibility: this
  // filter previously checked ONLY the per-object key above, never the
  // shared Scene-layer BUCKET id ('image-overlays' | 'roads' | 'labels')
  // every object of that type shares -- even though `layer_visibility` is
  // a generic `Record<string, visibility>` that `layer-visibility.post.ts`
  // already lets a GM set to ANY string key (including a bucket id, not
  // only a real objectId), and `isLayerReadable` itself has never cared
  // what its `layerId` argument means, only whether an entry exists for
  // it. The data model and write route were already generic enough for a
  // shared "hide this whole layer from Players" override -- this read
  // side simply never consulted it. Fixed by ALSO checking the object's
  // own `layerId` (the bucket it belongs to), ANDed with the existing
  // per-object check -- closes this gap for every object type this route
  // serves (image-overlay, road, label), not only Labels, since they all
  // share this one filter.
  const readableObjects = objects.filter((entry) =>
    isLayerReadable(principal, mapInfo, entry.layerId) &&
    isLayerReadable(principal, mapInfo, entry.object.objectId)
  )

  // Rewrite any persisted image-overlay artwork URL to the map-scoped
  // gated route (server/utils/map-visibility.ts), not whatever the
  // client happened to store (historically the generic, ungated
  // /api/assets/:id proxy -- see that route's own header). Done here, at
  // serve time, so it applies uniformly to every existing persisted
  // object as well as new ones, without touching client-side authoring
  // code or the persisted row shape itself.
  //
  // The `?layerId=` query param that route checks is this object's own
  // `objectId` -- same key this file's `isLayerReadable` call above
  // uses, and for the same reason (see map-visibility.ts's header):
  // passing the shared bucket id here would ask that route the wrong
  // question and could serve a specific hidden overlay's artwork simply
  // because other overlays on the same map remain visible.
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
          imageUrl: `/api/worlds/${worldId}/maps/${mapId}/asset/${imageFileId}?layerId=${encodeURIComponent(entry.object.objectId)}`
        }
      }
    }
  })

  // GM Visibility Controls pass: the raw override map is only ever
  // useful to whoever can act on it (only Owner/GM can write it -- see
  // requireMapVisibilityWriteAccess), and withholding it from everyone
  // else avoids exposing even the bare fact that some objectId has an
  // override on an otherwise-readable map.
  const layerVisibility = isWorldOwnerOrGM(principal, worldId) ? mapInfo.layerVisibility : null

  return { objects: rewrittenObjects, layerVisibility }
})
