<script setup lang="ts">
// The shared "pick a grantable catalogue item" control: used by the map's grant
// dialog and by Game Admin, so both search the same way. It only renders the
// state held by useGrantItemSearch (loading / results / empty / error); what can
// be granted, and to whom, is decided by the server.
import type { GrantItemOption, useGrantItemSearch } from '~/composables/useWorldGrants'

defineProps<{
  search: ReturnType<typeof useGrantItemSearch>
  label?: string
  placeholder?: string
}>()
defineEmits<{ pick: [item: GrantItemOption] }>()

const field = 'w-full border border-eldra-accent/24 bg-eldra-panel px-3 py-2 text-base text-eldra-text focus-visible:border-eldra-accent/65 focus-visible:outline-none md:text-sm'
</script>

<template>
  <div class="grid gap-2" data-testid="grant-item-search">
    <label>
      <span class="mb-1 block text-xs uppercase tracking-[0.18em] text-eldra-text-faint">{{ label ?? 'Search Items' }}</span>
      <input
        :value="search.query.value"
        :class="field"
        :placeholder="placeholder ?? 'Longsword, healing potion, wand...'"
        autocomplete="off"
        data-testid="grant-item-query"
        @input="search.setQuery(($event.target as HTMLInputElement).value)"
      >
    </label>
    <p v-if="search.status.value === 'loading'" class="text-xs text-eldra-text-faint" role="status" data-testid="grant-search-loading">Searching items...</p>
    <p
      v-else-if="search.status.value === 'empty'"
      class="border border-dashed border-eldra-accent/20 px-3 py-2 text-xs text-eldra-text-soft"
      role="status"
      data-testid="grant-search-empty"
    >
      No items in this World's enabled content match “{{ search.query.value.trim() }}”. You can grant a custom item below instead.
    </p>
    <div
      v-else-if="search.status.value === 'error'"
      class="flex flex-wrap items-center gap-2 border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-200"
      role="alert"
      data-testid="grant-search-error"
    >
      <span>{{ search.errorMessage.value }}</span>
      <button type="button" class="min-h-9 border border-red-300/40 px-2" @click="search.retry()">Try again</button>
    </div>
    <ul v-if="search.results.value.length" class="max-h-56 overflow-y-auto border border-eldra-accent/20" data-testid="grant-search-results">
      <li v-for="item in search.results.value" :key="String(item.id)">
        <button
          type="button"
          class="block min-h-11 w-full border-b border-eldra-accent/10 px-3 py-2 text-left last:border-b-0 hover:bg-eldra-accent/10"
          @click="search.pick(item); $emit('pick', item)"
        >
          <span class="block text-sm font-semibold text-eldra-text-strong">{{ search.titleOf(item) }}</span>
          <span v-if="item.detail" class="block text-xs text-eldra-text-faint">{{ item.detail }}</span>
        </button>
      </li>
    </ul>
    <p v-if="search.selected.value" class="border border-emerald-300/20 bg-emerald-400/10 px-3 py-2 text-sm text-emerald-100" data-testid="grant-selected">
      Selected: {{ search.titleOf(search.selected.value) }}
    </p>
  </div>
</template>
