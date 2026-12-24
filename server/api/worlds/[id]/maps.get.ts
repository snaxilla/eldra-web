import { requireCapability } from '../../../utils/authorization'
import { mayReadRecord } from '../../../utils/record-visibility'
import { parseStoredScale } from '../../../../app/lib/eldra/map-scale'

function baseUrl() {
  return (process.env.DIRECTUS_URL || process.env.NUXT_PUBLIC_DIRECTUS_URL || '').replace(/\/$/, '')
}

function token() {
  return process.env.DIRECTUS_TOKEN || ''
}

async function dxFetch(path: string, options: RequestInit = {}) {
  const res = await fetch(`${baseUrl()}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token()}`,
      ...(typeof options.body === 'string' ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    }
  })

  const text = await res.text()
  let json: any = null

  try {
    json = text ? JSON.parse(text) : null
  } catch {}

  if (!res.ok) {
    throw createError({
      statusCode: res.status,
      statusMessage:
        json?.errors?.[0]?.message ||
        json?.message ||
        text ||
        `Directus error (${res.status})`
    })
  }

  return json
}

function fileId(value: any) {
  if (!value) return null
  if (typeof value === 'string') return value
  if (typeof value === 'object' && value.id) return String(value.id)
  return null
}

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')

  if (!worldId) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Missing world id'
    })
  }

  // World Read Authorization pass -- see entities.get.ts's own comment at
  // the identical check for the full rationale.
  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.read', { kind: 'world', worldId })

  const params = new URLSearchParams()

  params.set('filter[world][_eq]', worldId)
  params.append('fields[]', 'id')
  params.append('fields[]', 'title')
  params.append('fields[]', 'slug')
  params.append('fields[]', 'type')
  params.append('fields[]', 'parent_map_id')
  params.append('fields[]', 'is_default_world_map')
  params.append('fields[]', 'image_file')
  params.append('fields[]', 'image_file.id')
  params.append('fields[]', 'tile_enabled')
  params.append('fields[]', 'tile_status')
  params.append('fields[]', 'tile_path')
  params.append('fields[]', 'tile_min_zoom')
  params.append('fields[]', 'tile_max_zoom')
  params.append('fields[]', 'tile_format')
  params.append('fields[]', 'tile_original_width')
  params.append('fields[]', 'tile_original_height')
  params.append('fields[]', 'tile_error')
  params.append('fields[]', 'visibility')
  params.append('fields[]', 'pin_default_visibility')
  params.append('fields[]', 'scale_meters_per_unit')
  params.append('fields[]', 'scale_display_unit')
  params.append('fields[]', 'scale_extent_width')
  params.append('fields[]', 'scale_extent_height')
  params.set('sort', 'title')

  const res = await dxFetch(`/items/maps?${params.toString()}`)
  const rows = Array.isArray(res?.data) ? res.data : []

  // GM-only map visibility pass (see server/utils/map-visibility.ts) --
  // `world.read` above confirms World membership, but a GM-only map
  // (`visibility: 'private'`) must still never appear in this list for
  // an ordinary reader. Every map with no visibility set yet
  // (`null`, the current state of every existing map) is unaffected --
  // `mayReadRecord` treats that as `'world'`, exactly as visible as
  // today.
  const readableRows = rows.filter((row: { visibility?: unknown }) =>
    mayReadRecord(principal, { worldId, visibility: row?.visibility })
  )

  return readableRows.map((row: any) => {
    const imageFileId = fileId(row?.image_file)

    return {
      id: String(row?.id || ''),
      title: String(row?.title || 'Untitled Map'),
      slug: String(row?.slug || ''),
      type: String(row?.type || 'area'),
      parentMapId: row?.parent_map_id ? String(row.parent_map_id) : null,
      isDefaultWorldMap: Boolean(row?.is_default_world_map),
      directusFileId: imageFileId,
      // Map-scoped gated route (server/utils/map-visibility.ts), not the
      // generic /api/assets/:id proxy -- that route's own "a GM-only map
      // (private) must not expose its own background image" requirement
      // needs the same requireMapReadAccess check the map/layer/pin/tile
      // routes already use, not the generic proxy's bare "any resolved
      // Principal" gate.
      imageUrl: imageFileId ? `/api/worlds/${worldId}/maps/${row.id}/asset/${imageFileId}` : null,
      tileEnabled: Boolean(row?.tile_enabled),
      tileStatus: row?.tile_status || 'none',
      tilePath: row?.tile_path || null,
      tileMinZoom: row?.tile_min_zoom ?? null,
      tileMaxZoom: row?.tile_max_zoom ?? null,
      tileFormat: row?.tile_format || null,
      tileOriginalWidth: row?.tile_original_width ?? null,
      tileOriginalHeight: row?.tile_original_height ?? null,
      tileError: row?.tile_error || null,
      // GM Visibility Controls pass -- the raw value (including
      // null/undefined for every map that predates this feature) so the
      // client can apply the same legacy-empty-means-'world' display
      // rule `mayReadRecord` already uses for access.
      visibility: row?.visibility ?? null,
      // Player World Map closeout pass -- the map-level pin default
      // (raw value, including null for every map that predates this
      // field), so the client's "default pins to GM Only" control can
      // reflect the current setting the same way `visibility` above
      // does for the whole map.
      pinDefaultVisibility: row?.pin_default_visibility ?? null,
      // Per-map scale (app/lib/eldra/map-scale.ts): shared map configuration,
      // delivered only inside this already visibility-filtered list -- there
      // is deliberately no separate scale read endpoint to bypass that filter.
      // null = "Map scale not set" (every map that predates the feature).
      scale: parseStoredScale(row)
    }
  })
})
