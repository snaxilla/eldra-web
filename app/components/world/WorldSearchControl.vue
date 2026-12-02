<script setup lang="ts">
// World-Wide Search -- the search field + results panel. Mounted once in
// WorldWorkspaceSidebar.vue (reachable from every World page, per
// world-wide-search-trace-and-plan.md §5.1), owning its own debounce/
// token/keyboard-nav state. Writes a selection to the shell-level
// `usePendingWorldSearchSelection` state (useWorldSearchSelection.ts) --
// it never resolves or opens a rail itself; each host page that embeds
// WorldEntityContextDrawer does that (§5.6).
import type { WorldSearchResult, WorldSearchResponse } from '~/lib/eldra/world-search'
import { isSearchableQuery } from '~/lib/eldra/world-search'
import { usePendingWorldSearchSelection, useWorldSearchSelectionToken } from '~/composables/useWorldSearchSelection'
import WorldSearchResultsList from '~/components/world/WorldSearchResultsList.vue'

const props = defineProps<{
  worldId: string
  collapsed: boolean
}>()

const pendingSelection = usePendingWorldSearchSelection()
const selectionToken = useWorldSearchSelectionToken()

const query = ref('')
const results = ref<WorldSearchResult[]>([])
const partialFailures = ref<string[]>([])
const loading = ref(false)
const error = ref('')
const hasSearched = ref(false)
const activeIndex = ref(0)

// Collapsed rail: the icon trigger opens a compact overlay (§5.1). On
// expanded, the input is always visible; `panelOpen` controls only the
// results dropdown below it.
const overlayOpen = ref(false)
const panelOpen = computed(() => props.collapsed ? overlayOpen.value : (hasSearched.value || loading.value))

const inputRef = ref<HTMLInputElement | null>(null)

let debounceTimer: ReturnType<typeof setTimeout> | null = null
// Monotonic per-REQUEST token (distinct from `selectionToken` above,
// which guards the async SELECTION-resolution step on host pages) --
// guards THIS component's own fetch against a late response overwriting
// what a faster, more recent keystroke's request already returned. Same
// idiom as WorldMediaPicker.vue's own retryTokens/sidePreviewLoadedId
// (§4.3), applied to search-as-you-type instead of an image load.
let requestToken = 0

function resetResults() {
  results.value = []
  partialFailures.value = []
  hasSearched.value = false
  error.value = ''
  activeIndex.value = 0
}

async function runSearch(q: string) {
  const token = ++requestToken
  loading.value = true
  error.value = ''

  try {
    const response = await $fetch<WorldSearchResponse>(`/api/worlds/${props.worldId}/search`, {
      query: { q }
    })

    if (token !== requestToken) return // a newer keystroke's request already landed

    results.value = Array.isArray(response?.results) ? response.results : []
    partialFailures.value = Array.isArray(response?.partialFailures) ? response.partialFailures : []
    hasSearched.value = true
    activeIndex.value = 0
  } catch (err: any) {
    if (token !== requestToken) return

    error.value = err?.data?.statusMessage || err?.message || 'Search failed.'
    results.value = []
    hasSearched.value = true
  } finally {
    if (token === requestToken) loading.value = false
  }
}

watch(query, (value) => {
  if (debounceTimer) clearTimeout(debounceTimer)

  if (!isSearchableQuery(value)) {
    requestToken++ // invalidate any in-flight request; it would be stale the instant it resolved
    loading.value = false
    resetResults()
    return
  }

  debounceTimer = setTimeout(() => runSearch(value.trim()), 250)
})

function closeAndClear() {
  if (debounceTimer) clearTimeout(debounceTimer)
  requestToken++
  query.value = ''
  resetResults()
  overlayOpen.value = false
}

function openOverlay() {
  overlayOpen.value = true
  nextTick(() => inputRef.value?.focus())
}

function selectResult(result: WorldSearchResult) {
  selectionToken.value += 1
  pendingSelection.value = { result, requestToken: selectionToken.value }
  closeAndClear()
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'ArrowDown') {
    if (!results.value.length) return
    event.preventDefault()
    activeIndex.value = (activeIndex.value + 1) % results.value.length
    return
  }

  if (event.key === 'ArrowUp') {
    if (!results.value.length) return
    event.preventDefault()
    activeIndex.value = (activeIndex.value - 1 + results.value.length) % results.value.length
    return
  }

  if (event.key === 'Enter') {
    const picked = results.value[activeIndex.value]
    if (picked) {
      event.preventDefault()
      selectResult(picked)
    }
    return
  }

  if (event.key === 'Escape') {
    event.preventDefault()
    closeAndClear()
  }
}

