// GM-only map/layer read-visibility. Closes the gap traced across
// maps.get.ts / layer-objects/index.get.ts / map-pins/index.get.ts /
// map-tiles/[mapId]/**: each previously enforced `world.read` only --
// correct for "is this a World member at all," but no map or layer ever
// carried a visibility concept of its own, so EVERY map (GM prep
// included) and EVERY layer on it was readable by every World member,
// Player included. See scripts/directus/alter-maps-visibility.mjs for
// the two new nullable columns this enforces (`maps.visibility`,
// `maps.layer_visibility`) and why neither changes any existing map's
// current (fully visible) access on its own.
//
// Reuses server/utils/record-visibility.ts's EXISTING policy
// (`mayReadRecord`) rather than inventing a parallel one -- maps/layers
// have no owning Account (unlike entities/characters), so a `'private'`
// map or layer is unconditionally Owner/GM-only (the "private + unowned"
// branch `mayReadRecord` already has), never a "private + owned by me"
// case. Worldbuilder's `world.map.edit`/`world.scene.edit` is
// deliberately NOT treated as a visibility bypass, for the same reason
// `mayReadRecord`'s own header documents for `world.entity.edit`: an
// editing capability confers no private-record READ authority under
// this policy. Only Owner/GM (`isWorldOwnerOrGM`) bypasses.
//
// A hidden map or layer is reported as 404 ("not found"), never 403 --
// the same posture entities.get.ts's own visibility check uses -- so a
// Player probing a GM-only mapId cannot distinguish "does not exist"
// from "exists but you may not see it."
//
// GM VISIBILITY CONTROLS pass (write side): `layer_visibility`'s key --
// generic by design (just `Record<string, visibility>`) -- is, as of
// this pass, each individual overlay/road's own `objectId`, never the
// shared Scene-layer bucket id ('image-overlays'/'roads' -- every
// overlay/road a map has shares ONE of those two bucket ids, so keying
// on it could only ever hide or reveal ALL overlays, or ALL roads,
// together). "hide or reveal an individual overlay or road" means
// per-OBJECT granularity, and `isLayerReadable` itself is unchanged by
// this choice -- it has never cared what its `layerId` string means,
// only whether `layer_visibility` has an entry for it. The one real
// consequence is in `findOverlayOwnersByFile` below: it must now resolve
// each row's own `object_id`, not its shared `layer_id`, to ask the
// right question of `isLayerReadable`.
//
// WRITE AUTHORITY: `requireMapVisibilityWriteAccess` gates every
// visibility write at Owner/GM (`isWorldOwnerOrGM`), not
// `world.map.edit`/`world.scene.edit` -- Worldbuilder holds those too,
// and the read policy above already made a deliberate call that
// Worldbuilder's editing capability confers no private-record READ
// authority. Letting it also confer WRITE authority over visibility
// would reopen that exact gap through the back door: a Worldbuilder who
// cannot read a GM-only map could simply flip it to 'world' and read it
// that way -- worse, so could every Player once a Worldbuilder did.
import { createError } from 'h3'
import type { Principal } from './authorization'
import { requireCapability } from './authorization'
import { directusServiceRequest } from './directus'
import { checkFileUsage, withUsageScanAdmission } from './media-usage'
import { indexOverlayPlacements } from './map-overlay-placement'
import { isWorldOwnerOrGM, mayReadRecord } from './record-visibility'
import { isAudienceMember, resolveAudience, type Audience } from '../../app/lib/eldra/audience'
import { audienceFromMapPinDefault, audienceFromPinRow } from '../../app/lib/eldra/map-pin-audience'

export type MapVisibilityInfo = {
  id: string
  worldId: string
  visibility: unknown
  layerVisibility: Record<string, unknown> | null
  // Player World Map closeout pass. A map-level fallback for pins that
  // have no visibility of their OWN -- see `isPinReadable`'s own header
  // for exactly how this interacts with a pin's explicit override. Null
  // means "no map-level default," i.e. the pre-existing
  // legacy-empty-means-'world' rule applies exactly as before this field
  // existed.
  pinDefaultVisibility: unknown
}

const MAP_NOT_FOUND = 'Map not found'

