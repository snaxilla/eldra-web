<script setup lang="ts">
import WorldMentionText from '~/components/world/WorldMentionText.vue'
import { renderMarkdown } from '~/utils/renderMarkdown'
import { buildHomebrewForgeRoute, shouldShowSpellHomebrewActions } from '~/components/world/worldEntityHomebrewActions'
import {
  readableText as collectionClientReadableText,
  itemCodeLabel as collectionClientItemCodeLabel,
  serverMetaLines as resolveServerMetaLines
} from '~/lib/world-entity-collection/server-meta-lines'
import { canCreateWorldEntities, canDeleteWorldEntities, canEditWorldEntities, supportsDirectEdit } from '~/components/world/worldEntityDirectEditEligibility'
import { canEditWorldSettings } from '~/lib/eldra/world-settings-eligibility'
import { isSafeCollectionReturnPath, writeDraftTransfer } from '~/lib/world-entity-collection/direct-edit-navigation'
import {
  buildClassArticleMarkdownFromBlocks,
  buildSpeciesArticleMarkdownFromBlocks
} from '~/lib/world-entity-collection/catalogue-article-markdown'
import WorldEntityDirectEditDialog from '~/components/world/WorldEntityDirectEditDialog.vue'
import WorldMediaPicker from '~/components/world/WorldMediaPicker.vue'
import { buildCardThumbnailUrl } from '~/lib/media/thumbnail-url'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'

const props = defineProps<{
  entityType: string
  pageKey: string
  title: string
  eyebrow?: string
  description?: string
  searchPlaceholder?: string
  emptyMessage?: string
}>()

const route = useRoute()
const router = useRouter()
const worldId = computed(() => String(route.params.id || ''))

const search = ref('')

const collectionViewOptions = [
  { key: 'grid', label: 'Grid', icon: 'i-lucide-layout-grid' },
  { key: 'list', label: 'List', icon: 'i-lucide-list' }
] as const

type CollectionView = typeof collectionViewOptions[number]['key']

function defaultCollectionViewForPage(): CollectionView {
  const type = normalizeEntityType(props.entityType)
  const page = normalizeEntityType(props.pageKey)

  return ['item', 'items', 'spell', 'spells'].includes(type) ||
    ['item', 'items', 'spell', 'spells'].includes(page)
    ? 'list'
    : 'grid'
}

const collectionView = ref<CollectionView>(defaultCollectionViewForPage())

const collectionResultsClass = computed(() => [
  'eldra-collection-results mt-6',
  collectionView.value === 'list'
    ? 'eldra-collection-list'
    : 'eldra-collection-grid'
])

watch(
  () => [props.entityType, props.pageKey],
  () => {
    collectionView.value = defaultCollectionViewForPage()
  }
)

const selectedEntityId = ref<string | null>(null)

// World-Wide Search pass -- this page's own rail (selectedEntityId/
// selectedEntity/selectedSummary below) is driven entirely by clicking a
// card already loaded into THIS page's own `entities` list -- it has no
// path for showing a search result of a type this page doesn't browse
// (e.g. selecting an Item while on the Species page). Rather than retrofit
// a second, heavily type-specific rendering path into this already-bespoke
// rail, the host page mounts a SEPARATE, generic WorldSearchFallbackDrawer
// for search selections (reusing the shared WorldEntityContextDrawer, the
// same mechanism every other World page already uses for search). The two
// must never both be open at once ("one rail, not stacked") -- `emit('select')`
// lets the host page close its fallback drawer the instant a card here is
// clicked; `clearSelection()` (exposed below) lets the host page close
// THIS rail the instant a search result opens the fallback drawer instead.
const emit = defineEmits<{ select: [] }>()

watch(selectedEntityId, (id) => {
  if (id) emit('select')
})

function clearSelection() {
  selectedEntityId.value = null
}

defineExpose({ clearSelection })

// CREATION ENTRY POINTS, MAP THUMBNAILS, AND MAP WORDING -- Location
// Tools (New Location) moved out of the Build-mode aside into its own
// capability-gated "Create Location" modal below, the same move the
// Page Presentation panel already made into "Customize Page". The aside
// this computed used to also reserve rail space for is gone entirely;
// only an actual entity selection opens a rail now.
const collectionRailOpen = computed(() => Boolean(selectedEntityId.value))

const collectionShellClass = computed(() => [
  'min-w-0 p-6 transition-[margin,max-width] duration-200',
  collectionRailOpen.value
    ? 'mx-0 max-w-none xl:mr-[404px]'
    : 'mx-auto max-w-[1700px]'
])


const entitySummaryTypes = computed(() => {
  const type = normalizeEntityType(props.entityType)
  if (type === 'species') return 'species,race'
  return type
})
const deletingEntity = ref(false)
const deleteError = ref('')

const LOCATION_TYPE_OPTIONS = [
  { label: 'Location', value: 'location' },
  { label: 'Village', value: 'village' },
  { label: 'Town', value: 'town' },
  { label: 'City', value: 'city' },
  { label: 'Capital', value: 'capital' },
  { label: 'Fortress', value: 'fortress' },
  { label: 'Outpost', value: 'outpost' },
  { label: 'Region', value: 'region' },
  { label: 'Wilderness', value: 'wilderness' },
  { label: 'Dungeon', value: 'dungeon' },
  { label: 'Ruin', value: 'ruin' },
  { label: 'Cave', value: 'cave' },
  { label: 'Temple', value: 'temple' },
  { label: 'Landmark', value: 'landmark' },
  { label: 'District', value: 'district' },
  { label: 'Building', value: 'building' },
  { label: 'Shop', value: 'shop' },
  { label: 'Tavern', value: 'tavern' },
  { label: 'Guildhall', value: 'guildhall' },
  { label: 'Residence', value: 'residence' },
  { label: 'Point of Interest', value: 'point_of_interest' }
]

const isLocationPage = computed(() => normalizeEntityType(props.entityType) === 'location')

const showNewLocationForm = ref(false)
const creatingLocation = ref(false)
const newLocationError = ref('')
const newLocationForm = reactive({
  title: '',
  locationType: 'location',
  population: '',
  linkedMapId: '',
  parentLocationId: '',
  summary: '',
  imageFileId: '',
  imageUrl: ''
})

// BLANK ARTICLE + QUICK-CREATE IMAGE -- Create Location's own image
// picker state. Mirrors WorldPagePresentationPanel.vue's established
// WorldMediaPicker integration (nested-modal dismissible toggle, focus
// restore on close) exactly, but stays a DRAFT field on newLocationForm
// -- nothing is saved/persisted until createLocationArticle's own POST,
// since (unlike a page background) there is no existing Location row to
// save against yet.
const locationImagePickerOpen = ref(false)
const locationImagePreviewButtonRef = ref<HTMLButtonElement | null>(null)
const locationImageThumbnailUrl = computed(() =>
  newLocationForm.imageUrl ? buildCardThumbnailUrl(newLocationForm.imageUrl) : ''
)

function openLocationImagePicker() {
  locationImagePickerOpen.value = true
}

// Browsing/highlighting files in the picker never calls this -- only its
// own "Use This Image" action emits `select`, so opening the gallery and
// looking around, or cancelling it, can never change the draft.
function onLocationImageSelected(file: { id?: string | number; url?: string; imageUrl?: string } | null) {
  if (!file?.id) return

  newLocationForm.imageFileId = String(file.id)
  newLocationForm.imageUrl = String(file.url || file.imageUrl || `/api/assets/${file.id}`)
  locationImagePickerOpen.value = false
}

// Clears only the DRAFT's reference to the file -- the underlying Media
// Gallery asset is never deleted, exactly like clearBackground() in
// WorldPagePresentationPanel.vue never deletes the file it unlinks.
function removeLocationImage() {
  newLocationForm.imageFileId = ''
  newLocationForm.imageUrl = ''
}

watch(locationImagePickerOpen, (isOpen, wasOpen) => {
  if (!isOpen && wasOpen) {
    nextTick(() => locationImagePreviewButtonRef.value?.focus())
  }
})

const { data: world } = await useFetch(() => `/api/worlds/${worldId.value}`)
const { data: entities, pending, error, refresh } = await useFetch(() => `/api/worlds/${worldId.value}/entities?summary=1&type=${encodeURIComponent(entitySummaryTypes.value)}`, {
  default: () => []
})

// Contextual Homebrew Authoring Entry Points -- gating/route-building logic
// lives in the sibling worldEntityHomebrewActions.ts (pure, unit-tested
// there) since this component has no DOM/browser test harness. `world`
// here is the same per-World fetch world-workspace.vue's own `canBuild`
// already reads `capabilities` from. UI convenience only -- the server's
// own requireCapability('world.homebrew.manage') check on
// POST /api/worlds/:id/homebrew/create remains authoritative regardless of
// what this computed returns.
const canShowSpellHomebrewActions = computed(() =>
  shouldShowSpellHomebrewActions(props.entityType, world.value?.capabilities)
)

// Same client-side convenience as canShowSpellHomebrewActions above --
// mirrors world-workspace.vue's own `canBuild`. Backed by
// worldEntityDirectEditEligibility.ts (pure, unit-tested there) so Edit/
// Delete visibility can never again be made to depend on the World Map's
// Play/Build toggle -- see that module's own header for the regression
// this corrects. The server's own requireCapability('world.entity.edit')/
// ('world.entity.delete') on every write route remains the real,
// unaffected, authoritative gate regardless of what these return.
const canEditEntities = computed(() => canEditWorldEntities(world.value?.capabilities))
const canDeleteEntities = computed(() => canDeleteWorldEntities(world.value?.capabilities))
const canEditPageSettings = computed(() => canEditWorldSettings(world.value?.capabilities))
// CREATION ENTRY POINTS, MAP THUMBNAILS, AND MAP WORDING -- Location
// creation (createLocationArticle, below) requires world.entity.create
// server-side (server/api/worlds/[id]/locations.post.ts), a DIFFERENT
// capability from world.entity.edit -- never substituted for it.
const canCreateEntities = computed(() => canCreateWorldEntities(world.value?.capabilities))

