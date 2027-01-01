<script setup lang="ts">
// Stays ahead of definePageMeta() rather than adding another instance of
// this file's own pre-existing "imports after definePageMeta" pattern --
// the same exception precedent established elsewhere this session for
// new imports.
import MapCharacterSummary from '~/components/world/map/MapCharacterSummary.vue'
import { useBringPlayers } from '~/composables/useBringPlayers'
import MapToolRibbon, { type MapRibbonControl } from '~/components/world/map/MapToolRibbon.vue'
import MapMyCharacterPicker, { type MyCharacterOption } from '~/components/world/map/MapMyCharacterPicker.vue'
import { ribbonControls, splitRibbonForNarrow, toolPanelTransition, type MapRibbonControlId, type MapRibbonFacts, type MapToolPanel } from '~/lib/eldra/map-tool-panels'
import { useWorkInProgressGuard } from '~/composables/useWorkInProgressGuard'
import MapBringPlayersPanel from '~/components/world/map/MapBringPlayersPanel.vue'
import FloatingWindowHost from '~/components/world/FloatingWindowHost.vue'
import EncounterTurnStrip from '~/components/world/encounter/EncounterTurnStrip.vue'
import EnemyTokenPanel from '~/components/world/enemy/EnemyTokenPanel.vue'
import {
  usePendingWorldSearchSelection,
  useWorldSearchSelectionToken,
  resolveWorldSearchSelection,
  isSearchSelectionStillCurrent,
  type ResolvedWorldSearchEntity
} from '~/composables/useWorldSearchSelection'
// Map Pin Configuration pass -- placed here, ahead of definePageMeta(),
// rather than alongside the rest of this file's map-related imports below
// (which are all already past it) -- same reasoning as this file's own
// header comment just above: a genuinely NEW import should not add to the
// pre-existing "imports after definePageMeta" debt count.
import {
  DEFAULT_MAP_PIN_SETTINGS,
  resolveMapPinColorHex,
  resolveMapPinMarkerArtworkAdjustment,
  resolveMapPinMarkerArtworkFileId,
  resolveMapPinMarkerIconKey,
  resolveMapPinMarkerStyleLabel,
  resolveMapPinTypeLabel,
  type MapPinSettings
} from '~/lib/eldra/map-pin-styles'
// Text/Labels layer -- same reasoning as the two header comments above:
// a genuinely NEW import should not add to the pre-existing "imports
// after definePageMeta" debt count (the import/first lint findings this
// would otherwise introduce).
import MapLabelEditor from '~/components/world/map/MapLabelEditor.vue'
// Map scale + measure tool -- same reasoning as the header comments above.
import MapMeasureHud from '~/components/world/map/MapMeasureHud.vue'
import { resolveScaleStatus, type MapScale } from '~/lib/eldra/map-scale'
// Quick Overlays / Area Templates -- same reasoning as the header comments above.
import MapAreaTemplateEditor, { type AreaEditorValue } from '~/components/world/map/MapAreaTemplateEditor.vue'
import type { AreaTemplateShape } from '~/lib/eldra/area-template'
import type { AreaChange, AreaRenderItem } from '~/lib/eldra/area-template-layer'
import {
  MAP_LABEL_STYLE_DEFAULTS,
  normalizeMapLabelStyle,
  validateMapLabelText,
  type MapLabelStyle
} from '~/lib/eldra/map-label'
// Universal Move tool -- same reasoning as the three header comments
// above: a genuinely NEW import should not add to the pre-existing
// "imports after definePageMeta" debt count.
import MapObjectOverlapChooser, { type OverlapCandidate } from '~/components/world/map/MapObjectOverlapChooser.vue'
import { mapViewMemoryKey } from '~/components/world/worldMapViewport'
import MapPartyRail from '~/components/world/map/MapPartyRail.vue'
import MapAddTokenPanel from '~/components/world/map/MapAddTokenPanel.vue'
import MapTokenControls from '~/components/world/map/MapTokenControls.vue'
import MapContextMenu, { type MapMenuPicker } from '~/components/world/map/MapContextMenu.vue'
import MapPinRevealDialog from '~/components/world/map/MapPinRevealDialog.vue'
import MapGrantDialog from '~/components/world/map/MapGrantDialog.vue'
import {
  LOCATE_UNAVAILABLE_MESSAGE,
  centerRectAt,
  isPlacementTool,
  mapMenuActions,
  planCreation,
  resolveContextTarget,
  resolveLocate,
  type ContextCandidate,
  type MapCreationActionId,
  type MapCreationInvocation,
  type MapMenuActionId,
  type MapMenuFacts,
  type MapMenuTarget
} from '~/lib/eldra/map-context-menu'
import { defaultTokenSizeForExtent, type TokenSourceType } from '~/lib/eldra/map-token'

definePageMeta({
  layout: 'world-workspace'
})

import WorldEntityContextDrawer from '~/components/world/WorldEntityContextDrawer.vue'
import MapBreadcrumbs from '~/components/world/map/MapBreadcrumbs.vue'
import MapImageOverlayEditor from '~/components/world/map/MapImageOverlayEditor.vue'
import { buildCardThumbnailUrl } from '~/lib/media/thumbnail-url'
import MapLayerPanel from '~/components/world/map/MapLayerPanel.vue'
import MapSelectedPinCard from '~/components/world/map/MapSelectedPinCard.vue'
import MapPinEditor from '~/components/world/map/MapPinEditor.vue'
import MapBuildBanner from '~/components/world/map/MapBuildBanner.vue'
import MapRoadEditor from '~/components/world/map/MapRoadEditor.vue'
import MapEmptyState from '~/components/world/map/MapEmptyState.vue'
import { canEditMapScene, canEditWorldMaps, canManageMapPinSettings, canManageMapVisibility } from '~/lib/eldra/world-map-eligibility'
import { useWorldMapVisibilityStream, type MapVisibilityStreamEvent } from '~/composables/useWorldMapVisibilityStream'
import { resolveMapVisibilityRefetchPlan } from '~/lib/eldra/map-visibility-refetch'
import type { Audience, AudienceMember } from '~/lib/eldra/audience'
import { audienceFromPinRow, audienceToPinRow } from '~/lib/eldra/map-pin-audience'
import type { LayerObject, SceneLayer, SceneModel } from '~/lib/eldra/scene'
import { useMapLayerStack } from '~/composables/useMapLayerStack'
import { buildDefaultStack, type LayerContentType } from '~/lib/eldra/map-layer-stack'
import {
  fitOverlayRectToExtent,
  initialOverlayRect,
  overlayGeometryFromRect,
  overlayRectFromGeometry,
  translateOverlayRect,
  type MapExtent
} from '~/lib/eldra/image-overlay'

const route = useRoute()
const router = useRouter()
const worldId = computed(() => String(route.params.id || ''))
const selectedMapSlug = computed(() => String(route.query.map || ''))
// Below `md`: the phone layout (see "Phone layout (mobile pass)" further down).
const isPhone = usePhoneLayout()

// Universal Move tool -- 'move' is a genuinely new tool (image-editor-style:
// pointerdown on an object selects it, drag previews/commits a translation,
// click-without-drag just selects), not a rename of 'select'. See
// WorldMapLeaflet.client.vue's own "Universal Move tool" section header for
// why Pins/Labels/Roads are movable and Image Overlays are not.
type BuildTool = 'select' | 'move' | 'pin' | 'image-overlay' | 'road' | 'text'

// nodeRef/junctionRef are only ever set on the first or last vertex of a
// Road -- Transportation Node (Pin) and Transportation Junction
// (Road-to-Road) connections are both endpoint concepts, not something an
// interior vertex can have. See buildRoadObjectFromVertices for where that
// rule is enforced at persistence time. A vertex should never carry both
// -- an endpoint snaps to exactly one target -- but the type doesn't
// bother encoding that as a union since the two fields are set from a
// single resolved snap target upstream (WorldMapLeaflet's
// snapTargetToCoords) that only ever produces one or the other.
type RoadJunctionRef = { roadId: string; endpoint: 'start' | 'end' }
type RoadVertex = { x: number; y: number; nodeRef?: string | null; junctionRef?: RoadJunctionRef | null }

const mode = useState<'play' | 'build'>('world-workspace-mode', () => 'play')
const activeBuildTool = useState<BuildTool>('world-map-active-build-tool', () => 'select')
const showPins = useState<boolean>('world-map-show-pins', () => true)
const { data: world } = await useFetch(() => `/api/worlds/${worldId.value}`)
const { data: worldEntities, refresh: refreshWorldEntities } = await useFetch(() => `/api/worlds/${worldId.value}/entities?summary=1`, {
  default: () => []
})

const maps = ref<any[]>([])
const mapsLoading = ref(false)
// Player World Map pass -- distinct from the empty state below: a load
// FAILURE (network/server error) must never be presented as "Uncharted
// for now," which is reserved for the genuinely expected case of no map
// existing or none being readable. Cleared at the start of every
// `loadMaps()` call and only ever set from its own catch block.
const mapsError = ref('')

function normalizeMap(row: any) {
  return {
    id: String(row?.id || ''),
    title: String(row?.title || 'Untitled Map'),
    slug: row?.slug ? String(row.slug) : '',
    type: row?.type ? String(row.type) : 'area',
    worldId: row?.worldId ?? row?.world_id ?? null,
    parentMapId:
      row?.parentMapId !== undefined
        ? (row.parentMapId ? String(row.parentMapId) : null)
        : row?.parent_map_id
          ? String(row.parent_map_id)
          : null,
    isDefaultWorldMap:
      row?.isDefaultWorldMap !== undefined
        ? row.isDefaultWorldMap === true || row.isDefaultWorldMap === 1
        : row?.is_default_world_map === true || row?.is_default_world_map === 1,
    imageUrl: row?.imageUrl || row?.image_url || null,
    directusFileId: row?.directusFileId || row?.directus_file_id || null,
    tileEnabled: row?.tileEnabled === true || row?.tile_enabled === true || row?.tile_enabled === 1,
    tileStatus: row?.tileStatus || row?.tile_status || 'none',
    tilePath: row?.tilePath || row?.tile_path || null,
    tileMinZoom: row?.tileMinZoom ?? row?.tile_min_zoom ?? null,
    tileMaxZoom: row?.tileMaxZoom ?? row?.tile_max_zoom ?? null,
    tileOriginalWidth: row?.tileOriginalWidth ?? row?.tile_original_width ?? null,
    tileOriginalHeight: row?.tileOriginalHeight ?? row?.tile_original_height ?? null,
    tileError: row?.tileError || row?.tile_error || null,
    // GM Visibility Controls pass -- raw value, so the Build UI's object
    // (overlay/road) visibility toggle can show each object's EFFECTIVE
    // visibility (its own override, else this) without a second fetch.
    visibility: row?.visibility ?? null,
    // Per-map scale (null = "Map scale not set"); see app/lib/eldra/map-scale.ts.
    scale: row?.scale ?? null,
  }
}

// Mirrors record-visibility.ts's own legacy-empty handling -- a map
// with no visibility value set is exactly as visible as 'world'.
function effectiveMapVisibility(map: any): 'world' | 'private' {
  return map?.visibility === 'private' ? 'private' : 'world'
}

// GM Visibility Controls pass -- same deliberately-narrow check as
// maps.vue's own canManageVisibility (see canManageMapVisibility's own
// header): Owner/GM only, never Worldbuilder, even though Worldbuilder
// can otherwise author overlays/roads here.
const canManageVisibility = computed(() => canManageMapVisibility(world.value?.capabilities))

// Player World Map pass -- gates the empty state's upload/default-map
// guidance line. Deliberately the WIDER map.edit check (Worldbuilder
// included), matching maps.vue's own existing upload affordance -- the
// guidance is just informational text about where to go, not a
// visibility-bypass control, so there is no reason to narrow it to
// Owner/GM the way canManageVisibility above does.
const canManageMaps = computed(() => canEditWorldMaps(world.value?.capabilities))
// Layer-stack authoring controls (build mode only: Play/Build is map-only).
const canEditStack = computed(() => canEditMapScene(world.value?.capabilities) && mode.value === 'build')

async function loadMaps() {
  mapsLoading.value = true
  mapsError.value = ''
  try {
    const result = await $fetch<any[]>(`/api/worlds/${worldId.value}/maps`, {
      query: { t: Date.now() }
    })
    maps.value = Array.isArray(result) ? result.map(normalizeMap) : []
  } catch (e: any) {
    console.error('Failed to load maps', e)
    mapsError.value = e?.data?.statusMessage || e?.data?.message || e?.message || 'Failed to load maps.'
    // Deliberately does NOT reset `maps.value` to `[]` here -- a transient
    // refetch failure (this pass's own live-update catch-up/broadcast
    // handling calls loadMaps() far more often than before) must never
    // blank out an already-working map list. That would replace a map the
    // viewer is actively looking at with the empty/error state, exactly
    // the camera-jump/flash this pass exists to prevent. The very first
    // load, before anything has ever succeeded, is already `[]` from this
    // ref's own initial value, so no explicit reset is needed for that
    // case either.
  } finally {
    mapsLoading.value = false
  }
}

await loadMaps()


// Selective pin reveals pass -- the "Specific Players" audience picker
// needs this World's member list (the exact roster GET
// /api/worlds/:id/members already returns for AdminMembersPanel.vue) so
// the GM picks WHO, never types a raw account id. Gated behind
// canManageVisibility -- the same Owner/GM-only check this pass's own
// pin-visibility write route enforces -- so a Player/Worldbuilder
// session never even attempts a call that route would 403 on anyway.
const worldMembersForAudience = ref<AudienceMember[]>([])
const worldMembersForAudiencePending = ref(false)
// A roster load failure only ever empties the ROSTER (the picker's own
// candidate list) -- never editingPin's stored audience/accountIds, which
// come from the pin row itself and are untouched by this fetch. Surfaced
// to AudienceMemberPicker as loadError so "failed to load" reads
// differently from the genuine "no other eligible members" empty state.
const worldMembersForAudienceError = ref('')

async function loadWorldMembersForAudience() {
  if (!canManageVisibility.value) return
  worldMembersForAudiencePending.value = true
  worldMembersForAudienceError.value = ''
  try {
    const response = await $fetch<{ members: AudienceMember[] }>(`/api/worlds/${worldId.value}/members`)
    worldMembersForAudience.value = response.members || []
  } catch (error) {
    worldMembersForAudience.value = []
    const data = (error as { data?: { statusMessage?: string; message?: string } } | null)?.data
    worldMembersForAudienceError.value =
      data?.statusMessage || data?.message || (error as Error)?.message || 'Failed to load world members.'
  } finally {
    worldMembersForAudiencePending.value = false
  }
}

await loadWorldMembersForAudience()

// Map Pin Configuration pass -- the World's editable Pin Types, Marker
// Styles, and pin color palette. Gated by `world.read` server-side (every
// World member, including a Player, needs this to resolve a pin's
// icon/color/label -- see map-pin-settings.get.ts's own header), so unlike
// worldMembersForAudience above this is ALWAYS fetched, not gated behind
// canManageVisibility. A fetch failure falls back to
// DEFAULT_MAP_PIN_SETTINGS for RENDERING only -- it is never written back,
// so it can never "save fallback defaults over" a World's real
// customization (task SCOPE).
const mapPinSettings = ref<MapPinSettings | undefined>(undefined)
const mapPinSettingsPending = ref(false)
const mapPinSettingsError = ref('')

async function loadMapPinSettings() {
  mapPinSettingsPending.value = true
  mapPinSettingsError.value = ''
  try {
    mapPinSettings.value = await $fetch<MapPinSettings>(`/api/worlds/${worldId.value}/map-pin-settings`)
  } catch (error) {
    const data = (error as { data?: { statusMessage?: string; message?: string } } | null)?.data
    mapPinSettingsError.value =
      data?.statusMessage || data?.message || (error as Error)?.message || 'Failed to load Map Pin Settings.'
    // Deliberately does NOT reset mapPinSettings.value here, mirroring
    // loadMaps()'s own reasoning -- a transient refetch failure must never
    // blank out an already-loaded, already-working catalog.
  } finally {
    mapPinSettingsPending.value = false
  }
}

await loadMapPinSettings()

const effectiveMapPinSettings = computed(() => mapPinSettings.value ?? DEFAULT_MAP_PIN_SETTINGS)

// Owner/GM only (world.settings.edit) -- gates the "Add Type…" affordance
// inside MapPinEditor. The full Pin Settings configuration (Pin Types, Marker
// Styles, color palette) is managed in Game Admin -> Map Pins, not from the
// map toolbar; this page re-reads the catalog on mount and on the realtime
// 'pin-settings' scope (see the visibility stream handler), so edits made
// there show up here without extra wiring.
const canManagePinSettings = computed(() => canManageMapPinSettings(world.value?.capabilities))

const addingPinType = ref(false)
const addPinTypeError = ref('')

async function addPinType(label: string) {
  addingPinType.value = true
  addPinTypeError.value = ''
  try {
    const patch = {
      pinTypes: [...effectiveMapPinSettings.value.pinTypes, { label }]
    }
    mapPinSettings.value = await $fetch<MapPinSettings>(`/api/worlds/${worldId.value}/map-pin-settings`, {
      method: 'PATCH',
      body: patch
    })
  } catch (error) {
    const data = (error as { data?: { statusMessage?: string; message?: string } } | null)?.data
    addPinTypeError.value =
      data?.statusMessage || data?.message || (error as Error)?.message || 'Failed to add Type.'
  } finally {
    addingPinType.value = false
  }
}

// A map is addressed in the URL by its slug, or by its id when it has none (maps
// made before slugs existed). Either form must open it -- never a silent no-op.
function mapUrlKey(map: { slug?: unknown, id?: unknown } | null | undefined): string {
  return String(map?.slug || map?.id || '')
}
function mapMatchesKey(map: { slug?: unknown, id?: unknown }, key: string): boolean {
  return Boolean(key) && (String(map.slug || '') === key || String(map.id || '') === key)
}

const activeMap = computed(() => {
  const list = maps.value || []

  if (selectedMapSlug.value) {
    const bySlug = list.find((m) => mapMatchesKey(m, selectedMapSlug.value))
    if (bySlug) return bySlug
  }

  return list.find((m: any) => m.isDefaultWorldMap) || list[0] || null
})

// A requested map (?map=) the viewer's own, authorized map list does not contain:
// it is hidden from them, was removed, or the list is stale. The page falls back
// to the default map, so this is surfaced rather than leaving the click looking
// like it did nothing. Nothing about the requested map is shown -- not even
// whether it exists.
const requestedMapUnavailable = computed(() =>
  Boolean(selectedMapSlug.value)
  && !mapsLoading.value
  && !(maps.value || []).some((m) => mapMatchesKey(m, selectedMapSlug.value))
)
const mapOpenNotice = ref('')
const requestedMapRechecked = ref('')

// A map the viewer was just sent to may have been revealed after their list was
// loaded. Re-read the authorized list once per requested map before telling them
// it is unavailable.
watch([selectedMapSlug, requestedMapUnavailable], async ([key, missing]) => {
  if (!import.meta.client || !key || !missing || requestedMapRechecked.value === key) return
  requestedMapRechecked.value = key
  await loadMaps()
})

const worldRootMap = computed(() => {
  const list = maps.value || []
  return list.find((m: any) => m.isDefaultWorldMap) || list[0] || null
})

const ancestorMaps = computed(() => {
  const list = maps.value || []
  const byId = new Map(list.map((m: any) => [String(m.id), m]))
  const chain: any[] = []
  const seen = new Set<string>()

  let cursor = activeMap.value?.parentMapId ? byId.get(String(activeMap.value.parentMapId)) : null

  while (cursor) {
    const id = String(cursor.id)
    if (seen.has(id)) break
    seen.add(id)
    chain.unshift(cursor)

    const nextParentId = cursor.parentMapId ? String(cursor.parentMapId) : null
    cursor = nextParentId ? byId.get(nextParentId) : null
  }

  return chain
})

const mapImageUrl = computed(() => activeMap.value?.imageUrl || '')
const currentMapId = computed(() => String(activeMap.value?.id || ''))

// Layer stack (Photoshop-style panel). See app/composables/useMapLayerStack.ts.
const layerStack = useMapLayerStack(worldId, currentMapId)
// One plain-language place for stack-level notices that are not errors in an
// editor: a refused destination, a stale stack that was refreshed, a selected
// object that was removed or moved by someone else.
const stackNotice = ref('')
// Objects (all types) -> the stack layer the server resolved them into.
const placementsByMapId = ref<Record<string, Record<string, { layerId: string; order: number }>>>({})
// The map's extent in object space, reported by the renderer.
const mapExtent = ref<MapExtent | null>(null)

// A create may not silently land somewhere surprising: it goes to the
// chosen/default layer of its type, or is refused with the reason.
function ensureDestination(contentType: LayerContentType): boolean {
  if (!layerStack.loaded.value) return true
  const result = layerStack.destinationFor(contentType)
  if (result.ok) {
    stackNotice.value = ''
    return true
  }
  stackNotice.value = result.message
  return false
}

function destinationLayerIdFor(contentType: LayerContentType): string {
  // Stack not loaded (storage unavailable/unconfigured): the legacy bucket id
  // IS the default layer id, so this keeps working exactly as before.
  if (!layerStack.loaded.value) return contentType
  const result = layerStack.destinationFor(contentType)
  if (!result.ok) throw new Error(result.message)
  return result.layer.layerId
}

// Overlays selected on the map/panel (movable via the Move tool).
const selectedOverlayId = ref<string | null>(null)

const imageOverlayObjectsByMapId = useState<Record<string, LayerObject[]>>('world-map-image-overlay-objects', () => ({}))
const roadObjectsByMapId = useState<Record<string, LayerObject[]>>('world-map-road-objects', () => ({}))
const labelObjectsByMapId = useState<Record<string, LayerObject[]>>('world-map-label-objects', () => ({}))
const showImageOverlayEditor = ref(false)
const savingImageOverlay = ref(false)
const imageOverlaySaveError = ref('')
const editingImageOverlay = ref<any | null>(null)
const roadDraftVertices = ref<RoadVertex[]>([])
const selectedRoadId = ref<string | null>(null)
const roadSaveError = ref('')
const savingRoadDraft = ref(false)

// GM Visibility Controls pass -- each individual overlay/road's own
// visibility OVERRIDE (keyed by objectId, never the shared Scene-layer
// bucket id -- see server/utils/map-visibility.ts's header), for the
// CURRENT map only. Only ever populated for Owner/GM (the GET route
// withholds it from everyone else); stays empty for a Player, who never
// needs it since they only ever receive objects they can already read.
const currentMapLayerVisibility = ref<Record<string, string>>({})

function objectVisibilityOverride(objectId: string): 'world' | 'private' | null {
  const value = currentMapLayerVisibility.value[String(objectId || '')]
  return value === 'world' || value === 'private' ? value : null
}

function effectiveObjectVisibility(objectId: string): 'world' | 'private' {
  return objectVisibilityOverride(objectId) ?? effectiveMapVisibility(activeMap.value)
}

async function setObjectVisibility(objectId: string, visibility: 'world' | 'private') {
  if (!currentMapId.value || !objectId) return

  const result = await $fetch<{ layerVisibility: Record<string, string> }>(
    `/api/worlds/${worldId.value}/maps/${currentMapId.value}/layer-visibility`,
    { method: 'POST', body: { objectId, visibility } }
  )

  currentMapLayerVisibility.value = result?.layerVisibility || {}
}

function readSceneLayerObjectsForMap(mapId: string) {
  return {
    imageOverlays: imageOverlayObjectsByMapId.value[mapId] || [],
    roads: roadObjectsByMapId.value[mapId] || [],
    labels: labelObjectsByMapId.value[mapId] || [],
  }
}

function applySceneLayerObjectsToCache(
  mapId: string,
  payload: { imageOverlays?: LayerObject[]; roads?: LayerObject[]; labels?: LayerObject[] }
) {
  // Local reactive cache only -- mirrors the pattern already used for pins
  // (see `pins` ref / `fetchPins`): the server (via the functions below)
  // is the source of truth, this is just what the renderer/computeds read
  // synchronously.
  if (payload.imageOverlays) {
    imageOverlayObjectsByMapId.value = {
      ...imageOverlayObjectsByMapId.value,
      [mapId]: payload.imageOverlays,
    }
  }

  if (payload.roads) {
    roadObjectsByMapId.value = {
      ...roadObjectsByMapId.value,
      [mapId]: payload.roads,
    }
  }

  if (payload.labels) {
    labelObjectsByMapId.value = {
      ...labelObjectsByMapId.value,
      [mapId]: payload.labels,
    }
  }
}

async function fetchLayerObjectsForMap(mapId: string) {
  const result = await $fetch<{
    objects: Array<{ layerId: string; object: LayerObject }>
    layerVisibility?: Record<string, string> | null
  }>(`/api/worlds/${worldId.value}/maps/${mapId}/layer-objects`)

  // Only ever non-null for Owner/GM (see this route's own comment) --
  // a Player's assignment here is always a no-op `{}`.
  currentMapLayerVisibility.value = result?.layerVisibility || {}

  return result?.objects || []
}

async function createLayerObjectOnServer(mapId: string, layerId: string, object: LayerObject) {
  const result = await $fetch<{ object: LayerObject }>(
    `/api/worlds/${worldId.value}/maps/${mapId}/layer-objects`,
    { method: 'POST', body: { layerId, object } }
  )
  return result?.object || object
}

async function updateLayerObjectOnServer(mapId: string, objectId: string, patch: Partial<LayerObject>) {
  const result = await $fetch<{ object: LayerObject }>(
    `/api/worlds/${worldId.value}/maps/${mapId}/layer-objects/${objectId}`,
    { method: 'PATCH', body: patch }
  )
  return result?.object || patch
}

