import { isLayerReadable, requireMapReadAccess } from '../../../../../../utils/map-visibility'
import { listLayerObjects } from '../../../../../../utils/scene-layer-objects'
import { isWorldOwnerOrGM } from '../../../../../../utils/record-visibility'
import { loadMapLayerStack } from '../../../../../../utils/map-layer-stack'
import { contentTypeForObjectType } from '../../../../../../utils/map-layer-stack-objects'
import { resolvePlacements } from '../../../../../../../app/lib/eldra/map-layer-stack'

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
  const layerFilter = query.layerId ? String(query.layerId) : undefined

  // Area templates are listed only by their own route, which applies their
  // ownership and per-template visibility; they never appear here.
  const stored = (await listLayerObjects(mapId)).filter((entry) => String(entry.object.objectType || '').toLowerCase() !== 'area-template')

  // AUTHORED LAYER STACK. Which layer an object belongs to -- and its order
  // inside it -- comes from the map's layer stack (members), not from the
  // `layer_id` column, which is only the creation-time hint (see
  // app/lib/eldra/map-layer-stack.ts). A map that has never used the stack
  // editor resolves exactly like before: the hint is the legacy bucket id.
  // Access is then map -> layer -> object: BOTH the object's resolved layer
  // and the object's own key must be readable. The layer check uses the
  // RESOLVED layer so a hidden custom layer hides everything in it, and
  // moving an object into/out of a layer changes what it inherits only
  // through this one gate.
  const stack = await loadMapLayerStack(mapId)
  const placements = resolvePlacements(
    stack.layers,
    stored.flatMap((entry) => {
      const contentType = contentTypeForObjectType(entry.object.objectType)
      return contentType
        ? [{ id: entry.object.objectId, contentType, hintLayerId: entry.layerId, createdAt: entry.object.createdAt || null }]
        : []
    })
  )

  const objects = stored
    .map((entry) => {
      const placed = placements.byObject.get(entry.object.objectId)
      // Object types the stack does not model keep their stored layer id.
      return { layerId: placed?.layerId ?? entry.layerId, order: placed?.index ?? 0, object: entry.object }
    })
    .filter((entry) => !layerFilter || entry.layerId === layerFilter)

  // GM Visibility Controls pass: per-OBJECT override, keyed by each
  // object's own `objectId` -- see map-visibility.ts's own header for why
  // that distinction is load-bearing. A map/object combination with no
  // override at all (every existing map today) passes every object through
  // unchanged, inheriting the map's own visibility.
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
