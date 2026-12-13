import axios from 'axios'
import FormData from 'form-data'

type MapType = 'world' | 'country' | 'area' | 'detail'

export type MapRecord = {
  id: string
  title: string
  slug: string
  type: MapType
  imageUrl: string
  isDefaultWorldMap: boolean
  directusFileId: string | null
  visibility: unknown
}

function serverBaseUrl() {
  const url = process.env.DIRECTUS_URL || process.env.NUXT_PUBLIC_DIRECTUS_URL || ''
  return url.replace(/\/$/, '')
}

function token() {
  return process.env.DIRECTUS_TOKEN || ''
}

function slugify(input: string) {
  return input
    .toLowerCase()
    .trim()
    .replace(/['"]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || `map-${Date.now()}`
}

async function dxFetch(path: string, options: RequestInit = {}) {
  const res = await fetch(`${serverBaseUrl()}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token()}`,
      Accept: 'application/json',
      ...(typeof options.body === 'string' ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    }
  })

  const text = await res.text()
  let json: any = null

  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = null
  }

  if (!res.ok) {
    throw new Error(json?.errors?.[0]?.message || text || `Directus request failed (${res.status})`)
  }

  return json
}

function getFormLength(form: FormData): Promise<number> {
  return new Promise((resolve, reject) => {
    form.getLength((err, length) => {
      if (err) reject(err)
      else resolve(length)
    })
  })
}

function normalize(item: any, worldId: string): MapRecord {
  const fileId =
    typeof item?.image_file === 'string'
      ? item.image_file
      : item?.image_file?.id || null

  return {
    id: String(item?.id || ''),
    title: String(item?.title || ''),
    slug: String(item?.slug || ''),
    type: (item?.type || 'area') as MapType,
    // Map-scoped gated route (server/utils/map-visibility.ts), not the
    // generic /api/asset-proxy/:id proxy -- same reasoning as
    // maps.get.ts's own imageUrl. This route's own caller
    // (map-data/world/[id].get.ts) already filters hidden maps out of
    // the array entirely, so this is defense-in-depth, not the primary
    // fix for that route.
    imageUrl: fileId ? `/api/worlds/${worldId}/maps/${String(item?.id || '')}/asset/${fileId}` : '',
    isDefaultWorldMap: Boolean(item?.is_default_world_map),
    directusFileId: fileId ? String(fileId) : null,
    visibility: item?.visibility ?? null
  }
}

// NOTE: this function is used both by read routes (which must filter the
// result by visibility themselves -- see map-data/world/[id].get.ts) and by
// internal write-path callers (createWorldMap's "existing.length === 0"
// check, setDefaultWorldMapByMapId's "unset is_default_world_map on every
// other map" loop) that need every row in the world regardless of
// visibility. Filtering here would silently break those callers, so
// visibility filtering is deliberately left to each read call site instead.
export async function listWorldMaps(worldId: string) {
  const params = new URLSearchParams()
  params.set('filter[world][_eq]', worldId)
  params.append('fields[]', 'id')
  params.append('fields[]', 'title')
  params.append('fields[]', 'slug')
  params.append('fields[]', 'type')
  params.append('fields[]', 'is_default_world_map')
  params.append('fields[]', 'image_file')
  params.append('fields[]', 'image_file.id')
  params.append('fields[]', 'visibility')

  const json = await dxFetch(`/items/maps?${params.toString()}`)
  return (json?.data || []).map((item: any) => normalize(item, worldId))
}

export async function uploadDirectusFile(buffer: Buffer, filename: string, mime: string) {
  const form = new FormData()

  form.append('file', buffer, {
    filename,
    contentType: mime || 'application/octet-stream'
  })

  const contentLength = await getFormLength(form)

  const res = await axios.post(`${serverBaseUrl()}/files`, form, {
    headers: {
      Authorization: `Bearer ${token()}`,
      ...form.getHeaders(),
      'Content-Length': String(contentLength)
    },
    maxBodyLength: Infinity,
    maxContentLength: Infinity,
    validateStatus: () => true
  })

  if (res.status < 200 || res.status >= 300) {
    const payload = typeof res.data === 'string' ? res.data : JSON.stringify(res.data)
    throw new Error(payload)
  }

  return res.data.data
}