async function deleteLayerObjectOnServer(mapId: string, objectId: string) {
  await $fetch(`/api/worlds/${worldId.value}/maps/${mapId}/layer-objects/${objectId}`, {
    method: 'DELETE',
  })
}

// Duplicate/Move-to-layer pick the layer a created object must land in.
const explicitCreateLayer = new Map<string, string>()

function recordPlacement(mapId: string, objectId: string, layerId: string) {
  const current = placementsByMapId.value[mapId] || {}
  placementsByMapId.value = {
    ...placementsByMapId.value,
    // Newly created objects land on top of their layer.
    [mapId]: { ...current, [objectId]: { layerId, order: Number.MAX_SAFE_INTEGER } },
  }
}

async function syncLayerObjectsToServer(
  mapId: string,
  layerId: string,
  previous: LayerObject[],
  next: LayerObject[]
) {
  // Callers pass "the new full list" for a layer (matching prior behavior);
  // this diffs it against what's cached so only the objects that actually
  // changed are sent to the server abstraction as create/update/delete.
  const previousById = new Map(previous.map((object) => [object.objectId, object]))
  const nextById = new Map(next.map((object) => [object.objectId, object]))

  for (const [objectId, object] of nextById) {
    const existing = previousById.get(objectId)
    if (!existing) {
      // `layerId` here is the legacy bucket id == the content type. The
      // actual destination is the chosen/default stack layer of that type
      // (or an explicit target set by Duplicate), refused when locked.
      const targetLayerId = explicitCreateLayer.get(objectId)
        ?? destinationLayerIdFor(layerId as LayerContentType)
      explicitCreateLayer.delete(objectId)
      const created = await createLayerObjectOnServer(mapId, targetLayerId, object)
      void created
      recordPlacement(mapId, objectId, targetLayerId)
    } else if (JSON.stringify(existing) !== JSON.stringify(object)) {
      await updateLayerObjectOnServer(mapId, objectId, object)
    }
  }

  for (const objectId of previousById.keys()) {
    if (!nextById.has(objectId)) {
      await deleteLayerObjectOnServer(mapId, objectId)
    }
  }
}

async function loadSceneLayerObjectsForMap(mapId: string) {
  const entries = await fetchLayerObjectsForMap(mapId) as Array<{ layerId: string; order?: number; object: LayerObject }>
  const typeOf = (entry: { object: LayerObject }) => String(entry.object?.objectType || '').trim().toLowerCase()

  // Placement is whatever the server resolved through the layer stack (an
  // object's layer is no longer implied by its type).
  const placements: Record<string, { layerId: string; order: number }> = {}
  for (const entry of entries) {
    placements[String(entry.object.objectId)] = { layerId: String(entry.layerId), order: Number(entry.order) || 0 }
  }
  placementsByMapId.value = { ...placementsByMapId.value, [mapId]: placements }

  applySceneLayerObjectsToCache(mapId, {
    imageOverlays: entries.filter((entry) => typeOf(entry) === 'image-overlay').map((entry) => entry.object),
    roads: entries.filter((entry) => typeOf(entry) === 'road').map((entry) => entry.object),
    labels: entries.filter((entry) => typeOf(entry) === 'label').map((entry) => entry.object),
  })
}

// Pin placements live on the pin rows themselves (/api/map-pins carries
// layerId/layerOrder), not in the layer-objects response.
function pinPlacementsFor(_mapId: string) {
  const out: Record<string, { layerId: string; order: number }> = {}
  for (const pin of pins.value || []) {
    if (pin?.layerId) out[String(pin.id)] = { layerId: String(pin.layerId), order: Number(pin.layerOrder) || 0 }
  }
  return out
}

async function writeSceneLayerObjectsForMap(
  mapId: string,
  payload: { imageOverlays?: LayerObject[]; roads?: LayerObject[]; labels?: LayerObject[] }
) {
  // Thin client wrapper around the server-side Scene Layer Object
  // persistence abstraction (server/utils/scene-layer-objects.ts / the
  // /api/worlds/:id/maps/:mapId/layer-objects routes). The client no
  // longer owns persistence -- it only diffs and mirrors what the server
  // confirms.
  const current = readSceneLayerObjectsForMap(mapId)

  if (payload.imageOverlays) {
    await syncLayerObjectsToServer(mapId, 'image-overlays', current.imageOverlays, payload.imageOverlays)
  }

  if (payload.roads) {
    await syncLayerObjectsToServer(mapId, 'roads', current.roads, payload.roads)
  }

  if (payload.labels) {
    await syncLayerObjectsToServer(mapId, 'labels', current.labels, payload.labels)
  }

  applySceneLayerObjectsToCache(mapId, payload)
}

const currentImageOverlayObjects = computed<LayerObject[]>(() => {
  if (!currentMapId.value) return []
  return readSceneLayerObjectsForMap(currentMapId.value).imageOverlays
})

const currentRoadObjects = computed<LayerObject[]>(() => {
  if (!currentMapId.value) return []
  return readSceneLayerObjectsForMap(currentMapId.value).roads
})

const currentLabelObjects = computed<LayerObject[]>(() => {
  if (!currentMapId.value) return []
  return readSceneLayerObjectsForMap(currentMapId.value).labels
})

const selectedLabelId = ref<string | null>(null)

const selectedLabel = computed(() => {
  return currentLabelObjects.value.find((label) => String(label.objectId) === String(selectedLabelId.value || '')) || null
})

const selectedRoad = computed(() => {
  return currentRoadObjects.value.find((road) => String(road.objectId) === String(selectedRoadId.value || '')) || null
})

type RoadDashPattern = 'solid' | 'dashed' | 'dotted'

// Mirrors MapRoadEditor.vue's RoadPresetId -- kept as an independent
// local type here rather than a shared module, matching how
// RoadDashPattern is already duplicated between the two files. 'custom'
// is the implicit value for any Road with no recognized preset,
// including every Road persisted before this feature existed.
type RoadPresetId = 'custom' | 'trail' | 'dirt-road' | 'stone-road' | 'kings-road'

type RoadDraft = {
  objectId: string
  name: string
  preset: RoadPresetId
  color: string
  width: number
  opacity: number
  dashPattern: RoadDashPattern
}

// Matches the hardcoded appearance WorldMapLeaflet.client.vue already used
// for roads before per-road styling existed -- an existing Road with no
// (or partial) style values must render identically to before this
// feature, with no migration and no visible change.
const ROAD_STYLE_DEFAULTS = {
  color: '#d4b072',
  width: 4,
  opacity: 0.9,
  dashPattern: 'solid' as RoadDashPattern,
}

function readRoadDashPattern(value: any): RoadDashPattern {
  return value === 'dashed' || value === 'dotted' ? value : ROAD_STYLE_DEFAULTS.dashPattern
}

const ROAD_PRESET_IDS: RoadPresetId[] = ['trail', 'dirt-road', 'stone-road', 'kings-road']

function readRoadPreset(value: any): RoadPresetId {
  return ROAD_PRESET_IDS.includes(value) ? value : 'custom'
}

const editingRoadDraft = ref<RoadDraft | null>(null)
const savingRoad = ref(false)
const roadEditorSaveError = ref('')

watch(selectedRoad, (road) => {
  if (!road) {
    editingRoadDraft.value = null
    return
  }

  // Only reset the draft when selection moves to a *different* road, so an
  // in-progress edit isn't clobbered by the reactive re-read that follows
  // saving it.
  if (editingRoadDraft.value?.objectId !== road.objectId) {
    const style = road.style || {}

    editingRoadDraft.value = {
      objectId: road.objectId,
      name: String(road.name || road.properties?.name || 'Road'),
      preset: readRoadPreset(style.preset),
      color: typeof style.color === 'string' && style.color ? style.color : ROAD_STYLE_DEFAULTS.color,
      width: Number.isFinite(Number(style.width)) && Number(style.width) > 0 ? Number(style.width) : ROAD_STYLE_DEFAULTS.width,
      opacity: Number.isFinite(Number(style.opacity)) ? Math.max(0, Math.min(1, Number(style.opacity))) : ROAD_STYLE_DEFAULTS.opacity,
      dashPattern: readRoadDashPattern(style.dashPattern),
    }
    roadEditorSaveError.value = ''
  }
})

async function saveRoadEditor() {
  if (!editingRoadDraft.value || !selectedRoad.value) return

  const name = editingRoadDraft.value.name.trim() || 'Road'
  const { preset, color, width, opacity, dashPattern } = editingRoadDraft.value

  roadEditorSaveError.value = ''
  savingRoad.value = true
  try {
    const updatedRoad: LayerObject = {
      ...selectedRoad.value,
      name,
      properties: {
        ...selectedRoad.value.properties,
        name,
      },
      style: {
        ...selectedRoad.value.style,
        preset,
        color,
        width,
        opacity,
        dashPattern,
      },
      updatedAt: new Date().toISOString(),
    }

    await syncCurrentRoadObjects(
      currentRoadObjects.value.map((road) => (road.objectId === updatedRoad.objectId ? updatedRoad : road))
    )
  } catch (error) {
    console.error('Failed to save road name', error)
    roadEditorSaveError.value = 'Failed to save. Try again.'
  } finally {
    savingRoad.value = false
  }
}

function closeRoadEditor() {
  selectedRoadId.value = null
}

// Live-preview source for the renderer -- read-only reflection of the
// in-progress draft, never written into persistence. Null whenever
// nothing is being edited, so every other Road (and this one once
// deselected/cancelled) falls back to its own persisted style.
const editingRoadStylePreview = computed(() => {
  if (!editingRoadDraft.value) return null

  return {
    color: editingRoadDraft.value.color,
    width: editingRoadDraft.value.width,
    opacity: editingRoadDraft.value.opacity,
    dashPattern: editingRoadDraft.value.dashPattern,
  }
})

function roadVerticesToCoordinates(vertices: RoadVertex[]) {
  return vertices.map((vertex) => ({
    x: Number(vertex.x),
    y: Number(vertex.y),
  }))
}

// Transportation Network endpoint representation (see
// .github/docs/architecture/scene-graph.md and CLAUDE.md's Transportation
// Network section once written up): a Road endpoint that was snapped to a
// Pin persists as a bare Pin reference -- { nodeRef } -- and one snapped
// to another Road's endpoint (a Transportation Junction) persists as
// { junctionRef: { roadId, endpoint } } -- neither stores raw coordinates,
// so moving the Pin, or resolving through the chain of Roads a junction
// points at, happens live at render time (see WorldMapLeaflet's
// resolveRoadCoordinateXY). Only the first and last coordinate are
// eligible; interior vertices are always plain coordinates, matching
// "Road endpoints may optionally connect" -- connectivity is an endpoint
// concept, not a path concept.
function roadVerticesToPersistedCoordinates(vertices: RoadVertex[]) {
  return vertices.map((vertex, index) => {
    const isEndpoint = index === 0 || index === vertices.length - 1

    if (isEndpoint && vertex.nodeRef) {
      return { nodeRef: vertex.nodeRef }
    }

    if (isEndpoint && vertex.junctionRef) {
      return { junctionRef: vertex.junctionRef }
    }

    return { x: Number(vertex.x), y: Number(vertex.y) }
  })
}

function buildRoadObjectFromVertices(vertices: RoadVertex[]) {
  const now = new Date().toISOString()

  return {
    objectId: `road-${currentMapId.value}-${now}`,
    objectType: 'road',
    objectSchemaVersion: '1',
    visible: true,
    geometry: {
      type: 'polyline',
      coordinates: roadVerticesToPersistedCoordinates(vertices),
    },
    properties: {
      name: 'Road',
    },
    style: {},
    createdAt: now,
    updatedAt: now,
    name: 'Road',
  }
}

function generateOverlayObjectId() {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  return `image-overlay-${random}`
}

function buildImageOverlayObjectFromDraft(draft: any, existing: LayerObject | null) {
  const now = new Date().toISOString()
  const imageUrl = String(draft?.imageUrl || '').trim()
  const nextOpacity = Number(draft?.opacity)
  const rect = {
    x: Number(draft?.x) || 0,
    y: Number(draft?.y) || 0,
    width: Number(draft?.width) || 0,
    height: Number(draft?.height) || 0,
  }

  return {
    objectId: String(existing?.objectId || draft?.objectId || `image-overlay-draft`),
    objectType: 'image-overlay',
    objectSchemaVersion: '1',
    visible: true,
    geometry: overlayGeometryFromRect(rect, existing?.geometry as any) as LayerObject['geometry'],
    properties: {
      name: String(draft?.name || 'Image Overlay'),
      imageFileId: String(draft?.imageFileId || '').trim() || null,
      imageUrl,
    },
    style: {
      opacity: Number.isFinite(nextOpacity) ? Math.max(0, Math.min(1, nextOpacity)) : 1,
    },
    locked: existing?.locked,
    createdAt: String(existing?.createdAt || now),
    updatedAt: now,
    name: String(draft?.name || 'Image Overlay'),
  }
}

// Live preview while the editor is open: the in-progress draft replaces its
// own saved overlay (or is appended, for a brand new one) -- every OTHER
// overlay keeps rendering untouched.
const runtimeImageOverlayObjects = computed<LayerObject[]>(() => {
  if (!showImageOverlayEditor.value || !editingImageOverlay.value) {
    return currentImageOverlayObjects.value
  }

  const draft = editingImageOverlay.value
  if (!String(draft.imageUrl || '').trim() || !(Number(draft.width) > 0)) {
    return currentImageOverlayObjects.value
  }

  const existing = currentImageOverlayObjects.value.find((o) => String(o.objectId) === String(draft.objectId)) || null
  const preview = buildImageOverlayObjectFromDraft(draft, existing)

  return existing
    ? currentImageOverlayObjects.value.map((o) => (o.objectId === existing.objectId ? preview : o))
    : [...currentImageOverlayObjects.value, preview]
})

async function syncCurrentImageOverlayObjects(objects: LayerObject[]) {
  if (!currentMapId.value) return
  await writeSceneLayerObjectsForMap(currentMapId.value, { imageOverlays: objects })
}

async function syncCurrentRoadObjects(objects: LayerObject[]) {
  if (!currentMapId.value) return
  await writeSceneLayerObjectsForMap(currentMapId.value, { roads: objects })
}

const runtimeRoadObjects = computed<LayerObject[]>(() => {
  if (mode.value !== 'build' || activeBuildTool.value !== 'road') {
    return currentRoadObjects.value
  }

  if (roadDraftVertices.value.length < 1) {
    return currentRoadObjects.value
  }

  const now = new Date().toISOString()
  const draftObject: LayerObject = {
    objectId: `road-draft-${currentMapId.value}`,
    objectType: 'road',
    objectSchemaVersion: '1',
    visible: true,
    geometry: {
      type: 'polyline',
      coordinates: roadVerticesToCoordinates(roadDraftVertices.value),
    },
    properties: {
      name: 'Road Draft',
      isDraft: true,
    },
    style: {
      opacity: 0.8,
    },
    createdAt: now,
    updatedAt: now,
    name: 'Road Draft',
  }

  return [...currentRoadObjects.value, draftObject]
})

// Text/Labels layer -- Build Tool Philosophy's "a completed object
// transitions naturally into editing": one lifted draft (`editingLabelDraft`)
// backs BOTH authoring a brand new Label (Text tool, click-to-place,
// `isNewLabelDraft` true, nothing persisted until Save) and editing an
// EXISTING one (Select tool, `isNewLabelDraft` false) -- the same
// unification MapRoadEditor.vue's own header documents as the pattern to
// follow for future Scene Graph object editors. `objectId` is generated
// client-side up front (same as buildRoadObjectFromVertices) so the live
// preview below and the eventual persisted object share one id from the
// start.
type MapLabelDraft = MapLabelStyle & {
  objectId: string
  text: string
  x: number
  y: number
}

const editingLabelDraft = ref<MapLabelDraft | null>(null)
const isNewLabelDraft = ref(false)
const savingLabel = ref(false)
const labelSaveError = ref('')

// A small, fixed, visible nudge -- not proportional to zoom/map scale --
// so "Duplicate" always lands clearly offset from the source label
// regardless of how far in/out the author is currently zoomed.
const LABEL_DUPLICATE_OFFSET = 24

