<script setup lang="ts">
import WorldMentionText from '~/components/world/WorldMentionText.vue'
import WorldEntityRelationshipsPanel from '~/components/world/WorldEntityRelationshipsPanel.vue'
import { isRealWorldEntityId } from '~/components/world/worldEntityIdentity'
// `content` -- Desktop Character Sheet IA pass.
//
// This drawer is Eldra's ONE context system: five World pages and the
// legacy sheet already mount it, and the Character Sheet now does too
// rather than growing a seventh private drawer of its own. What a sheet
// opens in it (an action, a spell, an item, a feature, a skill) is not a
// World Entity, so `content: 'detail'` turns off the three affordances
// that only make sense for one -- the relationships panel (which would
// otherwise fetch relationships for an id that is not an entity id), the
// "Open Sheet" link, and the entity footer -- and renders the payload's
// prose plainly instead of through the mention resolver.
//
// Everything else is untouched and shared: the eyebrow/title header, the
// image, the detail lines, the summary block, the chips, the nested
// back-navigation, and the slide-in transition. That shared anatomy is
// exactly why a second drawer was not built.
//
// `'entity'` is the default, so all existing call sites keep today's
// behaviour with no change at all.
const props = withDefaults(defineProps<{
  open: boolean
  entity: any | null
  worldId?: string | number
  mode?: 'play' | 'build'
  allowBuildActions?: boolean
  readMoreLabel?: string
  railVariant?: 'workspace' | 'sheet'
  content?: 'entity' | 'detail'
  // Phase 4B. `'overlay'` (default, every existing caller): fixed to the
  // viewport's right edge. `'inline'`: in normal flow, filling whatever
  // box the host gives it -- the V2 Character Sheet places it in a grid
  // column (docked / replacing a column) or a bottom sheet, so opening it
  // never moves the sheet's main workspace. The host owns that box.
  placement?: 'overlay' | 'inline'
  // World-Wide Search pass. `content: 'entity'`'s footer always renders
  // a "Read More" affordance -- a real link when `entity.url` is set, or
  // (when it is not) a plain button that emits `readMore` with nothing
  // listening for it on several existing callers (e.g. the World Map's
  // own pin-without-a-linked-entity case) -- effectively a dead control.
  // Search surfaces catalogue-sourced results (species/class/item/spell/
  // feat/enemy) that have NO real full-view destination at all (see
  // world-wide-search-trace-and-plan.md §5.3/§2.5: catalogue content has
  // no backing `entities.id`, so no article route can exist for it) --
  // "offer a full-view action only where a real destination exists" means
  // that dead button must not appear for THESE selections specifically.
  // Default `false` keeps every existing call site byte-identical; only a
  // caller that explicitly knows it has no real destination opts in.
  hideReadMore?: boolean
}>(), {
  mode: 'play',
  allowBuildActions: false,
  readMoreLabel: 'Read More',
  railVariant: 'workspace',
  content: 'entity',
  placement: 'overlay',
  hideReadMore: false
})

const isEntityContent = computed(() => props.content === 'entity')

const route = useRoute()


const contextRailVariant = computed(() =>
  props.railVariant === 'sheet' ? 'sheet' : 'workspace'
)

const isInline = computed(() => props.placement === 'inline')

const contextRailClass = computed(() => isInline.value
  ? 'eldra-ornate-panel eldra-glass-surface isolate relative h-full w-full border'
  : [
      // Theming Phase 3A: shared darkglass + theme ornaments (surfaces.css).
      // Above the floating Chat launcher (z-60): its default spot is the bottom-right
      // corner, exactly where this panel's action row (Read More / Open Map) sits, so
      // a lower value made Open Map unclickable (the click landed on Chat). Floating
      // windows (z-70+) still stack above this.
      'eldra-ornate-panel eldra-glass-surface eldra-context-overlay isolate fixed right-0 top-0 z-[61] h-full border-l',
      contextRailVariant.value === 'sheet'
        ? 'w-full max-w-[440px]'
        : 'w-[380px] max-w-[calc(100vw-1rem)]',
      phoneExpanded.value ? 'is-expanded' : ''
    ])

// Mobile pass: below `md` the overlay drawer is a bottom sheet (see the
// scoped style below) that opens at a peek height, leaving the map or page
// above it usable, and expands to the full height on request. The state is
// per opening: a new subject or closing returns it to the peek height.
const phoneExpanded = ref(false)

