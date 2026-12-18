<script setup lang="ts">
// Stays ahead of definePageMeta() rather than adding another instance of
// this file's own pre-existing "imports after definePageMeta" pattern --
// the same exception precedent established elsewhere this session for
// new imports.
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
import AdminMapPinSettingsPanel from '~/components/admin/AdminMapPinSettingsPanel.vue'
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

definePageMeta({
  layout: 'world-workspace'
})

import WorldEntityContextDrawer from '~/components/world/WorldEntityContextDrawer.vue'
import MapBreadcrumbs from '~/components/world/map/MapBreadcrumbs.vue'
import MapImageOverlayEditor from '~/components/world/map/MapImageOverlayEditor.vue'
import MapLayerPanel from '~/components/world/map/MapLayerPanel.vue'
import MapSelectedPinCard from '~/components/world/map/MapSelectedPinCard.vue'
import MapPinEditor from '~/components/world/map/MapPinEditor.vue'
import MapBuildBanner from '~/components/world/map/MapBuildBanner.vue'
import MapRoadEditor from '~/components/world/map/MapRoadEditor.vue'
import MapEmptyState from '~/components/world/map/MapEmptyState.vue'
import { canEditWorldMaps, canManageMapPinSettings, canManageMapVisibility } from '~/lib/eldra/world-map-eligibility'
import { useWorldMapVisibilityStream, type MapVisibilityStreamEvent } from '~/composables/useWorldMapVisibilityStream'
import { resolveMapVisibilityRefetchPlan } from '~/lib/eldra/map-visibility-refetch'
import type { Audience, AudienceMember } from '~/lib/eldra/audience'
import { audienceFromPinRow, audienceToPinRow } from '~/lib/eldra/map-pin-audience'
import type { LayerObject, SceneModel } from '~/lib/eldra/scene'

const route = useRoute()
const router = useRouter()
const worldId = computed(() => String(route.params.id || ''))
const selectedMapSlug = computed(() => String(route.query.map || ''))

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
const scene = ref<SceneModel>({
  id: 'world-map-scene',
  title: 'World Map',
  layers: [
    {
      id: 'base-map',
      label: 'Base Map',
      visible: true,
      locked: true,
      objects: [],
    },
    {
      id: 'pins',
      label: 'Pins',
      visible: showPins.value,
      objects: [],
    },
    {
      id: 'image-overlays',
      label: 'Image Overlays',
      visible: true,
      objects: [],
    },
    {
      id: 'roads',
      label: 'Roads',
      visible: true,
      objects: [],
    },
    {
      id: 'labels',
      label: 'Text / Labels',
      visible: true,
      objects: [],
    },
  ],
})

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

// Owner/GM only (world.settings.edit) -- gates both the "Add Type…"
// affordance inside MapPinEditor and the standalone "Pin Settings" Build
// Tool entry point below.
const canManagePinSettings = computed(() => canManageMapPinSettings(world.value?.capabilities))
const showPinSettingsPanel = ref(false)

// AdminMapPinSettingsPanel.vue is self-contained (its own fetch/save), so
// this page's own mapPinSettings ref -- which visiblePins/iconLabel/
// pinTypeLabel all read from -- would otherwise go stale behind the
// modal. Refetching on close means the GM's own already-open map picks up
// every edit the moment they're done, with no manual page refresh.
watch(showPinSettingsPanel, (open) => {
  if (!open) void loadMapPinSettings()
})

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