function generateLabelObjectId() {
  return `label-${currentMapId.value}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

function labelDraftFromObject(label: LayerObject): MapLabelDraft {
  return {
    ...normalizeMapLabelStyle(label.style),
    objectId: label.objectId,
    text: String(label.properties?.text || ''),
    x: Number(label.geometry?.coordinates?.x) || 0,
    y: Number(label.geometry?.coordinates?.y) || 0,
  }
}

function buildLabelObjectFromDraft(draft: MapLabelDraft, existing: LayerObject | null): LayerObject {
  const now = new Date().toISOString()
  const text = String(draft.text || '')
  const firstLine = text.split('\n')[0] || text

  return {
    objectId: draft.objectId,
    objectType: 'label',
    objectSchemaVersion: '1',
    visible: true,
    geometry: {
      type: 'point',
      coordinates: { x: Number(draft.x), y: Number(draft.y) },
    },
    properties: { text },
    style: {
      fontFamily: draft.fontFamily,
      fontSize: draft.fontSize,
      color: draft.color,
      bold: draft.bold,
      italic: draft.italic,
      align: draft.align,
      rotation: draft.rotation,
      letterSpacing: draft.letterSpacing,
      haloColor: draft.haloColor,
      haloWidth: draft.haloWidth,
      opacity: draft.opacity,
    },
    createdAt: String(existing?.createdAt || now),
    updatedAt: now,
    name: firstLine.length > 80 ? `${firstLine.slice(0, 79)}…` : firstLine || 'Label',
  }
}

// Live-preview source for the renderer -- the SAME buildLabelObjectFromDraft
// used at Save time feeds both an in-progress NEW draft (appended, not yet
// in currentLabelObjects) and edits to an EXISTING, already-selected label
// (substituted in place by objectId) into the exact objects list the
// renderer draws -- satisfying "use the same rendering logic for editing
// previews and the actual map" without a second rendering path. Nothing
// here is persisted; only saveLabelEditor() writes through
// syncCurrentLabelObjects.
const runtimeLabelObjects = computed<LayerObject[]>(() => {
  if (!editingLabelDraft.value) return currentLabelObjects.value

  const draftObject = buildLabelObjectFromDraft(editingLabelDraft.value, isNewLabelDraft.value ? null : selectedLabel.value)

  if (isNewLabelDraft.value) {
    return [...currentLabelObjects.value, draftObject]
  }

  return currentLabelObjects.value.map((label) => (label.objectId === draftObject.objectId ? draftObject : label))
})

async function syncCurrentLabelObjects(objects: LayerObject[]) {
  if (!currentMapId.value) return
  await writeSceneLayerObjectsForMap(currentMapId.value, { labels: objects })
}

function closeLabelEditor() {
  editingLabelDraft.value = null
  selectedLabelId.value = null
  isNewLabelDraft.value = false
  labelSaveError.value = ''
}

// Mirrors openNewPinEditor's click-to-place convention exactly: a map
// click while the Text tool is active always starts a FRESH, unsaved
// draft at the clicked point -- including when one was already open
// (same "click again abandons the previous unsaved draft" behavior
// openNewPinEditor already has), so nothing here needs its own ghost-
// object guard beyond "never write until Save."
function openNewLabelDraft(coords: { x: number; y: number }) {
  if (mode.value !== 'build' || activeBuildTool.value !== 'text') return

  labelSaveError.value = ''
  selectedLabelId.value = null
  isNewLabelDraft.value = true

  editingLabelDraft.value = {
    ...MAP_LABEL_STYLE_DEFAULTS,
    objectId: generateLabelObjectId(),
    text: '',
    x: coords.x,
    y: coords.y,
  }
}

// Universal Move tool -- `force` (used only by the overlap chooser's
// explicit pick, and by the renderer's "re-grab an already-selected
// underlying object at an ambiguous point" case) always selects, never
// toggles off -- the ordinary click-to-select/click-again-to-deselect
// toggle below is unchanged for every other caller.
function selectLabel(id: string, options?: { force?: boolean }) {
  if (mode.value !== 'build' || (activeBuildTool.value !== 'select' && activeBuildTool.value !== 'move')) return

  isNewLabelDraft.value = false
  selectedLabelId.value = options?.force ? id : (selectedLabelId.value === id ? null : id)

  if (selectedLabelId.value) {
    selectedPinId.value = null
    selectedRoadId.value = null
  } else {
    editingLabelDraft.value = null
  }
}

async function saveLabelEditor() {
  if (!editingLabelDraft.value || !currentMapId.value) return

  const textResult = validateMapLabelText(editingLabelDraft.value.text)
  if (!textResult.ok) {
    labelSaveError.value = 'Enter some text for this label.'
    return
  }

  labelSaveError.value = ''
  savingLabel.value = true

  try {
    const builtObject = buildLabelObjectFromDraft(
      editingLabelDraft.value,
      isNewLabelDraft.value ? null : selectedLabel.value
    )

    if (isNewLabelDraft.value) {
      if (!ensureDestination('labels')) {
        labelSaveError.value = stackNotice.value
        return
      }
      await syncCurrentLabelObjects([...currentLabelObjects.value, builtObject])
    } else {
      await syncCurrentLabelObjects(
        currentLabelObjects.value.map((label) => (label.objectId === builtObject.objectId ? builtObject : label))
      )
    }

    isNewLabelDraft.value = false
    selectedLabelId.value = builtObject.objectId
    // Creation naturally transitions into editing, same as a completed
    // Road -- switch to the Select tool so the existing inspector
    // convention (re)opens for it.
    setActiveBuildTool('select')
  } catch (error) {
    console.error('Failed to save label', error)
    labelSaveError.value = 'Failed to save. Try again.'
  } finally {
    savingLabel.value = false
  }
}

async function deleteSelectedLabel() {
  if (!selectedLabelId.value) return

  const labelId = String(selectedLabelId.value)
  await syncCurrentLabelObjects(currentLabelObjects.value.filter((label) => String(label.objectId) !== labelId))
  closeLabelEditor()
}

async function duplicateSelectedLabel() {
  if (!selectedLabel.value || !currentMapId.value) return

  const now = new Date().toISOString()
  const source = selectedLabel.value
  const duplicate: LayerObject = {
    ...source,
    objectId: generateLabelObjectId(),
    geometry: {
      type: 'point',
      coordinates: {
        x: Number(source.geometry?.coordinates?.x || 0) + LABEL_DUPLICATE_OFFSET,
        y: Number(source.geometry?.coordinates?.y || 0) + LABEL_DUPLICATE_OFFSET,
      },
    },
    createdAt: now,
    updatedAt: now,
  }

  await syncCurrentLabelObjects([...currentLabelObjects.value, duplicate])
  isNewLabelDraft.value = false
  selectedLabelId.value = duplicate.objectId
}

// Hydrates the draft from the selected, PERSISTED label only -- an
// in-progress NEW draft (isNewLabelDraft) owns editingLabelDraft itself
// and must not be clobbered by this (selectedLabel is null for it
// anyway, since it isn't in currentLabelObjects yet). Only resets when
// selection moves to a *different* label, so an in-progress edit
// survives an unrelated concurrent refresh (realtime catch-up/broadcast)
// of this map's other layer objects -- same guard MapRoadEditor's own
// watch(selectedRoad, ...) uses. If the open editor's target was deleted
// elsewhere, `label` becomes null and the editor closes cleanly.
watch(selectedLabel, (label) => {
  if (isNewLabelDraft.value) return

  if (!label) {
    editingLabelDraft.value = null
    return
  }

  if (editingLabelDraft.value?.objectId !== label.objectId) {
    editingLabelDraft.value = labelDraftFromObject(label)
    labelSaveError.value = ''
  }
})

const pins = ref<any[]>([])

function isPinVisible(pin: any) {
  if (!showPins.value) return false

  // Future-ready visibility model:
  // pin.visibility = 'public' | 'discovered' | 'gm' | 'private'
  // pin.discovered = true/false
  // pin.allowed_roles / pin.allowed_users
  const visibility = String(pin?.visibility || 'public')

  if (visibility === 'hidden') return false
  if (visibility === 'discovered' && pin?.discovered === false) return false

  return true
}

// Universal Move tool: a drag's live preview is applied directly to the
// Leaflet marker instance by the renderer itself (see mapObjectMove.ts /
// WorldMapLeaflet.client.vue's beginObjectDrag), never through this
// computed -- so visiblePins only ever needs to reflect each pin's own
// PERSISTED position, same as every other object type.
// Map Pin Configuration pass -- resolves each pin's stored Marker Style/
// Color option id into the renderer's expected glyph-key/raw-hex fields
// HERE, once, before either consumer (the `:pins="visiblePins"` prop
// below and pinLayerObjects, which derives from this computed) ever sees
// them. This keeps WorldMapLeaflet.client.vue's own Pin contract
// (`icon?: string | null; color?: string | null`) resolved the same way
// -- it still only ever receives a glyph key / raw hex, never an option
// id. Custom Marker Artwork pass -- `artworkFileId` is the one
// deliberate, EXPLICITLY-requested exception to "never change renderer
// contracts unless explicitly requested" (CLAUDE.md): a Marker Style's
// own custom artwork has to reach the actual map somehow, and this is
// the single new optional field that does it, resolved here the exact
// same way as icon/color -- the renderer still never learns about Marker
// Styles or option ids themselves.
const visiblePins = computed(() => {
  const settings = effectiveMapPinSettings.value
  return (pins.value || [])
    .filter(isPinVisible)
    .map((pin) => {
      const resolved = {
        ...pin,
        icon: resolveMapPinMarkerIconKey(settings.markerStyles, pin.icon),
        color: resolveMapPinColorHex(settings.pinColors, pin.color) ?? pin.color,
        // Custom Marker Artwork pass -- resolved HERE, alongside icon/color,
        // for the same reason the header comment above gives for those two:
        // WorldMapLeaflet.client.vue's Pin contract only grows ONE new
        // optional field (artworkFileId), it never learns about Marker
        // Styles or option ids itself.
        artworkFileId: resolveMapPinMarkerArtworkFileId(settings.markerStyles, pin.icon),
        // Custom Pin Artwork Sizing pass -- resolved HERE, same reasoning
        // as artworkFileId's own comment above: a pin's own override
        // (pin.artworkAdjustment) wins over its style's shared default,
        // which wins over the plain baseline -- see
        // resolveMapPinMarkerArtworkAdjustment's own header for why this
        // is the one place that precedence is expressed.
        artworkAdjustment: resolveMapPinMarkerArtworkAdjustment(settings.markerStyles, pin.icon, pin.artworkAdjustment)
      }
      return resolved
    })
})

const pinLayerObjects = computed<LayerObject[]>(() => {
  return visiblePins.value.map((pin: any) => ({
    objectId: String(pin.id),
    objectType: 'pin',
    objectSchemaVersion: '1',
    visible: true,
    geometry: {
      type: 'point',
      coordinates: {
        x: Number(pin.x),
        y: Number(pin.y),
      },
    },
    properties: {
      title: String(pin.title || ''),
      summary: pin.summary || '',
      pinType: pin.pinType || null,
      entityId: pin.entityId ?? null,
      linkedMapId: pin.linkedMapId ?? null,
      imageUrl: pin.imageUrl || null,
      inheritFromEntity: pin.inheritFromEntity === true,
    },
    style: {
      color: pin.color || null,
      icon: pin.icon || 'marker',
      // Custom Marker Artwork pass -- this Scene-Graph pins layer (not
      // the `:pins` prop directly) is the renderer's actual live input;
      // see WorldMapLeaflet.client.vue's own resolvedPins header for why.
      artworkFileId: pin.artworkFileId || null,
      artworkAdjustment: pin.artworkAdjustment || null,
    },
    createdAt: String(pin.createdAt || pin.created_at || pin.date_created || ''),
    updatedAt: String(pin.updatedAt || pin.updated_at || pin.date_updated || ''),
    name: String(pin.title || ''),
  }))
})

// ---- Scene composition from the layer stack ------------------------------
// The renderer receives `scene.layers` ordered BOTTOM -> TOP (the array index
// is the rendering rank): the locked Base Map first, then every stack layer.
// Each layer carries only the objects the stack places in it, in authored
// order. Until the stack has loaded (or if its storage is unavailable) the
// virtual default stack -- the four legacy buckets -- is used, which renders
// exactly as before the stack existed.
const stackLayersForScene = computed(() => {
  if (layerStack.loaded.value) return layerStack.layers.value
  return buildDefaultStack().map((layer) => ({
    layerId: layer.layerId,
    name: layer.name,
    contentType: layer.contentType,
    locked: false,
    opacity: 1,
  }))
})

// Tokens arrive already filtered and assigned to layers by the server; this is
// only their Scene Graph shape.
const mapTokens = useMapTokens(worldId, currentMapId)
// Encounter roster + initiative tracker (one tracker, shared by the floating
// roster window). Every read/write goes through the encounter routes.
const encounterAuth = useAuth()
const encounterTracker = useEncounterTracker({ worldId, accountId: computed(() => encounterAuth.state.value.accountId ?? null) })
// Quick Overlays (Area Templates): shared, scale-sized circles/rectangles. The
// server returns only what this viewer may see, already placed in a layer.
const areaTemplates = useMapAreaTemplates(worldId, currentMapId)
// Rolls made from an enemy's stat block (inspector or floating window) go
// through the same Roll Event API as the character sheet.
const mapRolls = useWorldRolls(worldId)
const windowHost = ref<InstanceType<typeof FloatingWindowHost> | null>(null)

// A Player whose roster is closed is still told (never moved) when a live
// encounter is shown to them: the list is read once on arrival, and again on every
// 'encounters' signal (see useEncounterTracker.onSignal).
// A Player who had the compact turn strip open gets it back after a reload.
if (import.meta.client) void encounterTracker.ensureList().then(() => encounterTracker.restoreStrip())

// ---- Bring Players to Map: GM side -------------------------------------------
const bringPlayers = useBringPlayers(worldId)

function openBringPlayers(encounterId: string | null = null, mapId?: string) {
  const map = (maps.value || []).find((m) => String(m.id) === String(mapId || currentMapId.value)) || activeMap.value
  if (!map?.id) return
  void bringPlayers.openFor({ mapId: String(map.id), mapTitle: String(map.title || 'this map'), encounterId })
}

watch(() => encounterTracker.bringRequest.value, (request) => {
  if (!request) return
  encounterTracker.bringRequest.value = null
  openBringPlayers(request.encounterId, request.mapId)
})

// ---- Bring Players to Map: Player side ---------------------------------------
// The workspace layout (WorldActivationHost / useWorldActivation) receives the GM's
// activation on any page of this World, asks first when work is unsaved, and
// navigates here with `?map=` (and `?encounter=` when one is attached). This page
// contributes only what it alone knows: its open editors and authoring gestures.
useWorkInProgressGuard(() => Boolean(
  showPinEditor.value || showImageOverlayEditor.value || selectedRoad.value || editingLabelDraft.value
  || roadDraftVertices.value.length > 0
))

// Every way of "opening the Encounter" (Map actions, the publication notice,
// Bring Players, `?encounter=`) lands here. The presentation follows the viewer's
// encounter-management capability, never platform-admin status or Play/Build:
// managers get the floating roster, everyone else the compact turn strip.
async function openEncounter(id?: string) {
  const presentation = await encounterTracker.present(id)
  if (presentation === 'roster') openEncounterRoster()
  else if (presentation === null && encounterTracker.notice.value) menuNotice(encounterTracker.notice.value)
}

// The Player's compact turn strip is on screen (never for a manager, who uses the
// floating roster).
const turnStripVisible = computed(() => Boolean(encounterTracker.stripId.value) && !encounterTracker.canManage.value && Boolean(mapImageUrl.value))

function openSharedEncounter() {
  const shared = encounterTracker.sharedNotice.value
  if (!shared) return
  void openEncounter(shared.id)
}

// A strip portrait: select its token with the map's existing selection (the
// camera never moves); without a token it falls back to the character the viewer
// is already allowed to open, else the neutral "not available" notice.
function inspectEncounterCombatant(entry: { tokenId: string, characterId: string, canOpenSheet: boolean }) {
  if (entry.tokenId && mapTokens.tokens.value.some((token) => token.id === entry.tokenId)) {
    selectToken(entry.tokenId)
    return
  }
  if (entry.characterId && entry.canOpenSheet) {
    openRosterCharacter(entry.characterId)
    return
  }
  menuNotice(LOCATE_UNAVAILABLE_MESSAGE)
}

function openEncounterRoster() {
  windowHost.value?.open({
    kind: 'encounter-roster',
    key: 'roster',
    subject: {},
    title: 'Encounter',
    size: { width: 380, height: 560 }
  })
}

// "Bring Players to Map" can attach an encounter (`?encounter=<id>`). Opening the
// roster for it is this page's job; the parameter is consumed so a reload or Back
// never re-opens it.
function consumeEncounterQuery() {
  const id = typeof route.query.encounter === 'string' ? route.query.encounter : ''
  if (!id) return
  void openEncounter(id)
  const { encounter: _consumed, ...rest } = route.query
  void router.replace({ query: rest })
}
watch(() => route.query.encounter, () => { void nextTick(consumeEncounterQuery) })
onMounted(() => { void nextTick(consumeEncounterQuery) })

const tokenLayerObjects = computed<LayerObject[]>(() => mapTokens.tokens.value.map((token) => ({
  objectId: token.id,
  objectType: 'token',
  objectSchemaVersion: '1',
  visible: true,
  name: token.name,
  geometry: { type: 'point', coordinates: { x: token.x, y: token.y } },
  properties: { ...token },
  style: {},
  createdAt: '',
  updatedAt: '',
})))

const areaTemplateLayerObjects = computed<LayerObject[]>(() => areaTemplates.templates.value.map((template) => ({
  objectId: template.id,
  objectType: 'area-template',
  objectSchemaVersion: '1',
  visible: true,
  name: template.label,
  geometry: { type: 'point', coordinates: { x: template.x, y: template.y } },
  properties: { ...template },
  style: { color: template.color, fillOpacity: template.fillOpacity },
  createdAt: '',
  updatedAt: '',
})))

const stackObjectSources = computed<Record<LayerContentType, LayerObject[]>>(() => ({
  'pins': pinLayerObjects.value,
  'image-overlays': runtimeImageOverlayObjects.value,
  'roads': runtimeRoadObjects.value,
  'labels': runtimeLabelObjects.value,
  'tokens': tokenLayerObjects.value,
  'effects': areaTemplateLayerObjects.value,
}))

const scene = computed<SceneModel>(() => {
  const layers = stackLayersForScene.value
  const placements = placementsByMapId.value[currentMapId.value] || {}
  const pinPlacements = pinPlacementsFor(currentMapId.value)

  // Objects with no recorded placement yet (a just-drawn draft, an object
  // created a moment ago) render in the topmost layer of their type, which is
  // also where the server resolves them.
  const topmostOfType = (type: LayerContentType) => {
    for (let i = layers.length - 1; i >= 0; i--) if (layers[i]!.contentType === type) return layers[i]!.layerId
    return ''
  }
  const placementFor = (object: LayerObject, type: LayerContentType) => {
    const id = String(object.objectId)
    if (type === 'tokens' || type === 'effects') return { layerId: String(object.properties.layerId), order: Number(object.properties.order) }
    return (type === 'pins' ? pinPlacements[id] : placements[id]) || null
  }

  const stackLayers: SceneLayer[] = layers.map((layer) => {
    const type = layer.contentType as LayerContentType
    const members = (stackObjectSources.value[type] || [])
      .map((object) => ({ object, placement: placementFor(object, type) }))
      .filter(({ placement }) => (placement ? placement.layerId : topmostOfType(type)) === layer.layerId)
      .sort((a, b) => (a.placement?.order ?? Number.MAX_SAFE_INTEGER) - (b.placement?.order ?? Number.MAX_SAFE_INTEGER))
      .map(({ object }) => object)

    return {
      id: layer.layerId,
      label: layer.name,
      contentType: type,
      // Personal eye toggle (this viewer's display only). Pins additionally
      // honour the workspace-wide "show pins" switch.
      visible: !layerStack.hiddenLayerIds.value.includes(layer.layerId) && (type !== 'pins' || showPins.value),
      locked: layer.locked,
      opacity: layer.opacity,
      objects: members,
    }
  })

  return {
    id: 'world-map-scene',
    title: 'World Map',
    layers: [
      { id: 'base-map', label: 'Base Map', visible: true, locked: true, objects: [] },
      ...stackLayers,
    ],
  }
})

const selectedPinId = ref<string | null>(null)

watch(currentMapId, () => {
  selectedOverlayId.value = null
  stackNotice.value = ''
  mapExtent.value = null
  showImageOverlayEditor.value = false
  editingImageOverlay.value = null
  imageOverlaySaveError.value = ''
  roadDraftVertices.value = []
  selectedRoadId.value = null
  closeLabelEditor()
  // Cleared eagerly (not just reassigned once the new map's own fetch
  // resolves) so the previous map's overrides can never flash against
  // the next map's objects for the instant between switching and that
  // fetch completing.
  currentMapLayerVisibility.value = {}
  if (mode.value === 'build') {
    activeBuildTool.value = 'select'
  }
})

watch(mode, (value) => {
  if (value !== 'build') {
    activeBuildTool.value = 'select'
    closeImageOverlayEditor()
    closePinEditor()
    closeLabelEditor()
    roadDraftVertices.value = []
    return
  }

  if (!activeBuildTool.value) {
    activeBuildTool.value = 'select'
  }
})

watch(showPins, (value) => {
  if (!value) {
    selectedPinId.value = null
  }
})

// Personal eye toggle: this viewer's display only. Never sent to the server;
// the shared audience (Owner/GM only) is a separate control below.
function toggleSceneLayer(payload: { layerId: string; visible: boolean }) {
  if (payload.layerId === 'base-map') return
  const hidden = layerStack.isHiddenByMe(payload.layerId)
  if (payload.visible === !hidden) return
  layerStack.togglePersonalVisibility(payload.layerId)
}

// Shared Layer Visibility pass -- an Owner/GM can hide/reveal an ENTIRE
// Scene-layer bucket (Image Overlays, Roads, Labels) from every Player,
// distinct from toggleSceneLayer above (personal, client-side only,
// never reaches the server). Reuses the EXACT same mechanism each
// individual object's own "Visibility" section already uses --
// effectiveObjectVisibility/setObjectVisibility keyed by the layer's own
// id instead of one object's objectId -- and the server-side enforcement
// server/api/.../layer-objects/index.get.ts's own "Shared Text layer
// visibility pass" added. `pins` is deliberately excluded: pins never
// go through isLayerReadable/layer_visibility at all (they have their
// own, separate map-level pin_default_visibility mechanism), so a
// control here would silently do nothing for that layer.
const layerAudienceVisibility = computed(() => {
  const result: Record<string, 'world' | 'private'> = {}
  for (const layer of scene.value.layers) {
    if (layer.id === 'base-map') continue
    result[layer.id] = effectiveObjectVisibility(layer.id)
  }
  return result
})

function setLayerAudienceVisibility(payload: { layerId: string; visibility: 'world' | 'private' }) {
  setObjectVisibility(payload.layerId, payload.visibility)
}

function imageOverlayObjectToDraft(object: LayerObject) {
  const imageFileId = String(object?.properties?.imageFileId || object?.properties?.fileId || '').trim()
  // The server hands back the gated, map-scoped asset URL for this overlay
  // (never an arbitrary one); there is no ungated fallback.
  const imageUrl = String(object?.properties?.imageUrl || '').trim()
  const rect = mapExtent.value
    ? overlayRectFromGeometry(object?.geometry as any, mapExtent.value)
    : null

  return {
    objectId: String(object?.objectId || ''),
    name: String(object?.name || object?.properties?.name || 'Image Overlay'),
    imageFileId,
    imageUrl,
    opacity: Number.isFinite(Number(object?.style?.opacity ?? object?.properties?.opacity))
      ? Number(object?.style?.opacity ?? object?.properties?.opacity)
      : 1,
    x: rect?.x ?? 0,
    y: rect?.y ?? 0,
    width: rect?.width ?? 0,
    height: rect?.height ?? 0,
    keepAspect: true,
  }
}

// Measures an image's natural aspect from its card thumbnail (server-side
// `fit=inside`, so the aspect is preserved and the full original is never
// downloaded just to size a placement). Resolves null -- never a guessed
// ratio -- when the image cannot be read; the caller then tells the author.
function measureImage(url: string): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    if (!import.meta.client || !url) return resolve(null)
    const img = new Image()
    img.onload = () => resolve(img.naturalWidth > 0 && img.naturalHeight > 0
      ? { width: img.naturalWidth, height: img.naturalHeight }
      : null)
    img.onerror = () => resolve(null)
    img.src = url
  })
}

// Shown in the overlay editor when the picked image's real size could not be
// read, so the placement is NOT its true aspect.
const imageOverlaySizeNotice = ref('')

// "Add Overlay" always starts a NEW overlay; existing ones are edited by
// selecting their row in the Layers panel.
function openImageOverlayEditor() {
  setActiveBuildTool('image-overlay')
  pendingOverlayAnchor.value = null

  imageOverlaySaveError.value = ''
  imageOverlaySizeNotice.value = ''
  if (!ensureDestination('image-overlays')) {
    imageOverlaySaveError.value = stackNotice.value
  }
  selectedOverlayId.value = null
  editingImageOverlay.value = {
    objectId: '',
    name: 'Image Overlay',
    imageFileId: '',
    imageUrl: '',
    opacity: 1,
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    keepAspect: true,
  }
  showImageOverlayEditor.value = true
}

function openExistingOverlayEditor(object: LayerObject) {
  imageOverlaySaveError.value = ''
  imageOverlaySizeNotice.value = ''
  editingImageOverlay.value = imageOverlayObjectToDraft(object)
  showImageOverlayEditor.value = true
}

// Where "Add Image Overlay" was chosen from the map menu; the new overlay is
// centred there once its picture is known.
const pendingOverlayAnchor = ref<{ x: number; y: number } | null>(null)

function closeImageOverlayEditor(nextTool: BuildTool = 'select') {
  pendingOverlayAnchor.value = null
  showImageOverlayEditor.value = false
  editingImageOverlay.value = null
  imageOverlaySaveError.value = ''
  imageOverlaySizeNotice.value = ''
  if (mode.value === 'build') {
    activeBuildTool.value = nextTool
  }
}

function selectOverlay(id: string, options?: { force?: boolean }) {
  if (mode.value !== 'build') return
  selectedOverlayId.value = options?.force ? id : (selectedOverlayId.value === id ? null : id)
  if (selectedOverlayId.value) {
    selectedPinId.value = null
    selectedRoadId.value = null
    closeLabelEditor()
  }
}

// Picking an image for a NEW overlay sizes/places it from the image's own
// aspect; replacing the image on an EXISTING overlay keeps its placement.
watch(
  () => editingImageOverlay.value?.imageFileId,
  async (fileId) => {
    const draft = editingImageOverlay.value
    if (!fileId || !draft || draft.objectId || !mapExtent.value || draft.width > 0) return
    const natural = await measureImage(buildCardThumbnailUrl(String(draft.imageUrl || '')))
    if (!editingImageOverlay.value || editingImageOverlay.value !== draft) return
    // Genuinely unavailable metadata: place a neutral square and say so, with
    // the aspect lock off so the author can enter the true proportions.
    imageOverlaySizeNotice.value = natural
      ? ''
      : "This image's dimensions couldn't be read, so it was placed as a square. Turn off \"Keep aspect ratio\" and set Width and Height to match the picture."
    if (!natural) draft.keepAspect = false
    const rect = initialOverlayRect(natural, mapExtent.value, { index: currentImageOverlayObjects.value.length })
    const anchor = pendingOverlayAnchor.value
    Object.assign(draft, anchor ? centerRectAt(anchor, rect, mapExtent.value) : rect)
  }
)

async function removeImageOverlay() {
  const id = String(editingImageOverlay.value?.objectId || '')
  if (!id) return
  await syncCurrentImageOverlayObjects(currentImageOverlayObjects.value.filter((o) => String(o.objectId) !== id))
  if (String(selectedOverlayId.value || '') === id) selectedOverlayId.value = null
  closeImageOverlayEditor()
}

function fitEditingOverlayToMap() {
  const draft = editingImageOverlay.value
  if (!draft || !mapExtent.value) return
  const rect = draft.width > 0 && draft.height > 0
    ? fitOverlayRectToExtent({ width: draft.width, height: draft.height }, mapExtent.value)
    : fitOverlayRectToExtent(null, mapExtent.value)
  Object.assign(draft, rect)
}

async function duplicateImageOverlay() {
  const draft = editingImageOverlay.value
  const source = draft ? currentImageOverlayObjects.value.find((o) => String(o.objectId) === String(draft.objectId)) : null
  if (!draft || !source || !currentMapId.value || !mapExtent.value) return

  const rect = overlayRectFromGeometry(source.geometry as any, mapExtent.value)
  if (!rect) return
  const step = Math.min(mapExtent.value.width, mapExtent.value.height) * 0.03
  const moved = translateOverlayRect(rect, step, step)
  const copyDraft = {
    ...imageOverlayObjectToDraft(source),
    objectId: generateOverlayObjectId(),
    name: `${draft.name || 'Image Overlay'} copy`,
    ...moved,
  }
  const built = buildImageOverlayObjectFromDraft(copyDraft, null)
  // A duplicate stays in its source's layer (the Move-to-layer control
  // relocates it afterwards).
  const sourceLayer = placementsByMapId.value[currentMapId.value]?.[String(source.objectId)]?.layerId
  if (sourceLayer) explicitCreateLayer.set(built.objectId, sourceLayer)

  savingImageOverlay.value = true
  try {
    await syncCurrentImageOverlayObjects([...currentImageOverlayObjects.value, built as LayerObject])
    selectedOverlayId.value = built.objectId
    closeImageOverlayEditor('select')
  } catch (error) {
    console.error('Failed to duplicate overlay', error)
    imageOverlaySaveError.value = 'Failed to duplicate. Try again.'
  } finally {
    savingImageOverlay.value = false
  }
}

async function saveImageOverlay() {
  if (!editingImageOverlay.value || !currentMapId.value) return

  const draft = editingImageOverlay.value
  const imageUrl = String(draft.imageUrl || '').trim()
  if (!imageUrl || !String(draft.imageFileId || '').trim()) {
    imageOverlaySaveError.value = 'Choose an image from the media gallery for the overlay.'
    return
  }

  const isNew = !String(draft.objectId || '')
  if (isNew && !ensureDestination('image-overlays')) {
    imageOverlaySaveError.value = stackNotice.value
    return
  }
  if (!(Number(draft.width) > 0) || !(Number(draft.height) > 0)) {
    imageOverlaySaveError.value = 'Wait for the image to finish loading, or set a width and height.'
    return
  }

  imageOverlaySaveError.value = ''

  savingImageOverlay.value = true
  try {
    const existing = isNew
      ? null
      : currentImageOverlayObjects.value.find((o) => String(o.objectId) === String(draft.objectId)) || null
    const overlayObject = buildImageOverlayObjectFromDraft(
      { ...draft, objectId: isNew ? generateOverlayObjectId() : draft.objectId },
      existing
    ) as LayerObject

    await syncCurrentImageOverlayObjects(
      existing
        ? currentImageOverlayObjects.value.map((o) => (o.objectId === existing.objectId ? overlayObject : o))
        : [...currentImageOverlayObjects.value, overlayObject]
    )
    selectedOverlayId.value = overlayObject.objectId
    closeImageOverlayEditor()
  } catch (error) {
    console.error('Failed to save overlay', error)
    imageOverlaySaveError.value = error instanceof Error && error.message.includes('locked')
      ? error.message
      : 'Failed to save the overlay. Try again.'
  } finally {
    savingImageOverlay.value = false
  }
}

const loadingPins = ref(false)

async function fetchPins() {
  if (!activeMap.value?.id) return

  loadingPins.value = true
  try {
    const result = await $fetch(`/api/map-pins?mapId=${activeMap.value.id}`)
    pins.value = (result as any[]) || []
  } catch (e) {
    console.error('Failed to load pins', e)
  } finally {
    loadingPins.value = false
  }
}

watch(
  () => activeMap.value?.id,
  (id) => {
    if (!id) return
    fetchPins()
  },
  { immediate: true }
)

watch(
  () => activeMap.value?.id,
  (id) => {
    if (!id) return
    layerStack.load()
    loadSceneLayerObjectsForMap(String(id))
  },
  { immediate: true }
)

// Player World Map pass -- live updates. A broadcast (or reconnect/
// tab-focus catch-up) from server/api/worlds/[id]/maps/stream.get.ts
// never carries any map/layer/pin content of its own (see
// server/utils/map-realtime-bridge.ts's header) -- it only means
// "something visibility-relevant changed in this World, go re-fetch
// through the routes you already call." `loadMaps()` is always re-run
// first: `activeMap` (and therefore `currentMapId`/`mapImageUrl`) is a
// computed over `maps.value`, so if the viewer's current map just became
// unreadable, it naturally drops out and the empty state (or whichever
// OTHER map `activeMap`'s own fallback picks) takes over -- and if a map
// the viewer was missing just became readable while they sat on the empty
// state, it naturally reappears -- entirely through this page's EXISTING
// reactive fallback chain, with no extra "clear the current map" step
// needed here. Only when the resolved map id is UNCHANGED do the
// pins/layer-objects fetches below need to run explicitly: a map id
// CHANGE already triggers the two `watch(() => activeMap.value?.id, ...)`
// blocks above on its own, so re-running them here too would just be a
// redundant second fetch. Nothing here ever touches Leaflet or any pan/
// zoom state directly -- `WorldMapLeaflet`'s own `:key` is keyed on
// `mapImageUrl`, which cannot change for a map whose id didn't change, so
// the renderer is never remounted by this handler.
async function handleMapVisibilityStreamEvent(streamEvent: MapVisibilityStreamEvent) {
  // Activations are handled by the workspace layout (useWorldActivation), not here.
  if (streamEvent.reason === 'activation') return
  if (streamEvent.reason === 'access-lost') {
    // Membership removed or session ended: clear the roster now and let the
    // floating windows re-check (and close) without waiting for their timer.
    encounterTracker.reset()
    void windowHost.value?.recheckAccess()
    return
  }
  if (streamEvent.reason === 'broadcast' && streamEvent.scope === 'encounters') {
    encounterTracker.onSignal('encounters', 'broadcast')
    return
  }
  if (streamEvent.reason === 'catch-up') encounterTracker.onSignal('encounters', 'catch-up')
  if (streamEvent.reason === 'broadcast' && streamEvent.scope === 'tokens') encounterTracker.onSignal('tokens', 'broadcast')
  if (streamEvent.reason === 'broadcast' && streamEvent.scope === 'tokens') {
    await mapTokens.load()
    return
  }
  if (streamEvent.reason === 'broadcast' && streamEvent.scope === 'area-templates') {
    await areaTemplates.load()
    return
  }
  void mapTokens.load()
  // Layer visibility, lock and stack changes change what overlays this viewer may see.
  void areaTemplates.load()
  if (streamEvent.reason === 'catch-up') void mapTokens.loadRail()

  // Map Pin Configuration pass -- 'pin-settings' is a World-scoped catalog
  // (Pin Types/Marker Styles/Colors), unlike 'map'/'layer-objects'/'pins'
  // which are all scoped to the ACTIVE map. Deliberately handled here,
  // independent of the mapId-based plan below, rather than folded into
  // resolveMapVisibilityRefetchPlan: that function's own "skip refetching
  // when the active map just changed" short-circuit would otherwise
  // incorrectly skip a catalog refresh too, even though which map is
  // active has nothing to do with this World's own pin catalog.
  if (streamEvent.reason === 'catch-up' || streamEvent.scope === 'pin-settings') {
    await loadMapPinSettings()
  }

  const idBefore = activeMap.value?.id ? String(activeMap.value.id) : ''
  await loadMaps()
  const idAfter = activeMap.value?.id ? String(activeMap.value.id) : ''

  const mapScopedEventScope =
    streamEvent.reason === 'broadcast' && streamEvent.scope !== 'pin-settings' ? streamEvent.scope : undefined

  const plan = resolveMapVisibilityRefetchPlan({
    mapIdBefore: idBefore,
    mapIdAfter: idAfter,
    reason: streamEvent.reason,
    scope: mapScopedEventScope
  })
  if (!plan) return

  // Stack first: placement (which layer each object is in) comes with the
  // object/pin fetches below, but the layer list/order/lock/opacity is its own
  // read -- done on every structural or object refresh so they agree.
  if (plan.refreshLayerObjects || plan.refreshPins) await layerStack.load()
  if (plan.refreshLayerObjects) await loadSceneLayerObjectsForMap(idAfter)
  if (plan.refreshPins) await fetchPins()
  reconcileSelectionAfterStructuralChange()
}

// A refreshed stack/objects may mean the object you had selected was deleted,
// or moved into a layer you cannot see or edit, by someone else. Never leave
// an editor open on a ghost, and say what happened.
function reconcileSelectionAfterStructuralChange() {
  const checks: Array<[string, string | null, boolean, () => void]> = [
    ['pin', selectedPinId.value, pins.value.some((p) => String(p.id) === String(selectedPinId.value)), () => { selectedPinId.value = null }],
    ['road', selectedRoadId.value, currentRoadObjects.value.some((o) => String(o.objectId) === String(selectedRoadId.value)), () => closeRoadEditor()],
    ['label', selectedLabelId.value, currentLabelObjects.value.some((o) => String(o.objectId) === String(selectedLabelId.value)), () => closeLabelEditor()],
    ['overlay', selectedOverlayId.value, currentImageOverlayObjects.value.some((o) => String(o.objectId) === String(selectedOverlayId.value)), () => { selectedOverlayId.value = null; closeImageOverlayEditor() }],
  ]

  for (const [kind, id, exists, clear] of checks) {
    if (id && !exists) {
      clear()
      stackNotice.value = `The ${kind} you had selected was deleted or moved out of view by someone else.`
    }
  }
}

useWorldMapVisibilityStream(worldId, handleMapVisibilityStreamEvent)

function selectPin(id: string, options?: { force?: boolean }) {
  selectedPinId.value = options?.force ? id : (selectedPinId.value === id ? null : id)
  if (selectedPinId.value) {
    selectedRoadId.value = null
    searchSelectedEntity.value = null
    closeLabelEditor()
  }
}

function selectRoad(id: string, options?: { force?: boolean }) {
  if (mode.value !== 'build' || (activeBuildTool.value !== 'select' && activeBuildTool.value !== 'move')) return
  selectedRoadId.value = options?.force ? id : (selectedRoadId.value === id ? null : id)
  if (selectedRoadId.value) {
    selectedPinId.value = null
    closeLabelEditor()
  }
}

const selectedPin = computed(() => pins.value.find((p) => p.id === selectedPinId.value) || null)

// ---- Tokens and the Party rail -------------------------------------------
// The inspector shows one thing: a token, a roster character, or a pin.
const selectedTokenId = ref('')
const railCharacterId = ref('')
const selectedToken = computed(() => mapTokens.tokens.value.find((token) => token.id === selectedTokenId.value) || null)

function clearTokenSelection() {
  selectedTokenId.value = ''
  railCharacterId.value = ''
}

function selectToken(id: string) {
  selectedPinId.value = null
  selectedRoadId.value = null
  searchSelectedEntity.value = null
  closeLabelEditor()
  railCharacterId.value = ''
  selectedTokenId.value = id
}

function tokenForCharacter(entityId: string) {
  return mapTokens.tokens.value.find((token) => token.sourceType === 'character' && token.source?.ref === entityId) || null
}

const placedCharacterIds = computed(() => mapTokens.tokens.value
  .filter((token) => token.sourceType === 'character' && token.source)
  .map((token) => token.source!.ref))

// Opens the character. Never moves the camera.
function openRosterCharacter(entityId: string) {
  selectedPinId.value = null
  selectedRoadId.value = null
  searchSelectedEntity.value = null
  closeLabelEditor()
  selectedTokenId.value = tokenForCharacter(entityId)?.id || ''
  railCharacterId.value = entityId
}

const inspectedCharacterId = computed(() => railCharacterId.value
  || (selectedToken.value?.sourceType === 'character' ? selectedToken.value.source?.ref || '' : ''))
const inspectedMember = computed(() => mapTokens.rail.value.members.find((member) => member.entityId === inspectedCharacterId.value) || null)

// The read-only character summary in the inspector (MapCharacterSummary). The
// SERVER decides who may see mechanics (the sheet read policy); this only
// chooses which character to ask about. Enemies keep their own panel.
const summaryCharacterId = computed(() => (selectedToken.value?.sourceType === 'enemy' ? '' : inspectedCharacterId.value))
const summaryStatus = ref('loading')
watch(summaryCharacterId, () => { summaryStatus.value = 'loading' })
// Conditions come from the encounter view the table already has open; there is
// no separate fetch for them.
const summaryConditions = computed(() => {
  const id = summaryCharacterId.value
  if (!id) return null
  const combatant = encounterTracker.view.value?.combatants?.find((item) => item.kind === 'character' && String(item.characterId) === id)
  return combatant ? combatant.conditions : null
})

function openInspectedCharacterSheet() {
  const id = inspectedCharacterId.value
  if (!id) return
  openEncounterSheet(id, selectedToken.value?.name || inspectedMember.value?.name || '')
}

// An Owner/GM looking at an enemy placement sees its full stat block, health
// and rolls (EnemyTokenPanel). Everyone else keeps the redacted token view.
const inspectedEnemyToken = computed(() => {
  const token = selectedToken.value
  return token && token.sourceType === 'enemy' && token.canManage ? token : null
})

function openInspectedEnemyInWindow() {
  const token = inspectedEnemyToken.value
  if (!token) return
  windowHost.value?.open({
    kind: 'enemy-statblock',
    key: `${currentMapId.value}:${token.id}`,
    subject: { mapId: currentMapId.value, tokenId: token.id },
    title: token.name
  })
}

const tokenContextEntity = computed(() => {
  const token = selectedToken.value
  const member = inspectedMember.value
  if (!token && !member) return null
  const source = token?.source
  const fullEnemy = Boolean(inspectedEnemyToken.value)
  return {
    resolved: true,
    id: token?.id || member!.entityId,
    title: token?.name || member!.name,
    displayType: (token?.sourceType ?? 'character') === 'enemy' ? 'Enemy' : 'Character',
    summary: fullEnemy ? '' : source?.summary || member?.summary || '',
    // The summary shows its own portrait once it has loaded.
    imageUrl: fullEnemy || summaryStatus.value === 'ready' ? '' : token?.artUrl || member?.imageUrl || '',
    detailLines: fullEnemy ? [] : source?.detailLines || [],
    tags: token?.visibility === 'private' ? ['Hidden from players'] : [],
  }
})

const inspectorLinks = computed(() => {
  const source = selectedToken.value?.source
  if (source) return { sheetUrl: source.sheetUrl, articleUrl: source.articleUrl }
  const id = inspectedMember.value?.entityId
  return id
    ? { sheetUrl: `/worlds/${worldId.value}/characters/${id}/sheet`, articleUrl: `/worlds/${worldId.value}/entities/${id}` }
    : { sheetUrl: '', articleUrl: '' }
})

type Placing = { sourceType: TokenSourceType; sourceRef: string; name: string }
const placing = ref<Placing | null>(null)
const showAddToken = ref(false)
const addTokenVisible = ref(false)
const mapRenderer = ref<{
  clientPointToMap: (x: number, y: number) => { x: number; y: number } | null
  workspaceCenter: () => { x: number; y: number } | null
} | null>(null)

async function placeToken(source: Placing, coords: { x: number; y: number }) {
  const result = await mapTokens.place({
    sourceType: source.sourceType,
    sourceRef: source.sourceRef,
    x: coords.x,
    y: coords.y,
    size: defaultTokenSizeForExtent(mapExtent.value),
    // The Layers panel's "new tokens go here" (the server honors it for the
    // Owner/GM only).
    layerId: layerStack.activeLayerByType.value.tokens,
    ...(source.sourceType === 'enemy' ? { visible: addTokenVisible.value } : {}),
  })
  if (result && layerStack.hiddenLayerIds.value.includes(result.token.layerId)) {
    mapTokens.notice.value = 'Placed, but you have that token layer hidden in Layers.'
  }
}

function onRosterDrop(payload: { entityId: string; clientX: number; clientY: number }) {
  const coords = mapRenderer.value?.clientPointToMap(payload.clientX, payload.clientY)
  const member = mapTokens.rail.value.members.find((item) => item.entityId === payload.entityId)
  if (coords && member) void placeToken({ sourceType: 'character', sourceRef: member.entityId, name: member.name }, coords)
}

function startPlacingInspected() {
  const member = inspectedMember.value
  if (!member) return
  placing.value = { sourceType: 'character', sourceRef: member.entityId, name: member.name }
  // On a narrow screen the inspector covers the whole map.
  if (window.matchMedia('(max-width: 767px)').matches) clearTokenSelection()
}

function closeAddToken() {
  showAddToken.value = false
  combatantAnchor.value = null
  if (placing.value?.sourceType === 'enemy') placing.value = null
}

// "Add Combatant…" from the map menu: the map point stays held, in map
// coordinates, while the enemy list is open.
const combatantAnchor = ref<{ x: number; y: number } | null>(null)

function chooseEnemy(enemy: { ref: string; name: string }) {
  const anchor = combatantAnchor.value
  if (!anchor) {
    placing.value = { sourceType: 'enemy', sourceRef: enemy.ref, name: enemy.name }
    return
  }
  closeAddToken()
  void placeToken({ sourceType: 'enemy', sourceRef: enemy.ref, name: enemy.name }, anchor)
}

async function removeSelectedToken() {
  const token = selectedToken.value
  if (!token) return
  clearTokenSelection()
  await mapTokens.remove(token.id)
}

function onPlacingKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') placing.value = null
}

// ---- Map context menu -------------------------------------------------------
// One menu for the empty map, map objects and Party portraits. The renderer
// reports WHERE and WHAT; lib/eldra/map-context-menu.ts decides what is offered;
// every action below calls the handler the visible tool already uses, so the
// server checks stay the only authorization. The list is a computed over live
// data, so a menu left open loses actions the moment the viewer loses them.
type ContextMenuState = {
  target: MapMenuTarget
  title: string
  clientX: number
  clientY: number
  mapId: string
  mode: 'play' | 'build'
  snap: { x: number; y: number; nodeRef?: string; junctionRef?: { roadId: string; endpoint: 'start' | 'end' } } | null
  // 'point': opened on the map at a coordinate. 'toolbar': the Add… list, which
  // carries no coordinate -- the viewer chooses where after picking.
  invocation: MapCreationInvocation
  // The visible Actions button: the point is only the view's centre, so a placement
  // from it asks the viewer to pick the spot instead.
  chooseSpot: boolean
}
const contextMenu = ref<ContextMenuState | null>(null)

function closeContextMenu() {
  contextMenu.value = null
}

function openContextMenu(target: MapMenuTarget, clientX: number, clientY: number, extra: { title?: string; snap?: ContextMenuState['snap']; invocation?: MapCreationInvocation; chooseSpot?: boolean } = {}) {
  closeOverlapChooser()
  contextMenu.value = {
    target,
    title: extra.title ?? (target.kind === 'map' ? 'Map' : target.name),
    clientX,
    clientY,
    mapId: currentMapId.value,
    mode: mode.value,
    snap: extra.snap ?? null,
    invocation: extra.invocation ?? 'point',
    chooseSpot: extra.chooseSpot === true,
  }
}

function openObjectMenu(candidate: { kind: 'pin' | 'label' | 'road' | 'overlay' | 'token' | 'area-template'; objectId: string; label: string }, clientX: number, clientY: number) {
  openContextMenu({ kind: candidate.kind, id: candidate.objectId, name: candidate.label }, clientX, clientY)
}

function onMapContextMenu(payload: {
  clientX: number
  clientY: number
  x: number
  y: number
  snap: ContextMenuState['snap']
  candidates: ContextCandidate[]
  source: 'pointer' | 'keyboard'
}) {
  if (!mapImageUrl.value) return
  const decision = resolveContextTarget(payload.candidates, mode.value)
  if (decision.decision === 'object') {
    openObjectMenu(decision.candidate, payload.clientX, payload.clientY)
  } else if (decision.decision === 'choose') {
    // Stacked objects: the viewer picks which one this is about.
    closeContextMenu()
    overlapChooserCandidates.value = decision.candidates
    overlapChooserPosition.value = { x: payload.clientX, y: payload.clientY }
    overlapChooserForMenu.value = { source: payload.source }
  } else {
    // A keyboard-opened menu has no clicked spot, only the view's centre.
    openContextMenu({ kind: 'map', x: payload.x, y: payload.y }, payload.clientX, payload.clientY, { snap: payload.snap, chooseSpot: payload.source === 'keyboard', ...(payload.source === 'keyboard' ? { title: 'Map · centre of view' } : {}) })
  }
}

function onRailMenu(payload: { entityId: string; clientX: number; clientY: number }) {
  const member = mapTokens.rail.value.members.find((item) => item.entityId === payload.entityId)
  if (!member) return
  openContextMenu({ kind: 'portrait', id: member.entityId, name: member.name }, payload.clientX, payload.clientY)
}

const menuLocatableMembers = computed(() => mapTokens.rail.value.members.filter((member) => placedCharacterIds.value.includes(member.entityId)))

// The one Measure tool: personal two-point ruler + the map's scale setup
// (app/composables/useMapMeasure.ts). Local to this viewer: nothing it draws is
// saved, broadcast or part of the scene. Setting the scale needs the map-edit
// capability (in either mode); the endpoint enforces it again.
const canEditScale = computed(() => canEditWorldMaps(world.value?.capabilities))

// Whatever else owns the map's clicks lets go before a measuring tool starts.
function prepareMeasureTool() {
  placing.value = null
  cancelAreaFlow()
  closeAddToken()   // shares the left tool-panel slot
  closeContextMenu()
  closeOverlapChooser()
  if (mode.value === 'build' && activeBuildTool.value !== 'select') setActiveBuildTool('select')
}

const measure = reactive(useMapMeasure({
  mapId: currentMapId,
  worldId,
  scale: computed(() => (activeMap.value?.scale as MapScale | null) ?? null),
  extent: mapExtent,
  canEditScale,
  reloadMaps: loadMaps,
  prepare: prepareMeasureTool,
  overlayOpen: () => Boolean(contextMenu.value) || Boolean(document.querySelector('[role="dialog"][data-state="open"], [aria-modal="true"]:not([aria-label="World navigation"])'))
}))

// Another tool taking over the map ends the measuring tool. (Choosing Select or
// Move closes it from setActiveBuildTool itself, which also covers "Select" when
// Select is already the active tool.)
watch(activeBuildTool, (tool) => { if (tool !== 'select' && measure.open) measure.closeTool() })
watch(placing, (source) => { if (source && measure.open) measure.closeTool() })

// Measuring owns the map's clicks, so object selection from the keyboard is ignored meanwhile.
function unlessMeasuring<A extends unknown[]>(fn: (...args: A) => void) {
  return (...args: A) => { if (!measure.measureMode) fn(...args) }
}

// Defined ONCE here and bound by name in the template. An inline
// `@select-pin="unlessMeasuring(selectPin)"` compiles to `$event =>
// unlessMeasuring(selectPin)`, which builds the guard and never calls it -- that
// silently disabled all left-click selection.
const guardedSelectPin = unlessMeasuring(selectPin)
const guardedSelectRoad = unlessMeasuring(selectRoad)
const guardedSelectLabel = unlessMeasuring(selectLabel)
const guardedSelectOverlay = unlessMeasuring(selectOverlay)
const guardedSelectToken = unlessMeasuring(selectToken)

// ---- Quick Overlays (Area Templates) -------------------------------------------
// Shared circles/rectangles that mark a spell or other effect. Sized in real-world
// units from the map's saved scale (so they always agree with Measure); never
// tokens, never uploaded image overlays, and they enforce nothing. See
// .github/docs/architecture/area-templates.md. Every action here is a convenience:
// the area-templates endpoints decide who may see and change what.
const areaScaleStatus = computed(() => resolveScaleStatus((activeMap.value?.scale as MapScale | null) ?? null, mapExtent.value))
const areaScale = computed<MapScale | null>(() => (areaScaleStatus.value.state === 'ok' ? areaScaleStatus.value.scale : null))
const areaScaleReason = computed(() => {
  if (areaScaleStatus.value.state === 'stale') return 'The map image changed size. The scale must be set again first.'
  return canEditScale.value ? 'Set the map\'s scale first (Measure → Set scale).' : 'The GM hasn\'t set this map\'s scale.'
})

const selectedAreaTemplateId = ref('')
const selectedAreaTemplate = computed(() => areaTemplates.templates.value.find((item) => item.id === selectedAreaTemplateId.value) || null)
type AreaEditorState = { mode: 'create' | 'edit'; shape: AreaTemplateShape; point: { x: number; y: number }; id?: string; initial?: Partial<AreaEditorValue> }
const areaEditor = ref<AreaEditorState | null>(null)
const areaDraftValue = ref<AreaEditorValue | null>(null)
// A shape chosen from the toolbar / Actions: the next map click picks its centre.
const areaPicking = ref<AreaTemplateShape | null>(null)
const areaSaving = ref(false)
const areaError = ref('')

function cancelAreaFlow() {
  areaEditor.value = null
  areaDraftValue.value = null
  areaPicking.value = null
  areaError.value = ''
  areaSaving.value = false
}

function selectAreaTemplate(id: string) {
  if (measure.measureMode) return
  selectedPinId.value = null
  selectedRoadId.value = null
  selectedLabelId.value = null
  selectedOverlayId.value = null
  clearTokenSelection()
  selectedAreaTemplateId.value = id
}

// The editor's unsaved preview, shaped like a rendered template. It replaces the
// saved template it is editing (same id) so the map shows what Save would store.
const areaDraft = computed<AreaRenderItem | null>(() => {
  const editor = areaEditor.value
  const value = areaDraftValue.value
  if (!editor || !value) return null
  const existing = editor.id ? areaTemplates.templates.value.find((item) => item.id === editor.id) : null
  const layers = scene.value.layers
  let layerId = existing?.layerId ?? ''
  if (!layerId) for (let i = layers.length - 1; i >= 0; i--) if (layers[i]!.contentType === 'effects') { layerId = layers[i]!.id; break }
  return {
    id: editor.id ?? '__draft__',
    layerId,
    stackRank: Math.max(0, layers.findIndex((layer) => layer.id === layerId)),
    order: Number.MAX_SAFE_INTEGER,
    locked: false,
    shape: value.shape,
    label: value.labelText,
    x: value.x,
    y: value.y,
    radiusMeters: value.radiusMeters,
    widthMeters: value.widthMeters,
    heightMeters: value.heightMeters,
    displayUnit: value.displayUnit,
    color: value.color,
    fillOpacity: value.fillOpacity,
    visibility: value.visibility,
    canManage: false,
    draft: true,
  }
})

// `point` = start exactly there (right-click: the clicked coordinate, kept even if
// the map moves while the editor is open). null = the viewer chooses the spot.
function startQuickOverlay(shape: AreaTemplateShape, point: { x: number; y: number } | null) {
  if (!areaScale.value) return menuNotice(areaScaleReason.value)
  // Whatever else owns the map's clicks lets go first.
  if (measure.open) measure.closeTool()
  placing.value = null
  cancelAreaFlow()
  if (mode.value === 'build' && activeBuildTool.value !== 'select') setActiveBuildTool('select')
  if (point) areaEditor.value = { mode: 'create', shape, point: { x: point.x, y: point.y } }
  else areaPicking.value = shape
}

function onAreaPickPoint(point: { x: number; y: number }) {
  const shape = areaPicking.value
  areaPicking.value = null
  if (shape) areaEditor.value = { mode: 'create', shape, point: { x: point.x, y: point.y } }
}

function editAreaTemplate(id: string) {
  const template = areaTemplates.templates.value.find((item) => item.id === id)
  if (!template || !template.canManage) return
  if (!areaScale.value) return menuNotice(areaScaleReason.value)
  if (measure.open) measure.closeTool()
  cancelAreaFlow()
  selectAreaTemplate(id)
  areaEditor.value = {
    mode: 'edit',
    shape: template.shape,
    point: { x: template.x, y: template.y },
    id,
    initial: {
      labelText: template.label,
      displayUnit: template.displayUnit,
      color: template.color,
      fillOpacity: template.fillOpacity,
      visibility: template.visibility,
      radiusMeters: template.radiusMeters,
      widthMeters: template.widthMeters,
      heightMeters: template.heightMeters,
    },
  }
}

async function saveAreaEditor(value: AreaEditorValue) {
  const editor = areaEditor.value
  if (!editor || areaSaving.value) return
  areaSaving.value = true
  areaError.value = ''
  const result = editor.mode === 'edit' && editor.id
    ? await areaTemplates.update(editor.id, {
        x: value.x, y: value.y, radiusMeters: value.radiusMeters, widthMeters: value.widthMeters, heightMeters: value.heightMeters,
        labelText: value.labelText, displayUnit: value.displayUnit, color: value.color, fillOpacity: value.fillOpacity, visibility: value.visibility,
      })
    : await areaTemplates.create(value)
  areaSaving.value = false
  if (!result) {
    // Stay open with the reason; the saved state was re-read, nothing half-applied.
    areaError.value = areaTemplates.notice.value || 'The overlay could not be saved.'
    areaTemplates.notice.value = ''
    return
  }
  const savedId = 'template' in result ? (result.template as { id: string }).id : editor.id
  cancelAreaFlow()
  if (savedId) selectedAreaTemplateId.value = savedId
}

function onAreaTemplateChange(id: string, change: AreaChange) {
  void areaTemplates.update(id, change)
}

function removeAreaTemplate(id: string) {
  if (selectedAreaTemplateId.value === id) selectedAreaTemplateId.value = ''
  if (areaEditor.value?.id === id) cancelAreaFlow()
  void areaTemplates.remove(id)
}

// An overlay another person removed (or hid from this viewer) while it was selected.
watch(selectedAreaTemplate, (template) => {
  if (!template && selectedAreaTemplateId.value) {
    selectedAreaTemplateId.value = ''
    if (areaEditor.value?.mode === 'edit') {
      cancelAreaFlow()
      mapTokens.notice.value = 'The overlay you had open was removed or hidden.'
    }
  }
})
// A refused or failed change is explained in the same banner tokens use.
watch(areaTemplates.notice, (message) => {
  if (message && !areaEditor.value) mapTokens.notice.value = message
})

// Escape cancels choosing a spot, then the editor; a drag in progress cancels itself first.
function onAreaKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented) return
  if (areaPicking.value) {
    areaPicking.value = null
    event.preventDefault()
  } else if (areaEditor.value) {
    cancelAreaFlow()
    event.preventDefault()
  } else if (selectedAreaTemplateId.value && !(event.target as HTMLElement | null)?.closest?.('input, textarea, select, [role="dialog"]')) {
    selectedAreaTemplateId.value = ''
  }
}
watch(activeBuildTool, (tool) => { if (tool !== 'select' && (areaEditor.value || areaPicking.value)) cancelAreaFlow() })

