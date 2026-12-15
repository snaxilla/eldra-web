import { updatePin } from '../../../utils/map-pins'
import { directusServiceRequest } from '../../../utils/directus'
import { requireCapability } from '../../../utils/authorization'

function normalizeEntityId(value: any): number | null | undefined {
  if (value === undefined) return undefined
  if (value === null || value === '' || value === 'null') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function normalizeString(value: any): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null || value === '') return null
  return String(value)
}

// `undefined` = leave the existing override untouched; `null` explicitly
// clears it back to inheriting the style's default; an object is passed
// through shape-only (finite/bounded validation happens inside
// updatePin's own normalizeArtworkAdjustment call).
function normalizeArtworkAdjustmentInput(value: unknown): { zoom: number; offsetX: number; offsetY: number; trim: boolean } | null | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object') return null
  return value as { zoom: number; offsetX: number; offsetY: number; trim: boolean }
}

export default defineEventHandler(async (event) => {
  const pinId = String(getRouterParam(event, 'pinId') || '')
  const body = await readBody(event)

  if (!pinId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing pinId' })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }

  const pinRes = await directusServiceRequest(`/items/map_pins/${pinId}`, {
    method: 'GET',
    query: { fields: 'id,map_id' }
  })
  const mapId = String(pinRes?.data?.map_id || '')
  if (!mapId) {
    throw createError({ statusCode: 404, statusMessage: 'Pin not found' })
  }
  const mapRes = await directusServiceRequest(`/items/maps/${mapId}`, {
    method: 'GET',
    query: { fields: 'id,world' }
  })
  const worldId = String(mapRes?.data?.world || '')
  if (!worldId) {
    throw createError({ statusCode: 404, statusMessage: 'Map not found' })
  }
  requireCapability(principal, 'world.map.edit', { kind: 'world', worldId })

  // READ-VISIBILITY POLICY pass, Round F follow-up correction -- see
  // index.post.ts's own identical comment.
  return await updatePin(pinId, {
    title: normalizeString(body.title),
    x: body.x !== undefined ? Number(body.x) : undefined,
    y: body.y !== undefined ? Number(body.y) : undefined,
    color: normalizeString(body.color),
    pinType: normalizeString(body.pinType),
    icon: normalizeString(body.icon),
    entityId: normalizeEntityId(body.entityId),
    linkedMapId: normalizeString(body.linkedMapId),
    summary: normalizeString(body.summary),
    image: normalizeString(body.image),
    inheritFromEntity: body.inheritFromEntity !== undefined ? body.inheritFromEntity === true : undefined,
    artworkAdjustment: normalizeArtworkAdjustmentInput(body.artworkAdjustment),
  }, principal)
})
