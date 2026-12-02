<script setup lang="ts">
// Stays ahead of definePageMeta() rather than adding another instance of
// this file's own pre-existing "imports after definePageMeta" pattern
// (canEditWorldSettings, just below) -- the same exception precedent
// established elsewhere this session for new imports.
import { canEditWorldTimelines } from '~/lib/eldra/world-timeline-eligibility'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import WorldSearchFallbackDrawer from '~/components/world/WorldSearchFallbackDrawer.vue'

definePageMeta({
  layout: 'world-workspace'
})

import { canEditWorldSettings } from '~/lib/eldra/world-settings-eligibility'

const route = useRoute()
const router = useRouter()
const worldId = computed(() => String(route.params.id || ''))

const search = ref('')
const showCreateTimelineForm = ref(false)
const creating = ref(false)
const createError = ref('')
const deleteError = ref('')
const deletingId = ref('')
const form = reactive({
  title: '',
  description: '',
  visibility: 'public',
  sortOrder: 0
})

const { data, pending, refresh } = await useFetch(() => `/api/worlds/${worldId.value}/timelines`, {
  default: () => ({
    worldId: worldId.value,
    timelines: []
  })
})

const { data: world } = await useFetch(() => `/api/worlds/${worldId.value}`)
const canEditPageSettings = computed(() => canEditWorldSettings(world.value?.capabilities))
// CREATION ENTRY POINTS, MAP THUMBNAILS, AND MAP WORDING -- create/edit/
// delete all require world.timeline.edit server-side, never Map mode.
const canEditTimelines = computed(() => canEditWorldTimelines(world.value?.capabilities))

const rawTimelines = computed(() =>
  Array.isArray((data.value as any)?.timelines) ? (data.value as any).timelines : []
)

const timelines = computed(() => {
  const list = rawTimelines.value
  const query = normalized(search.value)

  if (!query) return list

  return list.filter((timeline: any) => {
    const haystack = [
      timeline.title,
      timeline.slug,
      timeline.description,
      timeline.visibility
    ].map(normalized).join(' ')

    return haystack.includes(query)
  })
})

function cleanText(value: any) {
  return String(value || '').replace(/\s+/g, ' ').trim()
}