async function loadMapVisibilityInfo(mapId: string): Promise<MapVisibilityInfo | null> {
  const res: any = await directusServiceRequest('/items/maps', {
    method: 'GET',
    query: {
      filter: { id: { _eq: mapId } },
      fields: 'id,world,visibility,layer_visibility,pin_default_visibility',
      limit: 1
    }
  })

  const row = Array.isArray(res?.data) ? res.data[0] : null
  if (!row) return null

  const layerVisibility =
    row.layer_visibility && typeof row.layer_visibility === 'object' ? row.layer_visibility : null

  return {
    id: String(row.id),
    worldId: String(row.world),
    visibility: row.visibility,
    layerVisibility,
    pinDefaultVisibility: row.pin_default_visibility ?? null
  }
}

// Shared by every route that previously did its own "fetch the map row,
// confirm it belongs to `worldId`, requireCapability('world.read', ...)"
// (layer-objects/index.get.ts, map-pins/index.get.ts,
// map-tiles/[mapId]/**) -- now ALSO enforces the map's own visibility,
// in one place, so this gap cannot reopen route-by-route. Returns the
// map's visibility info so the caller can reuse it (e.g. to filter
// layers) without a second lookup.
//
// `expectedWorldId`, when given, must match the map's own World --
// preserves the existing "a World A session must not reach a World B
// map by id" check each of those routes already had (worded as its own
// comment at each call site) -- a mismatch is reported identically to
// "not found," never as evidence the map exists in a different World.
export async function requireMapReadAccess(
  principal: Principal | null,
  mapId: string,
  expectedWorldId?: string | number
): Promise<MapVisibilityInfo> {
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }

  // When the route names the World itself, membership in THAT World is
  // checked before any backend read: an unauthorized caller must not be
  // able to cause a lookup at all (the property
  // maps-layer-objects.get.auth.test.ts pins down), and a nonmember gets
  // the same 403 every other World-scoped route gives rather than a 404
  // that would depend on whether the map happens to exist. Routes with
  // no World id of their own (map-tiles/**) cannot do this -- the owning
  // World is only knowable from the map row -- so they check after.
  if (expectedWorldId !== undefined) {
    requireCapability(principal, 'world.read', { kind: 'world', worldId: String(expectedWorldId) })
  }

  const info = await loadMapVisibilityInfo(mapId)
  if (!info || (expectedWorldId !== undefined && info.worldId !== String(expectedWorldId))) {
    throw createError({ statusCode: 404, statusMessage: MAP_NOT_FOUND })
  }

  requireCapability(principal, 'world.read', { kind: 'world', worldId: info.worldId })

  if (!mayReadRecord(principal, { worldId: info.worldId, visibility: info.visibility })) {
    throw createError({ statusCode: 404, statusMessage: MAP_NOT_FOUND })
  }

  return info
}

// Gates every visibility WRITE (whole-map hide/reveal, or an individual
// overlay/road's own override) at Owner/GM -- see this file's own header
// for why `world.map.edit`/`world.scene.edit` (held by Worldbuilder too)
// is deliberately not enough here, unlike ordinary map-content edits.
// `requireCapability` alone already gives the "403 before any backend
// read" property for a caller who holds no role in this World at all
// (no `worldCapabilities` entry means `can()` returns false before this
// function ever calls `loadMapVisibilityInfo`), matching
// `requireMapReadAccess`'s own ordering above.
export async function requireMapVisibilityWriteAccess(
  principal: Principal | null,
  worldId: string | number,
  mapId: string
): Promise<MapVisibilityInfo> {
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }

  requireCapability(principal, 'world.character.edit_any', { kind: 'world', worldId: String(worldId) })

  const info = await loadMapVisibilityInfo(mapId)
  if (!info || info.worldId !== String(worldId)) {
    throw createError({ statusCode: 404, statusMessage: MAP_NOT_FOUND })
  }

  return info
}