const emit = defineEmits<{
  close: []
  readMore: [entity: any]
  openMap: [entity: any]
  openMention: [mention: any]
}>()


const nestedContextEntity = ref<any | null>(null)
const contextHistory = ref<any[]>([])

const activeEntity = computed(() => nestedContextEntity.value || props.entity)

const canGoBack = computed(() => contextHistory.value.length > 0)

watch(
  () => props.entity,
  () => {
    nestedContextEntity.value = null
    contextHistory.value = []
    phoneExpanded.value = false
  }
)

watch(
  () => props.open,
  (open) => {
    if (!open) {
      nestedContextEntity.value = null
      contextHistory.value = []
      phoneExpanded.value = false
    }
  }
)

const drawerWorldId = computed(() =>
  String(props.worldId || route.params.id || activeEntity.value?.worldId || activeEntity.value?.world_id || '').trim()
)

function titleCase(value: any) {
  return String(value || '')
    .replace(/_/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
}

const entityTitle = computed(() =>
  String(activeEntity.value?.title || activeEntity.value?.name || activeEntity.value?.label || 'Linked Context')
)

const rawEntityType = computed(() =>
  String(
    activeEntity.value?.entityType ||
    activeEntity.value?.entity_type ||
    activeEntity.value?.type ||
    activeEntity.value?.kind ||
    'Entity'
  ).trim()
)

const displayType = computed(() =>
  String(
    activeEntity.value?.displayType ||
    activeEntity.value?.display_type ||
    activeEntity.value?.subtype ||
    activeEntity.value?.subType ||
    activeEntity.value?.locationType ||
    activeEntity.value?.location_type ||
    rawEntityType.value ||
    'Entity'
  ).trim()
)

const entitySummary = computed(() =>
  String(
    activeEntity.value?.summary ||
    activeEntity.value?.description ||
    activeEntity.value?.detail ||
    activeEntity.value?.markdown ||
    ''
  ).trim()
)

const entityImageUrl = computed(() =>
  String(activeEntity.value?.imageUrl || activeEntity.value?.image_url || activeEntity.value?.image || '').trim()
)

const entityUrl = computed(() =>
  String(activeEntity.value?.url || activeEntity.value?.articleUrl || activeEntity.value?.article_url || '').trim()
)

const activeEntityId = computed(() =>
  String(
    activeEntity.value?.id ||
    activeEntity.value?.entityId ||
    activeEntity.value?.entity_id ||
    ''
  ).replace(/^entity:/i, '').trim()
)

const isSheetCharacterLike = computed(() => {
  const type = String(rawEntityType.value || '').toLowerCase()
  const display = String(displayType.value || '').toLowerCase()
  const hasSheet = activeEntity.value?.hasSheet === true ||
    activeEntity.value?.has_sheet === true ||
    activeEntity.value?.has_sheet === 1 ||
    activeEntity.value?.hasSheet === 1

  return hasSheet ||
    ['pc', 'player_character', 'npc_sheet'].includes(type) ||
    display === 'pc' ||
    display === 'npc+' ||
    display.includes('player character') ||
    display.includes('npc sheet')
})

const entitySheetUrl = computed(() => {
  const explicit = String(activeEntity.value?.sheetUrl || activeEntity.value?.sheet_url || '').trim()
  if (explicit) return explicit

  if (!isSheetCharacterLike.value || !drawerWorldId.value || !activeEntityId.value) return ''

  return `/worlds/${drawerWorldId.value}/characters/${activeEntityId.value}/sheet`
})

const entityTags = computed(() => {
  const raw = activeEntity.value?.tags || activeEntity.value?.keywords || []
  if (Array.isArray(raw)) return raw.map((tag: any) => String(tag || '').trim()).filter(Boolean)
  return []
})

const isResolved = computed(() => activeEntity.value?.resolved !== false)

// World-Wide Search pass. A real World Entity id is always a plain
// Directus row id (an integer, optionally "entity:"-prefixed --
// `activeEntityId` already strips that). A catalogue search result's id
// is a pseudo-id like "catalogue:phb:longsword" -- not a row in any
// collection, so it has no relationships and the canonical Items-page
// rail (WorldEntityInteractivePage.vue) never shows a relationships
// panel for one either. Gating on this (rather than the previous
// `activeEntity?.id` truthiness check, which a pseudo-id also satisfies)
// keeps this panel's absence consistent with that page for the same
// content, instead of rendering an empty "no relationships" panel for
// content that structurally cannot have any.
const isRealEntityId = computed(() => isRealWorldEntityId(activeEntityId.value))

// Sheet detail payloads supply their own eyebrow already cased the way it
// should read ("1st Level Evocation", "Melee Weapon"), so it passes through
// verbatim; entity eyebrows keep the existing title-casing of a raw
// entity_type.
const eyebrowLabel = computed(() => {
  if (!isResolved.value) return 'Unresolved'
  if (!isEntityContent.value) return displayType.value || 'Detail'
  return titleCase(displayType.value) || 'Entity'
})

const detailHeading = computed(() => {
  const base = titleCase(rawEntityType.value || 'Entity')
  return `${base || 'Entity'} Details`
})

const detailLines = computed(() => {
  if (!isResolved.value) return []

  const provided = activeEntity.value?.detailLines || activeEntity.value?.detail_lines
  if (Array.isArray(provided)) {
    const lines = provided.map((line: any) => String(line || '').trim()).filter(Boolean)
    if (lines.length) return lines
  }

  // A sheet detail payload that carries no lines has none to show -- the
  // synthesized "Type:" line below is an entity affordance, and inventing
  // one for a spell would state something the payload never said.
  if (!isEntityContent.value) return []

  const lines: string[] = []
  const type = titleCase(displayType.value || rawEntityType.value || 'Entity')

  if (type) lines.push(`Type: ${type}`)

  return lines
})

const chipTags = computed(() => {
  const tags = [...entityTags.value]

  if (isEntityContent.value && entityUrl.value && !tags.some((tag) => tag.toLowerCase() === 'linked article')) {
    tags.push('Linked Article')
  }

  if (isEntityContent.value && !tags.length && isResolved.value) tags.push('Entity')

  return Array.from(new Set(tags.filter(Boolean)))
})

const destinationMapTitle = computed(() =>
  String(activeEntity.value?.destinationMapTitle || activeEntity.value?.destination_map_title || '').trim()
)

const destinationMapRestricted = computed(() => Boolean(activeEntity.value?.destinationMapRestricted))
const destinationMapNotice = computed(() => String(activeEntity.value?.destinationMapNotice || '').trim())
const destinationMapUrl = computed(() =>
  String(activeEntity.value?.destinationMapUrl || activeEntity.value?.destination_map_url || '').trim()
)

function openDestinationMap() {
  emit('openMap', activeEntity.value)
}

function close() {
  nestedContextEntity.value = null
  contextHistory.value = []
  emit('close')
}

function goBackContext() {
  const previous = contextHistory.value.pop()
  nestedContextEntity.value = previous || null
}

// World Background Defaults pass: this component's own image lightbox
// below is `<Teleport to="body">`-rendered, so it sits OUTSIDE
// world-workspace.vue's inert-wrapped page-content column -- Show
// Background's `inert` on that wrapper only reaches its own DOM subtree,
// never content a Teleport has moved elsewhere. Reading the SAME shared
// state directly (no prop drilling needed; this is the established
// cross-component useState convention already used throughout this
// workspace) lets this one Teleported panel apply the identical
// inert/opacity treatment itself, exactly like the rest of this page's
// content, instead of silently remaining visible and keyboard-reachable
// while the rest of the page fades out. A no-op everywhere this
// component is used on a page Show Background never offers (e.g. the
// Character Sheet, which excludes the toggle entirely) -- the state
// simply stays false there.
const showBackgroundActive = useState<boolean>('world-show-background-active', () => false)

const imageLightboxOpen = ref(false)

function openImageLightbox() {
  if (!entityImageUrl.value) return
  imageLightboxOpen.value = true
}

function closeImageLightbox() {
  imageLightboxOpen.value = false
}

function onLightboxKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') closeImageLightbox()
}