const menuFacts = computed<MapMenuFacts>(() => {
  const rail = mapTokens.rail.value
  const menu = contextMenu.value
  const facts: MapMenuFacts = {
    mode: mode.value,
    isManager: isWorldManager.value,
    placeableCharacters: rail.members.filter((member) => member.canPlace).length,
    needsPartyChoice: rail.contexts.length > 1 && !rail.selectedKey,
    locatableCharacters: menuLocatableMembers.value.length,
    roadDrafting: roadDraftVertices.value.length > 0,
    measuring: measure.open && measure.hasUsableScale,
    quickOverlay: areaScale.value ? { available: true } : { available: false, reason: areaScaleReason.value },
  }
  if (menu?.target.kind === 'area-template') {
    const id = menu.target.id
    const template = areaTemplates.templates.value.find((item) => item.id === id)
    if (template) facts.areaTemplate = { canManage: template.canManage, visibility: template.visibility }
  }
  if (menu?.target.kind === 'pin') {
    const id = menu.target.id
    const pin = pins.value.find((item) => String(item.id) === id)
    if (pin) {
      const audience = effectivePinAudience(pin)
      facts.pin = { canManage: canManageVisibility.value, revealed: audience.mode === 'world' || audience.mode === 'inherit' }
    }
  }
  if (menu?.target.kind === 'token') {
    const id = menu.target.id
    const token = mapTokens.tokens.value.find((item) => item.id === id)
    if (token) {
      facts.token = {
        canMove: token.canMove,
        canManage: token.canManage,
        visibility: token.visibility,
        hasSheet: Boolean(token.source?.sheetUrl),
        hasArticle: Boolean(token.source?.articleUrl),
        // Encounter-private: only an Owner/GM, only for an enemy placement.
        hasStatBlock: token.sourceType === 'enemy' && token.canManage,
        canAddToEncounter: token.canManage,
        // The floating sheet is a working companion, so it is offered only to a
        // viewer who may edit this character's sheet (owner or manager). Reading
        // someone else's sheet stays with "Open Sheet Page"; the sheet's own
        // routes still authorize every write regardless of this menu.
        hasCharacterSheet: token.sourceType === 'character' && Boolean(token.source) && token.source?.canEditSheet === true,
      }
    }
  }
  if (menu?.target.kind === 'portrait') {
    const id = menu.target.id
    const member = rail.members.find((item) => item.entityId === id)
    facts.portrait = {
      canPlace: Boolean(member?.canPlace),
      placed: placedCharacterIds.value.includes(id),
      hasCharacterSheet: Boolean(member?.canPlace),
      // Owner/GM only (the roster carries the owner for no one else).
      ...(rail.isManager
        ? { manager: { recipientName: member?.owner?.displayName ?? null, ...(member?.owner ? {} : { messageUnavailable: 'No Player owns this character yet.' }) } }
        : {})
    }
  }
  return facts
})