function openHomebrewSpellForge(templateId?: string) {
  router.push(buildHomebrewForgeRoute(worldId.value, templateId))
}

// Catalogue-sourced entities (an imported, published Content Pack entry --
// see catalogue-entity-bridge.ts's own header) have no backing `entities`
// row, so there is nothing at `/entities/:id` to fetch a richer detail view
// from; the already-loaded summary entity (which already carries full
// `.blocks`, unlike a legacy summary row) is all there is. Skip the fetch
// entirely rather than let it 404 against a synthetic id.
const selectedEntityIsCatalogueSourced = computed(() =>
  (entities.value || []).find((entity: any) => String(entity.id) === String(selectedEntityId.value))?.__source === 'catalogue'
)

const { data: selectedEntityDetail, pending: selectedPending } = await useFetch(
  () => (selectedEntityId.value && !selectedEntityIsCatalogueSourced.value)
    ? `/api/worlds/${worldId.value}/entities/${selectedEntityId.value}`
    : null,
  {
    default: () => null,
    watch: [selectedEntityId]
  }
)

const { data: worldMaps } = await useFetch(() => `/api/worlds/${worldId.value}/maps`, {
  default: () => [],
  watch: [worldId]
})

const mapOptions = computed(() => {
  return (Array.isArray(worldMaps.value) ? worldMaps.value : [])
    .map((map: any) => ({
      id: String(map?.id || ''),
      title: String(map?.title || 'Untitled Map')
    }))
    .filter((map: any) => map.id)
    .sort((a: any, b: any) => a.title.localeCompare(b.title))
})

const parentLocationOptions = computed(() => {
  return (Array.isArray(entities.value) ? entities.value : [])
    .filter((entity: any) => normalizeEntityType(entity?.entity_type) === 'location')
    .map((entity: any) => ({
      id: String(entity?.id || ''),
      title: String(entity?.title || 'Untitled Location')
    }))
    .filter((entity: any) => entity.id)
    .sort((a: any, b: any) => a.title.localeCompare(b.title))
})

function normalizeEntityType(value: any) {
  return String(value || '').trim().toLowerCase()
}

function initialsFor(name: string) {
  const words = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)

  if (!words.length) return '?'
  return words.map(w => w[0]?.toUpperCase() || '').join('')
}

function imageUrlForEntity(entity: any) {
  if (entity?.imageUrl) return String(entity.imageUrl)
  if (entity?.image_url) return String(entity.image_url)
  if (selectedEntity.value?.imageUrl && String(entity?.id || '') === String(selectedEntity.value?.id || '')) return String(selectedEntity.value.imageUrl)
  if (selectedEntity.value?.image_url && String(entity?.id || '') === String(selectedEntity.value?.id || '')) return String(selectedEntity.value.image_url)

  const blocks = Array.isArray(entity?.blocks) ? entity.blocks : []
  for (const block of blocks) {
    const image = block?.data?.image
    if (!image) continue

    if (typeof image === 'string' && image.trim()) return `/api/assets/${image}`

    if (typeof image === 'object') {
      if (image.image_url) return image.image_url
      if (image.file_id) return `/api/assets/${image.file_id}`
      if (image.id) return `/api/assets/${image.id}`
    }
  }

  return null
}

function looksLikeDescriptiveParagraph(value: string) {
  const text = String(value || '').trim()
  if (!text) return false
  if (text.length < 40) return false
  if (!/[a-z]/i.test(text)) return false
  if (text.includes('|')) return false
  return true
}

function findFirstDescriptiveText(value: any): string {
  if (value == null) return ''

  if (typeof value === 'string') {
    const text = value.trim()
    return looksLikeDescriptiveParagraph(text) ? text : ''
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findFirstDescriptiveText(item)
      if (found) return found
    }
    return ''
  }

  if (typeof value === 'object') {
    if (typeof value.entry === 'string') {
      const text = value.entry.trim()
      if (looksLikeDescriptiveParagraph(text)) return text
    }

    if (Array.isArray(value.entries)) {
      const found = findFirstDescriptiveText(value.entries)
      if (found) return found
    }

    if (Array.isArray(value.items)) {
      const found = findFirstDescriptiveText(value.items)
      if (found) return found
    }
  }

  return ''
}

function blockByKey(entity: any, key: string) {
  const blocks = Array.isArray(entity?.blocks) ? entity.blocks : []
  return blocks.find((block: any) => String(block?.block_key || block?.blockKey || '') === key) || null
}

function itemCore(entity: any) {
  return blockByKey(entity, 'item_core')?.data || null
}

function spellCore(entity: any) {
  return blockByKey(entity, 'spell_core')?.data || null
}

function featCore(entity: any) {
  return blockByKey(entity, 'feat_core')?.data || null
}

function speciesCore(entity: any) {
  return blockByKey(entity, 'species_core')?.data || null
}

function classCore(entity: any) {
  return blockByKey(entity, 'class_core')?.data || null
}


// buildClassArticleMarkdown/buildSpeciesArticleMarkdown themselves (plus
// their own private helpers) now live in
// ~/lib/world-entity-collection/catalogue-article-markdown.ts -- relocated,
// not rewritten (every helper copied verbatim), so the SAME logic can also
// run server-side (entities.get.ts), which has `blocks` per row but could
// never reach this client-only code before. These two wrappers keep every
// existing call site in this file (`buildClassArticleMarkdown(entity)`)
// unchanged -- they just unwrap `entity.blocks` and delegate.
function buildClassArticleMarkdown(entity: any): string {
  return buildClassArticleMarkdownFromBlocks(entity?.blocks)
}

function buildSpeciesArticleMarkdown(entity: any): string {
  return buildSpeciesArticleMarkdownFromBlocks(entity?.blocks)
}


function backgroundCore(entity: any) {
  return blockByKey(entity, 'background_core')?.data || null
}

function parseJsonishValue(value: any): any {
  if (typeof value !== 'string') return value

  const trimmed = value.trim()
  if (!trimmed) return value

  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      return JSON.parse(trimmed)
    } catch {
      return value
    }
  }

  return value
}

function formatSimpleValue(value: any): string {
  value = parseJsonishValue(value)

  if (value == null || value === '') return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'

  if (Array.isArray(value)) {
    return value.map(formatSimpleValue).filter(Boolean).join(', ')
  }

  if (typeof value === 'object') {
    return Object.entries(value)
      .map(([k, v]) => `${k}: ${formatSimpleValue(v)}`)
      .filter(Boolean)
      .join(', ')
  }

  return String(value)
}

function formatSpeed(value: any): string {
  if (value == null || value === '') return ''

  if (typeof value === 'string' || typeof value === 'number') {
    return String(value)
  }

  if (Array.isArray(value)) {
    return value.map(formatSpeed).filter(Boolean).join(', ')
  }

  if (typeof value === 'object') {
    return Object.entries(value)
      .map(([k, v]) => {
        if (typeof v === 'boolean') return v ? k : ''
        return `${k}: ${formatSimpleValue(v)}`
      })
      .filter(Boolean)
      .join(', ')
  }

  return String(value)
}

function formatSize(value: any): string {
  return formatSimpleValue(value)
}

function formatPrimaryAbility(value: any): string {
  value = parseJsonishValue(value)

  if (value == null || value === '') return ''

  if (typeof value === 'string') return value.toUpperCase()

  if (Array.isArray(value)) {
    return value.map(formatPrimaryAbility).filter(Boolean).join(', ')
  }

  if (typeof value === 'object') {
    return Object.entries(value)
      .map(([k, v]) => {
        if (typeof v === 'boolean') return v ? k.toUpperCase() : ''
        return `${k.toUpperCase()}: ${formatSimpleValue(v)}`
      })
      .filter(Boolean)
      .join(', ')
  }

  return String(value)
}