watch(imageLightboxOpen, (open) => {
  if (!import.meta.client) return

  if (open) {
    window.addEventListener('keydown', onLightboxKeydown)
  } else {
    window.removeEventListener('keydown', onLightboxKeydown)
  }
})

onBeforeUnmount(() => {
  if (!import.meta.client) return
  window.removeEventListener('keydown', onLightboxKeydown)
})

function openNestedMention(mention: any) {
  const current = activeEntity.value

  if (current) {
    contextHistory.value.push(current)
  }

  nestedContextEntity.value = mention || null
  emit('openMention', mention)
}

// Whether the entity footer has anything to show. With no Read More (hidden by
// the host), no map and no sheet, the footer collapses instead of leaving an
// empty bordered strip.
const hasFooterActions = computed(() =>
  Boolean(entityUrl.value || !props.hideReadMore || destinationMapUrl.value || destinationMapTitle.value || entitySheetUrl.value)
)

function readMore() {
  if (entityUrl.value) return
  emit('readMore', activeEntity.value)
}
</script>

<template>
  <!-- Inline placement fades rather than slides: the host's box is
       already where the drawer belongs, so a slide would imply movement
       the layout never makes. -->
  <Transition
    :enter-from-class="isInline ? 'opacity-0' : 'translate-x-full opacity-0'"
    enter-active-class="transition duration-200 motion-reduce:transition-none"
    :leave-to-class="isInline ? 'opacity-0' : 'translate-x-full opacity-0'"
    :leave-active-class="isInline ? 'hidden' : 'transition duration-200'"
  >
    <div
      v-if="open"
      :data-sheet-detail-rail="!isInline && contextRailVariant === 'sheet' ? 'true' : undefined"
      :data-world-context-rail="!isInline && contextRailVariant === 'workspace' ? 'true' : undefined"
      :data-context-inline="isInline ? 'true' : undefined"
      :class="contextRailClass"
    >
      <span class="eldra-ornament-frame" aria-hidden="true" />

      <div class="flex h-full flex-col">
        <!-- Phone only: the sheet's grip, a real button (never a drag-only
             gesture) that switches between the peek and full heights. -->
        <button
          v-if="!isInline"
          type="button"
          class="eldra-context-grip relative z-[1] hidden h-11 w-full shrink-0 items-center justify-center gap-2 text-[0.65rem] font-semibold uppercase tracking-[0.18em] text-eldra-text-faint focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-eldra-accent-bright max-md:flex"
          :aria-expanded="phoneExpanded"
          :aria-label="phoneExpanded ? 'Show less of these details' : 'Show all of these details'"
          data-context-grip
          @click="phoneExpanded = !phoneExpanded"
        >
          <span class="h-1 w-10 rounded-full bg-eldra-accent/45" aria-hidden="true" />
          <UIcon :name="phoneExpanded ? 'i-lucide-chevron-down' : 'i-lucide-chevron-up'" class="size-4" aria-hidden="true" />
        </button>
        <div
          class="relative flex items-start justify-between gap-3"
          :class="isInline ? 'px-5 pb-4 pt-5' : 'px-6 pb-5 pt-6 max-md:px-4 max-md:pb-3 max-md:pt-0'"
        >
          <div class="min-w-0">
            <button
              v-if="canGoBack"
              type="button"
              class="mb-3 inline-flex items-center gap-1 text-xs uppercase tracking-[0.24em] text-eldra-text-faint transition hover:text-white"
              @click="goBackContext"
            >
              <UIcon name="i-lucide-arrow-left" class="h-4 w-4" />
              Back
            </button>

            <div class="text-xs uppercase tracking-[0.35em] text-eldra-text-faint">
              {{ eyebrowLabel }}
            </div>

            <h2 class="eldra-display mt-1 break-words text-xl text-white">
              {{ entityTitle }}
            </h2>
          </div>

          <button
            class="flex shrink-0 items-center justify-center text-eldra-text-faint transition hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-eldra-accent pointer-coarse:size-11"
            type="button"
            aria-label="Close details"
            data-context-close
            @click="close"
          >
            <UIcon name="i-lucide-x" class="h-5 w-5" />
          </button>

          <span class="eldra-ornament-divider absolute inset-x-6 bottom-0" aria-hidden="true" />
        </div>

        <div
          class="flex-1 overflow-y-auto"
          :class="isInline ? 'px-5 pb-5 pt-1' : 'p-5'"
        >
          <!-- Inline hosts (the V2 sheet) put their primary actions -- Roll
               Attack, Roll Damage, Cast -- at the top of the body, where a
               player looks first. -->
          <slot name="lead" />

          <button
            v-if="entityImageUrl"
            type="button"
            class="eldra-image-frame group mb-5 block w-full overflow-hidden rounded-none border bg-black/20 text-left transition hover:brightness-110"
            title="View image"
            @click="openImageLightbox"
          >
            <img
              :src="entityImageUrl"
              :alt="entityTitle"
              class="h-56 w-full object-cover"
            >

            <div class="border-t border-eldra-accent/18 bg-[rgba(5,5,5,0.62)] px-3 py-2 text-[10px] uppercase tracking-[0.26em] text-eldra-text-faint transition group-hover:text-eldra-accent-text">
              Click to view image
            </div>
          </button>

          <div
            v-if="detailLines.length"
            class="eldra-glass-section mt-5 rounded-none p-4"
          >
            <div class="text-xs uppercase tracking-[0.3em] text-eldra-text-faint">
              {{ detailHeading }}
            </div>

            <div class="mt-3 grid gap-2 text-sm leading-6 text-eldra-text-soft">
              <div
                v-for="line in detailLines"
                :key="line"
                class="eldra-glass-row rounded-none px-3 py-2"
              >
                {{ line }}
              </div>
            </div>
          </div>

          <!-- A sheet detail payload with no prose has no Summary to show
               (Phase 4B); entity content keeps its "No summary yet." -->
          <div
            v-if="isEntityContent || entitySummary"
            class="eldra-glass-section mt-5 rounded-none p-4"
          >
            <div class="text-xs uppercase tracking-[0.3em] text-eldra-text-faint">
              Summary
            </div>

            <!-- Entity summaries are World prose and may contain mentions
                 worth resolving; a sheet detail payload is already-resolved
                 rules text that contains none, so it renders plainly rather
                 than taking a trip through the mention resolver. -->
            <WorldMentionText
              v-if="entitySummary && isEntityContent"
              :world-id="drawerWorldId || 0"
              :markdown="entitySummary"
              class="mt-3 text-sm leading-7 text-eldra-text-soft"
              @open-mention="openNestedMention"
            />

            <p
              v-else-if="entitySummary"
              class="mt-3 whitespace-pre-wrap text-sm leading-7 text-eldra-text-soft"
            >
              {{ entitySummary }}
            </p>

            <p
              v-else
              class="mt-3 text-sm leading-7 text-eldra-text-faint"
            >
              {{ isResolved ? 'No summary yet.' : 'No matching world entity was found for this mention.' }}
            </p>
          </div>

          <div class="mt-6 flex flex-wrap gap-2">
            <div
              v-for="tag in chipTags"
              :key="tag"
              class="eldra-gold-chip rounded-none border px-3 py-1 text-xs"
            >
              {{ tag }}
            </div>

            <div
              v-if="!isResolved"
              class="eldra-gold-chip rounded-none border px-3 py-1 text-xs"
            >
              Unresolved
            </div>
          </div>

          <div
            v-if="destinationMapRestricted && !destinationMapTitle"
            data-testid="destination-map-restricted"
            class="eldra-glass-section mt-5 rounded-none p-4 text-sm text-eldra-text-soft"
            role="status"
          >
            This pin links to a map that hasn't been shared with you yet.
          </div>

          <div
            v-if="destinationMapNotice"
            class="eldra-glass-section mt-3 rounded-none p-3 text-sm text-eldra-text-soft"
            role="alert"
          >
            {{ destinationMapNotice }}
          </div>

          <div
            v-if="destinationMapTitle"
            class="eldra-glass-section mt-5 rounded-none p-4"
          >
            <div class="text-xs uppercase tracking-[0.3em] text-eldra-text-faint">
              Destination Map
            </div>
            <div class="mt-2 text-sm font-medium text-white">
              {{ destinationMapTitle }}
            </div>
          </div>

          
          <!-- Relationships are a World Entity concept. A sheet detail
               payload's id is an action/spell/item id, not an entity id, so
               this must not fire for it. -->
          <WorldEntityRelationshipsPanel
            variant="drawer"
            v-if="isEntityContent && isRealEntityId && drawerWorldId"
            :world-id="drawerWorldId"
            :entity="activeEntity"
            :show-graph="false"
            :mode="mode"
            :allow-edit="false"
            @open-entity="openNestedMention"
          />

