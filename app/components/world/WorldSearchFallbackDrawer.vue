<script setup lang="ts">
// World-Wide Search -- generic fallback host. The original five pages
// wired for search each reuse their OWN existing selection mechanism
// (openEntityContext, a page-local `selectedX` ref/computed) and their
// OWN already-mounted WorldEntityContextDrawer. Every OTHER World
// browsing page either has no shared-drawer rail at all (Maps listing,
// Timelines listing -- clicking a card there navigates away directly) or
// has its own bespoke, heavily type-specific inline rail
// (WorldEntityInteractivePage.vue's eight callers; enemies.vue) that
// cannot show an arbitrary OTHER type's search result without inventing
// a second rendering path for it. For all of those, this component is
// the "smallest necessary fallback" -- mount it once, and a search
// selection opens the SAME shared WorldEntityContextDrawer every other
// page already uses, without touching that page's own existing
// click-to-select/click-to-navigate behavior at all.
//
// Exclusivity with a host page's own rail (where one exists) is the
// host's own job, via `opened`/`clear()` below -- this component only
// resolves and renders; it does not know whether the host has another
// rail that needs closing.
import WorldEntityContextDrawer from '~/components/world/WorldEntityContextDrawer.vue'
import {
  usePendingWorldSearchSelection,
  useWorldSearchSelectionToken,
  resolveWorldSearchSelection,
  isSearchSelectionStillCurrent,
  type ResolvedWorldSearchEntity
} from '~/composables/useWorldSearchSelection'

const props = defineProps<{
  worldId: string
}>()

const emit = defineEmits<{
  opened: []
}>()

const pendingSelection = usePendingWorldSearchSelection()
const selectionToken = useWorldSearchSelectionToken()
const entity = ref<ResolvedWorldSearchEntity | null>(null)

watch(pendingSelection, async (selection) => {
  if (!selection) return

  const resolved = await resolveWorldSearchSelection(props.worldId, selection.result)
  if (!isSearchSelectionStillCurrent(selection.requestToken, selectionToken.value)) return

  pendingSelection.value = null
  if (!resolved) return

  entity.value = resolved
  emit('opened')
}, { immediate: true })

function clear() {
  entity.value = null
}

function openMap() {
  if (entity.value?.destinationMapUrl) {
    navigateTo(entity.value.destinationMapUrl)
  }
}

defineExpose({ clear })
</script>

<template>
  <WorldEntityContextDrawer
    :open="Boolean(entity)"
    :entity="entity"
    :world-id="worldId"
    :allow-build-actions="false"
    :hide-read-more="Boolean(entity?.hideReadMore)"
    @close="clear"
    @open-map="openMap"
  />
</template>