const activeMap = computed(() => {
  const list = maps.value || []

  if (selectedMapSlug.value) {
    const bySlug = list.find((m: any) => String(m.slug || '') === selectedMapSlug.value)
    if (bySlug) return bySlug
  }

  return list.find((m: any) => m.isDefaultWorldMap) || list[0] || null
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
      await createLayerObjectOnServer(mapId, layerId, object)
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
  const objects = await fetchLayerObjectsForMap(mapId)

  applySceneLayerObjectsToCache(mapId, {
    imageOverlays: objects.filter((entry) => entry.layerId === 'image-overlays').map((entry) => entry.object),
    roads: objects.filter((entry) => entry.layerId === 'roads').map((entry) => entry.object),
    labels: objects.filter((entry) => entry.layerId === 'labels').map((entry) => entry.object),
  })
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

const currentImageOverlayObject = computed(() => {
  return currentImageOverlayObjects.value.find((object) => String(object?.objectType || '').trim().toLowerCase() === 'image-overlay') || null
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

function buildImageOverlayObjectFromDraft(draft: any, existing: LayerObject | null) {
  const now = new Date().toISOString()
  const imageUrl = String(draft?.imageUrl || '').trim()
  const nextOpacity = Number(draft?.opacity)

  return {
    objectId: String(existing?.objectId || draft?.objectId || `image-overlay-${currentMapId.value}`),
    objectType: 'image-overlay',
    objectSchemaVersion: '1',
    visible: true,
    geometry: {
      type: 'bounds',
      coordinates: {
        anchor: 'map',
      },
    },
    properties: {
      name: String(draft?.name || 'Image Overlay'),
      imageFileId: String(draft?.imageFileId || '').trim() || null,
      imageUrl,
    },
    style: {
      opacity: Number.isFinite(nextOpacity) ? Math.max(0, Math.min(1, nextOpacity)) : 0.65,
    },
    createdAt: String(existing?.createdAt || now),
    updatedAt: now,
    name: String(draft?.name || 'Image Overlay'),
  }
}

const runtimeImageOverlayObjects = computed<LayerObject[]>(() => {
  if (!showImageOverlayEditor.value || !editingImageOverlay.value) {
    return currentImageOverlayObjects.value
  }

  const previewImageUrl = String(editingImageOverlay.value.imageUrl || '').trim()
  if (!previewImageUrl) {
    return currentImageOverlayObjects.value
  }

  return [buildImageOverlayObjectFromDraft(editingImageOverlay.value, currentImageOverlayObject.value)]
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

watch(
  runtimeImageOverlayObjects,
  (objects) => {
    const overlayLayer = scene.value.layers.find((layer) => layer.id === 'image-overlays')
    if (!overlayLayer) return
    overlayLayer.objects = objects
  },
  { immediate: true, deep: true }
)

watch(
  pinLayerObjects,
  (objects) => {
    const pinsLayer = scene.value.layers.find((layer) => layer.id === 'pins')
    if (!pinsLayer) return
    pinsLayer.objects = objects
  },
  { immediate: true }
)

watch(
  runtimeRoadObjects,
  (objects) => {
    const roadsLayer = scene.value.layers.find((layer) => layer.id === 'roads')
    if (!roadsLayer) return
    roadsLayer.objects = objects
  },
  { immediate: true, deep: true }
)

watch(
  runtimeLabelObjects,
  (objects) => {
    const labelsLayer = scene.value.layers.find((layer) => layer.id === 'labels')
    if (!labelsLayer) return
    labelsLayer.objects = objects
  },
  { immediate: true, deep: true }
)

const selectedPinId = ref<string | null>(null)

watch(currentMapId, () => {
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
  const pinsLayer = scene.value.layers.find((layer) => layer.id === 'pins')
  if (pinsLayer && pinsLayer.visible !== value) {
    pinsLayer.visible = value
  }

  if (!value) {
    selectedPinId.value = null
  }
})

function toggleSceneLayer(payload: { layerId: string; visible: boolean }) {
  const layer = scene.value.layers.find((entry) => entry.id === payload.layerId)
  if (!layer || layer.locked) return

  layer.visible = payload.visible

  if (payload.layerId === 'pins') {
    showPins.value = payload.visible
  }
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
    if (layer.id === 'pins') continue
    result[layer.id] = effectiveObjectVisibility(layer.id)
  }
  return result
})

function setLayerAudienceVisibility(payload: { layerId: string; visibility: 'world' | 'private' }) {
  if (payload.layerId === 'pins') return
  setObjectVisibility(payload.layerId, payload.visibility)
}

function imageOverlayObjectToDraft(object: LayerObject) {
  const imageFileId = String(object?.properties?.imageFileId || object?.properties?.fileId || '').trim()
  const imageUrl = String(object?.properties?.imageUrl || '').trim() || (imageFileId ? `/api/assets/${imageFileId}` : '')

  return {
    objectId: String(object?.objectId || ''),
    name: String(object?.name || object?.properties?.name || 'Image Overlay'),
    imageFileId,
    imageUrl,
    opacity: Number.isFinite(Number(object?.style?.opacity ?? object?.properties?.opacity))
      ? Number(object?.style?.opacity ?? object?.properties?.opacity)
      : 0.65,
  }
}

function openImageOverlayEditor() {
  setActiveBuildTool('image-overlay')

  imageOverlaySaveError.value = ''
  editingImageOverlay.value = currentImageOverlayObject.value
    ? imageOverlayObjectToDraft(currentImageOverlayObject.value)
    : {
        objectId: '',
        name: 'Image Overlay',
        imageFileId: '',
        imageUrl: '',
        opacity: 0.65,
      }
  showImageOverlayEditor.value = true
}

function closeImageOverlayEditor(nextTool: BuildTool = 'select') {
  showImageOverlayEditor.value = false
  editingImageOverlay.value = null
  imageOverlaySaveError.value = ''
  if (mode.value === 'build') {
    activeBuildTool.value = nextTool
  }
}

async function removeImageOverlay() {
  await syncCurrentImageOverlayObjects([])
  closeImageOverlayEditor()
}

async function saveImageOverlay() {
  if (!editingImageOverlay.value || !currentMapId.value) return

  const imageUrl = String(editingImageOverlay.value.imageUrl || '').trim()
  if (!imageUrl) {
    imageOverlaySaveError.value = 'Choose an image for the overlay.'
    return
  }

  imageOverlaySaveError.value = ''

  savingImageOverlay.value = true
  try {
    const overlayObject = buildImageOverlayObjectFromDraft(editingImageOverlay.value, currentImageOverlayObject.value)

    await syncCurrentImageOverlayObjects([overlayObject])
    closeImageOverlayEditor()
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

  if (plan.refreshLayerObjects) await loadSceneLayerObjectsForMap(idAfter)
  if (plan.refreshPins) await fetchPins()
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

const selectedPinReadMoreUrl = computed(() => {
  if (!selectedPin.value?.entity?.id) return null
  return `/worlds/${worldId.value}/entities/${selectedPin.value.entity.id}`
})

const selectedPinMapUrl = computed(() => {
  if (!selectedPin.value?.linkedMap?.slug) return null
  return `/worlds/${worldId.value}?map=${selectedPin.value.linkedMap.slug}`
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
  else if (selectedPin.value && mode.value === 'play') right = 380
  return { left, right }
})
const savingPin = ref(false)
const saveError = ref('')
const creatingEntity = ref(false)
const createEntityError = ref('')
const createEntitySuccess = ref('')
const editingPin = ref<any | null>(null)

const showLayerPanel = ref(false)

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

function onBuildKeydown(event: KeyboardEvent) {
  if (mode.value === 'build' && activeBuildTool.value === 'text' && editingLabelDraft.value) {
    if (event.key === 'Escape') {
      event.preventDefault()
      closeLabelEditor()
    }
    return
  }

  if (mode.value !== 'build' || activeBuildTool.value !== 'road') return
  if (roadDraftVertices.value.length === 0) return

  if (event.key === 'Escape') {
    event.preventDefault()
    cancelRoadDraft()
  } else if (event.key === 'Backspace') {
    event.preventDefault()
    undoLastRoadVertex()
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

function handleOverlapCandidates(payload: { candidates: OverlapCandidate[]; clientX: number; clientY: number }) {
  overlapChooserCandidates.value = payload.candidates
  overlapChooserPosition.value = { x: payload.clientX, y: payload.clientY }
}

function closeOverlapChooser() {
  overlapChooserCandidates.value = []
  overlapChooserPosition.value = null
}

function chooseOverlapCandidate(candidate: OverlapCandidate) {
  if (candidate.kind === 'pin') selectPin(candidate.objectId, { force: true })
  if (candidate.kind === 'label') selectLabel(candidate.objectId, { force: true })
  if (candidate.kind === 'road') selectRoad(candidate.objectId, { force: true })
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
async function handleMoveConflict(payload: { kind: 'pin' | 'label' | 'road'; objectId: string }) {
  const message = 'This object changed or was deleted by someone else while you were moving it. Your move was not saved; the latest version has been reloaded.'

  if (payload.kind === 'pin') {
    await reconcileAfterPinMoveFailure(payload.objectId, message)
  } else if (payload.kind === 'label') {
    await reconcileAfterLabelMoveFailure(payload.objectId, message)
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
) {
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

async function setPinAudience(pinId: string, audience: Audience) {
  if (!pinId) return

  const result = await $fetch<{ success: boolean; pinId: string; audience: Audience }>(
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
    linkedMapId: editingPin.value.linkedMapId || null,
    summary: editingPin.value.summary?.trim() ? editingPin.value.summary.trim() : null,
    image: editingPin.value.image || null,
    inheritFromEntity: editingPin.value.inheritFromEntity === true,
    artworkAdjustment: editingPin.value.artworkAdjustment || null,
  }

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
    } else {
      const created = await $fetch('/api/map-pins', {
        method: 'POST',
        body: {
          mapId: activeMap.value.id,
          ...payload
        }
      })

      pins.value.push(created)
      selectedPinId.value = created.id
    }

    await syncLinkedArticleSummaryFromPin(payload)
    await fetchPins()

    closePinEditor()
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
  if (!selectedPin.value?.linkedMap?.slug) return
  router.push(`/worlds/${worldId.value}?map=${selectedPin.value.linkedMap.slug}`)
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
    destinationMapUrl: selectedPinMapUrl.value || ''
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
    />

    <div
      v-if="roadSaveError"
      class="pointer-events-none absolute right-4 top-24 z-20 max-w-xs rounded-none border border-red-500/30 bg-[rgba(20,17,12,0.9)] px-4 py-2.5 text-xs text-red-200 backdrop-blur"
    >
      {{ roadSaveError }}
    </div>

    <div v-if="mapImageUrl" class="absolute inset-0 z-0">
      <WorldMapLeaflet
        :key="`${worldId}-${selectedMapSlug}-${mapImageUrl}`"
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
        :editing-road-style="editingRoadStylePreview"
        :build-mode="mode === 'build' && (activeBuildTool === 'pin' || activeBuildTool === 'road' || activeBuildTool === 'text')"
        :road-mode="mode === 'build' && activeBuildTool === 'road'"
        :move-mode="mode === 'build' && activeBuildTool === 'move'"
        :label-interactive="mode === 'build'"
        :viewport-insets="mapViewportInsets"
        @select-pin="selectPin"
        @select-road="selectRoad"
        @select-label="selectLabel"
        @map-click="onMapClick"
        @map-double-click="onMapDoubleClick"
        @move-object="handleMoveObject"
        @move-conflict="handleMoveConflict"
        @overlap-candidates="handleOverlapCandidates"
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
      @close="showLayerPanel = !showLayerPanel"
      @toggle-layer="toggleSceneLayer"
      @set-layer-visibility="setLayerAudienceVisibility"
    />

    <div
      v-if="mapImageUrl"
      class="absolute top-20 z-20 inline-flex items-center gap-2 left-[calc(var(--eldra-map-inset-left,0px)+1rem)] transition-[left] duration-200"
      role="toolbar"
      aria-label="Map tools"
    >
      <button
        type="button"
        class="eldra-map-control inline-flex items-center gap-2 rounded-none px-3 py-2 text-xs font-semibold uppercase tracking-[0.2em]"
        :aria-pressed="showLayerPanel"
        @click="showLayerPanel = !showLayerPanel"
      >
        <UIcon
          name="i-lucide-layers-3"
          class="eldra-map-control-icon h-4 w-4"
        />
        <span>Layers</span>
      </button>

      <button
        v-if="mode === 'build'"
        type="button"
        class="eldra-map-control rounded-none px-3 py-2 text-xs font-semibold uppercase tracking-[0.2em]"
        :aria-pressed="activeBuildTool === 'road'"
        @click="setActiveBuildTool('road')"
      >
        Road
      </button>

      <button
        v-if="mode === 'build'"
        type="button"
        class="eldra-map-control rounded-none px-3 py-2 text-xs font-semibold uppercase tracking-[0.2em]"
        :aria-pressed="activeBuildTool === 'select'"
        @click="setActiveBuildTool('select')"
      >
        Select
      </button>

      <button
        v-if="mode === 'build'"
        type="button"
        class="eldra-map-control rounded-none px-3 py-2 text-xs font-semibold uppercase tracking-[0.2em]"
        :aria-pressed="activeBuildTool === 'move'"
        @click="setActiveBuildTool('move')"
      >
        Move
      </button>

      <button
        v-if="mode === 'build'"
        type="button"
        class="eldra-map-control rounded-none px-3 py-2 text-xs font-semibold uppercase tracking-[0.2em]"
        :aria-pressed="activeBuildTool === 'pin'"
        @click="setActiveBuildTool('pin')"
      >
        Pin
      </button>

      <button
        v-if="mode === 'build'"
        type="button"
        class="eldra-map-control rounded-none px-3 py-2 text-xs font-semibold uppercase tracking-[0.2em]"
        :aria-pressed="activeBuildTool === 'text'"
        @click="setActiveBuildTool('text')"
      >
        Text
      </button>

      <button
        v-if="mode === 'build'"
        type="button"
        class="eldra-map-control inline-flex items-center gap-2 rounded-none px-3 py-2 text-xs font-semibold uppercase tracking-[0.2em]"
        :aria-pressed="activeBuildTool === 'image-overlay'"
        @click="openImageOverlayEditor"
      >
        <UIcon
          name="i-lucide-image"
          class="eldra-map-control-icon h-4 w-4"
        />
        <span>{{ currentImageOverlayObject ? 'Edit Overlay' : 'Add Overlay' }}</span>
      </button>

      <!-- Map Pin Configuration pass -- the GM-reachable entry point to
           AdminMapPinSettingsPanel.vue called out in CLAUDE.md's Game
           Admin section: reachable here without platform-admin status,
           since /worlds/:id/admin is gated by a platform-admin
           middleware a World GM may not satisfy. Owner/GM only
           (world.settings.edit). -->
      <button
        v-if="mode === 'build' && canManagePinSettings"
        type="button"
        class="eldra-map-control inline-flex items-center gap-2 rounded-none px-3 py-2 text-xs font-semibold uppercase tracking-[0.2em]"
        @click="showPinSettingsPanel = true"
      >
        <UIcon
          name="i-lucide-map-pin"
          class="eldra-map-control-icon h-4 w-4"
        />
        <span>Pin Settings</span>
      </button>
    </div>



    <WorldEntityContextDrawer
      :open="Boolean((selectedPin && mode === 'play') || searchSelectedEntity)"
      :entity="searchSelectedEntity || selectedPinContextEntity"
      :world-id="worldId"
      :mode="mode"
      :allow-build-actions="false"
      :hide-read-more="Boolean(searchSelectedEntity?.hideReadMore)"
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
      @set-audience="(value) => editingPin?.id && setPinAudience(editingPin.id, value)"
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
      :can-manage-visibility="canManageVisibility"
      :visibility="editingImageOverlay?.objectId ? effectiveObjectVisibility(editingImageOverlay.objectId) : 'world'"
      @close="closeImageOverlayEditor"
      @save="saveImageOverlay"
      @remove="removeImageOverlay"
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

    <UModal
      v-if="canManagePinSettings"
      v-model:open="showPinSettingsPanel"
      title="Map Pin Settings"
      description="Manage this World's Pin Types, Marker Styles, and pin color palette."
      :ui="{ content: 'max-w-3xl' }"
    >
      <template #body>
        <AdminMapPinSettingsPanel :world-id="worldId" />
      </template>
    </UModal>

  </div>
</template>