<div
            v-if="allowBuildActions && mode === 'build'"
            class="eldra-glass-section mt-5 rounded-none p-4"
          >
            <div class="text-xs uppercase tracking-[0.3em] text-eldra-text-faint">
              Build Mode
            </div>
            <div class="mt-3 text-sm leading-7 text-eldra-text-soft">
              Build controls are provided by the host page. This shared context drawer only handles the quick-glance entity summary.
            </div>
          </div>
        </div>

        <!-- Detail mode renders a footer only if a host actually supplies
             one. The slot is deliberately empty for now: acting on a spell
             or an item stays in the panel that owns its validation rules,
             rather than being duplicated into this drawer. -->
        <div
          v-if="!isEntityContent && $slots.footer"
          class="border-t border-eldra-accent/22 p-5"
        >
          <slot name="footer" />
        </div>

        <div
          v-else-if="isEntityContent && isResolved && hasFooterActions"
          class="border-t border-eldra-accent/22 p-5"
        >
          <div class="flex gap-3">
            <NuxtLink
              v-if="entityUrl"
              :to="entityUrl"
              class="eldra-button flex-1 rounded-none px-4 py-3 text-center text-sm font-medium"
            >
              {{ readMoreLabel }}
            </NuxtLink>

            <button
              v-else-if="!hideReadMore"
              type="button"
              class="eldra-button flex-1 rounded-none px-4 py-3 text-center text-sm font-medium"
              @click="readMore"
            >
              {{ readMoreLabel }}
            </button>

            <NuxtLink
              v-if="destinationMapUrl"
              :to="destinationMapUrl"
              class="eldra-button flex-1 rounded-none px-4 py-3 text-center text-sm font-medium"
            >
              Open Map
            </NuxtLink>

            <button
              v-else-if="destinationMapTitle"
              type="button"
              class="eldra-button flex-1 rounded-none px-4 py-3 text-center text-sm font-medium"
              @click="openDestinationMap"
            >
              Open Map
            </button>
          

            <NuxtLink
              v-if="entitySheetUrl"
              data-context-open-sheet
              :to="entitySheetUrl"
              class="eldra-button flex-1 rounded-none px-4 py-3 text-center text-sm font-medium"
            >
              Open Sheet
            </NuxtLink>
