<script setup lang="ts">
// Presentational results list shared by WorldSearchControl.vue's two
// panel placements (collapsed-overlay, expanded-dropdown) -- identical
// markup, two different host containers, so this is a small, justified
// extraction rather than two copies of the same list drifting apart.
import type { WorldSearchResult } from '~/lib/eldra/world-search'

defineProps<{
  results: WorldSearchResult[]
  activeIndex: number
  loading: boolean
  error: string
  query: string
  partialFailures: string[]
}>()

const emit = defineEmits<{
  select: [result: WorldSearchResult]
  hover: [index: number]
}>()
</script>

<template>
  <div role="listbox">
    <div v-if="loading" class="px-3 py-3 text-xs uppercase tracking-[0.22em] text-eldra-text-faint">
      Searching…
    </div>

    <div v-else-if="error" class="px-3 py-3 text-sm text-red-300">
      {{ error }}
    </div>

    <div v-else-if="!results.length" class="px-3 py-3 text-sm text-eldra-text-faint">
      No results for "{{ query.trim() }}".
    </div>

    <template v-else>
      <button
        v-for="(result, index) in results"
        :key="`${result.type}:${result.title}:${index}`"
        type="button"
        role="option"
        :aria-selected="index === activeIndex"
        class="block w-full border-b border-[rgba(201,164,90,0.12)] px-3 py-2 text-left transition last:border-b-0"
        :class="index === activeIndex ? 'bg-[rgba(201,164,90,0.18)]' : 'hover:bg-[rgba(201,164,90,0.10)]'"
        @mousedown.prevent="emit('select', result)"
        @mouseenter="emit('hover', index)"
      >
        <div class="truncate text-sm font-semibold text-[#fff7df]">{{ result.title }}</div>
        <div class="mt-0.5 flex items-center gap-2 text-xs text-[#9f9278]">
          <span>{{ result.sourceLabel }}</span>
        </div>
      </button>
    </template>

    <div
      v-if="partialFailures.length"
      class="border-t border-[rgba(201,164,90,0.20)] px-3 py-2 text-[10px] uppercase tracking-[0.2em] text-amber-300/80"
    >
      Some results may be missing ({{ partialFailures.join(', ') }}).
    </div>
  </div>
</template>
