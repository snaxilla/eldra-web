<script setup lang="ts">
// Owner/GM: choose an enemy, then click the map once per copy. Lists what
// GET /api/worlds/:id/enemies already returns; the box only filters that list.
const props = defineProps<{ worldId: string, selectedRef: string, visible: boolean, anchored?: boolean }>()

const emit = defineEmits<{
  'choose': [enemy: { ref: string, name: string }]
  'update:visible': [value: boolean]
  'close': []
}>()

const { data, pending, error } = useLazyFetch<Array<{ id: string | number, title?: string }>>(
  () => `/api/worlds/${props.worldId}/enemies`,
  { server: false }
)

const filter = ref('')
const enemies = computed(() => {
  const needle = filter.value.trim().toLowerCase()
  return (data.value ?? [])
    .map((row: { id: string | number, title?: string }) => ({ ref: String(row.id), name: String(row.title || 'Enemy') }))
    .filter((row: { name: string }) => !needle || row.name.toLowerCase().includes(needle))
    .slice(0, 100)
})
</script>

<template>
  <section
    class="eldra-ornate-panel eldra-glass-surface flex max-h-full w-64 flex-col gap-2 border p-3 text-sm text-eldra-text"
    aria-label="Add token"
    @keydown.escape="emit('close')"
  >
    <div class="flex items-center justify-between">
      <h2 class="text-xs font-semibold uppercase tracking-[0.2em] text-eldra-text-faint">
        {{ props.anchored ? 'Add Combatant' : 'Add Token' }}
      </h2>
      <button
        type="button"
        class="text-xs uppercase tracking-wider text-eldra-text-faint hover:text-eldra-text"
        @click="emit('close')"
      >
        {{ props.anchored ? 'Cancel' : 'Done' }}
      </button>
    </div>

    <label class="flex items-center gap-2 text-xs text-eldra-text-soft">
      <input
        type="checkbox"
        :checked="props.visible"
        @change="emit('update:visible', ($event.target as HTMLInputElement).checked)"
      >
      Players can see it
    </label>
    <p
      v-if="props.anchored"
      class="text-[0.7rem] text-eldra-text-faint"
    >
      Choose an enemy to place where you right-clicked.
    </p>
    <p class="text-[0.7rem] text-eldra-text-faint">
      {{ props.visible ? 'Players see its name and portrait.' : 'Staged privately until you reveal it.' }}
    </p>

    <input
      v-model="filter"
      type="search"
      class="w-full border border-eldra-accent/24 bg-eldra-panel px-2 py-1.5 text-base sm:text-sm"
      placeholder="Filter enemies"
      aria-label="Filter enemies"
    >

    <p
      v-if="pending"
      class="text-xs text-eldra-text-faint"
    >
      Loading…
    </p>
    <p
      v-else-if="error"
      class="text-xs text-red-300"
    >
      Enemies could not be loaded.
    </p>
    <p
      v-else-if="!enemies.length"
      class="text-xs text-eldra-text-faint"
    >
      No enemies found.
    </p>

    <ul class="min-h-0 overflow-y-auto">
      <li
        v-for="enemy in enemies"
        :key="enemy.ref"
      >
        <button
          type="button"
          class="w-full truncate px-2 py-1.5 text-left hover:bg-eldra-accent/14"
          :class="props.selectedRef === enemy.ref ? 'bg-eldra-accent/24 text-eldra-text-strong' : ''"
          :aria-pressed="props.selectedRef === enemy.ref"
          @click="emit('choose', enemy)"
        >
          {{ enemy.name }}
        </button>
      </li>
    </ul>
  </section>
</template>
