import { updatePin } from '../../../utils/map-pins'
import { directusServiceRequest } from '../../../utils/directus'
import { requireCapability } from '../../../utils/authorization'
import { isWorldOwnerOrGM } from '../../../utils/record-visibility'
import { broadcastMapVisibilityChanged } from '../../../utils/map-realtime-bridge'
import type { MapPinArtworkAdjustment } from '../../../../app/lib/eldra/map-pin-styles'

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
// through shape-only (finite/bounded validation, and defaulting any
// field this doesn't even check for, happens inside updatePin's own
// normalizeArtworkAdjustment call) -- deliberately untyped as the full
// MapPinArtworkAdjustment shape, since this function's only job is
// undefined/null/object triage, not field validation.
function normalizeArtworkAdjustmentInput(value: unknown): MapPinArtworkAdjustment | null | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object') return null
  return value as MapPinArtworkAdjustment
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

  // The linked-reveal setting controls what a later GM Reveal discloses, so only
  // an Owner/GM may change it (a Worldbuilder editing the pin may not).
  let revealLinkedChange: boolean | undefined
  if (body.revealLinkedContent !== undefined) {
    if (!isWorldOwnerOrGM(principal, worldId)) {
      throw createError({ statusCode: 403, statusMessage: 'Only the World Owner or GM can change what a pin reveals' })
    }
    revealLinkedChange = body.revealLinkedContent === true
  }

  // READ-VISIBILITY POLICY pass, Round F follow-up correction -- see
  // index.post.ts's own identical comment.
  const updated = await updatePin(pinId, {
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
    revealLinkedContent: revealLinkedChange,
  }, principal, worldId)

  // Universal Move tool -- this route had no realtime broadcast at all
  // before (only visibility.post.ts did, scope 'pins'); without it, a
  // Move-tool drag's saved position would never reach another authorized
  // viewer's own map until their next unrelated refetch. Applied to every
  // Pin PATCH, not a move-only special case, so all pin edits stay
  // consistently real-time rather than forking behavior by caller.
  broadcastMapVisibilityChanged(worldId, 'pins')

  return updated
})