</div>
        </div>
      </div>
    </div>
  </Transition>

  <Teleport to="body">
    <Transition
      enter-from-class="opacity-0"
      enter-active-class="transition duration-150"
      leave-to-class="opacity-0"
      leave-active-class="transition duration-150"
    >
      <div
        v-if="imageLightboxOpen"
        class="fixed inset-0 z-[220] flex items-center justify-center bg-black/88 p-4 backdrop-blur-sm motion-safe:transition-opacity motion-safe:duration-300 motion-reduce:transition-none"
        :class="showBackgroundActive ? 'pointer-events-none opacity-0' : 'opacity-100'"
        :inert="showBackgroundActive"
        :aria-hidden="showBackgroundActive ? 'true' : undefined"
        @click.self="closeImageLightbox"
      >
        <button
          type="button"
          class="absolute right-5 top-5 rounded-none border border-eldra-accent/34 bg-eldra-panel/82 p-3 text-eldra-accent transition hover:bg-eldra-accent/16 hover:text-eldra-text-strong"
          aria-label="Close image"
          @click="closeImageLightbox"
        >
          <UIcon name="i-lucide-x" class="h-6 w-6" />
        </button>

        <figure class="max-h-[92vh] max-w-[94vw]">
          <img
            :src="entityImageUrl"
            :alt="entityTitle"
            class="max-h-[86vh] max-w-[94vw] rounded-none border border-eldra-accent/38 object-contain shadow-2xl"
          >

          <figcaption class="mt-3 text-center text-xs uppercase tracking-[0.28em] text-eldra-accent">
            {{ entityTitle }}
          </figcaption>
        </figure>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
