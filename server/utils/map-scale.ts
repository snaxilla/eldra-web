// Per-map scale persistence. The scale is four nullable fields on `maps`
// (scripts/directus/alter-maps-scale.mjs); see app/lib/eldra/map-scale.ts for
// the representation and units. Only those four fields are ever written, so a
// save can never disturb another map setting.
//
// CONCURRENCY. A save carries `expected` -- the scale the editor was looking at
// (its metres-per-unit, or null for "none"). Under a per-map lock the stored
// scale is re-read and compared; a different current value is a 409 and nothing
// is written, so one editor never silently replaces another's newer calibration.
// Like the character write lock, this holds within one server process (the
// deployed single-process topology), not across processes.
import { directusServiceRequest } from './directus'
import { withCharacterLock } from './character-write-lock'
import {
  calibrateScale, extentsMatch, isMapExtent, parseStoredScale, storedScaleFields,
  type MapExtent, type MapScale
} from '../../app/lib/eldra/map-scale'

const FIELDS = 'id,world,tile_enabled,tile_original_width,tile_original_height,image_file,scale_meters_per_unit,scale_display_unit,scale_extent_width,scale_extent_height'

export type MapScaleRecord = {
  scale: MapScale | null
  // The authoritative canonical size, resolved server-side: the tiled map's
  // recorded original size, else the width/height Directus recorded for the
  // map's image file at upload. null = unverifiable; a save is then refused.
  authoritativeExtent: MapExtent | null
}

export function mapScaleLockKey(mapId: string): string {
  return `map-scale:${mapId}`
}

// `maps.image_file` is a plain file id (not a Directus relation), so the size
// Directus recorded at upload is read from the file itself. Any failure means
// "unverifiable" (null), never a guessed size.
async function loadUploadedImageExtent(imageFile: unknown): Promise<MapExtent | null> {
  const id = typeof imageFile === 'string' ? imageFile
    : imageFile && typeof imageFile === 'object' ? (imageFile as { id?: unknown }).id : null
  if (typeof id !== 'string' || !id) return null
  try {
    const res = (await directusServiceRequest(`/files/${encodeURIComponent(id)}`, {
      method: 'GET',
      query: { fields: 'id,width,height' }
    })) as { data?: { width?: unknown, height?: unknown } } | null
    const extent = { width: Number(res?.data?.width), height: Number(res?.data?.height) }
    return isMapExtent(extent) ? extent : null
  } catch {
    return null
  }
}

export async function loadRecord(mapId: string): Promise<MapScaleRecord> {
  const res = (await directusServiceRequest('/items/maps', {
    method: 'GET',
    query: { filter: { id: { _eq: mapId } }, fields: FIELDS, limit: 1 }
  })) as { data?: Record<string, unknown>[] } | null
  const row = Array.isArray(res?.data) ? res.data[0] : null
  if (!row) throw createError({ statusCode: 404, statusMessage: 'Map not found' })
  const tiled = { width: Number(row.tile_original_width), height: Number(row.tile_original_height) }
  let authoritative: MapExtent | null = row.tile_enabled && isMapExtent(tiled) ? tiled : null
  if (!authoritative) authoritative = await loadUploadedImageExtent(row.image_file)
  return { scale: parseStoredScale(row), authoritativeExtent: authoritative }
}

// Same stored value? Compared with a tiny relative tolerance: the client echoes
// back exactly what the server sent, but a JSON round trip of a double must not
// manufacture a false conflict.
export function sameScaleValue(a: number | null, b: number | null): boolean {
  if (a === null || b === null) return a === b
  return Math.abs(a - b) <= Math.abs(b) * 1e-9
}

function conflict(code: string, message: string, current: MapScale | null) {
  return createError({ statusCode: 409, statusMessage: message, data: { code, current } })
}

// `expected`: number (the metres-per-unit the editor saw) | null (no scale seen).
// `undefined` is a client bug and is refused, never treated as "don't check".
export function parseExpected(value: unknown): number | null {
  if (value === null) return null
  if (typeof value === 'number' && Number.isFinite(value)) return value
  throw createError({ statusCode: 400, statusMessage: '`expected` must be the scale you saw (a number) or null.' })
}

export async function saveMapScale(input: {
  mapId: string
  expected: number | null
  calibration: { pointA: unknown, pointB: unknown, distance: unknown, unit: unknown, extent: unknown }
}): Promise<MapScale> {
  return withCharacterLock(mapScaleLockKey(input.mapId), async () => {
    const record = await loadRecord(input.mapId)
    if (!sameScaleValue(input.expected, record.scale?.metersPerUnit ?? null)) {
      throw conflict('map-scale-conflict', 'The map scale was changed by someone else. Reload and try again.', record.scale)
    }

    // The client's extent is a claim, never the authority. The map's real
    // size is resolved here; no verifiable size means no calibration.
    const authoritative = record.authoritativeExtent
    if (!authoritative) {
      throw createError({
        statusCode: 422,
        statusMessage: 'This map\'s image size could not be verified, so a scale cannot be saved for it.',
        data: { code: 'map-extent-unavailable' }
      })
    }
    const claimed = (input.calibration as { extent?: unknown }).extent
    if (!isMapExtent(claimed)) throw createError({ statusCode: 400, statusMessage: 'The map size you measured against is missing or invalid.' })
    if (!extentsMatch(authoritative, claimed)) {
      throw conflict('map-extent-mismatch', 'The map image changed since you opened it. Reload and calibrate again.', record.scale)
    }

    // Points are validated against, and the scale stamped with, the server's
    // dimensions.
    const result = calibrateScale({ ...input.calibration, extent: authoritative })
    if (!result.ok) throw createError({ statusCode: 400, statusMessage: result.reason })

    await directusServiceRequest(`/items/maps/${input.mapId}`, {
      method: 'PATCH',
      body: storedScaleFields(result.scale)
    })
    return result.scale
  })
}

export async function clearMapScale(input: { mapId: string, expected: number | null }): Promise<void> {
  await withCharacterLock(mapScaleLockKey(input.mapId), async () => {
    const record = await loadRecord(input.mapId)
    if (!sameScaleValue(input.expected, record.scale?.metersPerUnit ?? null)) {
      throw conflict('map-scale-conflict', 'The map scale was changed by someone else. Reload and try again.', record.scale)
    }
    await directusServiceRequest(`/items/maps/${input.mapId}`, { method: 'PATCH', body: storedScaleFields(null) })
  })
}