// World-navigation cleanup: a different World means every result above
// belonged to the PREVIOUS one. Also clears any already-made selection
// still pending on a host page that has not consumed it yet (mirrors
// world-workspace.vue's own route.path watcher for Show Background).
watch(() => props.worldId, () => {
  closeAndClear()
  selectionToken.value += 1
  pendingSelection.value = null
})

</script>

<template>
  <div class="relative">
    <!-- COLLAPSED: icon trigger only -- the input itself lives in the
         overlay below, matching "collapsed rail: an icon that expands a
         compact overlay" (§5.1). -->
    <button
      v-if="collapsed"
      type="button"
      class="inline-flex h-10 w-10 items-center justify-center rounded-none border border-eldra-accent/24 text-eldra-text-dim transition hover:border-eldra-accent/48 hover:bg-eldra-accent/10 hover:text-eldra-text-strong"
      aria-label="Search this World"
      aria-haspopup="dialog"
      :aria-expanded="overlayOpen"
      @click="openOverlay"
    >
      <UIcon name="i-lucide-search" class="h-5 w-5" />
    </button>

    <!-- EXPANDED: always-visible inline input. -->
    <div v-else class="relative">
      <UIcon name="i-lucide-search" class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-eldra-text-faint" />
      <input
        ref="inputRef"
        v-model="query"
        type="search"
        placeholder="Search this World..."
        role="combobox"
        aria-autocomplete="list"
        aria-label="Search this World"
        :aria-expanded="panelOpen"
        class="w-full rounded-none border border-eldra-accent/24 bg-eldra-panel/60 py-2 pl-9 pr-3 text-sm text-eldra-text placeholder:text-eldra-text-faint focus:border-eldra-accent/55 focus:outline-none"
        @keydown="onKeydown"
      >
    </div>

    <!-- Teleported to `body` -- a `fixed` position only escapes ITS OWN
         ancestor stacking contexts, not every one on the page. A real,
         browser-confirmed bug: on a full-bleed page with its own
         `position: fixed`/high-z-index chrome (e.g. the Character
         Creator's own stage rail), this panel's clicks were intercepted
         by that OTHER fixed content despite a nominally higher z-index,
         because the two were never compared in the same stacking context
         to begin with. Teleporting to `body` (the SAME escape mechanism
         WorldEntityContextDrawer's own image lightbox already uses, see
         that component's header) makes this panel a direct child of
         `body` on every page, removing the ambiguity entirely. -->
    <Teleport to="body">
      <!-- Collapsed overlay backdrop -- dismiss-by-tap, same convention
           as world-workspace.vue's own mobile drawer backdrop. -->
      <div
        v-if="collapsed && overlayOpen"
        class="fixed inset-0 z-[205] bg-black/50"
        aria-hidden="true"
        @click="closeAndClear"
      />

      <div
        v-if="collapsed && overlayOpen"
        class="fixed left-20 top-16 z-[206] w-[min(360px,calc(100vw-5rem))] rounded-none border border-eldra-accent/36 bg-[linear-gradient(to_bottom,rgba(20,17,12,0.98),rgba(7,6,4,0.98))] p-3 shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-label="Search this World"
      >
        <div class="relative">
          <UIcon name="i-lucide-search" class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-eldra-text-faint" />
          <input
            ref="inputRef"
            v-model="query"
            type="search"
            placeholder="Search this World..."
            role="combobox"
            aria-autocomplete="list"
            aria-label="Search this World"
            :aria-expanded="panelOpen"
            class="w-full rounded-none border border-eldra-accent/24 bg-eldra-panel/60 py-2 pl-9 pr-3 text-sm text-eldra-text placeholder:text-eldra-text-faint focus:border-eldra-accent/55 focus:outline-none"
            @keydown="onKeydown"
          >
        </div>

        <WorldSearchResultsList
          v-if="panelOpen"
          class="mt-2 block max-h-[60vh] overflow-y-auto"
          :results="results"
          :active-index="activeIndex"
          :loading="loading"
          :error="error"
          :query="query"
          :partial-failures="partialFailures"
          @select="selectResult"
          @hover="activeIndex = $event"
        />
      </div>
    </Teleport>

    <!-- Expanded results dropdown, anchored below the inline input. -->
    <WorldSearchResultsList
      v-if="!collapsed && panelOpen"
      class="absolute left-0 top-full z-[90] mt-2 block max-h-[60vh] w-full overflow-y-auto rounded-none border border-[rgba(201,164,90,0.36)] bg-[linear-gradient(to_bottom,rgba(20,17,12,0.98),rgba(7,6,4,0.98))] shadow-2xl"
      :results="results"
      :active-index="activeIndex"
      :loading="loading"
      :error="error"
      :query="query"
      :partial-failures="partialFailures"
      @select="selectResult"
      @hover="activeIndex = $event"
    />
  </div>
</template>