// Text/Labels layer pass -- closes a pre-existing gap shared by every
// Scene Layer Object WRITE route (create/patch/delete, all object
// types -- image-overlay, road, and now label), traced while adding
// server-side validation for Labels: unlike requireMapReadAccess above,
// none of them ever confirmed `mapId` actually belongs to `worldId`
// before writing -- a principal holding `world.scene.edit` in World A
// could write to a `mapId` belonging to World B simply by knowing/
// guessing its id. `world.scene.edit` (not `world.character.edit_any`,
// the Owner/GM-only bar requireMapVisibilityWriteAccess uses) is
// deliberately the SAME capability the write routes already required --
// this only adds the missing world-ownership check, it does not change
// who may write. No visibility/read check is layered on top: writing to
// a map one can already edit is not gated by whether its CONTENTS are
// currently hidden from anyone, the same posture the pre-existing routes
// already had.
export async function requireMapSceneWriteAccess(
  principal: Principal | null,
  worldId: string | number,
  mapId: string
): Promise<MapVisibilityInfo> {
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }

  requireCapability(principal, 'world.scene.edit', { kind: 'world', worldId: String(worldId) })

  const info = await loadMapVisibilityInfo(mapId)
  if (!info || info.worldId !== String(worldId)) {
    throw createError({ statusCode: 404, statusMessage: MAP_NOT_FOUND })
  }

  return info
}

// Map CONFIGURATION writes (per-map scale calibration). Same capability every
// other Map write already requires (`world.map.edit` -- upload, set-parent,
// set-default; Owner/GM and Worldbuilder hold it, Players do not) plus the
// missing world-ownership check: a map id from another World is a 404, never a
// write. No visibility/read check is layered on top, the same posture as
// requireMapSceneWriteAccess (editing a map is not gated by who can currently
// read it).
export async function requireMapEditWriteAccess(
  principal: Principal | null,
  worldId: string | number,
  mapId: string
): Promise<MapVisibilityInfo> {
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }

  requireCapability(principal, 'world.map.edit', { kind: 'world', worldId: String(worldId) })

  const info = await loadMapVisibilityInfo(mapId)
  if (!info || info.worldId !== String(worldId)) {
    throw createError({ statusCode: 404, statusMessage: MAP_NOT_FOUND })
  }

  return info
}

// A specific layer's effective visibility is its own override if one is
// set for `layerId`, otherwise it inherits the map's own visibility --
// so a map with no overrides at all (every existing map, today) has
// every layer exactly as visible as the map itself, unchanged.
export function isLayerReadable(
  principal: Principal | null,
  mapInfo: MapVisibilityInfo,
  layerId: string
): boolean {
  const override = mapInfo.layerVisibility ? mapInfo.layerVisibility[layerId] : undefined
  const visibility = override ?? mapInfo.visibility
  return mayReadRecord(principal, { worldId: mapInfo.worldId, visibility })
}

export async function getMapImageFileId(mapId: string): Promise<string | null> {
  const res: any = await directusServiceRequest(`/items/maps/${encodeURIComponent(mapId)}`, {
    method: 'GET',
    query: { fields: 'image_file' }
  })
  const value = res?.data?.image_file
  const id = typeof value === 'string' ? value : value?.id
  return id ? String(id) : null
}

// Would an ORDINARY Player (a world.read holder who is not Owner/GM)
// receive content in this layer? Same classification record-visibility.ts's
// mayReadRecord applies to a non-Owner/GM reader: only explicit
// 'world'/'public' or legacy-empty qualifies; 'private' and unrecognized
// values do not. Used by the layer stack to decide whether moving an object
// between layers BROADENS who can receive it (a reveal).
export function isLayerReadableByPlayers(mapInfo: MapVisibilityInfo, layerId: string): boolean {
  const override = mapInfo.layerVisibility ? mapInfo.layerVisibility[layerId] : undefined
  const visibility = override ?? mapInfo.visibility
  return visibility == null || visibility === '' || visibility === 'world' || visibility === 'public'
}

