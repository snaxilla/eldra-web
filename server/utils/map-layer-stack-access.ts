// Route-side helpers: map the request's principal + map visibility onto the
// StackViewer the (backend-independent) layer stack service reasons about.
import { createError } from 'h3'
import type { Principal } from './authorization'
import { can, requireCapability } from './authorization'
import { isLayerReadable, isLayerReadableByPlayers, requireMapSceneWriteAccess, type MapVisibilityInfo } from './map-visibility'
import { isWorldOwnerOrGM } from './record-visibility'
import type { LayerContentType } from '../../app/lib/eldra/map-layer-stack'
import type { StackViewer } from './map-layer-stack'

export function buildStackViewer(principal: Principal | null, mapInfo: MapVisibilityInfo): StackViewer {
  return {
    canRevealContent: isWorldOwnerOrGM(principal, mapInfo.worldId),
    canSeeLayer: (layerId) => isLayerReadable(principal, mapInfo, layerId),
    isLayerReadableByPlayers: (layerId) => isLayerReadableByPlayers(mapInfo, layerId)
  }
}

// Map/Scene authoring rights, reusing the existing rules: scene writes need
// world.scene.edit on a map that belongs to the World; anything that touches
// PINS additionally needs world.map.edit (the capability the pin routes
// themselves require). Neither grants audience-management rights -- those
// stay behind requireMapVisibilityWriteAccess (Owner/GM).
export async function requireStackWriteAccess(
  principal: Principal | null,
  worldId: string,
  mapId: string,
  contentType?: LayerContentType | null
): Promise<MapVisibilityInfo> {
  const mapInfo = await requireMapSceneWriteAccess(principal, worldId, mapId)
  // Token placements are managed by the Owner/GM only.
  if (contentType === 'tokens') {
    requireCapability(principal as Principal, 'world.character.edit_any', { kind: 'world', worldId })
  }
  if (contentType === 'pins') {
    requireCapability(principal as Principal, 'world.map.edit', { kind: 'world', worldId })
  }
  return mapInfo
}

export function canEditScene(principal: Principal | null, worldId: string): boolean {
  return !!principal && can(principal, 'world.scene.edit', { kind: 'world', worldId })
}

export function requireRevision(value: unknown): number {
  const n = Number(value)
  if (!Number.isInteger(n) || n < 0) {
    throw createError({ statusCode: 400, statusMessage: 'expectedRevision (the revision you loaded) is required' })
  }
  return n
}