function collectionCleanText(value: any) {
  return String(value ?? '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\{@(?:filter|spell|item|creature|class|race|variantrule|condition|skill|action|sense|damage|book|hazard|reward|feat)\s+([^|}]+)(?:\|[^}]*)?\}/g, '$1')
    .replace(/\{@(?:i|b|dice|damage|hit|dc|scaledice|scaledamage)\s+([^}]+)\}/g, '$1')
    .replace(/\{@[^}]+\}/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function collectionTitleCase(value: any) {
  return collectionCleanText(value)
    .replace(/_/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
}

function collectionCompactSource(value: any) {
  return collectionCleanText(value)
    .replace(/\|/g, ' / ')
    .replace(/\s+/g, ' ')
    .trim()
}

function collectionItemProfile(entity: any) {
  return entity?.itemProfile || entity?.profile || entity?.normalizedItem || null
}

function collectionLocationCore(entity: any) {
  return blockByKey(entity, 'location_core')?.data || null
}

function collectionItemMetaLines(entity: any) {
  const profile = collectionItemProfile(entity)

  if (profile) {
    const weapon = profile.weapon || {}
    const armor = profile.armor || {}
    const damageLine = weapon.damage
      ? `Damage: ${weapon.damage}${weapon.damageType ? ` ${collectionTitleCase(weapon.damageType)}` : ''}`
      : ''
    const armorLine = armor.baseAc
      ? `AC: ${armor.baseAc}${armor.bonusAc ? ` + ${armor.bonusAc}` : ''}`
      : armor.isShield
        ? `Shield: +${armor.shieldBonus || 2} AC`
        : ''

    return [
      profile.displayType ? `Type: ${profile.displayType}` : '',
      profile.rarity ? `Rarity: ${collectionTitleCase(profile.rarity)}` : '',
      damageLine,
      armorLine,
      profile.weight ? `Weight: ${profile.weight}` : '',
      profile.requiresAttunement ? 'Requires Attunement' : '',
      profile.source ? `Source: ${profile.source}` : ''
    ].filter(Boolean)
  }

  return itemMetaLines(entity).map(collectionCompactSource)
}

function collectionSpellMetaLines(entity: any) {
  const core = spellCore(entity)
  if (!core) return spellMetaLines(entity)

  const rawLevel = core.level ?? core.spell_level ?? core.spellLevel
  const level = Number(rawLevel)
  const levelLabel = Number.isFinite(level)
    ? (level <= 0 ? 'Cantrip' : `Level ${level}`)
    : rawLevel
      ? collectionTitleCase(rawLevel)
      : ''

  return [
    levelLabel ? `Level: ${levelLabel}` : '',
    core.school ? `School: ${collectionTitleCase(core.school)}` : '',
    core.casting_time || core.castingTime ? `Casting: ${collectionCleanText(core.casting_time || core.castingTime)}` : '',
    core.range ? `Range: ${collectionCleanText(core.range)}` : '',
    core.duration ? `Duration: ${collectionCleanText(core.duration)}` : '',
    core.components ? `Components: ${collectionCleanText(core.components)}` : '',
    core.ritual ? 'Ritual' : '',
    core.concentration ? 'Concentration' : ''
  ].filter(Boolean)
}

function collectionLocationMetaLines(entity: any) {
  const core = collectionLocationCore(entity)

  return [
    core?.location_type || core?.locationType || core?.type ? `Type: ${collectionTitleCase(core?.location_type || core?.locationType || core?.type)}` : '',
    core?.population ? `Population: ${collectionCleanText(core.population)}` : '',
    core?.parentLocationId || core?.parent_location_id ? 'Has Parent Location' : '',
    core?.linkedMapId || core?.linked_map_id ? 'Linked Map' : ''
  ].filter(Boolean)
}

function collectionMetaLines(entity: any) {
  const serverLines = collectionServerMetaLines(entity)
  if (serverLines.length) return serverLines
  const type = normalizeEntityType(props.entityType)
  const page = normalizeEntityType(props.pageKey)

  if (type === 'item' || page === 'items') return collectionItemMetaLines(entity)
  if (type === 'spell' || page === 'spells') return collectionSpellMetaLines(entity)
  if (type === 'location' || page === 'locations') return collectionLocationMetaLines(entity)
  if (type === 'species' || page === 'species' || page === 'races') return speciesMetaLines(entity).map(collectionCompactSource)
  if (type === 'class' || page === 'classes') return classMetaLines(entity).map(collectionCompactSource)
  if (type === 'feat' || page === 'feats') return featMetaLines(entity).map(collectionCompactSource)
  if (type === 'background' || page === 'backgrounds') return backgroundMetaLines(entity).map(collectionCompactSource)

  return []
}

function collectionFacetValue(entity: any) {
  const serverFacet = collectionServerFacet(entity)
  if (serverFacet) return serverFacet
  const type = normalizeEntityType(props.entityType)
  const page = normalizeEntityType(props.pageKey)

  if (type === 'item' || page === 'items') {
    const profile = collectionItemProfile(entity)
    const core = itemCore(entity)

    return collectionTitleCase(
      profile?.category ||
      profile?.displayType ||
      core?.category ||
      core?.item_type ||
      core?.itemType ||
      'Item'
    )
  }

  if (type === 'spell' || page === 'spells') {
    const core = spellCore(entity)
    const rawLevel = core?.level ?? core?.spell_level ?? core?.spellLevel
    const level = Number(rawLevel)

    if (Number.isFinite(level)) return level <= 0 ? 'Cantrip' : `Level ${level}`
    return rawLevel ? collectionTitleCase(rawLevel) : 'Unknown Level'
  }

  if (type === 'location' || page === 'locations') {
    const core = collectionLocationCore(entity)
    return collectionTitleCase(core?.location_type || core?.locationType || core?.type || 'Location')
  }

  if (type === 'species' || page === 'species' || page === 'races') {
    const core = speciesCore(entity)
    const size = formatSize(core?.size ?? core?.size_json ?? core?.race_size)
    return size ? `Size ${size}` : 'Species'
  }

  if (type === 'class' || page === 'classes') {
    const core = classCore(entity)
    const hitDie = core?.hit_die ?? core?.hitDie ?? core?.hd
    return hitDie ? `Hit Die ${formatSimpleValue(hitDie)}` : 'Class'
  }

  if (type === 'feat' || page === 'feats') {
    const core = featCore(entity)
    return collectionTitleCase(core?.category || 'Feat')
  }

  if (type === 'background' || page === 'backgrounds') {
    const core = backgroundCore(entity)
    return core?.feature ? 'Has Feature' : 'Background'
  }

  return 'All'
}

function collectionWantedTypes() {
  const type = normalizeEntityType(props.entityType)

  if (type === 'species') return new Set(['species', 'race'])
  return new Set([type])
}

function collectionEntityType(entity: any) {
  return normalizeEntityType(entity?.entity_type || entity?.entityType)
}

function matchesCollectionType(entity: any) {
  return collectionWantedTypes().has(collectionEntityType(entity))
}

function collectionSearchHaystack(entity: any) {
  return [
    entity?.title,
    entity?.slug,
    entity?.summary,
    summaryForEntity(entity),
    // Rail-only content (see selectedSummary/articleDetail), included here
    // so searching a Species/Class by trait or feature name (e.g.
    // "Darkvision") still matches -- never rendered as card teaser text,
    // only joined into the lowercase search string.
    entity?.articleDetail,
    ...collectionMetaLines(entity)
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
}

const activeCollectionFacet = ref('all')

const collectionFacetOptions = computed(() => {
  const counts = new Map<string, number>()

  for (const entity of entities.value || []) {
    if (!matchesCollectionType(entity)) continue

    const value = collectionFacetValue(entity)
    if (!value) continue

    counts.set(value, (counts.get(value) || 0) + 1)
  }

  const options = Array.from(counts.entries())
    .map(([label, count]) => ({
      key: label,
      label,
      count
    }))
    .sort((a, b) => {
      const levelA = Number(String(a.label).match(/^Level\s+(\d+)/i)?.[1] ?? Number.NaN)
      const levelB = Number(String(b.label).match(/^Level\s+(\d+)/i)?.[1] ?? Number.NaN)

      if (a.label === 'Cantrip') return -1
      if (b.label === 'Cantrip') return 1
      if (Number.isFinite(levelA) && Number.isFinite(levelB)) return levelA - levelB

      return a.label.localeCompare(b.label)
    })

  return [
    { key: 'all', label: 'All', count: (entities.value || []).filter(matchesCollectionType).length },
    ...options
  ]
})

watch(
  () => [props.entityType, props.pageKey],
  () => {
    activeCollectionFacet.value = 'all'
  }
)



// collectionClientReadableText/collectionClientItemCodeLabel are imported
// from ~/lib/world-entity-collection/server-meta-lines -- pulled out so the
// server-meta-lines priority below is unit-testable outside a .vue file.

function collectionServerMetaLines(entity: any) {
  const type = normalizeEntityType(props.entityType)
  const page = normalizeEntityType(props.pageKey)
  return resolveServerMetaLines(entity, type === 'item' || page === 'items')
}


function collectionServerFacet(entity: any) {
  const raw = collectionClientReadableText(
    entity?.collectionFacet ??
    entity?.collection_facet ??
    entity?.facet ??
    ''
  ).trim()

  if (!raw) return ''

  const type = normalizeEntityType(props.entityType)
  const page = normalizeEntityType(props.pageKey)

  if (type === 'item' || page === 'items') {
    return collectionClientItemCodeLabel(raw)
  }

  return raw
}




const collectionEntitySingularLabel = computed(() => {
  const title = String(props.title || props.entityType || 'Entity').trim()

  if (!title) return 'Entity'
  if (/ies$/i.test(title)) return title.replace(/ies$/i, 'y')

  return title.replace(/s$/i, '') || 'Entity'
})

function collectionEntityId(entity: any) {
  return String(
    entity?.id ??
    entity?.entityId ??
    entity?.entity_id ??
    ''
  ).trim()
}

function isSelectedEntity(entity: any) {
  return String(selectedEntityId.value || '') === collectionEntityId(entity)
}

function openEntityContext(entity: any) {
  const id = collectionEntityId(entity)
  if (!id) return

  selectedEntityId.value = id
}

function openEntityArticle(entity: any) {
  const id = collectionEntityId(entity)
  if (!id) return

  router.push(`/worlds/${worldId.value}/entities/${id}`)
}


function summaryForEntity(entity: any) {
  const direct = String(entity?.summary || '').trim()
  if (direct) return direct

  const overview = blockByKey(entity, 'overview')
  const overviewText = String(overview?.data?.text || '').trim()
  if (overviewText) return overviewText

  const itemDescription = String(itemCore(entity)?.description || '').trim()
  if (itemDescription) return itemDescription

  const spellDescription = String(spellCore(entity)?.description || '').trim()
  if (spellDescription) return spellDescription

  const featDescription = String(featCore(entity)?.benefits || featCore(entity)?.description || '').trim()
  if (featDescription) return featDescription

  const speciesDescription = String(speciesCore(entity)?.description || speciesCore(entity)?.traits || buildSpeciesArticleMarkdown(entity) || '').trim()
  if (speciesDescription) return speciesDescription

  const classDescription = String(classCore(entity)?.description || classCore(entity)?.features || buildClassArticleMarkdown(entity) || '').trim()
  if (classDescription) return classDescription

  const backgroundDescription = String(backgroundCore(entity)?.description || '').trim()
  if (backgroundDescription) return backgroundDescription

  return ''
}

function featMetaLines(entity: any) {
  const core = featCore(entity)
  if (!core) return []

  return [
    core.category ? `Category: ${core.category}` : '',
    core.prerequisites ? `Prerequisites: ${core.prerequisites}` : '',
    core.repeatable ? 'Repeatable' : ''
  ].filter(Boolean)
}

function itemMetaLines(entity: any) {
  const core = itemCore(entity)
  if (!core) return []

  return [
    core.item_type ? `Type: ${core.item_type}` : '',
    core.rarity ? `Rarity: ${core.rarity}` : '',
    core.damage ? `Damage: ${core.damage}${core.damage_type ? ` ${core.damage_type}` : ''}` : '',
    core.armor_class ? `AC: ${core.armor_class}` : '',
    core.weight ? `Weight: ${core.weight}` : '',
    core.value ? `Value: ${core.value}` : '',
    core.attunement ? 'Requires Attunement' : ''
  ].filter(Boolean)
}

function spellMetaLines(entity: any) {
  const core = spellCore(entity)
  if (!core) return []

  return [
    core.level !== undefined && core.level !== null ? `Level: ${core.level}` : '',
    core.school ? `School: ${core.school}` : '',
    core.casting_time ? `Casting: ${core.casting_time}` : '',
    core.range ? `Range: ${core.range}` : '',
    core.duration ? `Duration: ${core.duration}` : '',
    core.components ? `Components: ${core.components}` : '',
    core.ritual ? 'Ritual' : '',
    core.concentration ? 'Concentration' : ''
  ].filter(Boolean)
}

function speciesMetaLines(entity: any) {
  const core = speciesCore(entity)
  if (!core) return []

  const size = formatSize(core.size ?? core.size_json ?? core.race_size)
  const speed = formatSpeed(core.speed ?? core.speed_json ?? core.race_speed)

  return [
    size ? `Size: ${size}` : '',
    speed ? `Speed: ${speed}` : ''
  ].filter(Boolean)
}

function classMetaLines(entity: any) {
  const core = classCore(entity)
  if (!core) return []

  const hitDie = core.hit_die ?? core.hitDie ?? core.hd
  const primaryAbility = core.primary_ability ?? core.primaryAbility ?? core.spellcasting_ability

  return [
    hitDie ? `Hit Die: ${formatSimpleValue(hitDie)}` : '',
    primaryAbility ? `Primary Ability: ${formatPrimaryAbility(primaryAbility)}` : ''
  ].filter(Boolean)
}

function backgroundMetaLines(entity: any) {
  const core = backgroundCore(entity)
  if (!core) return []

  return [
    core.feature ? `Feature: ${core.feature}` : ''
  ].filter(Boolean)
}

const filteredEntities = computed(() => {
  const q = search.value.trim().toLowerCase()
  const facet = activeCollectionFacet.value

  return (entities.value || [])
    .filter((entity: any) => matchesCollectionType(entity))
    .filter((entity: any) => facet === 'all' || collectionFacetValue(entity) === facet)
    .filter((entity: any) => !q || collectionSearchHaystack(entity).includes(q))
    .sort((a: any, b: any) => String(a?.title || '').localeCompare(String(b?.title || '')))
})

// CREATION ENTRY POINTS, MAP THUMBNAILS, AND MAP WORDING -- "nothing of
// this type exists yet" (the type filter only, no search/facet applied)
// vs. "a search/facet narrowed it to zero" need different empty-state
// copy and a different action: only the former should ever invite
// creating something, since typing a wider search is the actual fix for
// the latter, not creating a duplicate.
const hasAnyEntitiesOfThisType = computed(() =>
  (entities.value || []).some((entity: any) => matchesCollectionType(entity))
)

const selectedEntity = computed(() => {
  if (!selectedEntityId.value) return null
  return (entities.value || []).find((entity: any) => String(entity.id) === String(selectedEntityId.value)) || null
})

// Quick Edit + Full-Page Editor pass, section 6: restoring collection
// state after a full navigation away (the full-page editor) and back.
// Seeded ONCE from the URL this page actually loaded with -- `entities`
// is already populated by this point (the useFetch above is awaited at
// setup time), so an identity-safe reselect can run synchronously, no
// watch/nextTick needed for the initial seed.
//
// `savedEntity` (canonical contentEntityId, set by the full-page editor
// only after an actual save) takes priority over `selected` (the plain
// row id, set whenever navigating away regardless of whether anything
// was saved) -- the SAME two-tier identity preference `onDirectEditSaved`
// below already uses, never title/slug/type alone.
if (typeof route.query.q === 'string') search.value = route.query.q
if (route.query.view === 'grid' || route.query.view === 'list') collectionView.value = route.query.view
if (typeof route.query.facet === 'string' && route.query.facet) activeCollectionFacet.value = route.query.facet
if (typeof route.query.savedEntity === 'string' && route.query.savedEntity) {
  const match = (entities.value || []).find((entity: any) => String(entity.contentEntityId || '') === route.query.savedEntity)
  if (match) selectedEntityId.value = String(match.id)
} else if (typeof route.query.selected === 'string' && route.query.selected) {
  selectedEntityId.value = route.query.selected
}

let collectionStateSyncTimer: ReturnType<typeof setTimeout> | null = null
watch([search, collectionView, activeCollectionFacet, selectedEntityId], () => {
  if (collectionStateSyncTimer) clearTimeout(collectionStateSyncTimer)
  collectionStateSyncTimer = setTimeout(() => {
    const query: Record<string, string> = {}
    if (search.value.trim()) query.q = search.value.trim()
    if (collectionView.value !== defaultCollectionViewForPage()) query.view = collectionView.value
    if (activeCollectionFacet.value !== 'all') query.facet = activeCollectionFacet.value
    if (selectedEntityId.value) query.selected = selectedEntityId.value
    // Shallow -- updates the address bar without adding a new history
    // entry or re-running this page's own data fetches (those depend on
    // worldId/entitySummaryTypes, never route.query).
    router.replace({ query })
  }, 300)
})

// Direct Content Editing consolidation pass -- "Edit" is offered only
// for the categories the shared presentation editor actually supports
// (species/class/background/spell/item/featureOption -- the SAME closed
// set catalogue-entity-bridge.ts's own previewer dispatch and
// presentationKindForEntityType already agree on). Unsupported
// categories (location, character/npc, feat, enemy/monster, ...) simply
// never show the button, reported explicitly rather than guessed at.
const directEditSupported = computed(() => supportsDirectEdit(props.entityType))
const directEditing = ref(false)

// Opens the SAME shared direct-edit workflow for `entity`, selecting it
// first via the existing, robust `openEntityContext` (the exact selection
// path the card's own click/Details button already uses) -- so a card's
// Edit action works correctly even when a DIFFERENT entity is currently
// selected, without inventing a second, decoupled "edit target" concept.
// The rail's own Edit button passes `selectedEntity` (already the target),
// making the reselect a harmless no-op there.
const quickEditFocusImage = ref(false)

function openDirectEdit(entity: any, options: { focusImage?: boolean } = {}) {
  openEntityContext(entity)
  quickEditFocusImage.value = Boolean(options.focusImage)
  directEditing.value = true
}

// Direct image card action -- opens the SAME Quick Edit workflow, just
// with the Media Gallery picker already showing (StudioEntityEditor's
// own `autoOpenImagePicker`/the first-save form's `focusImage`).
function openDirectEditImage(entity: any) {
  openDirectEdit(entity, { focusImage: true })
}

function closeDirectEdit() {
  directEditing.value = false
  quickEditFocusImage.value = false
}

// Quick Edit's "Open full editor" -- transfers any unsaved name/image
// draft via sessionStorage (direct-edit-navigation.ts; never a silent
// save or discard), then navigates to the dedicated full-page route,
// carrying THIS exact collection state as `return` so the full page's
// own Back link can restore it (never used to pick an external host --
// validated both here and, authoritatively, on the full page's own end).
function onOpenFullEditor(payload: {
  worldId: string | number
  entityType: string
  slug: string
  name: string
  nameDirty: boolean
  image: { fileId: string; url: string } | null | undefined
  imageDirty: boolean
}) {
  if (payload.nameDirty || payload.imageDirty) {
    try {
      writeDraftTransfer(sessionStorage, {
        worldId: String(payload.worldId),
        entityType: payload.entityType,
        slug: payload.slug,
        name: payload.name,
        nameDirty: payload.nameDirty,
        image: payload.image,
        imageDirty: payload.imageDirty
      })
    } catch {
      // sessionStorage can throw in some private-browsing modes -- the
      // draft simply doesn't transfer; never block navigation over it.
    }
  }

  directEditing.value = false
  quickEditFocusImage.value = false

  const returnPath = route.fullPath
  router.push({
    path: `/worlds/${worldId.value}/entities/${encodeURIComponent(payload.entityType)}/${encodeURIComponent(payload.slug)}/edit`,
    query: isSafeCollectionReturnPath(returnPath, worldId.value) ? { return: returnPath } : {}
  })
}

async function onDirectEditSaved(contentEntityId?: string) {
  // The SAME row/selection/search stays put -- only the underlying data
  // (title/image/summary/mechanics) is refreshed, so returning from the
  // editor shows the update in place rather than losing context.
  await refresh()
  if (!contentEntityId) return
  // Identity-safe re-selection: `contentEntityId` is the canonical id the
  // save/split workflow itself just returned -- the one piece of
  // evidence that's never ambiguous between two unrelated entities that
  // happen to share a slug+entityType. `await nextTick()` guarantees the
  // `watch(filteredEntities, ...)` above (which may have just cleared
  // selectedEntityId because the row's OLD `id` vanished) has already run
  // before this overrides it with the correct new row.
  await nextTick()
  const match = (entities.value || []).find((entity: any) => String(entity.contentEntityId || '') === String(contentEntityId))
  if (match) selectedEntityId.value = String(match.id)
}

const selectedSummary = computed(() => {
  // Falls back to the already-loaded summary entity when there is no
  // richer detail fetch (catalogue-sourced selection -- see
  // selectedEntityIsCatalogueSourced above -- or still loading), mirroring
  // the template's own `selectedEntityDetail || selectedEntity` pattern.
  const detail = selectedEntityDetail.value || selectedEntity.value
  if (!detail) return ''

  const direct = String(detail?.summary || '').trim()
  if (direct) return direct

  const overviewText = summaryForEntity(detail)
  if (overviewText) return overviewText

  // Game Admin Workspace Cleanup's forebear regression fix: a catalogue
  // species/class row's summary-mode payload never carries `.blocks`, so
  // summaryForEntity's own blocks-based fallback above can never reach
  // entities.get.ts's server-built article text for exactly this case.
  // `articleDetail` is that same rich content, sent on a field the
  // compact card and collectionSearchHaystack never read -- restoring it
  // here (not via `summary`, which the card DOES read) is what keeps the
  // rail's trait/feature content without reintroducing the card
  // regression (full articles inflating Grid/List card height).
  const articleDetail = String(detail?.articleDetail || '').trim()
  if (articleDetail) return articleDetail

  return findFirstDescriptiveText(detail?.blocks?.map((block: any) => block?.data))
})

watch(filteredEntities, (items) => {
  if (!items.length && selectedEntityId.value) {
    selectedEntityId.value = null
    return
  }

  if (selectedEntityId.value) {
    const stillExists = items.some((entity: any) => String(entity.id) === String(selectedEntityId.value))
    // A catalogue-sourced entity's `id` embeds its backing packageId
    // (`catalogue:<packageId>:<slug>` -- see catalogue-entity-bridge.ts),
    // which legitimately changes the moment a direct edit customizes it
    // for this World. An earlier version of this watcher re-pointed
    // selection by matching slug+entityType against the previous list --
    // REMOVED: slug/entityType is not identity evidence (two UNRELATED
    // packages can publish the same slug+entityType pair as two separate
    // effective entities in the same World's catalogue), so that match
    // could silently select the WRONG entity. This watcher now only ever
    // clears a vanished selection; `onDirectEditSaved` below re-selects
    // the correct row itself, using the canonical contentEntityId the
    // save/split workflow actually returned -- never a guess.
    if (!stillExists) selectedEntityId.value = null
  }
}, { deep: true })

function selectEntity(entity: any) {
  selectedEntityId.value = String(entity.id)
  deleteError.value = ''
}

function clearSelectedEntity() {
  selectedEntityId.value = null
  deleteError.value = ''
}

async function deleteSelectedEntity() {
  if (!selectedEntity.value || deletingEntity.value) return

  const ok = window.confirm(`Delete "${selectedEntity.value.title}"? This cannot be undone.`)
  if (!ok) return

  deleteError.value = ''
  deletingEntity.value = true

  try {
    await $fetch(`/api/worlds/${worldId.value}/entities/${selectedEntity.value.id}`, {
      method: 'DELETE'
    })

    selectedEntityId.value = null
    await refresh()
  } catch (error: any) {
    deleteError.value =
      error?.data?.statusMessage ||
      error?.data?.message ||
      error?.message ||
      'Failed to delete entity.'
  } finally {
    deletingEntity.value = false
  }
}

function resetNewLocationForm() {
  newLocationForm.title = ''
  newLocationForm.locationType = 'location'
  newLocationForm.population = ''
  newLocationForm.linkedMapId = ''
  newLocationForm.parentLocationId = ''
  newLocationForm.summary = ''
  newLocationForm.imageFileId = ''
  newLocationForm.imageUrl = ''
  newLocationError.value = ''
}

// FINAL BOUNDED CHECK (draft behavior) -- closing/reopening the Create
// Location modal already preserves the draft (nothing in the close path
// touches newLocationForm), but actual route navigation away from this
// page unmounts it entirely, losing any typed-but-unsaved draft silently.
// Mirrors the Article Page Builder's own confirmDiscardIfDirty precedent
// (entities/[entityId]/index.vue).
const newLocationFormDirty = computed(() =>
  showNewLocationForm.value && Boolean(
    String(newLocationForm.title || '').trim() ||
    String(newLocationForm.population || '').trim() ||
    newLocationForm.linkedMapId ||
    newLocationForm.parentLocationId ||
    String(newLocationForm.summary || '').trim() ||
    newLocationForm.locationType !== 'location' ||
    newLocationForm.imageFileId
  )
)

function confirmDiscardLocationDraftIfDirty(): boolean {
  if (!newLocationFormDirty.value) return true
  return window.confirm('Discard unsaved changes?')
}

onBeforeRouteLeave(() => confirmDiscardLocationDraftIfDirty())
onBeforeRouteUpdate(() => confirmDiscardLocationDraftIfDirty())

async function createLocationArticle() {
  if (!isLocationPage.value || creatingLocation.value) return

  const title = String(newLocationForm.title || '').trim()
  if (!title) {
    newLocationError.value = 'Location title is required.'
    return
  }

  creatingLocation.value = true
  newLocationError.value = ''

  try {
    const created: any = await $fetch(`/api/worlds/${worldId.value}/locations`, {
      method: 'POST',
      body: {
        title,
        locationType: newLocationForm.locationType || 'location',
        population: newLocationForm.population || null,
        linkedMapId: newLocationForm.linkedMapId || null,
        parentLocationId: newLocationForm.parentLocationId || null,
        summary: String(newLocationForm.summary || '').trim() || null,
        imageFileId: newLocationForm.imageFileId || null
      }
    })

    await refresh()
    resetNewLocationForm()
    showNewLocationForm.value = false

    if (created?.id) {
      await router.push(`/worlds/${worldId.value}/entities/${created.id}`)
    }
  } catch (error: any) {
    newLocationError.value =
      error?.data?.statusMessage ||
      error?.data?.message ||
      error?.message ||
      'Failed to create location.'
  } finally {
    creatingLocation.value = false
  }
}
</script>

<template>
  <div class="h-full overflow-y-auto overflow-x-hidden bg-transparent">
    <div :class="collectionShellClass">
      <div class="min-w-0 transition-all duration-200">
        <section class="eldra-ornate-panel eldra-frame-corners eldra-corner-runes rounded-none border p-6 backdrop-blur-xl">
          <div class="flex flex-col gap-5 xl:flex-row xl:items-end xl:justify-between">
            <div>
              <div class="text-xs uppercase tracking-[0.35em] text-eldra-text-faint">{{ eyebrow || title }}</div>
              <h1 class="mt-2 text-3xl font-semibold text-white">{{ world?.name || title }}</h1>
              <p class="mt-2 max-w-3xl text-sm text-eldra-text-soft">
                {{ description || `Browse imported ${title.toLowerCase()} for this world.` }}
              </p>
            </div>

            <div class="flex flex-wrap items-center gap-2">
              <button
                v-if="canShowSpellHomebrewActions"
                type="button"
                class="eldra-button rounded-none px-4 py-2.5 text-sm font-semibold"
                @click="openHomebrewSpellForge()"
              >
                Create New Spell from Template
              </button>

              <button
                v-if="isLocationPage && canCreateEntities"
                type="button"
                class="eldra-button rounded-none px-4 py-2.5 text-sm font-semibold"
                @click="showNewLocationForm = true"
              >
                Create Location
              </button>

              <button
                type="button"
                class="rounded-none border border-eldra-accent/22 bg-eldra-panel/72 px-4 py-2.5 text-sm text-slate-200 transition hover:bg-white/[0.08]"
                @click="refresh()"
              >
                Refresh
              </button>

              <WorldPageCustomizeButton
                :world-id="worldId"
                :page-key="pageKey"
                :title="title"
                :can-edit="canEditPageSettings"
                :scope-note="`Background and presentation mode for the ${title} page. This does not affect the rest of the World.`"
              />
            </div>
          </div>

          <div class="mt-5">
            <input
              v-model="search"
              type="text"
              :placeholder="searchPlaceholder || `Search ${title.toLowerCase()}...`"
              class="w-full rounded-none border border-eldra-accent/22 bg-eldra-panel/72 px-4 py-3 text-sm text-white placeholder-slate-400 outline-none transition focus:border-sky-400/30 focus:bg-white/[0.06]"
            >
          </div>

          <div
            data-collection-view-toggle
            class="mt-4 flex flex-wrap items-center justify-between gap-3"
          >
            <div class="text-xs uppercase tracking-[0.24em] text-eldra-text-faint">
              Results
              <span class="text-eldra-text-soft">({{ filteredEntities.length }})</span>
            </div>

            <div class="inline-flex overflow-hidden rounded-none border border-eldra-accent/22 bg-eldra-well/42">
              <button
                v-for="option in collectionViewOptions"
                :key="option.key"
                type="button"
                class="inline-flex items-center gap-2 border-r border-eldra-accent/14 px-3 py-2 text-xs font-semibold uppercase tracking-[0.14em] last:border-r-0 transition"
                :class="collectionView === option.key
                  ? 'bg-eldra-accent/16 text-eldra-text-strong'
                  : 'text-eldra-text-dim hover:bg-eldra-accent/8 hover:text-eldra-text-strong'"
                @click="collectionView = option.key"
              >
                <UIcon :name="option.icon" class="h-4 w-4" />
                <span>{{ option.label }}</span>
              </button>
            </div>
          </div>


          <div
            v-if="collectionFacetOptions.length > 1"
            data-collection-facet-chips
            class="mt-4 flex flex-wrap gap-2"
          >
            <button
              v-for="facet in collectionFacetOptions"
              :key="facet.key"
              type="button"
              class="rounded-none border px-3 py-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] transition"
              :class="activeCollectionFacet === facet.key
                ? 'border-eldra-accent/62 bg-eldra-accent/16 text-eldra-text-strong'
                : 'border-[rgba(65,82,103,0.70)] bg-eldra-well/42 text-eldra-text-dim hover:border-eldra-accent/36 hover:text-eldra-text-strong'"
              @click="activeCollectionFacet = facet.key"
            >
              <span>{{ facet.label }}</span>
              <span class="ml-1 opacity-70">{{ facet.count }}</span>
            </button>
          </div>

        </section>

        <section
          v-if="pending"
          class="mt-6 eldra-panel rounded-none p-6 text-eldra-text-soft shadow-xl"
        >
          Loading {{ title.toLowerCase() }}...
        </section>

        <section
          v-else-if="error"
          class="mt-6 eldra-empty rounded-none border border-red-500/30 bg-red-500/10 p-10 text-center shadow-xl"
        >
          <div class="text-lg font-medium text-red-100">Failed to load {{ title.toLowerCase() }}</div>
          <p class="mt-2 text-sm text-red-200">
            {{ error?.data?.statusMessage || error?.data?.message || error?.message || `Something went wrong loading this World's ${title.toLowerCase()}.` }}
          </p>
        </section>

        <section
          v-else-if="!filteredEntities.length && hasAnyEntitiesOfThisType"
          class="mt-6 eldra-empty rounded-none p-10 text-center shadow-xl"
        >
          <div class="text-lg font-medium text-white">No {{ title.toLowerCase() }} match your search</div>
          <p class="mt-2 text-sm text-eldra-text-soft">
            Try a different search term or clear the filter.
          </p>
        </section>

        <section
          v-else-if="!filteredEntities.length"
          class="mt-6 eldra-empty rounded-none p-10 text-center shadow-xl"
        >
          <div class="text-lg font-medium text-white">No {{ title.toLowerCase() }} found</div>
          <p class="mt-2 text-sm text-eldra-text-soft">
            {{ emptyMessage || `Import ${title.toLowerCase()} from the Importer page, then come back here to browse them.` }}
          </p>

          <button
            v-if="isLocationPage && canCreateEntities"
            type="button"
            class="eldra-button mt-5 rounded-none px-4 py-2.5 text-sm font-semibold"
            @click="showNewLocationForm = true"
          >
            Create Location
          </button>
        </section>

        <section
          v-else
          :class="collectionResultsClass"
        >
          <div
              data-collection-entity-card
              :data-selected="isSelectedEntity(entity) ? 'true' : 'false'"
              @click="openEntityContext(entity)"

            v-for="entity in filteredEntities"
            :key="entity.id"
            class="eldra-ornate-card eldra-frame-corners eldra-frame-medallion eldra-corner-runes eldra-card-glyph group cursor-pointer overflow-hidden rounded-none border backdrop-blur-xl transition hover:border-eldra-accent/62"
            :class="selectedEntityId === String(entity.id)
              ? 'eldra-selected-glow scale-[1.025]'
              : 'opacity-95'"
          >
            <div class="eldra-collection-card-body grid min-h-[280px] grid-cols-[minmax(128px,160px)_minmax(0,1fr)]">
              <div class="eldra-card-image-well eldra-image-frame relative border-r border-eldra-accent/22 bg-black/20">
                <img
                  v-if="imageUrlForEntity(entity)"
                  :src="imageUrlForEntity(entity)"
                  :alt="entity.title"
                  class="eldra-card-image-fill h-full w-full object-cover object-[center_18%]"
                >
                <div
                  v-else
                  class="flex h-full w-full items-center justify-center bg-gradient-to-br from-slate-900/90 to-slate-800/80 text-2xl font-semibold text-slate-200"
                >
                  {{ initialsFor(entity.title) }}
                </div>

                <!-- Direct image card action -- ALWAYS visible (never
                     hover-only, per the owner's own requirement), works
                     identically over a real image or the initials
                     placeholder. `@click.stop` so this never also
                     triggers the card's own click-to-select; a SIBLING
                     of the img/placeholder above, not nested inside
                     either, and not nested inside another interactive
                     element. Targets THIS exact entity even while a
                     different one is selected -- openDirectEditImage
                     selects it first, same as card Edit. -->
                <button
                  v-if="directEditSupported && canEditEntities"
                  type="button"
                  :aria-label="`Change image for ${entity.title}`"
                  class="absolute bottom-2 right-2 rounded-none border border-eldra-accent/42 bg-black/72 px-2 py-1.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-eldra-text-strong backdrop-blur-sm transition hover:border-eldra-accent hover:bg-black/88 focus-visible:outline-2 focus-visible:outline-eldra-accent-bright"
                  @click.stop="openDirectEditImage(entity)"
                >
                  Change image
                </button>
              </div>

              <div class="flex min-w-0 flex-col p-5">
                <div class="flex items-start justify-between gap-3">
                  <div class="min-w-0">
                    <div class="truncate text-[1.55rem] font-semibold leading-tight text-white">
                      {{ entity.title }}
                    </div>
                  </div>

                  <span class="eldra-gold-chip eldra-rune-label shrink-0 rounded-none border px-2.5 py-1 text-[11px] font-medium uppercase tracking-[0.18em]">
                    {{ entityType }}
                  </span>
                </div>

                                <div
                  data-collection-card-main
                  class="mt-4 min-w-0"
                >
                  <div
                    v-if="collectionMetaLines(entity).length"
                    data-collection-smart-meta
                    class="flex flex-wrap gap-1.5"
                  >
                    <span
                      v-for="line in collectionMetaLines(entity).slice(0, collectionView === 'list' ? 7 : 4)"
                      :key="line"
                      class="rounded-none border border-eldra-accent/18 bg-eldra-accent/8 px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-eldra-text-soft"
                    >
                      {{ line }}
                    </span>
                  </div>

                  <WorldMentionText
                    v-if="summaryForEntity(entity)"
                    data-collection-card-summary
                    :world-id="worldId"
                    :markdown="summaryForEntity(entity)"
                    :interactive="false"
                    class="mt-3 line-clamp-4 text-sm leading-7 text-eldra-text-soft"
                  />

                  <div
                    v-else
                    data-collection-card-summary
                    class="mt-3 line-clamp-3 text-sm leading-7 text-eldra-text-faint"
                  >
                    Details available in the context rail.
                  </div>
                </div>

                
                <div
                  data-collection-card-actions
                  class="mt-auto flex flex-wrap gap-2 pt-5"
                >
                  <button
                    type="button"
                    class="rounded-none border border-eldra-accent/28 bg-eldra-accent/10 px-3 py-2 text-xs font-semibold uppercase tracking-[0.12em] text-eldra-text-strong transition hover:border-eldra-accent/56 hover:bg-eldra-accent/18"
                    @click.stop="openEntityContext(entity)"
                  >
                    Details
                  </button>

                  <!-- Product regression, corrected: Edit belongs directly
                       on the card, not only in the context rail, and must
                       never depend on the World Map's Play/Build toggle --
                       capability-only, same eligibility the rail's own
                       Edit button uses. `@click.stop` so this never also
                       triggers the card's own click (which would merely
                       select it) or collides with another action on the
                       same card; `openDirectEdit` selects THIS entity
                       itself first, so Edit works correctly even while a
                       DIFFERENT entity is currently selected. -->
                  <button
                    v-if="directEditSupported && canEditEntities"
                    type="button"
                    class="eldra-button rounded-none px-3 py-2 text-xs font-semibold uppercase tracking-[0.12em]"
                    @click.stop="openDirectEdit(entity)"
                  >
                    Edit
                  </button>

                  <button
                    v-if="entity.__source !== 'catalogue'"
                    type="button"
                    class="rounded-none border border-[rgba(65,82,103,0.70)] bg-eldra-well/52 px-3 py-2 text-xs font-semibold uppercase tracking-[0.12em] text-eldra-text-soft transition hover:border-eldra-accent/38 hover:text-eldra-text-strong"
                    @click.stop="openEntityArticle(entity)"
                  >
                    Open Article
                  </button>

                  <button
                    v-if="canShowSpellHomebrewActions"
                    type="button"
                    class="rounded-none border border-dashed border-eldra-accent/20 bg-transparent px-3 py-2 text-[11px] font-medium uppercase tracking-[0.1em] text-eldra-text-faint transition hover:border-eldra-accent/44 hover:text-eldra-text-soft"
                    @click.stop="openHomebrewSpellForge(entity.id)"
                  >
                    Create New Spell From: {{ entity.title }}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>

    <UModal
      v-if="isLocationPage"
      v-model:open="showNewLocationForm"
      title="Create Location"
      description="Create a location article manually, independent of the World Map."
      :dismissible="!locationImagePickerOpen"
      :ui="{ content: 'max-w-xl' }"
    >
      <template #body>
        <form
          class="space-y-3"
          @submit.prevent="createLocationArticle"
        >
          <label class="block">
            <span class="mb-1 block text-xs uppercase tracking-[0.2em] text-eldra-text-faint">Title</span>
            <input
              v-model="newLocationForm.title"
              class="eldra-input w-full rounded-none px-3 py-2 text-sm"
              placeholder="e.g. Old Market District"
            >
          </label>

          <div class="block">
            <span class="mb-1 block text-xs uppercase tracking-[0.2em] text-eldra-text-faint">Image (optional)</span>
            <button
              ref="locationImagePreviewButtonRef"
              type="button"
              class="group relative block aspect-video w-full cursor-pointer overflow-hidden rounded-none border border-eldra-accent/30 bg-eldra-well/54 text-left shadow-[inset_0_1px_0_rgba(255,255,255,0.03)] transition hover:border-eldra-accent/58 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-eldra-accent/70"
              :aria-label="locationImageThumbnailUrl ? 'Change location image' : 'Choose image'"
              @click="openLocationImagePicker"
            >
              <img
                v-if="locationImageThumbnailUrl"
                :src="locationImageThumbnailUrl"
                alt=""
                class="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
              >

              <div
                v-else
                class="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center"
              >
                <UIcon name="i-lucide-image-plus" class="h-6 w-6 text-eldra-text-faint" />
                <div class="text-sm font-semibold text-eldra-text-strong">Choose image</div>
              </div>

              <div
                v-if="locationImageThumbnailUrl"
                class="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/0 opacity-0 transition group-hover:bg-black/55 group-hover:opacity-100 group-focus-visible:bg-black/55 group-focus-visible:opacity-100"
              >
                <span class="rounded-none border border-eldra-accent/42 bg-black/60 px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.12em] text-white">
                  Change image
                </span>
              </div>
            </button>

            <button
              v-if="locationImageThumbnailUrl"
              type="button"
              class="mt-2 text-xs uppercase tracking-[0.16em] text-eldra-text-faint underline-offset-2 hover:text-eldra-text-soft hover:underline"
              @click="removeLocationImage"
            >
              Remove
            </button>

            <WorldMediaPicker
              v-model:open="locationImagePickerOpen"
              :world-id="worldId"
              title="Choose Location Image"
              select-label="Use This Image"
              @select="onLocationImageSelected"
            />
          </div>

          <label class="block">
            <span class="mb-1 block text-xs uppercase tracking-[0.2em] text-eldra-text-faint">Type</span>
            <select
              v-model="newLocationForm.locationType"
              class="eldra-input w-full rounded-none px-3 py-2 text-sm text-eldra-accent-text"
            >
              <option
                v-for="option in LOCATION_TYPE_OPTIONS"
                :key="option.value"
                :value="option.value"
                class="bg-[#090909] text-eldra-accent-text"
              >
                {{ option.label }}
              </option>
            </select>
          </label>

          <label class="block">
            <span class="mb-1 block text-xs uppercase tracking-[0.2em] text-eldra-text-faint">Population</span>
            <input
              v-model="newLocationForm.population"
              inputmode="numeric"
              class="eldra-input w-full rounded-none px-3 py-2 text-sm"
              placeholder="e.g. 1,234"
            >
          </label>

          <label class="block">
            <span class="mb-1 block text-xs uppercase tracking-[0.2em] text-eldra-text-faint">Linked Map</span>
            <select
              v-model="newLocationForm.linkedMapId"
              class="eldra-input w-full rounded-none px-3 py-2 text-sm text-eldra-accent-text"
            >
              <option value="" class="bg-[#090909] text-eldra-accent-text">No linked map</option>
              <option
                v-for="map in mapOptions"
                :key="map.id"
                :value="map.id"
                class="bg-[#090909] text-eldra-accent-text"
              >
                {{ map.title }}
              </option>
            </select>
          </label>

          <label class="block">
            <span class="mb-1 block text-xs uppercase tracking-[0.2em] text-eldra-text-faint">Parent Location</span>
            <select
              v-model="newLocationForm.parentLocationId"
              class="eldra-input w-full rounded-none px-3 py-2 text-sm text-eldra-accent-text"
            >
              <option value="" class="bg-[#090909] text-eldra-accent-text">No parent location</option>
              <option
                v-for="location in parentLocationOptions"
                :key="location.id"
                :value="location.id"
                class="bg-[#090909] text-eldra-accent-text"
              >
                {{ location.title }}
              </option>
            </select>
          </label>

          <label class="block">
            <span class="mb-1 block text-xs uppercase tracking-[0.2em] text-eldra-text-faint">Summary Blurb</span>
            <textarea
              v-model="newLocationForm.summary"
              rows="4"
              class="eldra-input w-full resize-y rounded-none px-3 py-2 text-sm leading-6"
              placeholder="Short public-facing summary..."
            ></textarea>
          </label>

          <div v-if="newLocationError" class="text-sm text-red-300">
            {{ newLocationError }}
          </div>

          <button
            type="submit"
            class="eldra-button w-full rounded-none px-4 py-3 text-sm font-semibold disabled:opacity-50"
            :disabled="creatingLocation"
          >
            {{ creatingLocation ? 'Creating...' : 'Create Location' }}
          </button>
        </form>
      </template>
    </UModal>

    <Transition enter-from-class="translate-x-full opacity-0" enter-active-class="transition duration-200" leave-to-class="translate-x-full opacity-0" leave-active-class="transition duration-200">
      <aside
        v-if="selectedEntity"
        class="eldra-ornate-panel eldra-frame-corners fixed right-0 top-0 z-30 h-full w-[380px] max-w-[calc(100vw-1rem)] overflow-y-auto overflow-x-hidden border-l backdrop-blur-xl"
      >
        <div class="flex h-full flex-col">
          <div class="flex items-start justify-between gap-3 border-b border-eldra-accent/22 px-5 py-5">
            <div class="min-w-0">
              <div class="text-xs uppercase tracking-[0.35em] text-eldra-text-faint">Summary</div>
              <h2 class="mt-3 truncate text-2xl font-semibold text-white">{{ selectedEntity.title }}</h2>
            </div>

            <button
              type="button"
              class="rounded-none border border-eldra-accent/22 bg-eldra-panel/72 p-2 text-eldra-text-dim transition hover:bg-white/[0.08] hover:text-white"
              @click="clearSelectedEntity"
            >
              <UIcon name="i-lucide-x" class="h-4 w-4" />
            </button>
          </div>

          <div class="flex-1 space-y-5 overflow-y-auto px-5 py-5">
            <div v-if="selectedPending" class="rounded-none border border-eldra-accent/22 bg-eldra-panel/72 p-4 text-sm text-eldra-text-soft">
              Loading summary...
            </div>

            <template v-else>
              <div
                v-if="imageUrlForEntity(selectedEntityDetail || selectedEntity)"
                class="eldra-image-frame overflow-hidden rounded-none border bg-black/20"
              >
                <img
                  :src="imageUrlForEntity(selectedEntityDetail || selectedEntity)"
                  :alt="selectedEntity.title"
                  class="h-64 w-full object-cover object-[center_12%]"
                >
              </div>

              <div
                v-else
                class="flex h-64 items-center justify-center rounded-none border border-eldra-accent/22 bg-eldra-panel/72 text-4xl font-semibold text-eldra-text-soft"
              >
                {{ initialsFor(selectedEntity.title) }}
              </div>

              <div class="eldra-corner-runes rounded-none border border-eldra-accent/22 bg-eldra-panel/72 p-4">
                <div class="grid grid-cols-1 gap-3 text-sm">
                  <div><span class="text-eldra-text-dim">Title:</span> <span class="text-white">{{ selectedEntity.title }}</span></div>
                  <div><span class="text-eldra-text-dim">Type:</span> <span class="text-white">{{ entityType }}</span></div>
                  <div><span class="text-eldra-text-dim">Slug:</span> <span class="text-white">{{ selectedEntity.slug || '—' }}</span></div>
                </div>
              </div>

              <div
                v-if="entityType === 'item' && collectionMetaLines(selectedEntityDetail || selectedEntity).length"
                class="eldra-corner-runes rounded-none border border-eldra-accent/22 bg-eldra-panel/72 p-4 text-sm leading-7 text-slate-200"
              >
                <div class="mb-2 text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Item Details</div>
                <!-- Same server-aware projection the item card already uses
                     (collectionMetaLines: server-computed collectionMetaLines
                     first, falling back to blocks-derived item mechanics) --
                     NOT itemCore()/itemMetaLines() directly, since those need
                     `.blocks`, which a catalogue-sourced item (summary=1 mode,
                     no richer per-entity fetch) never has. This was the
                     card/rail mismatch bug: the card already read the
                     server-computed lines, the rail re-derived from blocks
                     that were never sent and silently rendered nothing. -->
                <div v-for="line in collectionMetaLines(selectedEntityDetail || selectedEntity)" :key="line">{{ line }}</div>
              </div>

              <div
                v-if="entityType === 'spell' && spellCore(selectedEntityDetail || selectedEntity)"
                class="eldra-corner-runes rounded-none border border-eldra-accent/22 bg-eldra-panel/72 p-4 text-sm leading-7 text-slate-200"
              >
                <div class="mb-2 text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Spell Details</div>
                <div v-for="line in spellMetaLines(selectedEntityDetail || selectedEntity)" :key="line">{{ line }}</div>
              </div>

              <div
                v-if="entityType === 'species' && collectionMetaLines(selectedEntityDetail || selectedEntity).length"
                class="eldra-corner-runes rounded-none border border-eldra-accent/22 bg-eldra-panel/72 p-4 text-sm leading-7 text-slate-200"
              >
                <div class="mb-2 text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Species Details</div>
                <!-- Same server-aware projection the Item rail above was
                     already fixed to use (see its own comment): a
                     catalogue-sourced species (summary=1 mode) never has
                     `.blocks`, so gating on speciesCore()/speciesMetaLines()
                     directly silently rendered nothing -- the identical
                     card/rail mismatch bug, now fixed the same way. -->
                <div v-for="line in collectionMetaLines(selectedEntityDetail || selectedEntity)" :key="line">{{ line }}</div>
              </div>

              <div
                v-if="entityType === 'class' && collectionMetaLines(selectedEntityDetail || selectedEntity).length"
                class="eldra-corner-runes rounded-none border border-eldra-accent/22 bg-eldra-panel/72 p-4 text-sm leading-7 text-slate-200"
              >
                <div class="mb-2 text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Class Details</div>
                <div v-for="line in collectionMetaLines(selectedEntityDetail || selectedEntity)" :key="line">{{ line }}</div>
              </div>

              <div
                v-if="entityType === 'background' && backgroundCore(selectedEntityDetail || selectedEntity)"
                class="eldra-corner-runes rounded-none border border-eldra-accent/22 bg-eldra-panel/72 p-4 text-sm leading-7 text-slate-200"
              >
                <div class="mb-2 text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Background Details</div>
                <div v-for="line in backgroundMetaLines(selectedEntityDetail || selectedEntity)" :key="line">{{ line }}</div>
              </div>

              <!-- Species/Class Context Content pass -- species traits and
                   class features/proficiencies (now reachable here for the
                   first time, see extractCatalogueArticleText server-side)
                   run noticeably longer than every other category's own
                   summary text (which cleanPreviewText already truncates to
                   420 chars): collapsible by default past that same length,
                   using the identical native <details>/<summary> pattern
                   already established elsewhere in this app
                   (app/pages/worlds/[id]/importer.vue's own "Update Log"),
                   rather than a new component. Anything short enough to
                   already fit (every other existing category) renders
                   exactly as it always has, always open, unchanged. -->
              <details
                v-if="selectedSummary && selectedSummary.length > 600"
                class="eldra-corner-runes rounded-none border border-eldra-accent/22 bg-eldra-panel/72 p-4 text-sm leading-7 text-slate-200"
                open
              >
                <summary class="mb-2 cursor-pointer text-xs uppercase tracking-[0.25em] text-eldra-text-faint">
                  Summary
                </summary>
                <div
                  class="markdown-content eldra-rich-content mt-3 text-[15px] leading-7 text-slate-200"
                  v-html="renderMarkdown(selectedSummary)"
                ></div>
              </details>

              <div
                v-else-if="selectedSummary"
                class="eldra-corner-runes rounded-none border border-eldra-accent/22 bg-eldra-panel/72 p-4 text-sm leading-7 text-slate-200"
              >
                <div class="mb-2 text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Summary</div>
                <div
                  class="markdown-content eldra-rich-content text-[15px] leading-7 text-slate-200"
                  v-html="renderMarkdown(selectedSummary)"
                ></div>
              </div>
            </template>
          </div>

          <div class="border-t border-eldra-accent/22 p-5 space-y-3">
            <!-- A catalogue-sourced entity (an imported, published Content Pack entry --
                 see catalogue-entity-bridge.ts's own header) has no backing `entities` row
                 to delete or link an article for; a legacy/homebrew entity keeps both,
                 unchanged. This published-content restriction is independent of the
                 permission check below and is NOT a new Delete capability -- a catalogue
                 entry simply has nothing here to delete, regardless of who's asking. -->
            <button
              v-if="canDeleteEntities && selectedEntity.__source !== 'catalogue'"
              type="button"
              class="block w-full rounded-none border border-red-400/20 bg-red-400/10 px-4 py-3 text-center text-sm font-medium text-red-100 transition hover:bg-red-400/20 disabled:opacity-50"
              :disabled="deletingEntity"
              @click="deleteSelectedEntity"
            >
              {{ deletingEntity ? 'Deleting…' : 'Delete Entity' }}
            </button>

            <div v-if="deleteError" class="text-sm text-red-300">
              {{ deleteError }}
            </div>

            <NuxtLink
              v-if="selectedEntity.__source !== 'catalogue'"
              :to="`/worlds/${worldId}/entities/${selectedEntity.id}`"
              class="eldra-button block rounded-none px-4 py-3 text-center text-sm font-medium"
            >
              Open Article
            </NuxtLink>

            <template v-else>
              <!-- Direct-edit consolidation pass: this used to be a
                   BLANKET "From a published Content Pack" for every
                   catalogue-sourced row, customized or not -- wrong
                   whenever `customized` is true. `customized`/
                   `effectiveImageOverride` only exist when the effective
                   resolver ran at all (ELDRA_EFFECTIVE_CONTENT); absent
                   (`undefined`) means "the flag is off, or this row
                   predates that question," which is exactly the old
                   pinned-only behavior and keeps the original label. -->
              <p
                v-if="selectedEntity.customized"
                class="text-center text-xs uppercase tracking-[0.2em] text-emerald-300"
              >
                Customized for this World
              </p>
              <p
                v-else
                class="text-center text-xs uppercase tracking-[0.2em] text-eldra-text-faint"
              >
                From a published Content Pack
              </p>
            </template>

            <!-- Product regression, corrected: Edit must never depend on
                 the World Map's Play/Build toggle -- visibility is
                 capability-only now (directEditSupported && canEditEntities,
                 both backed by worldEntityDirectEditEligibility.ts). This
                 context-rail Edit is an ADDITIONAL entry point to the SAME
                 action each entity card below also offers; both call the
                 identical openDirectEdit/eligibility logic. -->
            <button
              v-if="directEditSupported && canEditEntities && !directEditing"
              type="button"
              class="eldra-button mt-2 block w-full rounded-none px-4 py-3 text-center text-sm font-medium"
              @click="openDirectEdit(selectedEntity)"
            >
              Edit
            </button>

            <WorldEntityDirectEditDialog
              v-if="directEditing"
              :world-id="worldId"
              :entity-type="entityType"
              :slug="selectedEntity.slug"
              :title="selectedEntity.title"
              :focus-image="quickEditFocusImage"
              @open-full-editor="onOpenFullEditor"
              @close="closeDirectEdit"
              @saved="onDirectEditSaved"
            />
          </div>
        </div>
      </aside>
    </Transition>
  </div>
</template>

<style scoped>
:deep(.markdown-content) {
  color: rgb(226 232 240);
  font-size: 15px;
  line-height: 1.9;
}

:deep(.markdown-content > :first-child) {
  margin-top: 0 !important;
}

:deep(.markdown-content > :last-child) {
  margin-bottom: 0 !important;
}

:deep(.markdown-content h1) {
  margin: 0 0 0.9rem 0;
  font-size: 1.55rem;
  line-height: 1.2;
  font-weight: 700;
  color: white;
}

:deep(.markdown-content h2) {
  margin: 1.25rem 0 0.75rem 0;
  font-size: 1.25rem;
  line-height: 1.25;
  font-weight: 700;
  color: white;
}

:deep(.markdown-content h3) {
  margin: 1rem 0 0.55rem 0;
  font-size: 1.05rem;
  line-height: 1.3;
  font-weight: 600;
  color: white;
}

:deep(.markdown-content p) {
  margin: 0.85rem 0;
}

:deep(.markdown-content strong) {
  color: white;
  font-weight: 700;
}

:deep(.markdown-content em) {
  color: rgb(241 245 249);
  font-style: italic;
}

:deep(.markdown-content ul),
:deep(.markdown-content ol) {
  margin: 1rem 0;
  padding-left: 1.35rem;
}

:deep(.markdown-content li) {
  margin: 0.35rem 0;
}

:deep(.markdown-content blockquote) {
  margin: 1rem 0;
  padding: 0.9rem 1rem;
  border-left: 4px solid rgba(56, 189, 248, 0.35);
  background: rgba(255,255,255,0.04);
  border-radius: 0.85rem;
  color: rgb(226 232 240);
  font-style: italic;
}

:deep(.markdown-content hr) {
  margin: 1.25rem 0;
  border: 0;
  border-top: 1px solid rgba(255,255,255,0.08);
}

:deep(.markdown-content table) {
  width: 100%;
  margin: 1rem 0;
  border-collapse: collapse;
  overflow: hidden;
  border-radius: 0.85rem;
}

:deep(.markdown-content th) {
  padding: 0.65rem 0.75rem;
  border: 1px solid rgba(255,255,255,0.08);
  background: rgba(255,255,255,0.05);
  color: white;
  text-align: left;
  font-weight: 600;
}

:deep(.markdown-content td) {
  padding: 0.65rem 0.75rem;
  border: 1px solid rgba(255,255,255,0.08);
  color: rgb(203 213 225);
}

:deep(.markdown-content code) {
  border: 1px solid rgba(255,255,255,0.08);
  background: rgba(255,255,255,0.04);
  border-radius: 0.4rem;
  padding: 0.15rem 0.35rem;
  font-size: 0.9em;
}

:deep(.markdown-content pre) {
  overflow-x: auto;
  border: 1px solid rgba(255,255,255,0.08);
  background: rgba(255,255,255,0.04);
  border-radius: 1rem;
  padding: 0.9rem 1rem;
}

:deep(.markdown-content pre code) {
  border: 0;
  background: transparent;
  padding: 0;
}

.eldra-collection-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 380px), 1fr));
  gap: 1rem;
  align-items: stretch;
}

.eldra-collection-card {
  width: 100%;
}

@media (min-width: 1536px) {
  .eldra-collection-grid {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 400px), 1fr));
  }
}