function menuTargetExists(target: MapMenuTarget): boolean {
  const id = 'id' in target ? target.id : ''
  switch (target.kind) {
    case 'map': return true
    case 'token': return mapTokens.tokens.value.some((token) => token.id === id)
    case 'pin': return pins.value.some((pin) => String(pin.id) === id)
    case 'label': return currentLabelObjects.value.some((object) => String(object.objectId) === id)
    case 'road': return currentRoadObjects.value.some((object) => String(object.objectId) === id)
    case 'overlay': return currentImageOverlayObjects.value.some((object) => String(object.objectId) === id)
    case 'portrait': return mapTokens.rail.value.members.some((member) => member.entityId === id)
    case 'area-template': return areaTemplates.templates.value.some((item) => item.id === id)
  }
}

// What this menu may offer RIGHT NOW. Another map, another mode, a vanished
// target or a changed permission all shrink it, down to nothing.
const menuState = computed(() => {
  const menu = contextMenu.value
  if (!menu) return null
  const stale = menu.mapId !== currentMapId.value || menu.mode !== mode.value || !menuTargetExists(menu.target)
  return { menu, actions: stale ? [] : mapMenuActions(menu.target, menuFacts.value, menu.invocation), stale }
})

const menuPickers = computed<Record<string, MapMenuPicker>>(() => ({
  'add-quick-overlay': {
    title: 'Quick Overlay',
    emptyText: '',
    items: [{ id: 'circle', label: 'Circle', hint: 'radius' }, { id: 'rectangle', label: 'Rectangle', hint: 'width × height' }],
  },
  'locate-player': {
    title: 'Locate Player',
    emptyText: 'No one is placed on this map.',
    items: menuLocatableMembers.value.map((member) => ({ id: member.entityId, label: member.name })),
  },
  'place-character': {
    title: 'Place Character',
    emptyText: 'No character can be placed.',
    items: mapTokens.rail.value.members
      .filter((member) => member.canPlace)
      .map((member) => ({ id: member.entityId, label: member.name, hint: placedCharacterIds.value.includes(member.entityId) ? 'On map' : '' })),
  },
}))

function menuNotice(message: string) {
  mapTokens.notice.value = message
}

// The one place a creation action runs, for the right-click menu (with the
// clicked coordinate) and the toolbar's Add… (without one). Both reuse the
// existing tools, editors and handlers; nothing is written here -- saving still
// goes through the editors and endpoints, which resolve the destination layer
// (ensureDestination) and refuse a locked or incompatible one.
function startCreation(id: MapCreationActionId, point: { x: number; y: number } | null, snap: ContextMenuState['snap'] = null) {
  if (mode.value !== 'build') return
  const plan = planCreation(id, point)
  switch (plan.tool) {
    case 'image-overlay':
      // Opens the media picker; with a point, the new overlay is centred there
      // once its picture is known, otherwise it gets the editor's default spot.
      openImageOverlayEditor()
      pendingOverlayAnchor.value = plan.point
      return
    case 'pin':
      setActiveBuildTool('pin')
      if (plan.point) openNewPinEditor(plan.point)
      return
    case 'text':
      setActiveBuildTool('text')
      if (plan.point) openNewLabelDraft(plan.point)
      return
    case 'road':
      // Already drawing: keep the draft (switching to the same tool is a no-op).
      setActiveBuildTool('road')
      if (plan.point) onRoadMapClick(snap ?? plan.point)
      return
  }
}

// Runs a menu action after re-checking it against live data.
function runMenuAction(id: MapMenuActionId, itemId = '') {
  const state = menuState.value
  if (!state) return
  const { menu } = state
  const offered = state.actions.find((action) => action.id === id && !action.disabledReason)
  // The facts this menu was offered with; closing it drops the target they describe.
  const factsAtOpen = menuFacts.value
  closeContextMenu()
  if (!offered) {
    menuNotice('That action is no longer available.')
    return
  }
  const target = menu.target
  const point = target.kind === 'map' && menu.invocation === 'point' ? { x: target.x, y: target.y } : null

  switch (id) {
    case 'add-combatant':
      // The token picker is the Add tool panel. From a right-click it places at
      // the clicked point; from the ribbon the viewer picks the spot afterwards.
      claimToolPanel('add', { toggle: false })
      placing.value = null
      combatantAnchor.value = point
      showAddToken.value = true
      return
    case 'place-character': {
      const member = mapTokens.rail.value.members.find((item) => item.entityId === itemId && item.canPlace)
      if (!member) return menuNotice('That character can no longer be placed.')
      if (point) {
        void placeToken({ sourceType: 'character', sourceRef: member.entityId, name: member.name }, point)
        return
      }
      // Ribbon Add…: choose the spot with the existing placement tool.
      placing.value = { sourceType: 'character', sourceRef: member.entityId, name: member.name }
      if (window.matchMedia('(max-width: 767px)').matches) clearTokenSelection()
      return
    }
    case 'locate-player':
    case 'locate':
      void locateCharacter(id === 'locate' && 'id' in target ? target.id : itemId)
      return
    case 'measure':
      guardToolSwitch({ tool: 'select', endsAreaFlow: true }, () => {
        claimToolPanel('measure', { toggle: false })
        measure.openTool(point)
      })
      return
    case 'add-quick-overlay': {
      const shape = itemId === 'circle' || itemId === 'rectangle' ? itemId : null
      if (!shape) return
      guardToolSwitch({ tool: 'select', endsAreaFlow: true, endsMeasure: true }, () => startQuickOverlay(shape, menu.chooseSpot ? null : point))
      return
    }
    case 'edit-area':
      if (target.kind === 'area-template') editAreaTemplate(target.id)
      return
    case 'toggle-area-visibility': {
      if (target.kind !== 'area-template') return
      const template = areaTemplates.templates.value.find((item) => item.id === target.id)
      if (template) void areaTemplates.update(template.id, { visibility: template.visibility === 'world' ? 'private' : 'world' })
      return
    }
    case 'remove-area':
      if (target.kind === 'area-template') removeAreaTemplate(target.id)
      return
    case 'toggle-pin-visibility': {
      if (target.kind !== 'pin') return
      const pin = pins.value.find((item) => String(item.id) === target.id)
      if (!pin) return
      const revealed = factsAtOpen.pin?.revealed === true
      // Reveal follows the pin's saved linked-reveal setting; Hide is the pin only.
      void requestPinAudience(String(pin.id), revealed ? { mode: 'gm-only' } : { mode: 'world' })
      return
    }
    case 'add-pin':
    case 'add-label':
    case 'add-overlay':
    case 'road':
      guardToolSwitch({ tool: planCreation(id, point).tool, endsAreaFlow: true, endsMeasure: true }, () => startCreation(id, point, menu.snap))
      return
    case 'inspect':
      if (target.kind === 'token') selectToken(target.id)
      else if (target.kind === 'portrait') openRosterCharacter(target.id)
      else if (target.kind === 'pin') selectPin(target.id, { force: true })
      else if (target.kind === 'area-template') selectAreaTemplate(target.id)
      return
    case 'edit':
    case 'move': {
      if (target.kind === 'map' || target.kind === 'portrait' || target.kind === 'token' || target.kind === 'area-template') return
      setActiveBuildTool(id === 'move' ? 'move' : 'select')
      const contentType = (Object.keys(FOCUS_KIND_BY_CONTENT_TYPE) as LayerContentType[]).find((type) => FOCUS_KIND_BY_CONTENT_TYPE[type] === target.kind)
      if (contentType) selectBuildObject(contentType, target.id)
      // A pin's own Edit lives on its selected-pin card; open that editor
      // directly (the card's Edit button does the same).
      if (id === 'edit' && target.kind === 'pin') {
        void nextTick(() => { if (selectedPin.value && String(selectedPin.value.id) === target.id) editPin(selectedPin.value) })
      }
      return
    }
    case 'open-statblock': {
      if (target.kind !== 'token') return
      const token = mapTokens.tokens.value.find((item) => item.id === target.id)
      if (!token || token.sourceType !== 'enemy' || !token.canManage) return
      windowHost.value?.open({
        kind: 'enemy-statblock',
        key: `${currentMapId.value}:${token.id}`,
        subject: { mapId: currentMapId.value, tokenId: token.id },
        title: token.name
      })
      return
    }
    case 'open-encounter':
      void openEncounter()
      return
    case 'bring-players':
      openBringPlayers()
      return
    case 'add-to-encounter': {
      if (target.kind !== 'token') return
      openEncounterRoster()
      void encounterTracker.addTokenToSelected(target.id)
      return
    }
    case 'open-character-sheet': {
      if (target.kind !== 'token' && target.kind !== 'portrait') return
      const characterId = target.kind === 'token'
        ? mapTokens.tokens.value.find((item) => item.id === target.id && item.sourceType === 'character')?.source?.ref
        : mapTokens.rail.value.members.find((item) => item.entityId === target.id)?.entityId
      if (!characterId) return menuNotice('That character is no longer available.')
      windowHost.value?.open({
        kind: 'character-sheet',
        key: characterId,
        subject: { characterId },
        title: target.name || 'Character Sheet',
        size: { width: 440, height: 640 }
      })
      return
    }
    case 'open-sheet':
    case 'read-more': {
      if (target.kind !== 'token') return
      const source = mapTokens.tokens.value.find((token) => token.id === target.id)?.source
      const url = id === 'open-sheet' ? source?.sheetUrl : source?.articleUrl
      if (url) void navigateTo(url)
      return
    }
    case 'toggle-visibility': {
      if (target.kind !== 'token') return
      const token = mapTokens.tokens.value.find((item) => item.id === target.id)
      if (token) void mapTokens.update(token.id, { visibility: token.visibility === 'world' ? 'private' : 'world' })
      return
    }
    case 'remove-token':
      if (target.kind !== 'token') return
      if (selectedTokenId.value === target.id) clearTokenSelection()
      void mapTokens.remove(target.id)
      return
    case 'send-message':
      if (target.kind === 'portrait') void messageCharacterOwner(target.id, target.name)
      return
    case 'grant-rewards':
      // The character is captured here, before the menu's own state is gone.
      if (target.kind === 'portrait') grantTarget.value = { entityId: target.id, name: target.name }
      return
    case 'place-portrait': {
      if (target.kind !== 'portrait') return
      placing.value = { sourceType: 'character', sourceRef: target.id, name: target.name }
      if (window.matchMedia('(max-width: 767px)').matches) clearTokenSelection()
      return
    }
  }
}

// ---- Party portrait manager shortcuts ---------------------------------------
// "Send Message…" opens the existing private chat with the character's current
// owner; "Grant Items or Currency…" opens the existing grant workflow. Neither
// owns any state beyond which character was chosen. The roster is re-read first
// so ownership is current, chat's own overview decides who may be messaged, and
// the grant endpoint re-checks the grant capability.
const worldChat = useWorldChat()
const grantTarget = ref<{ entityId: string, name: string } | null>(null)

async function messageCharacterOwner(characterId: string, characterName: string) {
  await mapTokens.loadRail()
  const owner = mapTokens.rail.value.members.find((member) => member.entityId === characterId)?.owner
  if (!owner) return menuNotice(`No Player owns ${characterName} yet, so there is no one to message.`)
  const opened = await worldChat.openDirect(owner.accountId)
  menuNotice(opened
    ? `Private message to ${owner.displayName}, who plays ${characterName}. Nothing is sent until you press Send.`
    : `${owner.displayName}, who plays ${characterName}, cannot receive private messages in this World.`)
}

// Brings a character's token into view on THIS map. Camera only: it never
// places, moves or selects anything. Not finding one says only that nothing
// visible to this viewer exists -- a hidden placement looks the same.
let locateNoticeTimer: ReturnType<typeof setTimeout> | null = null

// Locate a combatant's token on THIS map. Only tokens this viewer can already
// see are in the list, so a hidden or other-map token is simply unavailable.
async function locateEncounterToken(tokenId: string) {
  await mapTokens.load()
  if (!mapTokens.tokens.value.some((token) => token.id === tokenId)) {
    menuNotice(LOCATE_UNAVAILABLE_MESSAGE)
    return
  }
  focusRequest.value = { kind: 'token', objectId: tokenId, nonce: ++focusNonce, highlight: true }
}

function openEncounterSheet(characterId: string, name: string) {
  windowHost.value?.open({
    kind: 'character-sheet',
    key: characterId,
    subject: { characterId },
    title: name || 'Character Sheet',
    size: { width: 440, height: 640 }
  })
}

function openEncounterStatblock(tokenId: string, name: string) {
  const token = mapTokens.tokens.value.find((item) => item.id === tokenId)
  if (!token || token.sourceType !== 'enemy' || !token.canManage) return
  windowHost.value?.open({
    kind: 'enemy-statblock',
    key: `${currentMapId.value}:${token.id}`,
    subject: { mapId: currentMapId.value, tokenId: token.id },
    title: name || token.name
  })
}

async function locateCharacter(entityId: string) {
  // Re-read what this viewer may see, so a deleted or newly hidden token is not located.
  await mapTokens.load()
  const located = resolveLocate(mapTokens.tokens.value, entityId, (layerId) => layerStack.isHiddenByMe(layerId))
  if (located.result === 'unavailable') {
    menuNotice(LOCATE_UNAVAILABLE_MESSAGE)
    if (locateNoticeTimer) clearTimeout(locateNoticeTimer)
    locateNoticeTimer = setTimeout(() => {
      if (mapTokens.notice.value === LOCATE_UNAVAILABLE_MESSAGE) mapTokens.notice.value = ''
    }, 4000)
    return
  }
  // The viewer's OWN hidden layer is theirs to undo. Anything hidden from them
  // by the GM never reaches this list at all.
  if (located.restoreLayerId) {
    layerStack.togglePersonalVisibility(located.restoreLayerId)
    const layer = layerStack.layers.value.find((item) => item.layerId === located.restoreLayerId)
    menuNotice(`Showing "${layer?.name || 'that layer'}" again. You had hidden it for yourself.`)
  } else if (mapTokens.notice.value === LOCATE_UNAVAILABLE_MESSAGE) {
    mapTokens.notice.value = ''
  }
  focusRequest.value = { kind: 'token', objectId: located.tokenId, nonce: ++focusNonce, highlight: true }
}

// Nothing a menu was opened for survives a change of map or mode.
watch([currentMapId, mode], closeContextMenu)
watch(() => menuState.value?.stale, (stale) => {
  if (stale) menuNotice('That is no longer available.')
})

// Ownership and Party changes send no nudge, so the roster and controls are
// also re-read periodically.
let tokenRefreshTimer: ReturnType<typeof setInterval> | null = null
onMounted(() => {
  mapTokens.loadRail()
  mapTokens.load()
  areaTemplates.load()
  window.addEventListener('keydown', onPlacingKeydown)
  window.addEventListener('keydown', onAreaKeydown)
  tokenRefreshTimer = setInterval(() => {
    if (document.visibilityState !== 'visible') return
    void mapTokens.load()
    void mapTokens.loadRail()
    void areaTemplates.load()
  }, 30000)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onPlacingKeydown)
  window.removeEventListener('keydown', onAreaKeydown)
  if (tokenRefreshTimer) clearInterval(tokenRefreshTimer)
})

watch(currentMapId, () => {
  clearTokenSelection()
  placing.value = null
  cancelAreaFlow()
  selectedAreaTemplateId.value = ''
  if (import.meta.client) {
    void mapTokens.load()
    void areaTemplates.load()
  }
})

watch([selectedPinId, selectedRoadId, selectedLabelId, selectedOverlayId], (ids) => {
  if (ids.some(Boolean)) clearTokenSelection()
})
watch([selectedPinId, selectedRoadId, selectedLabelId, selectedOverlayId, selectedTokenId], (ids) => {
  if (ids.some(Boolean)) selectedAreaTemplateId.value = ''
})

watch(selectedToken, (token) => {
  if (!token && selectedTokenId.value) {
    selectedTokenId.value = ''
    mapTokens.notice.value = 'The token you had selected was removed or hidden.'
  }
})

const inspectorOpen = computed(() => Boolean(
  tokenContextEntity.value
  || (selectedPin.value && mode.value === 'play')
  || searchSelectedEntity.value
))
// How far the rail must stand off the right edge to clear whatever is open.
const rightPanelWidth = computed(() => {
  if (showPinEditor.value || showImageOverlayEditor.value || selectedRoad.value || editingLabelDraft.value) return 420
  // On a phone the inspector is a bottom sheet (WorldEntityContextDrawer), so it
  // takes no width from the right edge.
  return inspectorOpen.value && !isPhone.value ? 380 : 0
})

const selectedPinReadMoreUrl = computed(() => {
  if (!selectedPin.value?.entity?.id) return null
  return `/worlds/${worldId.value}/entities/${selectedPin.value.entity.id}`
})

const selectedPinMapUrl = computed(() => {
  const key = mapUrlKey(selectedPin.value?.linkedMap)
  if (!key) return null
  return `/worlds/${worldId.value}?map=${encodeURIComponent(key)}`
})

const showPinEditor = ref(false)

// Theming Phase 3B-1: screen pixels covered by floating panels, so the
// renderer can let edge content pan out from under them and center the
// initial view in the visible area. The left inset is owned by the
// world-workspace layout (0 on mobile/non-full-bleed); the right inset is
// whichever right-hand panel is open here (widths match those panels).
// Only ever applied at `md`+, where the left inset is non-zero.
const worldMapInsetLeft = useState<number>('world-map-viewport-inset-left', () => 0)
const mapViewportInsets = computed(() => {
  const left = worldMapInsetLeft.value
  if (!left) return { left: 0, right: 0 }
  let right = 0
  if (showPinEditor.value || showImageOverlayEditor.value) right = 420
  else if ((selectedPin.value && mode.value === 'play') || selectedTokenId.value || railCharacterId.value) right = 380
  return { left, right }
})
const savingPin = ref(false)
const saveError = ref('')
const creatingEntity = ref(false)
const createEntityError = ref('')
const createEntitySuccess = ref('')
const editingPin = ref<any | null>(null)

const showLayerPanel = ref(false)

// ---- Map tool ribbon and the one-tool-panel rule -----------------------------
// Which controls a viewer gets comes from lib/eldra/map-tool-panels.ts, decided by
// the World's own capabilities -- never platform-admin status, and never by
// whether the Party roster happened to load (a failed roster read used to demote
// the GM to Player controls). This only shows and hides controls; the endpoints
// still decide what anyone may do.
//
// Owner/GM = `world.character.edit_any`, the same capability the server's
// isWorldOwnerOrGM checks.
const isWorldManager = computed(() => canManageVisibility.value || mapTokens.rail.value.isManager)
const ribbonFacts = computed<MapRibbonFacts>(() => ({ mode: mode.value, isManager: isWorldManager.value, canAuthor: canManageMaps.value }))
const ribbonIds = computed(() => ribbonControls(ribbonFacts.value))
const ribbonSplit = computed(() => splitRibbonForNarrow(ribbonIds.value, ribbonFacts.value))
const toolsMenuOpen = ref(false)
const myCharacterAnchor = ref<{ x: number; y: number } | null>(null)

// The tool panels open right now, read from the state each tool already owns
// (no parallel flags). Normally zero or one.
function openToolPanels(): MapToolPanel[] {
  const open: MapToolPanel[] = []
  const invocation = contextMenu.value?.invocation
  if (showLayerPanel.value) open.push('layers')
  if (measure.open) open.push('measure')
  if (invocation === 'toolbar' || invocation === 'area' || showAddToken.value) open.push('add')
  if (invocation === 'session') open.push('session')
  if (myCharacterAnchor.value) open.push('my-character')
  if (toolsMenuOpen.value) open.push('tools')
  return open
}

// Closing a panel also ends whatever it owned: Measure releases the map's clicks
// (closeTool), the token picker drops a pending enemy placement (closeAddToken).
function closeToolPanel(panel: MapToolPanel) {
  const invocation = contextMenu.value?.invocation
  switch (panel) {
    case 'layers': showLayerPanel.value = false; return
    case 'measure': if (measure.open) measure.closeTool(); return
    case 'add':
      if (invocation === 'toolbar' || invocation === 'area') closeContextMenu()
      if (showAddToken.value) closeAddToken()
      return
    case 'session': if (invocation === 'session') closeContextMenu(); return
    case 'my-character': myCharacterAnchor.value = null; return
    case 'tools': toolsMenuOpen.value = false
  }
}

// Every way of opening a tool panel comes through here. With `toggle` (a ribbon
// button) asking for the panel that is already open closes it and returns false.
function claimToolPanel(panel: MapToolPanel, options: { toggle?: boolean } = {}): boolean {
  const open = openToolPanels()
  const toggle = options.toggle !== false
  const plan = toggle ? toolPanelTransition(open, panel) : { close: open.filter((item) => item !== panel), open: panel }
  for (const item of plan.close) closeToolPanel(item)
  return plan.open === panel
}

// ---- Unsaved work on a tool switch --------------------------------------------
// Switching tools discards an in-progress authoring draft (setActiveBuildTool and
// cancelAreaFlow already do that, by design, so nothing is orphaned). When there
// is real unsaved work, the switch asks first; Cancel leaves the tool, the draft
// and the open UI exactly as they were. Harmless panel switches never ask.
const switchPrompt = ref<{ message: string; proceed: () => void } | null>(null)

function draftAtRisk(next: { tool?: BuildTool; endsAreaFlow?: boolean; endsMeasure?: boolean }): string {
  const tool = activeBuildTool.value
  if (mode.value === 'build' && next.tool && next.tool !== tool) {
    if (tool === 'road' && roadDraftVertices.value.length > 0) return 'your unsaved road'
    if (tool === 'pin' && showPinEditor.value && !editingPin.value?.id && (String(editingPin.value?.title || '').trim() || editingPin.value?.entityId)) return 'your new pin'
    if (tool === 'text' && isNewLabelDraft.value && String(editingLabelDraft.value?.text || '').trim()) return 'your new label'
    if (tool === 'image-overlay' && showImageOverlayEditor.value && !editingImageOverlay.value?.objectId && editingImageOverlay.value?.imageFileId) return 'your new image overlay'
  }
  if (next.endsAreaFlow && areaEditor.value) return areaEditor.value.mode === 'edit' ? 'your area effect changes' : 'your new area effect'
  if (next.endsMeasure && measure.open && (measure.calibration.phase === 'picking-b' || measure.calibration.phase === 'entering')) return 'the map scale you are setting'
  return ''
}

function guardToolSwitch(next: { tool?: BuildTool; endsAreaFlow?: boolean; endsMeasure?: boolean }, proceed: () => void) {
  const risk = draftAtRisk(next)
  if (!risk) return proceed()
  switchPrompt.value = { message: `Discard ${risk}?`, proceed }
}

function confirmSwitch() {
  const prompt = switchPrompt.value
  switchPrompt.value = null
  prompt?.proceed()
}

function cancelSwitch() {
  switchPrompt.value = null
}

// The safe choice has focus, so Enter/Escape never discard by accident.
watch(switchPrompt, async (prompt) => {
  if (!prompt || !import.meta.client) return
  await nextTick()
  document.querySelector<HTMLElement>('[data-switch-keep]')?.focus()
})

// ---- My Character --------------------------------------------------------------
// The viewer's OWN characters in this World: the World's existing character list
// (which already applies World read access and record visibility), narrowed to
// ownable character types whose owner is this signed-in account. Being a GM never
// widens it. Needs no Party, Campaign placement or token; the sheet opens in the
// floating-window system, keyed by character, so the shortcut, a token and the
// Party rail all raise the same window.
// The list itself (and its stale-read guard) is useMyCharacters, shared with the
// phone navigation's My Character tab.
const myCharacterList = useMyCharacters(worldId)
const myCharacters = myCharacterList.characters
const myCharactersStatus = computed<'loading' | 'ready' | 'error'>(() => {
  const value = myCharacterList.status.value
  return value === 'idle' ? 'loading' : value
})
const loadMyCharacters = myCharacterList.load

async function openMyCharacter(rect: DOMRect) {
  return openMyCharacterAt(rect.left, rect.bottom + 4)
}

async function openMyCharacterAt(x: number, y: number) {
  if (!claimToolPanel('my-character')) return
  myCharacterAnchor.value = { x, y }
  const mine = await loadMyCharacters()
  // Exactly one: straight to its sheet. Otherwise the picker stays open with the
  // list, the empty state or the failure.
  if (mine?.length === 1 && myCharacterAnchor.value) {
    myCharacterAnchor.value = null
    openEncounterSheet(mine[0]!.id, mine[0]!.name)
  }
}

function chooseMyCharacter(character: MyCharacterOption) {
  myCharacterAnchor.value = null
  openEncounterSheet(character.id, character.name)
}