// Player World Map pass: a pin's own visibility
// (`map_pins.visibility` -- 'world' | 'private' | null, same model and
// same legacy-empty-means-'world' default as every other visibility field
// in this file). DELIBERATELY NOT the same `override ?? mapInfo.visibility`
// shape `isLayerReadable` uses: that shape lets an override's value stand
// in for the map's own (if the override itself says 'world', the map's own
// 'private' is never even consulted), which is fine for a layer override
// that only ever narrows what an already-map-readable viewer sees further.
// A pin's own visibility must NEVER be able to widen past the map's --
// "an unreadable map stays unreadable regardless of its pin settings" is
// this task's own explicit requirement, so both facts are checked
// independently and ANDed: the map must be readable on its own terms, AND
// the pin's own field must not hide it. Owner/GM short-circuits both calls
// to true (mayReadRecord's own ordering), so GM/Owner still reads every pin
// regardless of either value.
//
// Player World Map CLOSEOUT pass: `pinVisibility ?? mapInfo.pinDefaultVisibility`
// is the ONLY new step. A pin's own explicit value (when set) always wins,
// exactly as before -- this only changes what a pin with NO visibility of
// its own falls back to. Before this pass that fallback was unconditionally
// the legacy-empty 'world' rule (via `mayReadRecord`'s own null handling);
// now a GM can set a map-level default of 'private' and every pin that has
// never had its own value set inherits THAT instead, in one action, without
// writing to every pin row. A pin the GM then individually sets to 'world'
// still overrides this default and stays revealed -- "reveal a single pin
// without exposing the rest" falls directly out of this one-line change,
// with no new per-pin mechanism needed beyond the one that already existed.
//
// Selective pin reveals pass -- generalizes the `pinVisibility ??
// mapInfo.pinDefaultVisibility` fallback above into the shared Audience
// rule (app/lib/eldra/audience.ts): a pin's own audience (now possibly
// "Specific Players", not just world/private) resolves against the
// map's own default, and an still-unresolved 'inherit' after THAT falls
// to the same legacy-empty-means-'world' rule as before. The Owner/GM
// bypass is now explicit here (`isWorldOwnerOrGM`) rather than inherited
// from a second `mayReadRecord` call, because "Specific Players" has no
// equivalent in record-visibility.ts's own vocabulary -- but it is the
// SAME bypass, checked at the SAME point (after the map's own
// readability, before the pin's own value is ever consulted), so an
// existing 'world'/'private' pin's access is completely unchanged by
// this rewrite. `pinAudienceAccountIds` is optional so every pre-existing
// call site that only ever passed a raw visibility string keeps
// compiling and behaving identically (an absent list is read as "no
// one," which only matters when `pinVisibility === 'specific'' -- a
// value no pre-existing caller could have stored).
export function isPinReadable(
  principal: Principal | null,
  mapInfo: MapVisibilityInfo,
  pinVisibility: unknown,
  pinAudienceAccountIds?: unknown
): boolean {
  if (!mayReadRecord(principal, { worldId: mapInfo.worldId, visibility: mapInfo.visibility })) return false
  if (isWorldOwnerOrGM(principal, mapInfo.worldId)) return true

  const pinAudience = audienceFromPinRow(pinVisibility, pinAudienceAccountIds)
  const mapDefaultAudience = audienceFromMapPinDefault(mapInfo.pinDefaultVisibility)
  const resolved = resolveAudience(pinAudience, mapDefaultAudience)
  const finalAudience: Audience = resolved.mode === 'inherit' ? { mode: 'world' } : resolved

  return isAudienceMember(finalAudience, principal ? principal.accountId : null)
}

// A Directus-filter twin of `mayReadRecord`'s per-row decision, for
// bounding a `maps` query BEFORE a row-count cap (world-search.ts's
// searchMaps) -- the same "DB filter is a bounding pre-filter, never the
// sole authority" pattern record-visibility.ts's own
// `buildReadableVisibilityFilter` uses for entities/eras. Deliberately
// NOT a call to that shared function: it unconditionally adds an
// `owner_account_id`-based clause for the private+owned case, and `maps`
// has no such column at all (see this file's own header) -- sending a
// filter against a nonexistent field is a Directus query error, not a
// harmless no-op. Maps only ever have the "private + unowned" branch, so
// that clause is correctly just omitted here, not approximated.
export function buildMapReadableVisibilityFilter(
  principal: Principal | null,
  worldId: string | number
): Record<string, unknown> | null {
  if (!principal) return { id: { _eq: '__eldra_no_principal__' } }
  if (isWorldOwnerOrGM(principal, worldId)) return null

  return {
    _or: [
      { visibility: { _in: ['world', 'public'] } },
      { visibility: { _null: true } },
      { visibility: { _empty: true } }
    ]
  }
}