@media (max-width: 640px) {
  .eldra-collection-grid {
    grid-template-columns: 1fr;
  }

  .eldra-collection-card {
    grid-template-columns: 112px minmax(0, 1fr);
    min-height: 200px;
  }
}

.eldra-collection-results.eldra-collection-list {
  display: grid;
  grid-template-columns: 1fr;
  gap: 0.75rem;
  align-items: stretch;
}

.eldra-collection-results.eldra-collection-list :deep(.eldra-ornate-card) {
  width: 100%;
}

.eldra-collection-results.eldra-collection-list :deep(.eldra-collection-card-body) {
  min-height: 150px;
  grid-template-columns: 96px minmax(0, 1fr);
}

.eldra-collection-results.eldra-collection-list :deep(.eldra-collection-card-body > .flex),
.eldra-collection-results.eldra-collection-list :deep(.eldra-collection-card-body > div:last-child) {
  padding: 1rem;
}

.eldra-collection-results.eldra-collection-list :deep(.line-clamp-5) {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}

.eldra-collection-results.eldra-collection-list :deep(.mt-6.text-sm),
.eldra-collection-results.eldra-collection-list :deep(.mt-6) {
  margin-top: 0.75rem;
}

@media (max-width: 640px) {
  .eldra-collection-results.eldra-collection-list :deep(.eldra-collection-card-body) {
    grid-template-columns: 88px minmax(0, 1fr);
    min-height: 140px;
  }
}