// ---- Phone layout (mobile pass) --------------------------------------------------
// Below `md` the World workspace's phone navigation (WorldMobileNav.vue) owns My
// Character: over this page it asks here, so the same flow runs (one character
// opens its sheet, otherwise the picker, anchored just above the tab), and the
// sheet opens in the same keyed window a token or the Party rail raises. The
// ribbon then leaves out its own My Character button rather than offer two.
const myCharacterRequest = useState<{ nonce: number; x: number; y: number } | null>('world-map-my-character-request', () => null)
watch(() => myCharacterRequest.value?.nonce, (nonce) => {
  const request = myCharacterRequest.value
  if (!nonce || !request) return
  void openMyCharacterAt(request.x, request.y)
})
onBeforeUnmount(() => {
  myCharacterRequest.value = null
})

// The map being shown (with its `?map=`), for the phone navigation's Map tab to
// come back to from anywhere else in this World.
const lastMapRoute = useState<string | null>('world-last-map-route', () => null)
watch(() => route.fullPath, (path) => {
  if (route.path.replace(/\/+$/, '') === `/worlds/${worldId.value}`) lastMapRoute.value = path
}, { immediate: true })

// ---- Ribbon controls -----------------------------------------------------------
// The floating-window registry's own shared state (useFloatingWindows).
const floatingWindows = useState<Array<{ kind: string }>>('eldra-floating-windows', () => [])
const managerRosterOpen = computed(() => floatingWindows.value.some((entry) => entry.kind === 'encounter-roster'))

const ribbonControlList = computed<MapRibbonControl[]>(() => {
  const invocation = contextMenu.value?.invocation
  return ribbonIds.value.filter((id) => !(isPhone.value && id === 'my-character')).map((id): MapRibbonControl => {
    switch (id) {
      case 'layers': return { id, label: 'Layers', icon: 'i-lucide-layers-3', pressed: showLayerPanel.value }
      case 'measure': return { id, label: 'Measure', icon: 'i-lucide-ruler', pressed: measure.open, attrs: { 'data-map-measure-button': '' } }
      case 'select': return { id, label: 'Select', icon: 'i-lucide-mouse-pointer-2', pressed: activeBuildTool.value === 'select' }
      case 'move': return { id, label: 'Move', icon: 'i-lucide-move', pressed: activeBuildTool.value === 'move' }
      case 'add': return { id, label: 'Add…', icon: 'i-lucide-plus', menu: true, expanded: invocation === 'toolbar' || showAddToken.value, attrs: { 'data-map-add-button': '' } }
      case 'area-effect': return {
        id,
        label: 'Area Effect',
        icon: 'i-lucide-circle-dashed',
        menu: true,
        expanded: invocation === 'area',
        pressed: Boolean(areaPicking.value || areaEditor.value),
        unavailableReason: areaScale.value ? '' : areaScaleReason.value,
      }
      case 'encounter': return { id, label: 'Encounter', icon: 'i-lucide-swords', pressed: isWorldManager.value ? managerRosterOpen.value : turnStripVisible.value }
      case 'my-character': return { id, label: 'My Character', icon: 'i-lucide-user-round', menu: true, expanded: Boolean(myCharacterAnchor.value) }
      case 'session': return { id, label: 'Session…', icon: 'i-lucide-radio-tower', menu: true, expanded: invocation === 'session' }
    }
  })
})

function openRibbonMenu(invocation: 'toolbar' | 'session' | 'area', rect: DOMRect) {
  const title = invocation === 'session' ? 'Session' : invocation === 'area' ? 'Area Effect' : 'Add'
  openContextMenu({ kind: 'map', x: 0, y: 0 }, rect.left, rect.bottom + 4, { title, invocation })
}

function onRibbonActivate({ id, rect }: { id: MapRibbonControlId; rect: DOMRect }) {
  // A right-click menu is not a tool panel, but using the ribbon dismisses it.
  if (contextMenu.value?.invocation === 'point') closeContextMenu()
  // Choosing anything (a Tools item included) ends the Tools menu first, so it
  // never covers what comes next (a panel, or the unsaved-work prompt).
  closeToolPanel('tools')
  switch (id) {
    case 'layers':
      if (claimToolPanel('layers')) showLayerPanel.value = true
      return
    case 'measure':
      if (measure.open) return void claimToolPanel('measure')
      // Opening Measure leaves the active Build tool for Select and ends an area
      // effect being placed (prepareMeasureTool).
      return guardToolSwitch({ tool: 'select', endsAreaFlow: true }, () => {
        if (claimToolPanel('measure')) measure.openTool(null)
      })
    case 'select':
    case 'move':
      return guardToolSwitch({ tool: id, endsMeasure: true }, () => setActiveBuildTool(id))
    case 'add':
      if (claimToolPanel('add')) openRibbonMenu('toolbar', rect)
      return
    case 'session':
      if (claimToolPanel('session')) openRibbonMenu('session', rect)
      return
    case 'area-effect':
      if (!areaScale.value) {
        return menuNotice(areaScaleReason.value)
      }
      if (claimToolPanel('add')) openRibbonMenu('area', rect)
      return
    case 'my-character':
      void openMyCharacter(rect)
      return
    case 'encounter':
      // A gameplay window (manager roster) or the Player strip -- not a tool panel,
      // so open tool panels stay as they are.
      void openEncounter()
  }
}

function toggleToolsMenu() {
  if (claimToolPanel('tools')) toolsMenuOpen.value = true
}

// A different signed-in account never sees the previous one's roster or picker.
watch(() => encounterAuth.state.value.accountId, (next, previous) => {
  if (next === previous || previous === undefined) return
  myCharacterAnchor.value = null
  myCharacterList.reset()
  mapTokens.resetRail()
  void mapTokens.loadRail()
})

// ---- Layers panel actions -----------------------------------------------
async function refreshAfterStackChange() {
  const mapId = currentMapId.value
  if (!mapId) return
  await Promise.all([loadSceneLayerObjectsForMap(mapId), fetchPins()])
  reconcileSelectionAfterStructuralChange()
}

async function stackRun<T>(run: () => Promise<T | null>, failureNotice?: string) {
  stackNotice.value = ''
  const result = await run()
  if (result === null && failureNotice && !layerStack.error.value) stackNotice.value = failureNotice
  return result
}

function onAddLayer(payload: { contentType: LayerContentType; name: string }) {
  return stackRun(() => layerStack.createLayer({ contentType: payload.contentType, name: payload.name || undefined }))
}

function onRenameLayer(payload: { layerId: string; name: string }) {
  return stackRun(() => layerStack.updateLayer(payload.layerId, { name: payload.name }))
}

function onSetLayerLocked(payload: { layerId: string; locked: boolean }) {
  return stackRun(() => layerStack.updateLayer(payload.layerId, { locked: payload.locked }))
}

function onSetLayerOpacity(payload: { layerId: string; opacity: number }) {
  return stackRun(() => layerStack.updateLayer(payload.layerId, { opacity: payload.opacity }))
}

function onReorderLayers(payload: { order: string[] }) {
  return stackRun(() => layerStack.reorderLayers(payload.order, refreshAfterStackChange))
}

function onDeleteLayer(payload: { layerId: string; disposition: { kind: 'move'; toLayerId: string } | { kind: 'delete'; confirmObjectIds: string[] } | null }) {
  return stackRun(() => layerStack.deleteLayer(payload.layerId, payload.disposition, refreshAfterStackChange))
}

function onMoveObjectToLayer(payload: { objectId: string; contentType: LayerContentType; toLayerId: string }) {
  return stackRun(() => layerStack.moveObject(payload, refreshAfterStackChange))
}

function onReorderObject(payload: { objectId: string; contentType: LayerContentType; layerId: string; index: number }) {
  return stackRun(() => layerStack.moveObject(
    { objectId: payload.objectId, contentType: payload.contentType, toLayerId: payload.layerId, index: payload.index },
    refreshAfterStackChange
  ))
}

// Selecting through a panel row works even when the object is covered on the
// map; the object then moves with the Move tool like any other selection.
//
// Every object-row click also asks the renderer to bring the object into view
// (a fresh request each time, so clicking the already-selected row refocuses
// it). Layer-container rows never come through here.
const focusRequest = ref<{ kind: 'pin' | 'label' | 'road' | 'overlay' | 'token' | 'area-template'; objectId: string; nonce: number; highlight?: boolean } | null>(null)
let focusNonce = 0
const FOCUS_KIND_BY_CONTENT_TYPE: Record<LayerContentType, 'pin' | 'label' | 'road' | 'overlay' | 'token' | 'area-template'> = {
  pins: 'pin',
  labels: 'label',
  roads: 'road',
  'image-overlays': 'overlay',
  'tokens': 'token',
  'effects': 'area-template'
}

function onSelectStackObject(payload: { layerId: string; contentType: LayerContentType; objectId: string }) {
  if (mode.value !== 'build') {
    // Play mode: rows only highlight nothing -- selection is an authoring act.
    return
  }
  if (activeBuildTool.value !== 'select' && activeBuildTool.value !== 'move') setActiveBuildTool('select')
  focusRequest.value = { kind: FOCUS_KIND_BY_CONTENT_TYPE[payload.contentType], objectId: payload.objectId, nonce: ++focusNonce }
  selectBuildObject(payload.contentType, payload.objectId)
}

// Selects an object the way a Layers-panel row does (opening its editor), but
// without moving the camera. Shared with the map context menu.
function selectBuildObject(contentType: LayerContentType, objectId: string) {
  const payload = { contentType, objectId }
  if (payload.contentType === 'pins') {
    selectedOverlayId.value = null
    selectPin(payload.objectId, { force: true })
  } else if (payload.contentType === 'roads') {
    selectedOverlayId.value = null
    selectRoad(payload.objectId, { force: true })
  } else if (payload.contentType === 'tokens') {
    selectToken(payload.objectId)
  } else if (payload.contentType === 'effects') {
    selectAreaTemplate(payload.objectId)
  } else if (payload.contentType === 'labels') {
    selectedOverlayId.value = null
    selectLabel(payload.objectId, { force: true })
  } else {
    selectOverlay(payload.objectId, { force: true })
    const object = currentImageOverlayObjects.value.find((o) => String(o.objectId) === payload.objectId)
    if (object && activeBuildTool.value === 'select') openExistingOverlayEditor(object)
  }
}

const selectedForPanel = computed(() => {
  if (selectedPinId.value) return { kind: 'pin', id: String(selectedPinId.value) }
  if (selectedRoadId.value) return { kind: 'road', id: String(selectedRoadId.value) }
  if (selectedLabelId.value) return { kind: 'label', id: String(selectedLabelId.value) }
  if (selectedOverlayId.value) return { kind: 'overlay', id: String(selectedOverlayId.value) }
  if (selectedTokenId.value) return { kind: 'token', id: selectedTokenId.value }
  return null
})

const MAP_RELEVANT_ENTITY_TYPES = new Set([
  'location',
  'region',
  'settlement',
  'city',
  'landmark',
  'quest',
  'poi',
])

function normalizeEntityId(value: any) {
  if (value === undefined || value === null || value === '' || value === 'null') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function goToMapBySlug(slug: string | null | undefined) {
  if (!slug) return
  router.push(`/worlds/${worldId.value}?map=${slug}`)
}

function goToWorldRootMap() {
  if (worldRootMap.value?.slug) {
    router.push(`/worlds/${worldId.value}?map=${worldRootMap.value.slug}`)
    return
  }
  router.push(`/worlds/${worldId.value}`)
}

function setActiveBuildTool(tool: BuildTool) {
  if (mode.value !== 'build') return
  // Choosing any tool (Select and Move included) ends the Measure tool and
  // releases its hold on the map's clicks.
  if (measure.open) measure.closeTool()
  if (activeBuildTool.value === tool) return

  activeBuildTool.value = tool
  closeOverlapChooser()

  if (tool !== 'image-overlay') {
    closeImageOverlayEditor(tool)
  }

  // Universal Move tool -- switching TO Move must not close whichever
  // editor is already open for the selected object; Move is meant to be
  // reached either directly from the toolbar OR via that editor's own
  // "Move" button, with the editor staying open and following the drag
  // either way (see the Pin/Label/Road editor `:open` bindings below,
  // which all now include 'move' alongside 'select'/'pin'/'text').
  if (tool !== 'pin' && tool !== 'move') {
    closePinEditor()
  }

  if (tool !== 'road') {
    roadDraftVertices.value = []
  }

  // Only an in-progress, UNSAVED new Label draft is force-discarded on
  // tool switch (ghost-free, same as Pin/Overlay above) -- editing an
  // EXISTING, already-persisted label (isNewLabelDraft false) behaves
  // like Road's own selectedRoadId/editingRoadDraft: it survives a tool
  // switch, just hidden by the editor panel's own `activeBuildTool`
  // check, and reappears if the Select tool is switched back to.
  if (tool !== 'text' && isNewLabelDraft.value) {
    closeLabelEditor()
  }
}

function onRoadMapClick(coords: { x: number; y: number; nodeRef?: string | null; junctionRef?: RoadJunctionRef | null }) {
  roadSaveError.value = ''

  // Only the Road's start (the very first vertex placed) is an endpoint --
  // every subsequent single click adds an interior vertex, which can never
  // carry a Transportation Node/Junction connection even if the click
  // happened to land near a Pin or another Road's endpoint.
  const isFirstVertex = roadDraftVertices.value.length === 0
  const vertex: RoadVertex = { x: Number(coords.x), y: Number(coords.y) }
  if (isFirstVertex && coords.nodeRef) vertex.nodeRef = coords.nodeRef
  if (isFirstVertex && coords.junctionRef) vertex.junctionRef = coords.junctionRef

  roadDraftVertices.value = [...roadDraftVertices.value, vertex]
}

async function onRoadMapDoubleClick(coords: { x: number; y: number; nodeRef?: string | null; junctionRef?: RoadJunctionRef | null }) {
  const lastVertex = roadDraftVertices.value[roadDraftVertices.value.length - 1]
  const nextX = Number(coords.x)
  const nextY = Number(coords.y)

  if (!lastVertex || lastVertex.x !== nextX || lastVertex.y !== nextY) {
    // The vertex completing the Road (its end) is the other eligible
    // endpoint.
    const vertex: RoadVertex = { x: nextX, y: nextY }
    if (coords.nodeRef) vertex.nodeRef = coords.nodeRef
    if (coords.junctionRef) vertex.junctionRef = coords.junctionRef
    roadDraftVertices.value = [...roadDraftVertices.value, vertex]
  }

  if (roadDraftVertices.value.length < 2) {
    roadDraftVertices.value = []
    return
  }

  const completedRoad = buildRoadObjectFromVertices(roadDraftVertices.value)

  // Persistence is a network call and can fail (schema not yet applied,
  // connectivity, auth). Previously an unhandled rejection here silently
  // aborted everything after it -- the draft never cleared, the road never
  // got selected, and the editor never opened, which read as "double-click
  // does nothing." Keep the draft intact on failure so the user's work
  // isn't lost and they can retry, and surface the error instead of
  // failing silently.
  if (!ensureDestination('roads')) {
    // Keep the draft: unlock/choose a layer, then double-click again.
    roadSaveError.value = stackNotice.value
    return
  }

  roadSaveError.value = ''
  savingRoadDraft.value = true

  try {
    await syncCurrentRoadObjects([...currentRoadObjects.value, completedRoad])
  } catch (error) {
    console.error('Failed to save road', error)
    roadSaveError.value = 'Failed to save road. Double-click to try again.'
    return
  } finally {
    savingRoadDraft.value = false
  }

  roadDraftVertices.value = []

  // Creation naturally transitions into editing: select the new road and
  // switch to the Select tool so the existing inspector panel opens for it.
  selectedRoadId.value = completedRoad.objectId
  setActiveBuildTool('select')
}

function cancelRoadDraft() {
  roadDraftVertices.value = []
}

function undoLastRoadVertex() {
  roadDraftVertices.value = roadDraftVertices.value.slice(0, -1)
}

// Leaves the active placement tool for Select. setActiveBuildTool already
// discards whatever that tool left unsaved (road draft, new pin/label draft,
// image-overlay editor), so no orphaned draft survives; there is no unsaved
// confirmation in these editors today, and none is added here.
function cancelActiveTool() {
  if (mode.value !== 'build' || !isPlacementTool(activeBuildTool.value)) return
  closeOverlapChooser()
  setActiveBuildTool('select')
}

function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null
  if (!element || typeof element.closest !== 'function') return false
  return Boolean(element.closest('input, textarea, select, [contenteditable="true"]'))
}

function onBuildKeydown(event: KeyboardEvent) {
  // A menu, dialog or field that already handled this Escape owns it: closing
  // the Add… / context menu must not also cancel a road draft behind it.
  if (event.defaultPrevented || contextMenu.value || placing.value) return

  if (mode.value === 'build' && activeBuildTool.value === 'text' && editingLabelDraft.value) {
    if (event.key === 'Escape') {
      event.preventDefault()
      closeLabelEditor()
    }
    return
  }

  if (mode.value !== 'build') return

  if (activeBuildTool.value === 'road' && roadDraftVertices.value.length > 0) {
    if (event.key === 'Escape') {
      event.preventDefault()
      cancelRoadDraft()
    } else if (event.key === 'Backspace' && !isTypingTarget(event.target)) {
      event.preventDefault()
      undoLastRoadVertex()
    }
    return
  }

  // Nothing left to cancel inside the tool: Escape leaves it.
  if (event.key === 'Escape' && isPlacementTool(activeBuildTool.value) && !isTypingTarget(event.target) && !document.querySelector('[role="dialog"][data-state="open"], [aria-modal="true"]:not([aria-label="World navigation"])')) {
    event.preventDefault()
    cancelActiveTool()
  }
}

onMounted(() => {
  document.addEventListener('keydown', onBuildKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onBuildKeydown)
})

function openNewPinEditor(coords: { x: number; y: number }) {
  if (mode.value !== 'build' || activeBuildTool.value !== 'pin') return

  saveError.value = ''
  createEntityError.value = ''
  createEntitySuccess.value = ''

  editingPin.value = {
    title: '',
    x: coords.x,
    y: coords.y,
    color: '#3b82f6',
    pinType: 'location',
    icon: 'marker',
    entityId: null,
    linkedMapId: null,
    linkedMapRestricted: false,
    // New pins reveal their linked map and article with them by default.
    revealLinkedContent: true,
    summary: '',
    image: null,
    imageUrl: null,
    inheritFromEntity: true,
    visibility: null,
    visibilityAccountIds: null,
    // Custom Pin Artwork Sizing pass -- a brand-new pin never has an
    // override; `_draftKey` is a non-persisted identity marker (see
    // MapPinEditor.vue's own header) letting that component tell "the
    // style changed on THIS SAME draft" apart from "a different pin/draft
    // was just loaded into the editor" -- a fresh random value every time
    // a draft is (re)opened is exactly what makes that distinction work.
    artworkAdjustment: null,
    _draftKey: Math.random().toString(36).slice(2),
  }

  showPinEditor.value = true
  selectedPinId.value = null
}

function onMapClick(coords: { x: number; y: number; nodeRef?: string | null; junctionRef?: RoadJunctionRef | null }) {
  const source = placing.value
  if (source) {
    // A character is placed once; an enemy can be placed again and again.
    if (source.sourceType === 'character') placing.value = null
    void placeToken(source, { x: coords.x, y: coords.y })
    return
  }

  if (mode.value !== 'build') return

  if (activeBuildTool.value === 'pin') {
    openNewPinEditor(coords)
    return
  }

  if (activeBuildTool.value === 'road') {
    onRoadMapClick(coords)
    return
  }

  if (activeBuildTool.value === 'text') {
    openNewLabelDraft(coords)
  }
}

function onMapDoubleClick(coords: { x: number; y: number; nodeRef?: string | null; junctionRef?: RoadJunctionRef | null }) {
  if (placing.value) return
  if (mode.value !== 'build' || activeBuildTool.value !== 'road') return
  void onRoadMapDoubleClick(coords)
}

// Universal Move tool, section 4 (overlapping objects). Fired by the
// renderer's startMoveGesture only when a pointerdown resolved to several
// equally-valid movable candidates and none of them was already selected
// (resolveHitDecision's 'ambiguous' case) -- a compact chooser, not a
// Layers-panel redesign. Choosing a candidate selects it with `force`
// (never toggles it off) so the very next gesture on it starts a real
// drag, matching "choosing an underlying object, then dragging that
// chosen object without immediately switching back to the topmost one."
const overlapChooserCandidates = ref<OverlapCandidate[]>([])
const overlapChooserPosition = ref<{ x: number; y: number } | null>(null)

// When set, picking from the chooser opens that object's context menu instead
// of selecting it (a right-click on stacked objects).
const overlapChooserForMenu = ref<{ source: 'pointer' | 'keyboard' } | null>(null)

function handleOverlapCandidates(payload: { candidates: OverlapCandidate[]; clientX: number; clientY: number }) {
  overlapChooserForMenu.value = null
  overlapChooserCandidates.value = payload.candidates
  overlapChooserPosition.value = { x: payload.clientX, y: payload.clientY }
}

function closeOverlapChooser() {
  overlapChooserCandidates.value = []
  overlapChooserPosition.value = null
  overlapChooserForMenu.value = null
}

function chooseOverlapCandidate(candidate: OverlapCandidate) {
  if (overlapChooserForMenu.value) {
    const position = overlapChooserPosition.value
    closeOverlapChooser()
    if (position) openObjectMenu(candidate, position.x, position.y)
    return
  }
  if (candidate.kind === 'pin') selectPin(candidate.objectId, { force: true })
  if (candidate.kind === 'label') selectLabel(candidate.objectId, { force: true })
  if (candidate.kind === 'road') selectRoad(candidate.objectId, { force: true })
  if (candidate.kind === 'overlay') selectOverlay(candidate.objectId, { force: true })
  if (candidate.kind === 'token') selectToken(candidate.objectId)
  if (candidate.kind === 'area-template') selectAreaTemplate(candidate.objectId)
  closeOverlapChooser()
}

// Conflict/failure recovery, shared by handleMoveObject's catch blocks and
// handleMoveConflict below. Deliberately NEVER restores a locally-held
// pre-drag snapshot on failure -- that snapshot can be STALE relative to
// a concurrent remote change (the exact scenario a conflict is), and
// writing it back over newer server state would silently undo someone
// else's edit or resurrect a deleted object. Instead this always re-fetches
// the authoritative state through the SAME existing full-refetch paths
// already used elsewhere (fetchPins/loadSceneLayerObjectsForMap), then
// reconciles: if the object is gone, close/clear anything pointing at it;
// if it still exists, nothing further is needed -- the fresh fetch already
// replaced the cache, and the renderer's own reactive watchers repaint
// from it. `message` is shown via the SAME error ref each object type's
// editor panel already displays, same as any other failed save.
async function reconcileAfterPinMoveFailure(pinId: string, message: string) {
  await fetchPins()
  const stillExists = pins.value.some((p) => String(p.id) === String(pinId))

  if (!stillExists) {
    if (editingPin.value?.id != null && String(editingPin.value.id) === String(pinId)) {
      closePinEditor()
    }
    if (String(selectedPinId.value || '') === String(pinId)) {
      selectedPinId.value = null
    }
  }

  saveError.value = message
}

async function reconcileAfterLabelMoveFailure(objectId: string, message: string) {
  const mapId = currentMapId.value
  if (!mapId) return

  await loadSceneLayerObjectsForMap(mapId)
  const stillExists = currentLabelObjects.value.some((label) => String(label.objectId) === String(objectId))

  if (!stillExists && String(selectedLabelId.value || '') === String(objectId)) {
    closeLabelEditor()
  }

  labelSaveError.value = message
}

async function reconcileAfterRoadMoveFailure(objectId: string, message: string) {
  const mapId = currentMapId.value
  if (!mapId) return

  await loadSceneLayerObjectsForMap(mapId)
  const stillExists = currentRoadObjects.value.some((road) => String(road.objectId) === String(objectId))

  if (!stillExists && String(selectedRoadId.value || '') === String(objectId)) {
    closeRoadEditor()
  }

  roadEditorSaveError.value = message
}

// Universal Move tool, remote-conflict handling. Fired instead of a save
// attempt when WorldMapLeaflet.client.vue's own checkActiveDragForRemoteConflict
// detected (WHILE the drag was still active, before any local write was
// ever attempted) that the dragged object had already changed or been
// deleted remotely. Nothing optimistic to roll back here -- the local
// cache was never touched mid-drag -- but the authoritative refetch still
// runs, for the SAME reason handleMoveObject's own failure path does: the
// renderer's own cancel already restored ITS preview from a snapshot, and
// a fresh fetch is what makes the rest of the page (any open editor,
// `pins`/currentLabelObjects/currentRoadObjects) agree with that, too.
async function handleMoveConflict(payload: { kind: 'pin' | 'label' | 'road' | 'overlay' | 'token'; objectId: string }) {
  const message = 'This object changed or was deleted by someone else while you were moving it. Your move was not saved; the latest version has been reloaded.'

  if (payload.kind === 'token') {
    await mapTokens.load()
    mapTokens.notice.value = message
  } else if (payload.kind === 'pin') {
    await reconcileAfterPinMoveFailure(payload.objectId, message)
  } else if (payload.kind === 'label') {
    await reconcileAfterLabelMoveFailure(payload.objectId, message)
  } else if (payload.kind === 'overlay') {
    const mapId = currentMapId.value
    if (mapId) await loadSceneLayerObjectsForMap(mapId)
    if (!currentImageOverlayObjects.value.some((o) => String(o.objectId) === payload.objectId)) {
      selectedOverlayId.value = null
    }
    stackNotice.value = message
  } else {
    await reconcileAfterRoadMoveFailure(payload.objectId, message)
  }
}