// Closes the second half of the map-visibility gap: maps.get.ts and
// layer-objects/index.get.ts no longer hand out a hidden map's/layer's
// own file id, but the generic, shared `/api/assets/:id` and
// `/api/asset-proxy/:id` routes -- used by ~80 unrelated call sites
// (portraits, pins, Content Pack refs) -- have never treated "knowing a
// file id" as a secret, by long-standing, documented, pre-existing
// design. This function is THEIR map-specific exception: given a raw
// fileId, is it used ONLY as a hidden map's background image or a hidden
// layer's image-overlay artwork, with no OTHER map/layer readable by
// this principal also using it? If the file isn't map-related at all
// (the overwhelming majority of asset requests -- portraits, etc.), both
// lookups return empty and this is a cheap no-op, so non-map traffic is
// unaffected. If the SAME file is also used by a map/layer this
// principal CAN read, it is correctly still servable -- a coincidental
// shared asset is not evidence the hidden map's bytes should also be
// servable, but it does mean the file itself isn't exclusively hidden.
async function findMapsByImageFile(fileId: string): Promise<Array<{ world: unknown; visibility: unknown }>> {
  const res: any = await directusServiceRequest('/items/maps', {
    method: 'GET',
    query: { filter: { image_file: { _eq: fileId } }, fields: 'world,visibility', limit: 50 }
  })
  return Array.isArray(res?.data) ? res.data : []
}

// Player World Map pass: pins now carry their own visibility
// (`map_pins.visibility`), so this must also return each matching pin's
// own value -- `classifyMapOwnedAsset`'s pin loop below now checks it via
// `isPinReadable`, not just the pin's map. Before this pass every pin
// inherited its map's visibility outright (no column of its own existed),
// so only `map_id` was ever needed.
// Selective pin reveals pass: also returns each matching pin's own
// `visibility_account_ids` -- `isPinReadable` now needs both fields to
// decide a "Specific Players" pin's access, not just `visibility`.
async function findPinOwnersByImageFile(fileId: string): Promise<Array<{ mapId: string; visibility: unknown; accountIds: unknown }>> {
  const res: any = await directusServiceRequest('/items/map_pins', {
    method: 'GET',
    query: { filter: { image: { _eq: fileId } }, fields: 'map_id,visibility,visibility_account_ids', limit: 200 }
  })
  const rows = Array.isArray(res?.data) ? res.data : []
  return rows
    .filter((row: any) => row?.map_id != null && row.map_id !== '')
    .map((row: any) => ({ mapId: String(row.map_id), visibility: row.visibility, accountIds: row.visibility_account_ids }))
}

// Returns each matching overlay's own `objectId` -- the `layer_visibility`
// key this pass's write side actually uses (see this file's header) --
// not the shared bucket `layer_id` every image-overlay on a map has in
// common. Using the bucket id here would check the wrong key: a GM
// hiding ONE overlay's artwork (an override keyed by that overlay's own
// objectId) would never be seen by this lookup, and the file would stay
// servable through the generic asset routes after the overlay meant to
// be hidden was hidden.
async function findOverlayOwnersByFile(fileId: string): Promise<Array<{ mapId: string; objectId: string }>> {
  // Overlays are no longer one-per-map, so this scan must not stop at the
  // first page: a silently truncated list would mean an overlay holding the
  // file is "not found" and its artwork treated as unowned (served to
  // everyone). Page until a short page.
  const PAGE = 500
  const matches: Array<{ mapId: string; objectId: string }> = []

  for (let page = 1; ; page++) {
    const res: any = await directusServiceRequest('/items/scene_layer_objects', {
      method: 'GET',
      query: {
        filter: { object_type: { _eq: 'image-overlay' } },
        fields: 'map_id,object_id,properties',
        sort: 'id',
        limit: PAGE,
        page
      }
    })
    const rows = Array.isArray(res?.data) ? res.data : []

    for (const row of rows) {
      const props = row?.properties
      const candidate = props?.imageFileId || props?.fileId
      if (candidate != null && String(candidate) === String(fileId)) {
        matches.push({ mapId: String(row.map_id), objectId: String(row.object_id) })
      }
    }

    if (rows.length < PAGE) break
  }

  return matches
}

// May this viewer receive THIS overlay object's artwork? Same chain the
// object list route applies: map (checked by the caller) -> the layer the
// overlay RESOLVES to in the authored stack -> the object's own key. The old
// check consulted only the object's own key, so hiding a whole layer never
// stopped its artwork being served through the generic asset routes.
export function isOverlayArtworkReadable(
  principal: Principal | null,
  mapInfo: MapVisibilityInfo,
  layerId: string,
  objectId: string
): boolean {
  return isLayerReadable(principal, mapInfo, layerId) && isLayerReadable(principal, mapInfo, objectId)
}

