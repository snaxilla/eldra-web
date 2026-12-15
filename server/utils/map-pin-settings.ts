// Map Pin Configuration pass. See app/lib/eldra/map-pin-styles.ts's own
// header for the domain model (Types / Marker Styles / Colors, each a
// stable-id option list). Persistence mirrors
// server/utils/world-presentation-settings.ts's own established shape
// exactly: one `world_map_pin_settings` row per World
// (scripts/directus/create-world-map-pin-settings-schema.mjs), absence
// means "use the built-in defaults" (never an error), and a Directus
// request failure is re-thrown as a labeled 502 rather than treated as
// "no row" -- an unprovisioned collection reads as a 403 for the service
// token, which must not be misreported as "you are forbidden".
//
// Reads are intentionally gated by `world.read` (any World member,
// including a Player) at the route layer, not by a narrower capability:
// every viewer who can see this World's pins needs this catalog to
// resolve a pin's icon/color, not just whoever can edit it. Only the
// write route is gated by `world.settings.edit` (Owner/GM only, per the
// task's own AUTHORIZATION section) -- see
// server/api/worlds/[id]/map-pin-settings.get.ts/.patch.ts.
import { directusServiceRequest } from './directus'
import { verifyFilesBelongToWorld } from './media-usage'
import {
  DEFAULT_MAP_PIN_SETTINGS,
  MapPinSettingsValidationError,
  applyMapPinSettingsPatch,
  normalizeArtworkAdjustment,
  type MapPinColorOption,
  type MapPinMarkerStyleOption,
  type MapPinSettings,
  type MapPinSettingsPatch,
  type MapPinTypeOption
} from '../../app/lib/eldra/map-pin-styles'

const COLLECTION = 'world_map_pin_settings'

function coerceWorldId(worldId: string | number): number {
  return Number(worldId)
}

function parseJsonArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (typeof value !== 'string') return []
  const trimmed = value.trim()
  if (!trimmed) return []
  try {
    const parsed = JSON.parse(trimmed)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

// Reading back a stored row never re-validates it as strictly as a write
// does (a row saved under an older, looser rule -- or edited directly in
// Directus -- must still load), but DOES still coerce each entry into the
// right shape defensively (string id/label, boolean retired, and the
// list-specific extra field), so a malformed row degrades to "drop the
// one bad entry" rather than crashing the page.
function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function normalizePinTypeRow(value: unknown): MapPinTypeOption | null {
  const row = asRecord(value)
  const id = row?.id
  const label = row?.label
  if (typeof id !== 'string' || !id || typeof label !== 'string') return null
  return { id, label, retired: row?.retired === true }
}

function normalizeMarkerStyleRow(value: unknown): MapPinMarkerStyleOption | null {
  const row = asRecord(value)
  const id = row?.id
  const label = row?.label
  const icon = row?.icon
  if (typeof id !== 'string' || !id || typeof label !== 'string' || typeof icon !== 'string' || !icon) return null
  // Custom Marker Artwork pass -- `artworkFileId` is optional; anything
  // other than a non-empty string (missing, null, a stray non-string
  // value from hand-edited Directus data) degrades to "no artwork, use
  // the built-in icon" rather than dropping the whole entry -- the icon
  // field alone is always enough to render this style.
  const artworkFileId = typeof row?.artworkFileId === 'string' && row.artworkFileId ? row.artworkFileId : undefined
  // Custom Pin Artwork Sizing pass -- same defensive-degrade posture as
  // artworkFileId above: a missing/malformed artworkAdjustment degrades to
  // "no shared default, resolvers fall back to DEFAULT_ARTWORK_ADJUSTMENT"
  // rather than dropping the whole style row.
  const artworkAdjustment = row?.artworkAdjustment && typeof row.artworkAdjustment === 'object'
    ? normalizeArtworkAdjustment(row.artworkAdjustment)
    : undefined
  return { id, label, icon, artworkFileId, artworkAdjustment, retired: row?.retired === true }
}

function normalizeColorRow(value: unknown): MapPinColorOption | null {
  const row = asRecord(value)
  const id = row?.id
  const label = row?.label
  const hex = row?.hex
  if (typeof id !== 'string' || !id || typeof label !== 'string' || typeof hex !== 'string' || !hex) return null
  return { id, label, hex, retired: row?.retired === true }
}

function cloneDefaults(): MapPinSettings {
  return {
    pinTypes: DEFAULT_MAP_PIN_SETTINGS.pinTypes.map((o) => ({ ...o })),
    markerStyles: DEFAULT_MAP_PIN_SETTINGS.markerStyles.map((o) => ({ ...o })),
    pinColors: DEFAULT_MAP_PIN_SETTINGS.pinColors.map((o) => ({ ...o }))
  }
}

function normalizeRow(row: Record<string, unknown> | null): MapPinSettings {
  if (!row) return cloneDefaults()

  const pinTypes = parseJsonArray(row.pin_types).map(normalizePinTypeRow).filter((o): o is MapPinTypeOption => o !== null)
  const markerStyles = parseJsonArray(row.marker_styles)
    .map(normalizeMarkerStyleRow)
    .filter((o): o is MapPinMarkerStyleOption => o !== null)
  const pinColors = parseJsonArray(row.pin_colors).map(normalizeColorRow).filter((o): o is MapPinColorOption => o !== null)

  const defaults = cloneDefaults()
  return {
    pinTypes: pinTypes.length ? pinTypes : defaults.pinTypes,
    markerStyles: markerStyles.length ? markerStyles : defaults.markerStyles,
    pinColors: pinColors.length ? pinColors : defaults.pinColors
  }
}

function describeUpstreamError(error: unknown): { upstreamStatus: unknown; upstreamMessage: string } {
  const err = asRecord(error)
  const data = asRecord(err?.data)
  const errors = Array.isArray(data?.errors) ? data.errors : []
  const firstError = asRecord(errors[0])

  return {
    upstreamStatus: err?.statusCode ?? err?.status ?? asRecord(err?.response)?.status ?? null,
    upstreamMessage: String(
      firstError?.message ?? err?.statusMessage ?? err?.message ?? String(error)
    )
  }
}

async function findRawRow(worldId: string | number): Promise<Record<string, unknown> | null> {
  let res: unknown
  try {
    res = await directusServiceRequest(`/items/${COLLECTION}`, {
      method: 'GET',
      query: {
        filter: { world_id: { _eq: coerceWorldId(worldId) } },
        limit: 1,
        fields: '*'
      }
    })
  } catch (error) {
    const { upstreamStatus, upstreamMessage } = describeUpstreamError(error)

    throw createError({
      statusCode: 502,
      statusMessage: 'Map Pin Settings are unavailable',
      data: { collection: COLLECTION, upstreamStatus, upstreamMessage }
    })
  }

  const rows = asRecord(res)?.data
  return Array.isArray(rows) ? asRecord(rows[0]) : null
}

export async function loadMapPinSettings(worldId: string | number): Promise<MapPinSettings> {
  return normalizeRow(await findRawRow(worldId))
}

// Validates a request body shape into a MapPinSettingsPatch -- loose
// (`unknown[]`) parsing of each list's entries; the real validation
// (blank/duplicate names, hex format, known icon keys, stable ids) runs
// inside applyMapPinSettingsPatch against the World's CURRENT settings,
// not here, since "is this id known" can only be answered with that
// context.
export function parseMapPinSettingsPatch(body: unknown): MapPinSettingsPatch {
  const source = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  const patch: MapPinSettingsPatch = {}

  if (source.pinTypes !== undefined) {
    if (!Array.isArray(source.pinTypes)) throw createError({ statusCode: 400, statusMessage: 'pinTypes must be an array' })
    patch.pinTypes = source.pinTypes as readonly Partial<MapPinTypeOption>[]
  }

  if (source.markerStyles !== undefined) {
    if (!Array.isArray(source.markerStyles)) throw createError({ statusCode: 400, statusMessage: 'markerStyles must be an array' })
    patch.markerStyles = source.markerStyles as readonly Partial<MapPinMarkerStyleOption>[]
  }

  if (source.pinColors !== undefined) {
    if (!Array.isArray(source.pinColors)) throw createError({ statusCode: 400, statusMessage: 'pinColors must be an array' })
    patch.pinColors = source.pinColors as readonly Partial<MapPinColorOption>[]
  }

  if (!patch.pinTypes && !patch.markerStyles && !patch.pinColors) {
    throw createError({ statusCode: 400, statusMessage: 'Provide at least one of pinTypes, markerStyles, pinColors' })
  }

  return patch
}

// Loads the World's current settings (real row, or the built-in defaults
// if none exists yet -- "avoid overwriting a World's customization on
// later bootstrap runs" holds trivially here since nothing is ever
// written except in direct response to a GM's own edit), applies the
// patch, and upserts the full result as the World's one row. The first
// edit a GM ever makes to this World therefore seeds a REAL row holding
// every default option (not just the one they changed) -- from then on,
// those are "this World's own, independently editable" options, exactly
// matching the task's own INTENT ("editable starting options rather than
// permanent hardcoded choices").
export async function saveMapPinSettings(worldId: string | number, patch: MapPinSettingsPatch): Promise<MapPinSettings> {
  const existingRow = await findRawRow(worldId)
  const current = normalizeRow(existingRow)

  let next: MapPinSettings
  try {
    next = applyMapPinSettingsPatch(current, patch)
  } catch (error) {
    if (error instanceof MapPinSettingsValidationError) {
      throw createError({ statusCode: 400, statusMessage: error.message })
    }
    throw error
  }

  // Custom Marker Artwork pass -- "Validate selected media server-side
  // using existing World/media access rules" (task SCOPE). The pure
  // applyMapPinSettingsPatch above only checked SHAPE (a string, null, or
  // omitted); only here, with Directus access, can "does this id actually
  // belong to THIS World's Media Gallery" be answered -- the same
  // check/helper content-presentation-assets.ts's own `loadFile` and
  // media-usage.ts's own pre-delete guard already use for exactly this
  // question, reused rather than re-implemented. Only runs when
  // markerStyles were actually part of this patch, and only for the
  // distinct non-empty ids present -- never for an untouched save of
  // pinTypes/pinColors alone.
  if (patch.markerStyles !== undefined) {
    const artworkFileIds = Array.from(
      new Set(
        next.markerStyles
          .map((style) => style.artworkFileId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0)
      )
    )

    if (artworkFileIds.length) {
      const verified = await verifyFilesBelongToWorld(String(worldId), artworkFileIds)
      const unverified = artworkFileIds.filter((id) => !verified.has(id))
      if (unverified.length) {
        throw createError({
          statusCode: 400,
          statusMessage: `Selected media does not belong to this World: ${unverified.join(', ')}`
        })
      }
    }
  }

  const now = new Date().toISOString()
  const body = {
    world_id: coerceWorldId(worldId),
    pin_types: next.pinTypes,
    marker_styles: next.markerStyles,
    pin_colors: next.pinColors,
    updated_at: now
  }

  const res: unknown = existingRow
    ? await directusServiceRequest(`/items/${COLLECTION}/${existingRow.id}`, {
        method: 'PATCH',
        body
      })
    : await directusServiceRequest(`/items/${COLLECTION}`, {
        method: 'POST',
        body: { ...body, created_at: now }
      })

  const resRecord = asRecord(res)
  return normalizeRow(asRecord(resRecord?.data) ?? resRecord)
}