// Universal Move tool, sections 2/3/6. Fired by the renderer only once a
// drag genuinely exceeded the click-vs-drag threshold and the pointer was
// released -- never on every pointer movement (preview is purely local,
// via direct Leaflet layer mutation in WorldMapLeaflet.client.vue). Carries
// the FINAL, absolute, already-resolved geometry (never a delta), so this
// handler never does its own coordinate math. Mutates the local cache
// optimistically first (so the renderer's own reactive watchers repaint
// with no visible flicker), then persists through the EXACT SAME minimal
// per-type endpoint every other editor already uses for this object type
// -- no new persistence path. On failure, see
// reconcileAfterPinMoveFailure/reconcileAfterLabelMoveFailure/
// reconcileAfterRoadMoveFailure above: this refetches authoritative state
// rather than restoring the pre-drag snapshot, since that snapshot can be
// stale relative to a concurrent remote change.
async function handleMoveObject(
  payload:
    | { kind: 'pin' | 'label'; objectId: string; x: number; y: number }
    | { kind: 'road'; objectId: string; coordinates: Array<{ x: number; y: number }> }
    | { kind: 'overlay'; objectId: string; x: number; y: number }
    | { kind: 'token'; objectId: string; x: number; y: number }
) {
  if (payload.kind === 'token') {
    await mapTokens.update(payload.objectId, { x: payload.x, y: payload.y })
    return
  }

  if (payload.kind === 'overlay') {
    const mapId = currentMapId.value
    if (!mapId || !mapExtent.value) return
    const snapshot = currentImageOverlayObjects.value.find((o) => String(o.objectId) === String(payload.objectId))
    if (!snapshot) return

    // Translate only: the rect keeps its own size.
    const rect = overlayRectFromGeometry(snapshot.geometry as any, mapExtent.value)
    if (!rect) return
    const geometry = overlayGeometryFromRect({ ...rect, x: payload.x, y: payload.y }, snapshot.geometry as any) as LayerObject['geometry']
    const moved: LayerObject = { ...snapshot, geometry }
    applySceneLayerObjectsToCache(mapId, {
      imageOverlays: currentImageOverlayObjects.value.map((o) => (o.objectId === moved.objectId ? moved : o)),
    })

    try {
      await updateLayerObjectOnServer(mapId, payload.objectId, { geometry })
    } catch (error) {
      console.error('Failed to move overlay', error)
      await handleMoveConflict({ kind: 'overlay', objectId: payload.objectId })
      stackNotice.value = 'Failed to move the overlay. The latest version has been reloaded.'
    }
    return
  }

  if (payload.kind === 'pin') {
    const idx = pins.value.findIndex((p) => String(p.id) === String(payload.objectId))
    if (idx === -1) return
    const snapshot = pins.value[idx]

    pins.value[idx] = { ...snapshot, x: payload.x, y: payload.y }
    if (editingPin.value?.id != null && String(editingPin.value.id) === String(payload.objectId)) {
      editingPin.value.x = payload.x
      editingPin.value.y = payload.y
    }

    try {
      const updated = await $fetch(`/api/map-pins/${payload.objectId}`, {
        method: 'PATCH',
        body: { x: payload.x, y: payload.y },
      })
      const freshIdx = pins.value.findIndex((p) => String(p.id) === String(payload.objectId))
      if (freshIdx !== -1) pins.value[freshIdx] = updated
    } catch (error) {
      console.error('Failed to move pin', error)
      await reconcileAfterPinMoveFailure(payload.objectId, 'Failed to move pin. The latest version has been reloaded.')
    }
    return
  }

  if (payload.kind === 'label') {
    const mapId = currentMapId.value
    if (!mapId) return
    const snapshot = currentLabelObjects.value.find((label) => String(label.objectId) === String(payload.objectId))
    if (!snapshot) return

    const geometry = { ...snapshot.geometry, coordinates: { x: payload.x, y: payload.y } }
    const moved: LayerObject = { ...snapshot, geometry }
    applySceneLayerObjectsToCache(mapId, {
      labels: currentLabelObjects.value.map((label) => (label.objectId === moved.objectId ? moved : label)),
    })

    try {
      await updateLayerObjectOnServer(mapId, payload.objectId, { geometry })
    } catch (error) {
      console.error('Failed to move label', error)
      await reconcileAfterLabelMoveFailure(payload.objectId, 'Failed to move label. The latest version has been reloaded.')
    }
    return
  }

  if (payload.kind === 'road') {
    const mapId = currentMapId.value
    if (!mapId) return
    const snapshot = currentRoadObjects.value.find((road) => String(road.objectId) === String(payload.objectId))
    if (!snapshot) return

    const geometry = { ...snapshot.geometry, coordinates: payload.coordinates }
    const moved: LayerObject = { ...snapshot, geometry }
    applySceneLayerObjectsToCache(mapId, {
      roads: currentRoadObjects.value.map((road) => (road.objectId === moved.objectId ? moved : road)),
    })

    try {
      await updateLayerObjectOnServer(mapId, payload.objectId, { geometry })
    } catch (error) {
      console.error('Failed to move road', error)
      await reconcileAfterRoadMoveFailure(payload.objectId, 'Failed to move road. The latest version has been reloaded.')
    }
  }
}

function editPin(pin: any) {
  if (mode.value !== 'build' || activeBuildTool.value === 'image-overlay') return
  activeBuildTool.value = 'pin'

  saveError.value = ''
  createEntityError.value = ''
  createEntitySuccess.value = ''

  editingPin.value = {
    id: pin.id,
    title: pin.title || '',
    x: pin.x,
    y: pin.y,
    color: pin.color || '#3b82f6',
    pinType: pin.pinType || 'location',
    icon: pin.icon || 'marker',
    entityId: pin.entityId ?? null,
    linkedMapId: pin.linkedMapId ?? null,
    // A link this editor's viewer may not read arrives as null + this flag; the
    // save below must then leave the stored link ALONE rather than clear it.
    linkedMapRestricted: pin.linkedMapRestricted === true,
    // What the pin opens when it has no link of its own: the linked article's
    // Location Details map. Shown (never saved onto the pin) by the editor.
    inheritedLinkedMap: pin.linkedMapSource === 'article' && pin.linkedMap
      ? { id: String(pin.linkedMap.id), title: String(pin.linkedMap.title || 'Untitled Map') }
      : null,
    // The link as loaded. An unrelated save sends the link only when the viewer
    // actually changed it, so a stale list can never clear a link set elsewhere.
    _loadedLinkedMapId: pin.linkedMapId ?? null,
    revealLinkedContent: pin.revealLinkedContent === true,
    summary: pin.summary || '',
    image: pin.imageFileId || null,
    imageUrl: pin.imageUrl || null,
    inheritFromEntity: pin.inheritFromEntity !== false,
    visibility: pin.visibility ?? null,
    visibilityAccountIds: pin.visibilityAccountIds ?? null,
    artworkAdjustment: pin.artworkAdjustment ?? null,
    _draftKey: Math.random().toString(36).slice(2),
  }

  showPinEditor.value = true
}

function closePinEditor() {
  pendingPinReveal.value = null
  pinRevealResult.value = null
  showPinEditor.value = false
  editingPin.value = null
  saveError.value = ''
  createEntityError.value = ''
  createEntitySuccess.value = ''
}

// Player World Map pass -- GM pin visibility control. Mirrors
// setObjectVisibility's own immediate-on-click pattern exactly (no
// separate Save step, distinct from the rest of the pin editor's fields):
// POSTs straight away and applies the server's own echoed value to both
// the open editor draft and the live `pins` list, so the map re-renders
// (or, for a Player elsewhere, the next broadcast-triggered refetch
// re-renders) without waiting for the editor's own "Update Pin" save.
//
// Selective pin reveals pass -- `effectivePinVisibility` is now
// `effectivePinAudience`, returning the pin's own full Audience (never
// the resolved "who can see it right now" policy -- that resolution,
// including the map-level default, happens server-side in
// isPinReadable). `setPinVisibility` is now `setPinAudience`, speaking
// the same {mode, accountIds} shape the route itself uses.
function effectivePinAudience(pin: any): Audience {
  return audienceFromPinRow(pin?.visibility ?? null, pin?.visibilityAccountIds ?? null)
}

type PinRevealTarget = { kind: 'map' | 'article', id: string, title: string, state: string, message?: string }
type PinRevealResult = { ok: boolean, lines: string[] }

// "Reveal linked map and article with this pin." Revealing a pin whose setting is
// on first shows exactly which DIRECT targets would change; nothing is sent until
// the GM confirms. With the setting off, only the pin is revealed.
const pendingPinReveal = ref<null | { pinId: string, audience: Audience, targets: PinRevealTarget[] }>(null)
const pinRevealBusy = ref(false)
const pinRevealResult = ref<PinRevealResult | null>(null)

async function requestPinAudience(pinId: string, audience: Audience) {
  if (!pinId || pinRevealBusy.value) return
  pinRevealResult.value = null

  const savedPin = pins.value.find((item) => String(item.id) === String(pinId))
  const linkedSetting = editingPin.value && String(editingPin.value.id) === String(pinId)
    ? editingPin.value.revealLinkedContent === true
    : savedPin?.revealLinkedContent === true
  if (audience.mode === 'world' && linkedSetting) {
    try {
      const preview = await $fetch<{ revealLinkedContent: boolean, targets: PinRevealTarget[] }>(`/api/map-pins/${pinId}/reveal-preview`)
      const changing = preview.targets.filter((target) => target.state !== 'already-visible')
      if (preview.revealLinkedContent && preview.targets.length > 0 && changing.length > 0) {
        pendingPinReveal.value = { pinId, audience, targets: preview.targets }
        return
      }
    } catch (error) {
      pinRevealResult.value = { ok: false, lines: [`Could not check what this pin links to: ${(error as Error)?.message || 'request failed'}. Nothing was changed.`] }
      return
    }
  }

  await setPinAudience(pinId, audience)
}

async function confirmPinReveal() {
  const pending = pendingPinReveal.value
  if (!pending) return
  pendingPinReveal.value = null
  await setPinAudience(pending.pinId, pending.audience)
}

function cancelPinReveal() {
  pendingPinReveal.value = null
}

function describeRevealTarget(target: PinRevealTarget): string {
  const noun = target.kind === 'map' ? 'Map' : 'Article'
  switch (target.state) {
    case 'revealed': return `${noun} "${target.title}" is now visible to Players.`
    case 'already-visible': return `${noun} "${target.title}" was already visible.`
    case 'will-reveal': return `${noun} "${target.title}" will become visible to Players.`
    default: return `${noun} "${target.title}" stayed private. ${target.message || ''}`.trim()
  }
}

async function setPinAudience(pinId: string, audience: Audience) {
  if (!pinId) return

  pinRevealBusy.value = true
  try {
    const result = await $fetch<{ success: boolean; pinId: string; audience: Audience; linked?: PinRevealTarget[]; linkedComplete?: boolean }>(
      `/api/map-pins/${pinId}/visibility`,
      { method: 'POST', body: { audience } }
    )

    const stored = audienceToPinRow(result.audience)

    if (editingPin.value && String(editingPin.value.id) === String(pinId)) {
      editingPin.value.visibility = stored.visibility
      editingPin.value.visibilityAccountIds = stored.accountIds
    }

    const idx = pins.value.findIndex((p: any) => String(p.id) === String(pinId))
    if (idx !== -1) {
      pins.value[idx] = { ...pins.value[idx], visibility: stored.visibility, visibilityAccountIds: stored.accountIds }
    }

    const linked = result.linked ?? []
    if (!linked.length && !showPinEditor.value) {
      pinRevealResult.value = { ok: true, lines: [audience.mode === 'world' ? 'Pin revealed to Players.' : audience.mode === 'gm-only' ? 'Pin hidden from Players. What it links to was not changed.' : 'Pin visibility updated.'] }
    }
    if (linked.length) {
      pinRevealResult.value = {
        ok: result.linkedComplete === true,
        lines: [
          result.linkedComplete === true ? 'Pin revealed.' : 'Pin revealed, but not everything it links to is visible yet.',
          ...linked.map(describeRevealTarget)
        ]
      }
      // The authoritative state, not a guess: re-read the maps and the pins.
      await Promise.all([loadMaps(), fetchPins()])
    }
  } catch (error) {
    pinRevealResult.value = { ok: false, lines: [`The change failed: ${(error as { data?: { statusMessage?: string } })?.data?.statusMessage || (error as Error)?.message || 'request failed'}. Try again.`] }
  } finally {
    pinRevealBusy.value = false
  }
}

async function setPinRevealLinked(value: boolean) {
  const pin = editingPin.value
  if (!pin?.id) { if (pin) pin.revealLinkedContent = value; return }
  const before = pin.revealLinkedContent === true
  pin.revealLinkedContent = value
  try {
    await $fetch(`/api/map-pins/${pin.id}`, { method: 'PATCH', body: { revealLinkedContent: value } })
    const idx = pins.value.findIndex((p: any) => String(p.id) === String(pin.id))
    if (idx !== -1) pins.value[idx] = { ...pins.value[idx], revealLinkedContent: value }
  } catch (error) {
    pin.revealLinkedContent = before
    pinRevealResult.value = { ok: false, lines: [`Could not change the setting: ${(error as { data?: { statusMessage?: string } })?.data?.statusMessage || (error as Error)?.message || 'request failed'}.`] }
  }
}

async function syncLinkedArticleSummaryFromPin(payload: any) {
  const linkedEntityId = normalizeEntityId(payload?.entityId)
  const summary = String(payload?.summary || '').trim()

  if (!linkedEntityId || !summary) return

  await $fetch(`/api/worlds/${worldId.value}/entities/${linkedEntityId}`, {
    method: 'PATCH',
    body: {
      summary
    }
  })

  await refreshWorldEntities()
}

async function savePin() {
  if (!editingPin.value || !activeMap.value?.id) return

  saveError.value = ''
  savingPin.value = true

  const payload = {
    title: String(editingPin.value.title || '').trim(),
    x: Number(editingPin.value.x),
    y: Number(editingPin.value.y),
    color: editingPin.value.color || null,
    pinType: editingPin.value.pinType || null,
    icon: editingPin.value.icon || 'marker',
    entityId: normalizeEntityId(editingPin.value.entityId),
    ...(editingPin.value.linkedMapRestricted || (editingPin.value.id && (editingPin.value.linkedMapId || null) === (editingPin.value._loadedLinkedMapId ?? null))
      ? {}
      : { linkedMapId: editingPin.value.linkedMapId || null }),
    summary: editingPin.value.summary?.trim() ? editingPin.value.summary.trim() : null,
    image: editingPin.value.image || null,
    inheritFromEntity: editingPin.value.inheritFromEntity === true,
    artworkAdjustment: editingPin.value.artworkAdjustment || null,
  }

  let savedPin: unknown = null
  try {
    if (editingPin.value.id) {
      const updated = await $fetch(`/api/map-pins/${editingPin.value.id}`, {
        method: 'PATCH',
        body: payload
      })

      const idx = pins.value.findIndex((p) => p.id === editingPin.value.id)
      if (idx !== -1) {
        pins.value[idx] = updated
      } else {
        pins.value.push(updated)
      }

      selectedPinId.value = updated.id
      savedPin = updated
    } else {
      if (!ensureDestination('pins')) {
        saveError.value = stackNotice.value
        return
      }

      const created = await $fetch('/api/map-pins', {
        method: 'POST',
        body: {
          mapId: activeMap.value.id,
          ...payload,
          revealLinkedContent: editingPin.value.revealLinkedContent !== false,
          ...(layerStack.loaded.value ? { layerId: destinationLayerIdFor('pins') } : {})
        }
      })

      pins.value.push(created)
      selectedPinId.value = created.id
      savedPin = created
    }

    const articleArtwork = (savedPin as { articleArtwork?: string } | null)?.articleArtwork

    // Secondary write to the article: the pin is already saved, so a failure here is
    // reported as a partial outcome, not as the pin failing to save.
    let summarySyncFailed = false
    try {
      await syncLinkedArticleSummaryFromPin(payload)
    } catch (syncError) {
      console.error('Pin saved, but the linked article summary was not updated', syncError)
      summarySyncFailed = true
    }
    await fetchPins()

    closePinEditor()
    if (summarySyncFailed) stackNotice.value = 'Pin saved. The linked article\'s summary was not updated (you may not be able to edit that article).'
    // The pin is saved either way; this only says its article picture was not filled in.
    else if (articleArtwork === 'no-permission') stackNotice.value = 'Pin saved. The linked article has no picture yet, and you cannot edit that article, so its picture was not set from this pin.'
    else if (articleArtwork === 'failed') stackNotice.value = 'Pin saved. Setting the linked article\'s picture from this pin did not work; set it from the article.'
  } catch (e: any) {
    console.error('Failed to save pin', e)
    saveError.value =
      e?.data?.statusMessage ||
      e?.data?.message ||
      e?.message ||
      'Failed to save pin.'
  } finally {
    savingPin.value = false
  }
}

async function createArticleFromPin() {
  if (!editingPin.value) return

  createEntityError.value = ''
  createEntitySuccess.value = ''

  const title = String(editingPin.value.title || '').trim()
  if (!title) {
    createEntityError.value = 'Give the pin a title before creating an article.'
    return
  }

  creatingEntity.value = true

  try {
    const created = await $fetch(`/api/worlds/${worldId.value}/pins/create-entity`, {
      method: 'POST',
      body: {
        title,
        summary: editingPin.value.summary?.trim() || null,
        pinType: editingPin.value.pinType || 'location',
        image: editingPin.value.image || null,
        linkedMapId: editingPin.value.linkedMapId || null,
      }
    })

    editingPin.value.entityId = created.id
    editingPin.value.inheritFromEntity = true
    editingPin.value.image = null
    editingPin.value.imageUrl = created.imageUrl || null
    createEntitySuccess.value = `Created article: ${created.title}`

    await refreshWorldEntities()
  } catch (e: any) {
    console.error('Failed to create article from pin', e)
    createEntityError.value =
      e?.data?.statusMessage ||
      e?.data?.message ||
      e?.message ||
      'Failed to create article.'
  } finally {
    creatingEntity.value = false
  }
}

async function deletePin(pinId: string) {
  try {
    await $fetch(`/api/map-pins/${pinId}`, {
      method: 'DELETE'
    })

    pins.value = pins.value.filter((p) => p.id !== pinId)
    if (selectedPinId.value === pinId) selectedPinId.value = null
    if (editingPin.value?.id === pinId) closePinEditor()
  } catch (e) {
    console.error('Failed to delete pin', e)
  }
}

async function deleteSelectedRoad() {
  if (!selectedRoadId.value) return

  const roadId = String(selectedRoadId.value)
  await syncCurrentRoadObjects(currentRoadObjects.value.filter((road) => String(road.objectId) !== roadId))
  selectedRoadId.value = null
}

async function uploadPinImage(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]

  if (!file || !editingPin.value) return

  // Media ownership policy follow-up -- the upload route resolves and
  // verifies this pin's owning World from `mapId` server-side (it never
  // trusts a client-supplied worldId directly); `currentMapId` is the
  // World Map page's own already-known active map, so this is never a
  // guess.
  if (!currentMapId.value) {
    saveError.value = 'No active map to attach this pin image to.'
    return
  }

  saveError.value = ''

  const formData = new FormData()
  formData.append('file', file)
  formData.append('mapId', currentMapId.value)

  try {
    const result = await $fetch<{ file_id: string; image_url: string }>('/api/map-pins/upload-image', {
      method: 'POST',
      body: formData
    })

    editingPin.value.image = result.file_id
    editingPin.value.imageUrl = result.image_url
  } catch (e: any) {
    console.error('Failed to upload pin image', e)
    saveError.value =
      e?.data?.statusMessage ||
      e?.data?.message ||
      e?.message ||
      'Failed to upload image.'
  }
}

const entityOptions = computed(() => {
  return (worldEntities.value || [])
    .filter((entity: any) => MAP_RELEVANT_ENTITY_TYPES.has(String(entity.entity_type || '').toLowerCase()))
    .map((entity: any) => ({
      label: entity.title || `Entity ${entity.id}`,
      value: Number(entity.id),
      type: entity.entity_type || 'entity',
    }))
    .sort((a, b) => a.label.localeCompare(b.label))
})

const mapOptions = computed(() => {
  return (maps.value || [])
    .filter((m: any) => String(m.id) !== String(activeMap.value?.id || ''))
    .map((m: any) => ({
      id: String(m.id),
      title: String(m.title || 'Untitled Map'),
      slug: m.slug ? String(m.slug) : null,
    }))
    .sort((a, b) => a.title.localeCompare(b.title))
})

// Map Pin Configuration pass -- resolves through the World's own Marker
// Style catalog instead of the old hardcoded ICON_OPTIONS list. Only ever
// called with a pin's OWN stored icon id (never the unrelated Entity
// Location-block `locationType` field formatLocationType below also
// handles), so there is no domain collision in redefining this.
function iconLabel(icon: string | null | undefined) {
  return resolveMapPinMarkerStyleLabel(effectiveMapPinSettings.value.markerStyles, icon)
}

// Map Pin Configuration pass -- resolves a pin's stored Type id through
// the World's own Pin Types catalog. Deliberately a SEPARATE function from
// formatLocationType below: that one is also called with the Entity
// Location block's own free-text `locationType` field
// (pinLocationMetaLines), which has nothing to do with this catalog --
// conflating the two would make an entity's location type resolve (or
// fail to resolve) against pin Type ids it was never one of.
function pinTypeLabel(value: unknown) {
  return resolveMapPinTypeLabel(effectiveMapPinSettings.value.pinTypes, value)
}

function formatLocationType(value: any) {
  const raw = String(value || '').trim()
  if (!raw) return ''

  return raw
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase())
}

function formatPopulation(value: any) {
  if (value === null || value === undefined || value === '') return ''

  const numeric = Number(String(value).replace(/,/g, ''))
  if (!Number.isFinite(numeric)) return String(value)

  return numeric.toLocaleString()
}

function mapTitleById(id: any) {
  const needle = String(id || '')
  if (!needle) return ''
  return (maps.value || []).find((map: any) => String(map.id) === needle)?.title || needle
}

function locationTitleById(id: any) {
  const needle = String(id || '')
  if (!needle) return ''
  return (worldEntities.value || []).find((entity: any) => String(entity.id) === needle)?.title || needle
}

function pinLocationMetaLines(pin: any) {
  const core = pin?.entity?.location_core
  if (!core) return []

  const type = formatLocationType(core.locationType ?? core.location_type ?? core.type)
  const population = formatPopulation(core.population)
  const linkedMapId = String(core.linkedMapId ?? core.linked_map_id ?? '').trim()
  const parentLocationId = String(core.parentLocationId ?? core.parent_location_id ?? '').trim()

  return [
    type ? `Type: ${type}` : '',
    population ? `Population: ${population}` : '',
    linkedMapId ? `Linked Map: ${mapTitleById(linkedMapId)}` : '',
    parentLocationId ? `Parent Location: ${locationTitleById(parentLocationId)}` : ''
  ].filter(Boolean)
}

function openLinkedMap() {
  mapOpenNotice.value = ''
  const url = selectedPinMapUrl.value
  if (!url) {
    mapOpenNotice.value = selectedPin.value?.linkedMapRestricted
      ? "This pin's map hasn't been shared with you yet."
      : 'This pin has no map to open.'
    return
  }
  router.push(url)
}

const selectedPinContextEntity = computed(() => {
  const pin = selectedPin.value
  if (!pin) return null

  const displayType = pinTypeLabel(pin.pinType) || 'Location'
  const tags = [
    iconLabel(pin.icon),
    pin.hasLinkedEntity ? 'Linked Article' : '',
    pin.hasLinkedMap ? 'Linked Map' : '',
    !pin.hasLinkedEntity && !pin.hasLinkedMap ? 'Pin Note' : ''
  ].filter(Boolean)

  return {
    resolved: true,
    id: pin.entity?.id || pin.id,
    title: pin.resolvedTitle || pin.title || 'Selected Location',
    entityType: 'location',
    type: 'location',
    displayType,
    summary: pin.resolvedSummary || '',
    imageUrl: pin.resolvedImageUrl || '',
    url: selectedPinReadMoreUrl.value || '',
    tags,
    detailLines: pinLocationMetaLines(pin),
    destinationMapTitle: pin.linkedMap?.title || '',
    destinationMapUrl: selectedPinMapUrl.value || '',
    destinationMapRestricted: Boolean(pin.linkedMapRestricted),
    destinationMapNotice: mapOpenNotice.value
  }
})

function closeSelectedPinContext() {
  selectedPinId.value = null
  searchSelectedEntity.value = null
}

function openSelectedPinContextMap() {
  if (searchSelectedEntity.value?.destinationMapUrl) {
    router.push(searchSelectedEntity.value.destinationMapUrl)
    return
  }
  openLinkedMap()
}

// World-Wide Search pass -- §5.6's shell-to-page wiring. A search
// selection on the Map page opens the SAME WorldEntityContextDrawer
// instance pins already use; `searchSelectedEntity` is a second local
// ref (not a second drawer) so the existing pin-driven
// `selectedPinContextEntity` computed above is never touched. Selecting
// a search result clears any selected pin (`selectedPinId.value = null`)
// so the two can never stack -- the same "one ref, one drawer" rule a
// second pin click already follows.
const pendingSearchSelection = usePendingWorldSearchSelection()
const searchSelectionToken = useWorldSearchSelectionToken()
const searchSelectedEntity = ref<ResolvedWorldSearchEntity | null>(null)

watch(pendingSearchSelection, async (selection) => {
  if (!selection) return

  selectedPinId.value = null
  selectedRoadId.value = null

  const resolved = await resolveWorldSearchSelection(worldId.value, selection.result)

  // A later selection, a World switch, or a navigation already
  // superseded this one by the time the fetch above resolved -- discard
  // rather than clobber whatever the user is now looking at.
  if (!isSearchSelectionStillCurrent(selection.requestToken, searchSelectionToken.value)) return

  searchSelectedEntity.value = resolved
  pendingSearchSelection.value = null
}, { immediate: true })
</script>

