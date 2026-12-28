<script setup lang="ts">
// Presentation for "Bring Players to Map". All logic lives in useBringPlayers.
import type { BringPlayers } from '~/composables/useBringPlayers'

const props = defineProps<{ bring: BringPlayers }>()
const b = props.bring
</script>

<template>
  <div
    v-if="b.target.value"
    class="eldra-ornate-panel eldra-glass-surface fixed left-1/2 top-24 z-50 w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 border p-4 text-sm text-eldra-text"
    role="dialog"
    aria-label="Bring Players to Map"
    data-testid="bring-players-panel"
  >
    <div class="flex items-start justify-between gap-3">
      <h2 class="text-base font-semibold">Bring Players to Map</h2>
      <button type="button" class="text-xs uppercase tracking-wider text-eldra-text-faint hover:text-eldra-text" @click="b.close()">Close</button>
    </div>

    <p class="mt-2 text-eldra-text-soft" data-testid="bring-destination">
      Destination: <strong>{{ b.target.value.mapTitle }}</strong>
    </p>

    <label class="mt-3 block text-xs uppercase tracking-wider text-eldra-text-faint" for="bring-audience">Who</label>
    <select
      id="bring-audience"
      class="mt-1 min-h-9 w-full border border-eldra-accent/24 bg-eldra-panel px-2"
      :value="b.audienceKey.value"
      data-testid="bring-audience"
      @change="b.chooseAudience(($event.target as HTMLSelectElement).value)"
    >
      <option v-for="option in b.options.value" :key="option.key" :value="option.key">{{ option.label }}</option>
    </select>

    <p v-if="b.loading.value" class="mt-3 text-eldra-text-faint" role="status">Checking who would be moved…</p>

    <div v-else-if="b.preview.value" class="mt-3 space-y-2" data-testid="bring-recipients">
      <p>
        Recipients ({{ b.preview.value.recipients.length }}):
        <span class="text-eldra-text-soft">{{ b.preview.value.recipients.join(', ') || 'no one matches' }}</span>
      </p>
      <p class="text-xs text-eldra-text-faint">
        Only connected Players in this World are moved, and only to open the map. GMs, other members and character tokens are not touched.
      </p>

      <div v-if="b.preview.value.cannotOpen.length" class="border border-amber-400/50 px-3 py-2" role="alert" data-testid="bring-no-access">
        <p>
          These Players cannot open this map yet:
          <strong>{{ b.preview.value.cannotOpen.map((p) => p.displayName).join(', ') }}</strong>.
        </p>
        <div class="mt-2 flex flex-wrap gap-2">
          <button type="button" class="eldra-button rounded-none px-3 py-1.5 text-xs" :disabled="b.revealing.value" data-testid="bring-reveal-map" @click="b.revealMap()">
            Make this map visible to Players
          </button>
          <button type="button" class="rounded-none border border-eldra-accent/24 px-3 py-1.5 text-xs" :disabled="b.sending.value" data-testid="bring-send-accessible" @click="b.send(true)">
            Send only to those who can open it
          </button>
        </div>
      </div>

      <label v-if="b.target.value.encounterId" class="flex items-start gap-2">
        <input v-model="b.includeEncounter.value" type="checkbox" class="mt-1" data-testid="bring-include-encounter">
        <span>
          Also open the encounter roster
          <span v-if="b.preview.value.encounterPublished === false" class="block text-xs text-amber-300">
            This encounter is not shown to Players yet, so it will not be included. Use "Show to players" first.
          </span>
        </span>
      </label>
    </div>

    <p v-if="b.error.value" class="mt-3 text-red-200" role="alert" data-testid="bring-error">{{ b.error.value }}</p>
    <p v-if="b.result.value" class="mt-3 text-eldra-text-soft" role="status" data-testid="bring-result">{{ b.result.value }}</p>

    <div class="mt-4 flex gap-2">
      <button
        type="button"
        class="eldra-button rounded-none px-4 py-2 text-sm font-semibold"
        :disabled="b.sending.value || b.loading.value || !b.preview.value || !b.preview.value.recipients.length || b.preview.value.cannotOpen.length > 0"
        data-testid="bring-send"
        @click="b.send(false)"
      >
        {{ b.sending.value ? 'Sending…' : 'Bring Players' }}
      </button>
    </div>
  </div>
</template>