.eldra-collection-results.eldra-collection-list :deep([data-collection-smart-meta]) {
  margin-top: 0.65rem;
}

.eldra-collection-results.eldra-collection-list :deep([data-collection-smart-meta] span) {
  font-size: 0.625rem;
  padding: 0.2rem 0.45rem;
}

.eldra-collection-results.eldra-collection-list :deep(.line-clamp-5),
.eldra-collection-results.eldra-collection-list :deep(.leading-7) {
  line-height: 1.55rem;
}

.eldra-collection-results.eldra-collection-list :deep(.text-\[1\.55rem\]),
.eldra-collection-results.eldra-collection-list :deep(.text-2xl) {
  font-size: 1.25rem;
  line-height: 1.75rem;
}


[data-collection-entity-card] {
  cursor: pointer;
  outline: none;
}

[data-collection-entity-card][data-selected="true"] {
  border-color: rgb(var(--eldra-accent-rgb) / 0.72) !important;
  box-shadow:
    inset 0 0 0 1px rgb(var(--eldra-accent-rgb) / 0.20),
    0 0 0 1px rgb(var(--eldra-accent-rgb) / 0.10),
    0 18px 44px rgba(0, 0, 0, 0.30);
}

[data-collection-entity-card]:focus-visible {
  outline: 2px solid rgb(var(--eldra-accent-rgb) / 0.58);
  outline-offset: 3px;
}

[data-collection-card-actions] {
  position: relative;
  z-index: 5;
}


.eldra-collection-results.eldra-collection-list :deep([data-collection-card-main]) {
  margin-top: 0.5rem;
}

.eldra-collection-results.eldra-collection-list :deep([data-collection-smart-meta]) {
  gap: 0.35rem;
}

.eldra-collection-results.eldra-collection-list :deep([data-collection-smart-meta] span) {
  font-size: 0.62rem;
  padding: 0.18rem 0.45rem;
  letter-spacing: 0.11em;
}

.eldra-collection-results.eldra-collection-list :deep([data-collection-card-summary]) {
  margin-top: 0.55rem;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  line-height: 1.45rem;
}

.eldra-collection-results.eldra-collection-list :deep([data-collection-card-actions]) {
  padding-top: 0.75rem;
}
</style>