// Custom Marker Artwork pass -- a Marker Style's artwork is referenced
// INDIRECTLY: `world_map_pin_settings.marker_styles[].artworkFileId` names
// the file, and a `map_pins` row names the STYLE (via `icon`, its stable
// option id), never the file directly. So this is a two-step lookup:
// resolve fileId -> every Marker Style id across the platform that uses
// it as artwork, then resolve those style ids -> the pins that select
// one of them. Style ids are server-generated UUIDs (map-pin-styles.ts's
// `generateMapPinOptionId`), globally unique in practice, so this is
// safe to do unscoped by World, exactly like findMapsByImageFile above.
// Returns the SAME shape findPinOwnersByImageFile does, so
// classifyMapOwnedAsset can merge both lists and treat every entry
// identically regardless of which path found it.
async function findPinOwnersByMarkerStyleArtwork(fileId: string): Promise<Array<{ mapId: string; visibility: unknown; accountIds: unknown }>> {
  const settingsRes: any = await directusServiceRequest('/items/world_map_pin_settings', {
    method: 'GET',
    query: { fields: 'id,marker_styles', limit: 1000 }
  })
  const settingsRows = Array.isArray(settingsRes?.data) ? settingsRes.data : []

  const styleIds = new Set<string>()
  for (const row of settingsRows) {
    const markerStyles = Array.isArray(row?.marker_styles) ? row.marker_styles : []
    for (const style of markerStyles) {
      if (style && typeof style === 'object' && String(style.artworkFileId || '') === fileId && typeof style.id === 'string') {
        styleIds.add(style.id)
      }
    }
  }

  if (!styleIds.size) return []

  const pinsRes: any = await directusServiceRequest('/items/map_pins', {
    method: 'GET',
    query: { filter: { icon: { _in: Array.from(styleIds) } }, fields: 'map_id,visibility,visibility_account_ids', limit: 200 }
  })
  const rows = Array.isArray(pinsRes?.data) ? pinsRes.data : []
  return rows
    .filter((row: any) => row?.map_id != null && row.map_id !== '')
    .map((row: any) => ({ mapId: String(row.map_id), visibility: row.visibility, accountIds: row.visibility_account_ids }))
}

// `mapOwned` is reported separately from `hidden` because the two drive
// different decisions at the generic asset routes: `hidden` decides
// whether to serve the bytes at all, while `mapOwned` decides whether
// the response may be reused from cache without asking again. Any file a
// map or overlay uses -- readable right now or not -- must revalidate,
// because its authorization can change later (a GM hides the map, or
// hides the last visible pin/article that was keeping a shared file
// readable). A file with no map/overlay use at all keeps its existing
// cache behavior untouched.
export type MapOwnedAssetClassification = {
  mapOwned: boolean
  hidden: boolean
}

