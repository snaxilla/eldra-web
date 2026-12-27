<script setup lang="ts">
// Encounters -- every encounter THIS viewer may see in the World, and (for an
// Owner/GM) creating one. A thin host over the same tracker the map's roster
// window uses (useEncounterTracker): the list is per-viewer, so a GM-only
// encounter never appears for a Player.
import WorldSearchFallbackDrawer from '~/components/world/WorldSearchFallbackDrawer.vue'

definePageMeta({
  layout: 'world-workspace'
})

const route = useRoute()
const router = useRouter()
const auth = useAuth()
const worldId = computed(() => String(route.params.id || ''))
const tracker = useEncounterTracker({ worldId, accountId: computed(() => auth.state.value.accountId ?? null) })

type MapOption = { id: string, title: string }
const { data: maps } = await useFetch<MapOption[]>(() => `/api/worlds/${worldId.value}/maps`, { default: () => [] })

const title = ref('')
const mapId = ref('')
const formError = ref('')
watchEffect(() => {
  if (!mapId.value && maps.value?.length) mapId.value = maps.value[0]!.id
})

onMounted(() => { void tracker.loadList() })

function encounterUrl(id: string) {
  return `/worlds/${worldId.value}/encounters/${id}`
}

async function createEncounter() {
  const trimmed = title.value.trim()
  if (!trimmed) { formError.value = 'Encounter title is required.'; return }
  if (!mapId.value) { formError.value = 'Choose the map this encounter happens on.'; return }
  formError.value = ''
  if (await tracker.create(trimmed, mapId.value)) {
    title.value = ''
    await router.push(encounterUrl(tracker.selectedId.value))
  } else {
    formError.value = tracker.error.value || 'Could not create encounter.'
  }
}
</script>

<template>
  <div class="contents">
    <div class="h-full overflow-y-auto bg-transparent">
      <div class="mx-auto max-w-[1100px] p-6">
        <section class="eldra-ornate-panel eldra-frame-corners eldra-corner-runes rounded-none border p-6 backdrop-blur-xl">
          <div class="text-xs uppercase tracking-[0.35em] text-[#9f9278]">
            Encounter Tracker
          </div>
          <h1 class="mt-3 text-4xl font-semibold tracking-tight text-white">
            Encounters
          </h1>
          <p class="mt-2 max-w-3xl text-sm leading-7 text-[#d8ceb8]">
            Track initiative, round, and whose turn it is. It is a tracker: nothing here limits
            movement or any other action.
          </p>

          <div
            v-if="tracker.canManage.value"
            class="mt-6 grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)_auto]"
          >
            <input
              v-model="title"
              class="eldra-input min-h-11 rounded-none px-4 py-3 text-sm"
              placeholder="New encounter title, e.g. Goblin Ambush"
              data-testid="encounters-new-title"
              @keyup.enter="createEncounter"
            >
            <select
              v-model="mapId"
              class="eldra-input min-h-11 rounded-none px-3 py-3 text-sm"
              aria-label="Encounter map"
            >
              <option
                v-for="map in maps"
                :key="map.id"
                :value="map.id"
              >
                {{ map.title }}
              </option>
            </select>
            <button
              type="button"
              class="eldra-button min-h-11 rounded-none px-4 py-3 text-sm font-semibold disabled:opacity-50"
              :disabled="tracker.pending.value"
              data-testid="encounters-create"
              @click="createEncounter"
            >
              Create Encounter
            </button>
          </div>
          <div
            v-if="formError"
            class="mt-3 rounded-none border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200"
          >
            {{ formError }}
          </div>
        </section>

        <section class="mt-6">
          <div
            v-if="!tracker.summaries.value.length"
            class="eldra-ornate-panel eldra-frame-corners rounded-none border p-10 text-center"
          >
            <div class="text-xl font-semibold text-white">
              No encounters yet
            </div>
          </div>
          <div
            v-else
            class="grid gap-4 sm:grid-cols-2"
          >
            <NuxtLink
              v-for="encounter in tracker.summaries.value"
              :key="encounter.id"
              :to="encounterUrl(encounter.id)"
              class="eldra-ornate-panel eldra-frame-corners block rounded-none border p-5 backdrop-blur-xl"
            >
              <h2 class="break-words text-xl font-semibold text-white">
                {{ encounter.title }}
              </h2>
              <div class="mt-1 text-xs uppercase tracking-[0.2em] text-[#9f9278]">
                {{ encounter.status }}
              </div>
            </NuxtLink>
          </div>
        </section>
      </div>
    </div>

    <WorldSearchFallbackDrawer :world-id="worldId" />
  </div>
</template>
