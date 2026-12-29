import { can, type Principal } from './authorization'
import { fileBelongsToWorld } from './world-page-presentation'
import { isWorldOwnerOrGM, mayReadRecord } from './record-visibility'
import { isPinReadable, type MapVisibilityInfo } from './map-visibility'
import { mayReadWorldArticle } from './world-article-visibility'
import type { StoredPinVisibility } from '../../app/lib/eldra/map-pin-audience'
import { normalizeArtworkAdjustment, type MapPinArtworkAdjustment } from '../../app/lib/eldra/map-pin-styles'

type ResolvedPinRecord = {
  id: string
  mapId: string
  entityId: number | null
  linkedMapId: string | null
  title: string
  x: number
  y: number
  color: string | null
  pinType: string | null
  icon: string | null
  summary: string | null
  imageFileId: string | null
  imageUrl: string | null
  inheritFromEntity: boolean
  // Player World Map pass -- 'world' | 'private' | null (legacy-empty,
  // read as 'world', same convention as maps.visibility/layer_visibility).
  // Populated for every returned pin, GM or Player: a Player only ever
  // receives pins `listPinsForMap` already decided they may read, so this
  // field can never itself disclose a hidden pin's existence to them.
  //
  // Selective pin reveals pass -- 'specific' is the one new value;
  // `visibilityAccountIds` is only meaningful alongside it. Same
  // never-discloses-a-hidden-pin property holds: a Player viewing a
  // "Specific Players" pin they ARE included in still sees every other
  // included account id here too, but never a pin they are NOT included
  // in at all (that pin is filtered out of the result entirely, by
  // listPinsForMap, before resolvePin ever runs).
  visibility: string | null
  visibilityAccountIds: string[] | null
  // Custom Pin Artwork Sizing pass -- this pin's OWN override of its
  // Marker Style's shared artwork zoom/position/trim default. Null means
  // "no override, inherit the style's current default" -- see
  // resolveMapPinMarkerArtworkAdjustment in app/lib/eldra/map-pin-styles.ts,
  // the one place that inherit-vs-override precedence is decided. Every
  // pin that existed before this pass reads as null here (no
  // `artwork_adjustment` column value yet), so it keeps inheriting
  // whatever its style already resolves to -- no behavior change until a
  // GM explicitly sets an override.
  artworkAdjustment: MapPinArtworkAdjustment | null
  entity: null | {
    id: number
    title: string
    slug: string | null
    entity_type: string | null
    summary: string | null
    image_url: string | null
  }
  linkedMap: null | {
    id: string
    title: string
    slug: string | null
    imageUrl: string | null
  }
  resolvedTitle: string
  resolvedSummary: string | null
  resolvedImageUrl: string | null
  hasLinkedEntity: boolean
  hasLinkedMap: boolean
  // Where the destination map comes from: the pin's OWN link ('pin'), the linked
  // article's Location Details when the pin has none ('article'), or neither.
  // `linkedMapId` above stays the pin's explicit link only, so saving an
  // unrelated pin field never copies an inherited link onto the pin. Never
  // reported for a destination this viewer may not open.
  linkedMapSource: 'pin' | 'article' | null
  // A link exists but THIS viewer may not open it (the map is GM-only or in
  // another World). No id, title, slug or artwork of the target is ever
  // returned in that case -- only the fact that the link is not available,
  // so the UI can say so instead of silently doing nothing.
  linkedMapRestricted: boolean
  // "Reveal linked map and article with this pin." Stored `true` = on; NULL
  // (every pin created before this setting existed) reads as off, so an
  // existing pin never acquires new disclosure behavior until a GM turns it
  // on. Reported to Owner/GM only.
  revealLinkedContent: boolean
}

function baseUrl() {
  return (process.env.DIRECTUS_URL || process.env.NUXT_PUBLIC_DIRECTUS_URL || '').replace(/\/$/, '')
}

function token() {
  return process.env.DIRECTUS_TOKEN || ''
}