export async function createWorldMap(worldId: string, title: string, type: MapType, fileId: string) {
  const existing = await listWorldMaps(worldId)
  const slug = slugify(title)

  const json = await dxFetch('/items/maps', {
    method: 'POST',
    body: JSON.stringify({
      title,
      slug,
      type,
      world: Number(worldId),
      image_file: fileId,
      is_default_world_map: existing.length === 0
    })
  })

  return normalize(json.data, worldId)
}

// GM Visibility Controls pass. Both functions are thin, direct PATCHes
// to the map's own row -- the caller (the `visibility.post.ts`/
// `layer-visibility.post.ts` routes) is responsible for the actual
// authorization gate (server/utils/map-visibility.ts's
// `requireMapVisibilityWriteAccess`, Owner/GM only) before either of
// these is ever reached; this module stays a pure persistence boundary,
// the same split it already has for every other map write below.
//
// Last-write-wins, deliberately not a CAS: this is a single GM clicking
// a toggle in their own UI, not a public, concurrency-sensitive flow
// (contrast the Invitation system's atomic writes) -- two GMs racing to
// change the SAME map's visibility at the same instant is not a
// realistic scenario worth the added complexity.
export type WritableMapVisibility = 'world' | 'private'

export async function setMapVisibility(mapId: string, visibility: WritableMapVisibility) {
  const json = await dxFetch(`/items/maps/${mapId}`, {
    method: 'PATCH',
    body: JSON.stringify({ visibility })
  })

  return { visibility: (json?.data?.visibility ?? visibility) as WritableMapVisibility }
}

// Player World Map closeout pass: the ONE-ACTION "default pins to GM
// Only" control -- sets the map-level fallback every pin with no
// visibility of its OWN inherits (see map-visibility.ts's `isPinReadable`).
// A pin the GM has already individually revealed/hidden keeps that own
// value regardless of this write; only pins that have never had their
// own value set change behavior.
export async function setMapPinDefaultVisibility(mapId: string, pinDefaultVisibility: WritableMapVisibility) {
  const json = await dxFetch(`/items/maps/${mapId}`, {
    method: 'PATCH',
    body: JSON.stringify({ pin_default_visibility: pinDefaultVisibility })
  })

  return { pinDefaultVisibility: (json?.data?.pin_default_visibility ?? pinDefaultVisibility) as WritableMapVisibility }
}

// `objectId` is an individual overlay/road's OWN id -- see
// server/utils/map-visibility.ts's header for why `layer_visibility`'s
// key means this, not the Scene-layer bucket id every overlay/road on a
// map otherwise shares. `visibility: null` clears the override, so the
// object goes back to inheriting the map's own visibility -- the same
// state every object that has never had an override set is already in.
// `currentLayerVisibility` is passed in (rather than fetched here again)
// because every real caller already has it from the same
// `requireMapVisibilityWriteAccess` call that authorized this write.
export async function setMapLayerVisibility(
  mapId: string,
  objectId: string,
  visibility: WritableMapVisibility | null,
  currentLayerVisibility: Record<string, unknown> | null
) {
  const current = currentLayerVisibility || {}

  // `{ [objectId]: _, ...rest }` rather than `delete` -- lint
  // (@typescript-eslint/no-dynamic-delete) rejects deleting a
  // dynamically-computed property key; rebuilding the object without it
  // is equivalent here since `current` is a plain, freshly-spread object
  // with no prototype chain this could disturb.
  const nextLayerVisibility: Record<string, unknown> =
    visibility === null
      ? Object.fromEntries(Object.entries(current).filter(([key]) => key !== objectId))
      : { ...current, [objectId]: visibility }

  const json = await dxFetch(`/items/maps/${mapId}`, {
    method: 'PATCH',
    body: JSON.stringify({ layer_visibility: nextLayerVisibility })
  })

  const persisted = json?.data?.layer_visibility
  return {
    layerVisibility: (persisted && typeof persisted === 'object' ? persisted : nextLayerVisibility) as Record<string, unknown>
  }
}

export async function setDefaultWorldMapByMapId(mapId: string) {
  const current = await dxFetch(`/items/maps/${mapId}?fields[]=id&fields[]=world`)
  const worldId = String(current?.data?.world || '')

  if (!worldId) {
    throw new Error('Could not determine world for selected map')
  }

  const maps = await listWorldMaps(worldId)

  for (const map of maps) {
    await dxFetch(`/items/maps/${map.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        is_default_world_map: map.id === mapId
      })
    })
  }

  return true
}
