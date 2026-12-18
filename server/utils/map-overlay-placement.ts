// Which stack layer does each Image Overlay on a map resolve to? Shared by the
// asset-authorization paths (map-scoped asset route, classifyMapOwnedAsset)
// so "may this viewer receive this artwork" uses the SAME map -> layer ->
// object chain the object list route enforces, with the layer taken from the
// authored stack rather than a bucket id.
import { resolvePlacements } from '../../app/lib/eldra/map-layer-stack'
import { loadMapLayerStack } from './map-layer-stack'
import { listLayerObjects, type StoredLayerObject } from './scene-layer-objects'

export type OverlayPlacementIndex = {
  overlays: StoredLayerObject[]
  layerIdByObjectId: Map<string, string>
}

export async function indexOverlayPlacements(mapId: string): Promise<OverlayPlacementIndex> {
  const [stack, entries] = await Promise.all([loadMapLayerStack(mapId), listLayerObjects(mapId)])
  const overlays = entries.filter((entry) => String(entry.object.objectType || '').trim().toLowerCase() === 'image-overlay')

  const placements = resolvePlacements(
    stack.layers,
    overlays.map((entry) => ({
      id: entry.object.objectId,
      contentType: 'image-overlays' as const,
      hintLayerId: entry.layerId,
      createdAt: entry.object.createdAt || null
    }))
  )

  return {
    overlays,
    layerIdByObjectId: new Map([...placements.byObject].map(([id, where]) => [id, where.layerId]))
  }
}

export function overlayFileId(entry: StoredLayerObject): string {
  const properties = entry.object.properties as Record<string, unknown> | undefined
  return String(properties?.imageFileId || properties?.fileId || '').trim()
}
