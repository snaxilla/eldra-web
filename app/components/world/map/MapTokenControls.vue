<script setup lang="ts">
// Placement actions shown under the inspector. Nothing here edits the source.
import { defaultTokenSizeForExtent, type MapTokenView } from '~/lib/eldra/map-token'

const props = defineProps<{
  token: MapTokenView | null
  sheetUrl: string
  articleUrl: string
  // Offered when the inspected character can be placed or repositioned.
  canPlace: boolean
  extent: { width: number, height: number } | null
}>()

const emit = defineEmits<{
  place: []
  resize: [size: number]
  rename: [name: string]
  visibility: [value: 'world' | 'private']
  remove: []
  'open-sheet': []
}>()

const base = computed(() => defaultTokenSizeForExtent(props.extent))
const name = ref('')
watch(() => [props.token?.id, props.token?.name], () => {
  name.value = props.token?.name ?? ''
}, { immediate: true })

const button = 'border border-eldra-accent/32 px-3 py-2 text-xs font-semibold uppercase tracking-[0.15em] text-eldra-text hover:border-eldra-accent/55 hover:text-eldra-text-strong'
</script>

<template>
  <!-- Bottom padding keeps the last button clear of the Chat launcher. -->
  <div class="flex flex-col gap-3 pb-14 text-sm text-eldra-text">
    <div
      v-if="props.sheetUrl || props.articleUrl"
      class="flex flex-wrap gap-2"
    >
      <!-- The floating character sheet (the same window the roster opens). -->
      <button
        v-if="props.sheetUrl"
        type="button"
        data-inspector-open-sheet
        :class="button"
        @click="emit('open-sheet')"
      >
        Open Sheet
      </button>
      <NuxtLink
        v-if="props.articleUrl"
        :to="props.articleUrl"
        :class="button"
      >
        Read More
      </NuxtLink>
    </div>

    <button
      v-if="props.canPlace"
      type="button"
      :class="button"
      @click="emit('place')"
    >
      {{ props.token ? 'Reposition on map' : 'Place on map' }}
    </button>

    <template v-if="props.token?.canMove">
      <label class="flex items-center gap-2 text-xs text-eldra-text-soft">
        Size
        <input
          type="range"
          class="flex-1"
          aria-label="Token size"
          :min="Math.max(4, Math.round(base / 4))"
          :max="base * 4"
          :value="props.token.size"
          @change="emit('resize', Number(($event.target as HTMLInputElement).value))"
        >
      </label>
    </template>

    <template v-if="props.token?.canManage">
      <form
        class="flex gap-2"
        @submit.prevent="emit('rename', name)"
      >
        <input
          v-model="name"
          class="min-w-0 flex-1 border border-eldra-accent/24 bg-eldra-panel px-2 py-1.5 text-base sm:text-sm"
          maxlength="80"
          aria-label="Token name"
        >
        <button
          type="submit"
          :class="button"
        >
          Rename
        </button>
      </form>
      <button
        type="button"
        :class="button"
        @click="emit('visibility', props.token.visibility === 'world' ? 'private' : 'world')"
      >
        {{ props.token.visibility === 'world' ? 'Hide from players' : 'Reveal to players' }}
      </button>
    </template>

    <button
      v-if="props.token?.canMove"
      type="button"
      :class="button"
      @click="emit('remove')"
    >
      Remove token
    </button>
  </div>
</template>
