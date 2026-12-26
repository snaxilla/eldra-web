// How the Layer Stack service reaches the objects a stack names. The objects
// stay in their own collections (map_pins, scene_layer_objects); this adapter
// only lists them for placement and deletes the ones a "delete layer
// contents" request explicitly confirmed.
import type { LayerContentType, PlacementObject } from '../../app/lib/eldra/map-layer-stack'
import type { ObjectCatalog } from './map-layer-stack'
import { deleteLayerObject, listLayerObjects } from './scene-layer-objects'
import { deletePin, listPinIdsForMap } from './map-pins'
import { deleteTokenRow, listTokenRows } from './map-token-store'

const OBJECT_TYPE_BY_CONTENT_TYPE: Record<Exclude<LayerContentType, 'pins' | 'tokens'>, string> = {
  'image-overlays': 'image-overlay',
  'roads': 'road',
  'labels': 'label',
  'effects': 'area-template'
}

export function contentTypeForObjectType(objectType: unknown): LayerContentType | null {
  switch (String(objectType || '').trim().toLowerCase()) {
    case 'image-overlay': return 'image-overlays'
    case 'road': return 'roads'
    case 'label': return 'labels'
    case 'area-template': return 'effects'
    default: return null
  }
}

export function objectTypeForContentType(contentType: Exclude<LayerContentType, 'pins' | 'tokens'>): string {
  return OBJECT_TYPE_BY_CONTENT_TYPE[contentType]
}

export const defaultObjectCatalog: ObjectCatalog = {
  async list(mapId, contentType): Promise<PlacementObject[]> {
    if (contentType === 'pins') {
      return (await listPinIdsForMap(mapId)).map((id) => ({ id, contentType: 'pins' as const }))
    }

    if (contentType === 'tokens') {
      return (await listTokenRows(mapId)).map((row) => ({
        id: row.id,
        contentType,
        hintLayerId: row.layerId,
        createdAt: row.createdAt
      }))
    }

    const wanted = OBJECT_TYPE_BY_CONTENT_TYPE[contentType]
    return (await listLayerObjects(mapId))
      .filter((entry) => String(entry.object.objectType || '').trim().toLowerCase() === wanted)
      .map((entry) => ({
        id: entry.object.objectId,
        contentType,
        hintLayerId: entry.layerId,
        createdAt: entry.object.createdAt || null
      }))
  },

  async remove(mapId, contentType, objectId) {
    if (contentType === 'pins') return deletePin(objectId)
    if (contentType === 'tokens') return deleteTokenRow(mapId, objectId)
    return deleteLayerObject(mapId, objectId)
  }
}