/* Mobile pass: below `md` the overlay drawer (every caller that does not ask
   for `inline`) becomes a bottom sheet above the phone navigation instead of a
   full-height right rail -- on a phone that rail covered the whole map. It
   opens at a peek height and the grip button expands it. Unlayered, so these
   win over the rail's own utility classes; desktop is untouched. */
@media (max-width: 767px) {
  .eldra-context-overlay {
    top: auto;
    left: 0;
    right: 0;
    bottom: var(--eldra-mobile-nav-h, 0px);
    width: 100%;
    max-width: none;
    height: min(58dvh, 34rem);
    border-left-width: 0;
    border-top-width: 1px;
    padding-bottom: max(0px, calc(env(safe-area-inset-bottom) - var(--eldra-mobile-nav-h, 0px)));
    transition-property: translate, opacity, height;
  }

  .eldra-context-overlay.is-expanded {
    height: calc(100dvh - var(--eldra-mobile-nav-h, 0px) - env(safe-area-inset-top));
  }

  /* The slide-in comes up from the bottom instead of in from the right. */
  .eldra-context-overlay.translate-x-full {
    translate: 0 100%;
  }
}

@media (max-width: 767px) and (prefers-reduced-motion: reduce) {
  .eldra-context-overlay {
    transition: none;
  }
}
</style>