function normalized(value: any) {
  return cleanText(value)
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function timelineUrl(timeline: any) {
  return `/worlds/${worldId.value}/timelines/${timeline.slug || timeline.id}`
}

async function createTimeline() {
  if (creating.value) return

  createError.value = ''
  const title = cleanText(form.title)

  if (!title) {
    createError.value = 'Timeline title is required.'
    return
  }

  creating.value = true

  try {
    const res: any = await $fetch(`/api/worlds/${worldId.value}/timelines`, {
      method: 'POST',
      body: {
        title,
        description: form.description,
        visibility: form.visibility,
        sortOrder: form.sortOrder
      }
    })

    form.title = ''
    form.description = ''
    form.visibility = 'public'
    form.sortOrder = 0
    showCreateTimelineForm.value = false

    await refresh()

    const timeline = res?.timeline
    if (timeline?.id) {
      await router.push(timelineUrl(timeline))
    }
  } catch (error: any) {
    createError.value =
      error?.data?.statusMessage ||
      error?.data?.message ||
      error?.message ||
      'Could not create timeline.'
  } finally {
    creating.value = false
  }
}

// FINAL BOUNDED CHECK (draft behavior) -- closing/reopening Create Timeline
// already preserves the draft (the header toggle never touches `form`),
// but actual route navigation away from this page unmounts it entirely,
// losing any typed-but-unsaved draft silently. Mirrors the Article Page
// Builder's own confirmDiscardIfDirty precedent (entities/[entityId]/index.vue).
const createTimelineFormDirty = computed(() =>
  showCreateTimelineForm.value && Boolean(
    cleanText(form.title) ||
    cleanText(form.description) ||
    form.visibility !== 'public' ||
    Number(form.sortOrder) !== 0
  )
)

function confirmDiscardTimelineDraftIfDirty(): boolean {
  if (!createTimelineFormDirty.value) return true
  return window.confirm('Discard unsaved changes?')
}

onBeforeRouteLeave(() => confirmDiscardTimelineDraftIfDirty())
onBeforeRouteUpdate(() => confirmDiscardTimelineDraftIfDirty())

async function deleteTimeline(timeline: any) {
  const ok = window.confirm(`Delete "${timeline.title}" and all of its events?`)
  if (!ok) return

  deleteError.value = ''
  deletingId.value = timeline.id

  try {
    await $fetch(`/api/worlds/${worldId.value}/timelines/${timeline.id}`, {
      method: 'DELETE'
    })
    await refresh()
  } catch (error: any) {
    deleteError.value =
      error?.data?.statusMessage ||
      error?.data?.message ||
      error?.message ||
      'Could not delete timeline.'
  } finally {
    deletingId.value = ''
  }
}
</script>

<template>
  <!-- `display: contents` -- never participates in layout itself; exists
       only to satisfy Vue's single-template-root convention once a
       second, independent `WorldSearchFallbackDrawer` sibling
       (position: fixed, so layout-inert either way) is added below. -->
  <div class="contents">
  <div class="h-full overflow-y-auto bg-transparent">
    <div class="mx-auto max-w-[1500px] p-6">
      <section class="eldra-ornate-panel eldra-frame-corners eldra-corner-runes rounded-none border p-6 backdrop-blur-xl">
        <div class="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div class="text-xs uppercase tracking-[0.35em] text-[#9f9278]">World Chronology</div>
            <h1 class="mt-3 text-4xl font-semibold tracking-tight text-white">Timelines</h1>
            <p class="mt-2 max-w-3xl text-sm leading-7 text-[#d8ceb8]">
              Build eras, histories, campaign arcs, and events that can be mentioned from articles.
            </p>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <button
              v-if="canEditTimelines"
              type="button"
              class="eldra-button rounded-none px-4 py-2 text-sm font-semibold"
              @click="showCreateTimelineForm = !showCreateTimelineForm"
            >
              {{ showCreateTimelineForm ? 'Close' : 'Create Timeline' }}
            </button>

            <button
              type="button"
              class="eldra-button rounded-none px-4 py-2 text-sm"
              @click="refresh"
            >
              Refresh
            </button>

            <WorldPageCustomizeButton
              :world-id="worldId"
              page-key="timelines"
              title="Timelines Page"
              :can-edit="canEditPageSettings"
              scope-note="Background and presentation mode for the whole Timelines page -- this applies to every timeline, not just one. This does not affect the rest of the World."
            />
          </div>
        </div>

        <div class="mt-6">
          <input
            v-model="search"
            type="search"
            placeholder="Search timelines..."
            class="eldra-input w-full rounded-none px-4 py-3 text-sm"
          >
        </div>
      </section>

      <section
        v-if="showCreateTimelineForm && canEditTimelines"
        class="eldra-ornate-panel eldra-frame-corners mt-6 rounded-none border p-5 backdrop-blur-xl"
      >
        <div class="text-xs uppercase tracking-[0.3em] text-[#9f9278]">Create Timeline</div>

        <div class="mt-4 grid gap-3 lg:grid-cols-[minmax(0,1fr)_180px_130px_auto]">
          <input
            v-model="form.title"
            class="eldra-input rounded-none px-4 py-3 text-sm"
            placeholder="Timeline title, e.g. Fall of the Old Kingdom"
          >

          <select
            v-model="form.visibility"
            class="eldra-input rounded-none px-4 py-3 text-sm text-[#f5e7bd]"
          >
            <option class="bg-[#090909]" value="public">Players</option>
            <option class="bg-[#090909]" value="gm">GM Only</option>
            <option class="bg-[#090909]" value="hidden">Hidden Draft</option>
          </select>

          <input
            v-model.number="form.sortOrder"
            type="number"
            class="eldra-input rounded-none px-4 py-3 text-sm"
            placeholder="Sort"
          >

          <button
            type="button"
            class="eldra-button rounded-none px-4 py-3 text-sm font-semibold disabled:opacity-50"
            :disabled="creating"
            @click="createTimeline"
          >
            {{ creating ? 'Creating...' : 'Create' }}
          </button>
        </div>

        <textarea
          v-model="form.description"
          rows="3"
          class="eldra-input mt-3 w-full rounded-none px-4 py-3 text-sm"
          placeholder="Short description..."
        />

        <div v-if="createError" class="mt-3 rounded-none border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
          {{ createError }}
        </div>
      </section>

      <div v-if="deleteError" class="mt-6 rounded-none border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
        {{ deleteError }}
      </div>

      <section class="mt-6">
        <div
          v-if="pending"
          class="eldra-ornate-panel eldra-frame-corners rounded-none border p-8 text-center text-[#d8ceb8]"
        >
          Loading timelines...
        </div>

        <div
          v-else-if="!timelines.length && rawTimelines.length"
          class="eldra-ornate-panel eldra-frame-corners rounded-none border p-10 text-center"
        >
          <div class="text-xl font-semibold text-white">No timelines match your search</div>
          <p class="mt-2 text-sm text-[#9f9278]">
            Try a different search term or clear the filter.
          </p>
        </div>

        <div
          v-else-if="!timelines.length"
          class="eldra-ornate-panel eldra-frame-corners rounded-none border p-10 text-center"
        >
          <div class="text-xl font-semibold text-white">No timelines yet</div>
          <p class="mt-2 text-sm text-[#9f9278]">
            Create your first world timeline to track eras, histories, and events.
          </p>

          <button
            v-if="canEditTimelines"
            type="button"
            class="eldra-button mt-5 rounded-none px-4 py-2.5 text-sm font-semibold"
            @click="showCreateTimelineForm = true"
          >
            Create Timeline
          </button>
        </div>

        <div
          v-else
          class="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3"
        >
          <article
            v-for="timeline in timelines"
            :key="timeline.id"
            class="eldra-ornate-panel eldra-frame-corners rounded-none border p-5 backdrop-blur-xl"
          >
            <div class="flex items-start justify-between gap-4">
              <div class="min-w-0">
                <div class="text-xs uppercase tracking-[0.25em] text-[#9f9278]">
                  Timeline / {{ timeline.visibility || 'public' }}
                </div>
                <h2 class="mt-2 break-words text-2xl font-semibold text-white">
                  {{ timeline.title }}
                </h2>
              </div>

              <div class="rounded-none border border-[rgba(201,164,90,0.22)] bg-[rgba(20,17,12,0.55)] px-3 py-1 text-xs text-[#d8ceb8]">
                Sort {{ timeline.sortOrder || 0 }}
              </div>
            </div>

            <p
              v-if="timeline.description"
              class="mt-4 line-clamp-4 text-sm leading-7 text-[#d8ceb8]"
            >
              {{ timeline.description }}
            </p>

            <p
              v-else
              class="mt-4 text-sm leading-7 text-[#9f9278]"
            >
              No description yet.
            </p>

            <div class="mt-5 flex flex-wrap gap-2">
              <NuxtLink
                :to="timelineUrl(timeline)"
                class="eldra-button rounded-none px-4 py-2 text-sm font-semibold"
              >
                Open Timeline
              </NuxtLink>

              <button
                v-if="canEditTimelines"
                type="button"
                class="rounded-none border border-red-500/20 bg-red-500/10 px-4 py-2 text-sm text-red-200 transition hover:bg-red-500/20 disabled:opacity-50"
                :disabled="deletingId === timeline.id"
                @click="deleteTimeline(timeline)"
              >
                {{ deletingId === timeline.id ? 'Deleting...' : 'Delete' }}
              </button>
            </div>
          </article>
        </div>
      </section>
    </div>
  </div>

  <WorldSearchFallbackDrawer :world-id="worldId" />
  </div>
</template>