<template>
  <div class="relative h-full w-full overflow-hidden bg-[#09111a]">

    <MapBreadcrumbs
      :active-map="activeMap"
      :world-root-map="worldRootMap"
      :ancestor-maps="ancestorMaps"
      @root="goToWorldRootMap"
      @ancestor="goToMapBySlug"
    />

    <MapBuildBanner
      :show="mode === 'build'"
      :active-tool="activeBuildTool"
      :cancellable="isPlacementTool(activeBuildTool)"
      :right-inset="rightPanelWidth"
      @cancel="cancelActiveTool"
    />

    <MapAreaTemplateEditor
      v-if="mapImageUrl && areaEditor && areaScale"
      :key="`${areaEditor.mode}-${areaEditor.id ?? 'new'}-${areaEditor.shape}`"
      :mode="areaEditor.mode"
      :shape="areaEditor.shape"
      :point="areaEditor.point"
      :scale="areaScale"
      :extent="mapExtent"
      :initial="areaEditor.initial"
      :saving="areaSaving"
      :error="areaError"
      @save="saveAreaEditor"
      @cancel="cancelAreaFlow"
      @draft="(value) => (areaDraftValue = value)"
    />

    <div
      v-if="mapImageUrl && areaPicking"
      data-area-pick-hint
      class="absolute top-32 left-[calc(var(--eldra-map-inset-left,0px)+1rem)] z-[1150] flex items-center gap-3 rounded-lg border border-eldra-accent/30 bg-eldra-panel/95 px-3 py-2 text-sm text-white shadow-xl backdrop-blur max-md:bottom-24 max-md:top-auto"
      role="status"
    >
      <span>{{ isPhone ? 'Tap' : 'Click' }} the map to place the {{ areaPicking }}.</span>
      <button type="button" data-area-pick-cancel class="rounded border border-white/20 px-2 py-0.5 hover:bg-white/10" @click="cancelAreaFlow">Cancel</button>
    </div>

    <MapMeasureHud
      v-if="mapImageUrl && measure.open"
      v-model:distance-text="measure.distanceText"
      v-model:unit="measure.unit"
      :status="measure.status"
      :can-edit="canEditScale"
      :ruler-phase="measure.ruler.phase"
      :calibration-phase="measure.calibration.phase"
      :distance="measure.distanceReadout"
      :pick-notice="measure.calibration.notice"
      :saving="measure.saving"
      :error="measure.error"
      :info="measure.notice"
      @close="measure.closeTool"
      @start-scale="measure.startScaleFlow"
      @cancel-scale="measure.cancelScaleFlow"
      @repick="measure.repick"
      @save="measure.saveScale"
    />

    <div
      v-if="roadSaveError"
      class="pointer-events-none absolute right-4 top-24 z-20 max-w-xs rounded-none border border-red-500/30 bg-[rgba(20,17,12,0.9)] px-4 py-2.5 text-xs text-red-200 backdrop-blur"
    >
      {{ roadSaveError }}
    </div>

    <div v-if="mapImageUrl" class="absolute inset-0 z-0">
      <WorldMapLeaflet
        ref="mapRenderer"
        :key="`${worldId}-${selectedMapSlug}-${mapImageUrl}`"
        :class="{ 'eldra-placing': placing }"
        :map-image-url="mapImageUrl"
        :scene="scene"
        :tile-enabled="activeMap?.tileEnabled"
        :tile-path="activeMap?.tilePath"
        :tile-min-zoom="activeMap?.tileMinZoom"
        :tile-max-zoom="activeMap?.tileMaxZoom"
        :tile-original-width="activeMap?.tileOriginalWidth"
        :tile-original-height="activeMap?.tileOriginalHeight"
        :pins="visiblePins"
        :selected-pin-id="selectedPinId"
        :selected-road-id="selectedRoadId"
        :selected-label-id="selectedLabelId"
        :selected-overlay-id="selectedOverlayId"
        :selected-token-id="selectedTokenId || null"
        :editing-road-style="editingRoadStylePreview"
        :build-mode="!measure.measureMode && (Boolean(placing) || (mode === 'build' && (activeBuildTool === 'pin' || activeBuildTool === 'road' || activeBuildTool === 'text')))"
        :road-mode="!measure.measureMode && mode === 'build' && activeBuildTool === 'road'"
        :move-mode="!measure.measureMode && mode === 'build' && activeBuildTool === 'move'"
        :measure-mode="measure.measureMode"
        :measure="measure.renderModel"
        :area-scale="areaScale"
        :selected-area-template-id="selectedAreaTemplateId || null"
        :area-draft="areaDraft"
        :pick-mode="Boolean(areaPicking)"
        :label-interactive="mode === 'build'"
        :viewport-insets="mapViewportInsets"
        :view-memory-key="mapViewMemoryKey(worldId, selectedMapSlug)"
        :focus-request="focusRequest"
        @select-pin="guardedSelectPin"
        @select-road="guardedSelectRoad"
        @select-label="guardedSelectLabel"
        @select-overlay="guardedSelectOverlay"
        @select-token="guardedSelectToken"
        @select-area-template="selectAreaTemplate"
        @change-area-template="onAreaTemplateChange"
        @pick-point="onAreaPickPoint"
        @measure-point="measure.addPoint"
        @measure-hover="measure.setHover"
        @map-extent="(extent) => (mapExtent = extent)"
        @map-click="onMapClick"
        @map-double-click="onMapDoubleClick"
        @move-object="handleMoveObject"
        @move-conflict="handleMoveConflict"
        @overlap-candidates="handleOverlapCandidates"
        @context-menu="onMapContextMenu"
      />
    </div>

    <div
      v-else-if="mapsLoading"
      class="flex h-full items-center justify-center"
    >
      <div class="text-center">
        <div class="text-xs uppercase tracking-[0.3em] text-[#9f9278]">Loading…</div>
      </div>
    </div>

    <div
      v-else-if="mapsError"
      class="flex h-full items-center justify-center"
    >
      <div class="max-w-sm text-center">
        <div class="text-xs uppercase tracking-[0.3em] text-red-300">Could Not Load Maps</div>
        <div class="mt-3 text-sm text-[#d8ceb8]">{{ mapsError }}</div>
      </div>
    </div>

    <MapEmptyState
      v-else
      :can-manage-maps="canManageMaps"
    />


    <MapLayerPanel
      :open="showLayerPanel"
      :scene="scene"
      :show-trigger="false"
      :can-manage-visibility="canManageVisibility"
      :layer-visibility="layerAudienceVisibility"
      :can-edit="canEditStack"
      :saving="layerStack.saving.value"
      :loading="layerStack.loading.value"
      :error="layerStack.error.value"
      :unavailable="!layerStack.loaded.value && !!layerStack.error.value"
      :active-layer-ids="layerStack.activeLayerByType.value"
      :selected="selectedForPanel"
      @close="showLayerPanel = !showLayerPanel"
      @toggle-layer="toggleSceneLayer"
      @set-layer-visibility="setLayerAudienceVisibility"
      @add-layer="onAddLayer"
      @rename-layer="onRenameLayer"
      @set-layer-locked="onSetLayerLocked"
      @set-layer-opacity="onSetLayerOpacity"
      @reorder-layers="onReorderLayers"
      @set-active-layer="(p) => layerStack.setActiveLayer(p.layerId)"
      @delete-layer="onDeleteLayer"
      @select-object="onSelectStackObject"
      @move-object-to-layer="onMoveObjectToLayer"
      @reorder-object="onReorderObject"
    />

    <MapBringPlayersPanel :bring="bringPlayers" />

    <!-- Player turn strip: compact, top of the map, right of the breadcrumbs and
         clear of the sidebar, toolbar row, Party rail and context drawer. On a
         narrow screen it moves BELOW the toolbar row (and nudges the Party rail
         down) so nothing is covered. The wrapper never takes pointer events; only
         the strip itself does. Managers never get this (they use the floating
         roster). -->
    <div
      v-if="turnStripVisible"
      class="pointer-events-none absolute top-3 z-30 flex justify-end left-[calc(var(--eldra-map-inset-left,0px)+1rem)] max-md:top-[8.25rem] max-md:left-3 max-md:!right-3"
      :style="{ right: `calc(${rightPanelWidth}px + 0.75rem)` }"
      data-testid="turn-strip-host"
    >
      <EncounterTurnStrip
        class="max-w-[46rem]"
        :tracker="encounterTracker"
        :map-id="currentMapId"
        :selected-token-id="selectedTokenId"
        @inspect="inspectEncounterCombatant"
        @locate-token="locateEncounterToken"
        @open-sheet="openEncounterSheet"
        @open-statblock="openEncounterStatblock"
        @close="encounterTracker.dismissStrip()"
      />
    </div>

    <!-- GM/Player notices, stacked in one column BELOW the toolbar so they never cover it. -->
    <div class="pointer-events-none absolute top-[8.5rem] z-40 flex max-w-[min(32rem,calc(100vw-2rem))] flex-col gap-2 left-[calc(var(--eldra-map-inset-left,0px)+1rem)] [&>*]:pointer-events-auto">
    <div
      v-if="encounterTracker.sharedNotice.value"
      data-testid="encounter-shared-notice"
      class="eldra-ornate-panel eldra-glass-surface flex max-w-[min(32rem,calc(100vw-2rem))] items-start gap-3 rounded-none border px-4 py-3 text-sm text-eldra-text-soft"
      role="status"
      aria-live="polite"
    >
      <span class="flex-1">The GM showed you an encounter: {{ encounterTracker.sharedNotice.value.title }}</span>
      <button type="button" class="text-xs uppercase tracking-wider text-eldra-accent hover:underline" data-testid="encounter-shared-open" @click="openSharedEncounter">Open</button>
      <button type="button" class="text-xs uppercase tracking-wider text-eldra-text-faint hover:text-eldra-text" @click="encounterTracker.acknowledge(encounterTracker.sharedNotice.value.id)">Dismiss</button>
    </div>

    <div
      v-if="requestedMapUnavailable && requestedMapRechecked === selectedMapSlug"
      data-testid="map-unavailable"
      class="eldra-ornate-panel eldra-glass-surface flex max-w-[min(32rem,calc(100vw-2rem))] items-start gap-3 rounded-none border px-4 py-3 text-sm text-eldra-text-soft"
      role="alert"
    >
      <span class="flex-1">That map isn't available to you. It may not have been shared yet, or it no longer exists. You're viewing the default map.</span>
      <button
        type="button"
        class="text-xs uppercase tracking-wider text-eldra-text-faint hover:text-eldra-text"
        @click="router.back()"
      >
        Go back
      </button>
      <button
        type="button"
        class="text-xs uppercase tracking-wider text-eldra-text-faint hover:text-eldra-text"
        @click="router.replace({ path: `/worlds/${worldId}` })"
      >
        Dismiss
      </button>
    </div>
    </div>

    <div
      v-if="stackNotice"
      class="eldra-ornate-panel eldra-glass-surface absolute bottom-6 z-40 flex max-w-[min(32rem,calc(100vw-2rem))] items-start gap-3 rounded-none border px-4 py-3 text-sm text-eldra-text-soft left-[calc(var(--eldra-map-inset-left,0px)+1rem)]"
      role="status"
      aria-live="polite"
    >
      <span class="flex-1">{{ stackNotice }}</span>
      <button
        type="button"
        class="text-xs uppercase tracking-wider text-eldra-text-faint hover:text-eldra-text"
        @click="stackNotice = ''"
      >
        Dismiss
      </button>
    </div>

    <!-- The map tool ribbon: Players get Measure / Encounter / My Character / Area
         Effect; anyone who authors or runs the session gets Layers / Measure /
         (Select / Move) / Add… / Encounter / Session…, by capability. One tool
         panel or menu at a time (claimToolPanel). -->
    <div
      v-if="mapImageUrl"
      :class="toolsMenuOpen ? 'z-50' : 'z-20'"
      class="pointer-events-none absolute top-20 left-[calc(var(--eldra-map-inset-left,0px)+1rem)] transition-[left] duration-200 max-md:left-3 max-md:!right-3"
      :style="{ right: `calc(${rightPanelWidth}px + 1rem)` }"
    >
      <MapToolRibbon
        :controls="ribbonControlList"
        :overflow="ribbonSplit.overflow"
        :tools-open="toolsMenuOpen"
        @activate="onRibbonActivate"
        @toggle-tools="toggleToolsMenu"
      />
    </div>

    <MapMyCharacterPicker
      v-if="myCharacterAnchor"
      :x="myCharacterAnchor.x"
      :y="myCharacterAnchor.y"
      :status="myCharactersStatus"
      :characters="myCharacters"
      pass-through="[data-map-ribbon]"
      :create-to="`/worlds/${worldId}/characters/create-v2`"
      @choose="chooseMyCharacter"
      @retry="loadMyCharacters"
      @close="myCharacterAnchor = null"
    />

    <div
      v-if="switchPrompt"
      class="eldra-ornate-panel eldra-glass-surface absolute top-32 z-[45] flex max-w-[min(28rem,calc(100vw-1.5rem))] flex-wrap items-center gap-3 rounded-none border px-4 py-3 text-sm text-eldra-text-soft left-[calc(var(--eldra-map-inset-left,0px)+1rem)] max-md:left-3"
      role="alertdialog"
      aria-label="Unsaved work"
      data-switch-prompt
      @keydown.escape.prevent.stop="cancelSwitch"
    >
      <span class="flex-1">{{ switchPrompt.message }}</span>
      <button
        type="button"
        class="eldra-button min-h-9 rounded-none px-3 text-xs [@media(pointer:coarse)]:min-h-11"
        data-switch-keep
        @click="cancelSwitch"
      >
        Keep editing
      </button>
      <button
        type="button"
        class="min-h-9 rounded-none border border-red-400/40 px-3 text-xs text-red-200 hover:text-red-100 [@media(pointer:coarse)]:min-h-11"
        data-switch-discard
        @click="confirmSwitch"
      >
        Discard and switch
      </button>
    </div>

    <MapAddTokenPanel
      v-if="showAddToken && mapImageUrl"
      v-model:visible="addTokenVisible"
      :world-id="worldId"
      :selected-ref="placing?.sourceType === 'enemy' ? placing.sourceRef : ''"
      class="absolute bottom-24 top-32 z-30 left-[calc(var(--eldra-map-inset-left,0px)+1rem)] h-fit"
      :anchored="Boolean(combatantAnchor)"
      @choose="chooseEnemy"
      @close="closeAddToken"
    />

    <!-- The Party rail: whenever there is a Campaign/Party context, and also while
         the roster is loading or its last read failed, and for a manager with no
         Party (an explicit "No Party") -- so an outage, a refusal or a slow read
         never looks like "no Party". -->
    <div
      v-if="mapImageUrl && (mapTokens.rail.value.contexts.length || mapTokens.railStatus.value !== 'ready' || isWorldManager)"
      class="pointer-events-none absolute bottom-24 top-32 z-20 flex flex-col items-end transition-[right] duration-200"
      data-map-occluder
      :class="[rightPanelWidth ? 'max-md:hidden' : '', turnStripVisible ? 'max-md:top-[16rem]' : '']"
      :style="{ right: `calc(${rightPanelWidth}px + 0.75rem)` }"
    >
      <MapPartyRail
        class="pointer-events-auto max-h-full"
        :contexts="mapTokens.rail.value.contexts"
        :selected-key="mapTokens.rail.value.selectedKey"
        :members="mapTokens.rail.value.members"
        :placed-ids="placedCharacterIds"
        :active-id="inspectedCharacterId"
        :status="mapTokens.railStatus.value"
        :is-manager="isWorldManager"
        :campaigns-href="`/worlds/${worldId}/campaigns`"
        @retry="mapTokens.loadRail()"
        @select-context="mapTokens.selectContext"
        @open="openRosterCharacter"
        @drop="onRosterDrop"
        @menu="onRailMenu"
      />
    </div>

    <div
      v-if="placing || mapTokens.notice.value"
      class="eldra-ornate-panel eldra-glass-surface absolute bottom-20 left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 border px-4 py-2 text-sm text-eldra-text"
      role="status"
      aria-live="polite"
    >
      <span v-if="mapTokens.notice.value">{{ mapTokens.notice.value }}</span>
      <span v-else>{{ isPhone ? 'Tap' : 'Click' }} the map to place {{ placing?.name }}</span>
      <button
        type="button"
        class="text-xs uppercase tracking-wider text-eldra-text-faint hover:text-eldra-text"
        @click="mapTokens.notice.value ? (mapTokens.notice.value = '') : (placing = null)"
      >
        {{ mapTokens.notice.value ? 'Dismiss' : 'Cancel' }}
      </button>
    </div>

    <FloatingWindowHost
      ref="windowHost"
      :world-id="worldId"
      :rolls="mapRolls"
      :tracker="encounterTracker"
      :map-id="currentMapId"
      :selected-token-id="selectedTokenId"
      @select-token="selectToken"
      @locate-token="locateEncounterToken"
      @open-sheet="openEncounterSheet"
      @open-statblock="openEncounterStatblock"
    />

    <WorldEntityContextDrawer
      v-if="tokenContextEntity"
      open
      content="detail"
      :entity="tokenContextEntity"
      :world-id="worldId"
      :mode="mode"
      @close="clearTokenSelection"
    >
      <template
        v-if="inspectedEnemyToken || summaryCharacterId"
        #lead
      >
        <MapCharacterSummary
          v-if="!inspectedEnemyToken && summaryCharacterId"
          :key="summaryCharacterId"
          :world-id="worldId"
          :character-id="summaryCharacterId"
          :conditions="summaryConditions"
          @status="(value) => (summaryStatus = value)"
        />
        <button
          v-if="inspectedEnemyToken"
          type="button"
          class="eldra-button mb-3 h-9 px-3 text-sm"
          data-open-statblock-window
          @click="openInspectedEnemyInWindow"
        >
          Open in floating window
        </button>
        <EnemyTokenPanel
          v-if="inspectedEnemyToken"
          :key="inspectedEnemyToken.id"
          class="-mx-4"
          :world-id="worldId"
          :map-id="currentMapId"
          :token-id="inspectedEnemyToken.id"
          :token-name="inspectedEnemyToken.name"
          :rolls="mapRolls"
          @unavailable="clearTokenSelection"
        />
      </template>
      <template #footer>
        <MapTokenControls
          :token="selectedToken"
          :sheet-url="inspectorLinks.sheetUrl"
          :article-url="inspectorLinks.articleUrl"
          :can-place="Boolean(inspectedMember?.canPlace) && (!selectedToken || selectedToken.canMove)"
          :extent="mapExtent"
          @place="startPlacingInspected"
          @resize="(size) => selectedToken && mapTokens.update(selectedToken.id, { size })"
          @rename="(name) => selectedToken && mapTokens.update(selectedToken.id, { name })"
          @visibility="(visibility) => selectedToken && mapTokens.update(selectedToken.id, { visibility })"
          @remove="removeSelectedToken"
          @open-sheet="openInspectedCharacterSheet"
        />
      </template>
    </WorldEntityContextDrawer>

    <WorldEntityContextDrawer
      v-else
      :open="Boolean((selectedPin && mode === 'play') || searchSelectedEntity)"
      :entity="searchSelectedEntity || selectedPinContextEntity"
      :world-id="worldId"
      :mode="mode"
      :allow-build-actions="false"
      :hide-read-more="searchSelectedEntity ? Boolean(searchSelectedEntity.hideReadMore) : !selectedPinReadMoreUrl"
      @close="closeSelectedPinContext"
      @open-map="openSelectedPinContextMap"
    />

    <MapSelectedPinCard
      :open="Boolean(selectedPin && mode === 'build' && activeBuildTool !== 'image-overlay' && !showPinEditor)"
      :selected-pin="selectedPin"
      :format-location-type="pinTypeLabel"
      :icon-label="iconLabel"
      @edit="editPin(selectedPin)"
      @delete="deletePin(selectedPin.id)"
    />

    <MapRoadEditor
      :open="mode === 'build' && (activeBuildTool === 'select' || activeBuildTool === 'move') && !!selectedRoad"
      :editing-road="editingRoadDraft"
      :vertex-count="Array.isArray(selectedRoad?.geometry?.coordinates) ? selectedRoad.geometry.coordinates.length : 0"
      :saving="savingRoad"
      :save-error="roadEditorSaveError"
      :can-manage-visibility="canManageVisibility"
      :visibility="selectedRoad ? effectiveObjectVisibility(selectedRoad.objectId) : 'world'"
      @close="closeRoadEditor"
      @save="saveRoadEditor"
      @delete="deleteSelectedRoad"
      @start-move="setActiveBuildTool('move')"
      @set-visibility="(value) => selectedRoad && setObjectVisibility(selectedRoad.objectId, value)"
    />

    <MapLabelEditor
      :open="Boolean(editingLabelDraft) && (activeBuildTool === 'text' || activeBuildTool === 'select' || activeBuildTool === 'move')"
      :is-new="isNewLabelDraft"
      :editing-label="editingLabelDraft"
      :saving="savingLabel"
      :save-error="labelSaveError"
      :can-manage-visibility="canManageVisibility"
      :visibility="selectedLabel ? effectiveObjectVisibility(selectedLabel.objectId) : 'world'"
      @close="closeLabelEditor"
      @save="saveLabelEditor"
      @delete="deleteSelectedLabel"
      @duplicate="duplicateSelectedLabel"
      @start-move="setActiveBuildTool('move')"
      @set-visibility="(value) => selectedLabel && setObjectVisibility(selectedLabel.objectId, value)"
    />

    <MapPinEditor
      :open="showPinEditor"
      :editing-pin="editingPin"
      :world-id="worldId"
      :saving-pin="savingPin"
      :save-error="saveError"
      :creating-entity="creatingEntity"
      :create-entity-error="createEntityError"
      :create-entity-success="createEntitySuccess"
      :entity-options="entityOptions"
      :map-options="mapOptions"
      :can-manage-visibility="canManageVisibility"
      :audience="editingPin ? effectivePinAudience(editingPin) : { mode: 'inherit' }"
      :world-members="worldMembersForAudience"
      :world-members-pending="worldMembersForAudiencePending"
      :world-members-error="worldMembersForAudienceError"
      :map-pin-settings="mapPinSettings"
      :map-pin-settings-pending="mapPinSettingsPending"
      :map-pin-settings-error="mapPinSettingsError"
      :can-manage-pin-settings="canManagePinSettings"
      :adding-pin-type="addingPinType"
      :add-pin-type-error="addPinTypeError"
      @close="closePinEditor"
      @save="savePin"
      @create-article="createArticleFromPin"
      @upload-image="uploadPinImage"
      @start-move="setActiveBuildTool('move')"
      :reveal-linked-content="editingPin?.revealLinkedContent === true"
      :pending-reveal="pendingPinReveal?.targets ?? null"
      :reveal-busy="pinRevealBusy"
      :reveal-result="pinRevealResult"
      @set-audience="(value) => editingPin?.id && requestPinAudience(editingPin.id, value)"
      @reveal="(action) => action === 'confirm' ? confirmPinReveal() : action === 'cancel' ? cancelPinReveal() : setPinRevealLinked(action === 'linked-on')"
      @add-pin-type="addPinType"
      @select-added-pin-type="(id) => { if (editingPin) editingPin.pinType = id }"
      @set-artwork-adjustment="(value) => { if (editingPin) editingPin.artworkAdjustment = value }"
    />

    <MapImageOverlayEditor
      :open="showImageOverlayEditor"
      :editing-overlay="editingImageOverlay"
      :world-id="worldId"
      :saving-overlay="savingImageOverlay"
      :save-error="imageOverlaySaveError"
      :size-notice="imageOverlaySizeNotice"
      :can-manage-visibility="canManageVisibility"
      :visibility="editingImageOverlay?.objectId ? effectiveObjectVisibility(editingImageOverlay.objectId) : 'world'"
      @close="closeImageOverlayEditor"
      @save="saveImageOverlay"
      @remove="removeImageOverlay"
      @duplicate="duplicateImageOverlay"
      @fit-to-map="fitEditingOverlayToMap"
      @set-visibility="(value) => editingImageOverlay?.objectId && setObjectVisibility(editingImageOverlay.objectId, value)"
    />

    <MapObjectOverlapChooser
      v-if="overlapChooserPosition && overlapChooserCandidates.length"
      :candidates="overlapChooserCandidates"
      :client-x="overlapChooserPosition.x"
      :client-y="overlapChooserPosition.y"
      @choose="chooseOverlapCandidate"
      @close="closeOverlapChooser"
    />

    <MapGrantDialog
      v-if="grantTarget"
      :world-id="worldId"
      :character="grantTarget"
      @close="grantTarget = null"
    />

    <MapPinRevealDialog
      v-if="!showPinEditor && (pendingPinReveal || pinRevealResult)"
      :targets="pendingPinReveal?.targets ?? null"
      :busy="pinRevealBusy"
      :result="pinRevealResult"
      @confirm="confirmPinReveal"
      @cancel="cancelPinReveal"
      @dismiss="pinRevealResult = null"
    />

    <MapContextMenu
      v-if="menuState"
      :key="`${menuState.menu.clientX}-${menuState.menu.clientY}-${menuState.menu.target.kind}`"
      :title="menuState.menu.title"
      :x="menuState.menu.clientX"
      :y="menuState.menu.clientY"
      :actions="menuState.actions"
      :pickers="menuPickers"
      :unavailable="menuState.stale ? 'This is no longer available.' : ''"
      :start-picker="menuState.menu.invocation === 'area' ? 'add-quick-overlay' : undefined"
      pass-through="[data-map-ribbon]"
      @action="runMenuAction"
      @pick="(payload) => runMenuAction(payload.actionId, payload.itemId)"
      @close="closeContextMenu"
    />

  </div>
</template>
