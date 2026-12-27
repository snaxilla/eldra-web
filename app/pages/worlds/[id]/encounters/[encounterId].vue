<script setup lang="ts">
// One encounter, full page. A thin host for the SAME roster the map's floating
// window shows (EncounterRoster + useEncounterTracker), so there is exactly one
// implementation of the tracker. This page has no map, so Locate and "add
// selected token" are unavailable here; use the map for those.
import EncounterRoster from '~/components/world/encounter/EncounterRoster.vue'
import WorldSearchFallbackDrawer from '~/components/world/WorldSearchFallbackDrawer.vue'

definePageMeta({
  layout: 'world-workspace'
})

const route = useRoute()
const auth = useAuth()
const worldId = computed(() => String(route.params.id || ''))
const encounterId = computed(() => String(route.params.encounterId || ''))
const tracker = useEncounterTracker({ worldId, accountId: computed(() => auth.state.value.accountId ?? null) })

onMounted(() => { tracker.select(encounterId.value) })
watch(encounterId, (next) => { if (next) tracker.select(next) })

function openSheet(characterId: string) {
  void navigateTo(`/worlds/${worldId.value}/entities/${characterId}/sheet`)
}
</script>

<template>
  <div class="contents">
    <div class="h-full overflow-y-auto bg-transparent">
      <div class="mx-auto max-w-[760px] p-6">
        <NuxtLink
          :to="`/worlds/${worldId}/encounters`"
          class="text-xs uppercase tracking-[0.25em] text-[#9f9278]"
        >
          ← All encounters
        </NuxtLink>
        <section class="eldra-ornate-panel eldra-frame-corners mt-4 rounded-none border backdrop-blur-xl">
          <EncounterRoster
            :tracker="tracker"
            map-id=""
            @open-sheet="(characterId) => openSheet(characterId)"
          />
        </section>
      </div>
    </div>

    <WorldSearchFallbackDrawer :world-id="worldId" />
  </div>
</template>