async function dxFetch(path: string, options: RequestInit = {}) {
  const url = `${baseUrl()}${path}`

  const res = await fetch(url, {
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
  } catch {
    json = null
  }

  if (!res.ok) {
    throw Object.assign(new Error(
      json?.errors?.[0]?.message ||
      json?.message ||
      text ||
      `Directus error (${res.status}) at ${url}`
    ), { status: res.status })
  }

  return json
}

function extractEntityImageUrl(entity: any, blocks: any[] = []) {
  const entityImage = entity?.image

  if (entityImage) {
    if (typeof entityImage === 'string') {
      return `/api/assets/${entityImage}`
    }

    if (typeof entityImage === 'object') {
      if (entityImage.image_url) return entityImage.image_url
      if (entityImage.file_id) return `/api/assets/${entityImage.file_id}`
      if (entityImage.id) return `/api/assets/${entityImage.id}`
    }
  }
  for (const block of blocks) {
    const image = block?.data?.image

    if (!image) continue

    if (typeof image === 'string') {
      return `/api/assets/${image}`
    }

    if (typeof image === 'object') {
      if (image.image_url) return image.image_url
      if (image.file_id) return `/api/assets/${image.file_id}`
      if (image.id) return `/api/assets/${image.id}`
    }
  }

  return null
}

function extractEntitySummary(entity: any, blocks: any[] = []) {
  if (entity?.summary) return String(entity.summary)

  for (const block of blocks) {
    if (block?.data?.summary) return String(block.data.summary)
    if (block?.data?.description) return String(block.data.description)
    if (block?.data?.bio) return String(block.data.bio)
  }

  return null
}

function extractLocationCore(blocks: any[] = []) {
  const block = blocks.find((item: any) => {
    const key = String(item?.block_key || item?.blockKey || '')
    return key === 'location_core'
  })

  const data = block?.data && typeof block.data === 'object' ? block.data : null
  if (!data) return null

  return {
    locationType: data.locationType ?? data.location_type ?? data.type ?? null,
    population: data.population ?? null,
    linkedMapId: data.linkedMapId ?? data.linked_map_id ?? null,
    parentLocationId: data.parentLocationId ?? data.parent_location_id ?? null
  }
}

// READ-VISIBILITY POLICY pass, Round F boundary review -- a pin's linked
// entity used to be previewed (title/summary/image) with NO visibility
// check at all. Since `GET /api/map-pins` is gated only on `world.read`
// for the map's own World (pins themselves have no visibility concept --
// see map-pins/index.get.ts's own comment), an unreadable linked entity's
// title/summary/image was exposed to every World member through the pin
// preview, even one a GM deliberately marked private. `principal` is
// REQUIRED (not optional) here -- the exact "optional parameter becomes a
// bypass when omitted" shape this review's own item 2 corrected elsewhere
// -- and `null` is only ever passed explicitly, by the two write-path
// callers below, each with its own comment justifying why filtering does
// not apply there.
async function loadEntityPreview(entityId: number | null, principal: Principal | null) {
  if (!entityId) return null

  // A deleted (or, for the service token, unreadable) article is "no linked
  // article", never a failure of the whole pin list. Withholding is the safe
  // direction; any other failure still surfaces.
  const entityJson = await dxFetch(`/items/entities/${entityId}?fields=*`).catch((error: { status?: number }) => {
    if (error?.status === 403 || error?.status === 404) return null
    throw error
  })
  const entity = entityJson?.data

  if (!entity) return null

  if (principal && !mayReadRecord(principal, {
    worldId: entity.world_id,
    visibility: entity.visibility,
    ownerAccountId: entity.owner_account_id
  })) {
    // Same effect as "no linked entity" -- the pin itself (and any of its
    // own, pin-level title/summary/image fields) is still returned;
    // only the entity-derived preview/fallback is withheld.
    return null
  }

  const blocksJson = await dxFetch(
    `/items/block_instances?filter[entity_id][_eq]=${entityId}&sort=sort&fields=*`
  )

  const blocks = Array.isArray(blocksJson?.data) ? blocksJson.data : []

  // GM-only articles by default pass. "A readable pin doesn't grant access
  // to its article" -- withheld with the exact same "same effect as no
  // linked entity" semantics as the mayReadRecord check above, independent
  // of pin visibility (map-visibility.ts), which is untouched.
  if (principal && !mayReadWorldArticle(principal, entity.world_id, entity.entity_type, blocks)) {
    return null
  }

  return {
    id: Number(entity.id),
    title: String(entity.title || ''),
    slug: entity.slug ? String(entity.slug) : null,
    entity_type: entity.entity_type ? String(entity.entity_type) : null,
    summary: extractEntitySummary(entity, blocks),
    image_url: extractEntityImageUrl(entity, blocks),
    location_core: extractLocationCore(blocks),
  }
}

// READ-VISIBILITY POLICY pass, Round F follow-up correction -- `createPin`/
// `updatePin` used to pass `null` to `resolvePin`, justified by "the
// caller already holds `world.map.edit`." That justification was wrong:
// an edit capability authorizes changing a pin's OWN fields, never
// reading a DIFFERENT record (the linked entity) that this policy may
// deny for reasons independent of map-editing authority -- exactly the
// "`world.entity.edit` grants no private-record read authority" rule
// `record-visibility.ts`'s own header already states for the read side.
// Called BEFORE persistence, only when a caller is explicitly setting
// `entityId` to a new, non-null value (a genuinely NEW link attempt) --
// never for an update that leaves an existing link untouched. Throws the
// SAME 404 convention `entity-relationships.ts`'s own `resolveEntityOrThrow`
// already uses for an invalid/inaccessible entity reference in a write
// body, rather than a 403 -- consistent with every read route in this
// policy pass that denies with 404, never leaking whether a record exists
// but is merely unreadable versus genuinely absent.
async function assertEntityLinkReadable(entityId: number, principal: Principal): Promise<void> {
  const entityJson = await dxFetch(`/items/entities/${entityId}?fields=id,world_id,visibility,owner_account_id`)
  const entity = entityJson?.data

  if (!entity || !mayReadRecord(principal, {
    worldId: entity.world_id,
    visibility: entity.visibility,
    ownerAccountId: entity.owner_account_id
  })) {
    throw createError({ statusCode: 404, statusMessage: 'Entity not found in this world' })
  }
}

// A pin may only link a map of its OWN World. Checked only when a link is
// being set (never for an update that leaves the existing link alone), and a
// foreign or missing map is reported identically so the write never confirms
// whether a map id exists elsewhere.
async function assertLinkedMapInWorld(linkedMapId: string, worldId: string): Promise<void> {
  const json = await dxFetch(`/items/maps/${linkedMapId}?fields=id,world`).catch(() => null)
  // A dangling link (deleted map) is left alone so the pin stays editable; only
  // a map that exists in ANOTHER World is refused.
  if (json?.data && String(json.data.world ?? '') !== String(worldId)) {
    throw createError({ statusCode: 404, statusMessage: 'Map not found in this world' })
  }
}

// A visible pin does not authorize its linked map. The preview (title, slug,
// artwork) is only produced for a viewer who could read that map directly:
// same World as the pin, World membership, and the map's own visibility (the
// shared `mayReadRecord` rule -- a 'private' map is Owner/GM-only). Anything
// else is reported as restricted WITHOUT disclosing which map it is.
async function loadLinkedMapPreview(
  linkedMapId: string | null,
  principal: Principal | null,
  pinWorldId: string | null
): Promise<{ preview: ResolvedPinRecord['linkedMap'], restricted: boolean }> {
  if (!linkedMapId) return { preview: null, restricted: false }

  const mapJson = await dxFetch(`/items/maps/${linkedMapId}?fields=*`).catch(() => null)
  const map = mapJson?.data
  // A dangling link (the map was deleted) is "no link", not a restriction.
  if (!map) return { preview: null, restricted: false }

  const mapWorldId = String(map.world ?? '')
  const sameWorld = !pinWorldId || mapWorldId === String(pinWorldId)
  const readable = principal
    ? sameWorld && mayReadRecord(principal, { worldId: mapWorldId, visibility: map.visibility, ownerAccountId: null })
    : false
  if (!readable) return { preview: null, restricted: true }

  let imageUrl: string | null = null
  if (map.image) {
    imageUrl = `/api/assets/${String(map.image)}`
  } else if (map.image_file) {
    imageUrl = `/api/assets/${String(map.image_file)}`
  }

  return {
    preview: {
      id: String(map.id),
      title: String(map.title || 'Untitled Map'),
      slug: map.slug ? String(map.slug) : null,
      imageUrl,
    },
    restricted: false
  }
}

function normalizeBoolean(value: any) {
  if (value === true) return true
  if (value === false) return false
  if (value === 1 || value === '1') return true
  if (value === 0 || value === '0') return false
  if (value == null) return true
  return Boolean(value)
}

// The one rule for "which map does this pin open": the pin's own link wins; with
// none, the linked article's Location Details map is used. Shared with the
// linked-reveal planner (map-pin-reveal.ts) so Open Map and the reveal
// confirmation can never disagree.
export function effectiveLinkedMap(
  pinLinkedMapId: string | null,
  articleLinkedMapId: unknown
): { id: string | null, source: 'pin' | 'article' | null } {
  if (pinLinkedMapId) return { id: pinLinkedMapId, source: 'pin' }
  const inherited = String(articleLinkedMapId ?? '').trim()
  return inherited ? { id: inherited, source: 'article' } : { id: null, source: null }
}

async function resolvePin(item: any, principal: Principal | null, pinWorldId: string | null = null): Promise<ResolvedPinRecord> {
  const entityId = item?.entity_id ? Number(item.entity_id) : null
  const linkedMapId = item?.linked_map_id ? String(item.linked_map_id) : null

  // The article is read first because it may supply the destination when the pin
  // has none. A viewer who may not read the article never inherits through it
  // (loadEntityPreview returns null for them).
  const entity = await loadEntityPreview(entityId, principal)
  const destination = effectiveLinkedMap(linkedMapId, entity?.location_core?.linkedMapId)
  const linkedMapResult = await loadLinkedMapPreview(destination.id, principal, pinWorldId)

  // The article's own Location Details map id would otherwise reach a viewer
  // who may not open that map (the pin card prints it). Only a readable map's
  // id is kept.
  const articleMapId = String(entity?.location_core?.linkedMapId ?? '').trim()
  if (entity?.location_core && articleMapId) {
    const articlePreview = articleMapId === destination.id
      ? linkedMapResult
      : await loadLinkedMapPreview(articleMapId, principal, pinWorldId)
    if (!articlePreview.preview) entity.location_core = { ...entity.location_core, linkedMapId: null }
  }
  const linkedMap = linkedMapResult.preview
  const manager = principal && pinWorldId ? isWorldOwnerOrGM(principal, pinWorldId) : false

  const pinTitle = item?.title ? String(item.title) : ''
  const pinSummary = item?.summary ? String(item.summary) : null
  const pinImageFileId = item?.image ? String(item.image) : null
  const pinImageUrl = pinImageFileId ? `/api/assets/${pinImageFileId}` : null
  const pinIcon = item?.icon ? String(item.icon) : null
  const inheritFromEntity = normalizeBoolean(item?.inherit_from_entity)

  const resolvedTitle = pinTitle || entity?.title || linkedMap?.title || 'Untitled Pin'
  const resolvedSummary = pinSummary || (inheritFromEntity ? entity?.summary || null : null)
  const resolvedImageUrl = pinImageUrl || (inheritFromEntity ? entity?.image_url || null : null)

  return {
    id: String(item?.id || ''),
    mapId: String(item?.map_id || ''),
    entityId,
    // A restricted target's id is never returned to a viewer who may not read it.
    linkedMapId: linkedMapResult.restricted ? null : linkedMapId,
    title: pinTitle,
    x: Number(item?.x ?? 0),
    y: Number(item?.y ?? 0),
    color: item?.color ? String(item.color) : null,
    pinType: item?.pin_type ? String(item.pin_type) : null,
    icon: pinIcon,
    summary: pinSummary,
    imageFileId: pinImageFileId,
    imageUrl: pinImageUrl,
    inheritFromEntity,
    visibility: item?.visibility ?? null,
    visibilityAccountIds: Array.isArray(item?.visibility_account_ids)
      ? item.visibility_account_ids.map((id: unknown) => String(id))
      : null,
    artworkAdjustment: item?.artwork_adjustment && typeof item.artwork_adjustment === 'object'
      ? normalizeArtworkAdjustment(item.artwork_adjustment)
      : null,
    entity,
    linkedMap,
    resolvedTitle,
    resolvedSummary,
    resolvedImageUrl,
    hasLinkedEntity: !!entity,
    hasLinkedMap: !!linkedMap,
    linkedMapSource: linkedMap ? destination.source : null,
    linkedMapRestricted: linkedMapResult.restricted,
    revealLinkedContent: manager && item?.reveal_linked_content === true,
  }
}

// GM VISIBILITY CONTROLS pass -- pins now carry their own
// `visibility` ('world' | 'private' | null, legacy-empty read as
// 'world', same model as maps.visibility). `mapInfo` is REQUIRED (not
// re-looked-up here) because the route already calls
// `requireMapReadAccess` for this exact map before calling this function
// -- reusing that result avoids a second lookup and, more importantly,
// keeps "which map is this pin on" and "is that map readable" answered in
// exactly one place. A hidden pin is filtered out of the result entirely
// (never returned with some "redacted" placeholder) for anyone who is not
// Owner/GM -- `isPinReadable` already lets Owner/GM through regardless of
// either the map's or the pin's own value, so a GM still sees and can
// toggle every pin, hidden or not.
export async function listPinsForMap(
  mapId: string,
  principal: Principal,
  mapInfo: MapVisibilityInfo
): Promise<ResolvedPinRecord[]> {
  const params = new URLSearchParams()
  params.set('filter[map_id][_eq]', mapId)
  params.append('fields[]', 'id')
  params.append('fields[]', 'map_id')
  params.append('fields[]', 'entity_id')
  params.append('fields[]', 'linked_map_id')
  params.append('fields[]', 'title')
  params.append('fields[]', 'x')
  params.append('fields[]', 'y')
  params.append('fields[]', 'color')
  params.append('fields[]', 'pin_type')
  params.append('fields[]', 'icon')
  params.append('fields[]', 'summary')
  params.append('fields[]', 'image')
  params.append('fields[]', 'inherit_from_entity')
  params.append('fields[]', 'visibility')
  params.append('fields[]', 'visibility_account_ids')
  params.append('fields[]', 'artwork_adjustment')
  // Tolerant of a not-yet-provisioned `reveal_linked_content` column (the app may
  // be deployed before the additive schema script is run): `*` returns whichever
  // columns exist, where naming a missing one would fail the whole list.
  params.append('fields[]', '*')
  params.set('sort', 'sort')
  params.set('limit', '500')

  const json = await dxFetch(`/items/map_pins?${params.toString()}`)
  const items = Array.isArray(json?.data) ? json.data : []
  const readableItems = items.filter((item: any) =>
    isPinReadable(principal, mapInfo, item?.visibility, item?.visibility_account_ids)
  )

  const resolvedPins = await Promise.all(readableItems.map((item: any) => resolvePin(item, principal, mapInfo.worldId)))

  // Selective pin reveals pass -- a "Specific Players" pin's OWN roster
  // of included accounts is a GM-authoring detail, not something an
  // included Player needs echoed back to them just because they can read
  // the pin itself. Only Owner/GM (who already sees every pin's roster
  // in the editor) gets this field populated; every other reader gets
  // `null` here regardless of their own membership in it.
  if (isWorldOwnerOrGM(principal, mapInfo.worldId)) return resolvedPins
  return resolvedPins.map((pin) => ({ ...pin, visibilityAccountIds: null }))
}

// Id-only listing for the Layer Stack catalog (server/utils/map-layer-stack-
// objects.ts): which pins exist on a map, regardless of audience. Used for
// placement bookkeeping only -- never returned to a client, so no audience
// filtering belongs here (listPinsForMap is what readers go through).
export async function listPinIdsForMap(mapId: string): Promise<string[]> {
  const params = new URLSearchParams()
  params.set('filter[map_id][_eq]', mapId)
  params.append('fields[]', 'id')
  params.set('sort', 'sort,id')
  params.set('limit', '-1')
  const json = await dxFetch(`/items/map_pins?${params.toString()}`)
  const items = Array.isArray(json?.data) ? json.data : []
  return items.map((item: any) => String(item.id))
}

export async function setPinAudience(
  pinId: string,
  stored: { visibility: StoredPinVisibility; accountIds: string[] | null }
): Promise<{ visibility: StoredPinVisibility; accountIds: string[] | null }> {
  const json = await dxFetch(`/items/map_pins/${pinId}`, {
    method: 'PATCH',
    body: JSON.stringify({ visibility: stored.visibility, visibility_account_ids: stored.accountIds })
  })
  return {
    visibility: (json?.data?.visibility ?? stored.visibility) as StoredPinVisibility,
    accountIds: Array.isArray(json?.data?.visibility_account_ids)
      ? json.data.visibility_account_ids.map((id: unknown) => String(id))
      : stored.accountIds
  }
}

// A pin's own preview artwork becomes the linked article's artwork ONLY when the
// article has none -- a one-time fill of an empty slot, never an overwrite and
// never the other direction. Without it, a Location whose pin had artwork set
// (or was linked) after the article was created shows initials on its card and
// summary while the pin shows the picture. Best effort: it needs the viewer's
// own world.entity.edit (a pin editor gains no article write it did not have),
// the file must be an image of this World, and any failure leaves everything as
// it was.
// What happened to the linked article's picture when a pin's artwork was saved.
// Only 'no-permission' and 'failed' are worth telling the viewer about.
export type ArticleArtworkOutcome = 'seeded' | 'article-has-art' | 'no-permission' | 'failed' | 'not-applicable'

export async function seedArticleArtworkFromPin(
  entityId: number | null | undefined,
  fileId: string | null | undefined,
  principal: Principal,
  worldId: string | null
): Promise<ArticleArtworkOutcome> {
  if (!entityId || !fileId || !worldId) return 'not-applicable'
  try {
    if (!can(principal, 'world.entity.edit', { kind: 'world', worldId })) return 'no-permission'

    const entity = (await dxFetch(`/items/entities/${entityId}?fields=id,world_id,image`))?.data
    if (!entity || String(entity.world_id) !== String(worldId)) return 'not-applicable'
    if (entity.image) return 'article-has-art'

    const blocks = (await dxFetch(`/items/block_instances?filter[entity_id][_eq]=${entityId}&fields=id,data&limit=-1`))?.data
    if (Array.isArray(blocks) && blocks.some((block: { data?: { image?: unknown } }) => block?.data?.image)) return 'article-has-art'

    const file = (await dxFetch(`/files/${encodeURIComponent(fileId)}?fields=id,world_id,type`))?.data
    if (!file || !fileBelongsToWorld(file.world_id, worldId) || !String(file.type || '').startsWith('image/')) return 'not-applicable'

    await dxFetch(`/items/entities/${entityId}`, { method: 'PATCH', body: JSON.stringify({ image: String(fileId) }) })
    return 'seeded'
  } catch {
    // Seeding is a convenience; the pin write it follows already succeeded, so a
    // failure here is reported as an outcome, never thrown.
    return 'failed'
  }
}

// The pin is already saved; this only says whether its linked article's picture
// could be filled in too. Left off unless there is something to tell.
function withArticleArtwork<T extends object>(pin: T, outcome: ArticleArtworkOutcome): T & { articleArtwork?: 'no-permission' | 'failed' } {
  return outcome === 'no-permission' || outcome === 'failed' ? { ...pin, articleArtwork: outcome } : pin
}

export async function createPin(data: {
  mapId: string
  title: string
  x: number
  y: number
  color?: string | null
  pinType?: string | null
  icon?: string | null
  entityId?: number | null
  linkedMapId?: string | null
  summary?: string | null
  image?: string | null
  inheritFromEntity?: boolean
  artworkAdjustment?: MapPinArtworkAdjustment | null
  // New pins default to "reveal linked map and article with this pin".
  revealLinkedContent?: boolean
}, principal: Principal, worldId: string | null = null) {
  const linkEntityId = data.entityId || null

  if (data.linkedMapId && worldId) {
    await assertLinkedMapInWorld(String(data.linkedMapId), worldId)
  }

  // A NEW pin always creates a NEW link (there is no prior relationship
  // to "leave untouched") -- so any non-null `entityId` here is validated
  // before persistence.
  if (linkEntityId) {
    await assertEntityLinkReadable(linkEntityId, principal)
  }

  const createBody: Record<string, unknown> = {
      map_id: data.mapId,
      title: data.title,
      x: data.x,
      y: data.y,
      color: data.color || null,
      pin_type: data.pinType || null,
      icon: data.icon || null,
      entity_id: linkEntityId,
      linked_map_id: data.linkedMapId || null,
      summary: data.summary || null,
      image: data.image || null,
      inherit_from_entity: data.inheritFromEntity ?? true,
      // Validated (finite, bounded) before persistence -- never a
      // caller-supplied NaN/Infinity/out-of-range value reaches Directus.
      artwork_adjustment: data.artworkAdjustment ? normalizeArtworkAdjustment(data.artworkAdjustment) : null,
      reveal_linked_content: data.revealLinkedContent ?? true,
  }

  let json: Awaited<ReturnType<typeof dxFetch>>
  try {
    json = await dxFetch('/items/map_pins', { method: 'POST', body: JSON.stringify(createBody) })
  } catch (error) {
    // The additive `reveal_linked_content` column may not be provisioned yet
    // (the app can deploy before the schema script runs). Creating a pin must
    // keep working; the setting simply does not exist until it is provisioned.
    if (!/reveal_linked_content/i.test(String((error as Error)?.message || ''))) throw error
    Reflect.deleteProperty(createBody, 'reveal_linked_content')
    json = await dxFetch('/items/map_pins', { method: 'POST', body: JSON.stringify(createBody) })
  }

  const articleArtwork = await seedArticleArtworkFromPin(linkEntityId, data.image, principal, worldId)
  return withArticleArtwork(await resolvePin(json?.data, principal, worldId), articleArtwork)
}

export async function updatePin(pinId: string, data: Partial<{
  title: string
  x: number
  y: number
  color: string | null
  pinType: string | null
  icon: string | null
  entityId: number | null
  linkedMapId: string | null
  summary: string | null
  image: string | null
  inheritFromEntity: boolean
  artworkAdjustment: MapPinArtworkAdjustment | null
  revealLinkedContent: boolean
}>, principal: Principal, worldId: string | null = null) {
  const body: any = {}

  if (data.title !== undefined) body.title = data.title
  if (data.x !== undefined) body.x = data.x
  if (data.y !== undefined) body.y = data.y
  if (data.color !== undefined) body.color = data.color
  if (data.pinType !== undefined) body.pin_type = data.pinType
  if (data.icon !== undefined) body.icon = data.icon
  if (data.entityId !== undefined) body.entity_id = data.entityId
  if (data.linkedMapId !== undefined) body.linked_map_id = data.linkedMapId
  if (data.revealLinkedContent !== undefined) body.reveal_linked_content = data.revealLinkedContent
  if (data.linkedMapId && worldId) await assertLinkedMapInWorld(String(data.linkedMapId), worldId)
  if (data.summary !== undefined) body.summary = data.summary
  if (data.image !== undefined) body.image = data.image
  if (data.inheritFromEntity !== undefined) body.inherit_from_entity = data.inheritFromEntity
  // `undefined` = leave the existing override untouched (same convention
  // as every other field here); `null` explicitly clears it (back to
  // inheriting the style); a real object is validated (finite, bounded)
  // before persistence -- same as createPin above.
  if (data.artworkAdjustment !== undefined) {
    body.artwork_adjustment = data.artworkAdjustment ? normalizeArtworkAdjustment(data.artworkAdjustment) : null
  }

  // ONLY a genuinely NEW link attempt (`entityId` explicitly present and
  // non-null) is validated before persistence. `entityId === undefined`
  // (every other field-only edit) never reaches here -- the pin's
  // EXISTING relationship, whatever it is, is left completely untouched,
  // even if that linked entity has since become unreadable by this
  // principal; `resolvePin` below (now principal-aware) will simply omit
  // its preview from the response, exactly as a list read would, without
  // deleting or modifying the underlying `entity_id` column.
  // `entityId === null` is an explicit UNLINK -- nothing to validate.
  if (data.entityId) {
    await assertEntityLinkReadable(data.entityId, principal)
  }

  const json = await dxFetch(`/items/map_pins/${pinId}`, {
    method: 'PATCH',
    body: JSON.stringify(body)
  })

  // Only when this write set the artwork or (re)linked the article; the pin's own
  // artwork stays on the pin either way.
  let articleArtwork: ArticleArtworkOutcome = 'not-applicable'
  if (data.image || data.entityId) {
    const saved = json?.data
    articleArtwork = await seedArticleArtworkFromPin(saved?.entity_id ? Number(saved.entity_id) : null, saved?.image ? String(saved.image) : null, principal, worldId)
  }
  return withArticleArtwork(await resolvePin(json?.data, principal, worldId), articleArtwork)
}

export async function deletePin(pinId: string): Promise<void> {
  await dxFetch(`/items/map_pins/${pinId}`, {
    method: 'DELETE'
  })
}