export async function classifyMapOwnedAsset(
  principal: Principal | null,
  fileId: string
): Promise<MapOwnedAssetClassification> {
  // Player World Map pass: a file that is ONLY a pin's own standalone
  // artwork (never also a map background or overlay image) used to skip
  // this entire function -- `pinOwners` was fetched below, AFTER this
  // guard, so a pin-only image always fell through the early return and
  // was served unconditionally regardless of the pin's own visibility.
  // That is exactly the "pin-only artwork" case this pass's own task
  // names explicitly, so `pinOwners` is now part of the guard too.
  // Custom Marker Artwork pass -- `directPinOwners` (the pin's own
  // `image` field) and `markerStylePinOwners` (reached indirectly through
  // a Marker Style's `icon`) are both just "pins that make this file
  // renderable" from this function's point of view, so they are merged
  // into one `pinOwners` list below and checked identically -- see
  // findPinOwnersByMarkerStyleArtwork's own header for why the lookup
  // itself has to be two steps.
  const [mapOwners, overlayOwners, directPinOwners, markerStylePinOwners] = await Promise.all([
    findMapsByImageFile(fileId),
    findOverlayOwnersByFile(fileId),
    findPinOwnersByImageFile(fileId),
    findPinOwnersByMarkerStyleArtwork(fileId)
  ])
  const pinOwners = [...directPinOwners, ...markerStylePinOwners]

  if (mapOwners.length === 0 && overlayOwners.length === 0 && pinOwners.length === 0) {
    return { mapOwned: false, hidden: false }
  }

  const visible: MapOwnedAssetClassification = { mapOwned: true, hidden: false }
  const worldIds = new Set<string>()

  for (const row of mapOwners) {
    worldIds.add(String(row.world))
    if (mayReadRecord(principal, { worldId: String(row.world), visibility: row.visibility })) return visible
  }

  const placementCache = new Map<string, Awaited<ReturnType<typeof indexOverlayPlacements>>>()

  for (const owner of overlayOwners) {
    const mapInfo = await loadMapVisibilityInfo(owner.mapId)
    if (!mapInfo) continue
    worldIds.add(mapInfo.worldId)
    const placements = placementCache.get(owner.mapId) ?? await indexOverlayPlacements(owner.mapId)
    placementCache.set(owner.mapId, placements)
    const layerId = placements.layerIdByObjectId.get(owner.objectId)
    // An overlay that no longer resolves anywhere (deleted mid-request, or
    // its map has no layer for the type) cannot prove a readable use.
    if (layerId && isOverlayArtworkReadable(principal, mapInfo, layerId, owner.objectId)) return visible
  }

  // A pin on a map this principal CAN read is a readable reference to
  // the same file, even when every MAP/OVERLAY use of it is hidden --
  // blocking here would blank out a legitimately player-visible pin
  // image (the exact regression this branch exists to prevent). Pins
  // are checked here rather than through media-usage.ts below because
  // that module hardcodes `protected: false` for its own `map-pin`
  // surface (written before maps had any visibility concept), which
  // would wrongly treat a pin on a HIDDEN map as a readable reference.
  //
  // Player World Map pass: `isPinReadable` now also checks the pin's OWN
  // visibility, not just its map's -- a GM-only pin on an otherwise
  // player-visible map must not unblock this file for a Player either,
  // the same "pin-only artwork" enforcement this pass's own task asked
  // for on the generic asset routes. `pinOwners` was already fetched
  // above (part of the early-return guard now too).
  for (const owner of pinOwners) {
    const mapInfo = await loadMapVisibilityInfo(owner.mapId)
    if (!mapInfo) continue
    worldIds.add(mapInfo.worldId)
    if (isPinReadable(principal, mapInfo, owner.visibility, owner.accountIds)) return visible
  }

  // Every OTHER surface a file id can legitimately be referenced from
  // (entity image, entity block/article body, World banner/sidebar, page
  // background, timeline event, Content Workspace, platform settings) is
  // delegated to media-usage.ts rather than re-enumerated here -- it is
  // already the one module that answers "is this file referenced, and by
  // what," and its per-place `protected` flag already applies the SAME
  // `mayReadRecord` policy (including `ownerAccountId`) for every surface
  // except the three map-owned ones handled above. Only reached for a
  // file that IS referenced by a hidden map/overlay and has no readable
  // map/overlay/pin use -- never on ordinary asset traffic.
  //
  // A found readable reference is checked BEFORE the partial-scan guard,
  // deliberately: media-usage reports a confirmed CURRENT reference from
  // a surface that DID succeed even when an unrelated surface failed (its
  // own documented behavior), and a confirmed reference is a stronger
  // fact than an unrelated outage -- so a legitimately visible pin or
  // article keeps rendering even while some other surface is failing.
  //
  // FAIL CLOSED otherwise: an incomplete scan (`status: 'unknown'`) or a
  // scan-admission refusal cannot prove the file is NOT exclusively
  // hidden, so it stays blocked rather than served on an unverified
  // guess. The affected set is narrow by construction (only files already
  // confirmed to be used by a hidden map/overlay and by no readable
  // map/overlay/pin), so this does not put ordinary artwork at risk
  // during a Directus hiccup.
  const MAP_OWNED_SURFACES = new Set(['map-image', 'image-overlay', 'map-pin'])

  for (const worldId of worldIds) {
    try {
      const usage = await withUsageScanAdmission(() => checkFileUsage(worldId, fileId, principal))

      const hasReadableOtherReference = usage.places.some(
        (place) => place.kind === 'current' && !place.protected && !MAP_OWNED_SURFACES.has(place.surface)
      )
      if (hasReadableOtherReference) return visible
    } catch {
      // Blocked, same as a completed scan that found nothing readable --
      // see FAIL CLOSED above.
    }
  }

  return { mapOwned: true, hidden: true }
}
