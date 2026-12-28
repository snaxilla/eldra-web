<script setup lang="ts">
// Mounted once by the World workspace layout. Presents the Player-side result of a
// GM's "Bring Players to Map": a short notice after being moved, or a prompt when
// the viewer has unsaved work and was therefore not moved. Logic lives in
// useWorldActivation; this component only renders it.
import { useWorldActivation } from '~/composables/useWorldActivation'

const props = defineProps<{ worldId: string }>()
const worldIdRef = computed(() => props.worldId)
const { prompt, notice, apply, dismiss } = useWorldActivation(worldIdRef)
</script>

<template>
  <div class="pointer-events-none fixed top-[8.5rem] z-[62] flex max-w-[min(32rem,calc(100vw-2rem))] flex-col gap-2 left-[calc(var(--eldra-map-inset-left,0px)+1rem)] [&>*]:pointer-events-auto">
    <div
      v-if="notice"
      data-testid="activation-notice"
      class="eldra-ornate-panel eldra-glass-surface rounded-none border px-4 py-3 text-sm text-eldra-text-soft"
      role="status"
      aria-live="polite"
    >
      {{ notice }}
    </div>

    <div
      v-if="prompt"
      data-testid="activation-prompt"
      class="eldra-ornate-panel eldra-glass-surface flex items-start gap-3 rounded-none border px-4 py-3 text-sm text-eldra-text-soft"
      role="alertdialog"
      aria-label="GM opened a map"
    >
      <span class="flex-1">GM opened a map — "{{ prompt.mapTitle }}". You have work in progress, so nothing moved.</span>
      <button type="button" class="text-xs uppercase tracking-wider text-eldra-accent hover:underline" data-testid="activation-go" @click="apply(prompt)">Go now</button>
      <button type="button" class="text-xs uppercase tracking-wider text-eldra-text-faint hover:text-eldra-text" data-testid="activation-dismiss" @click="dismiss()">Dismiss</button>
    </div>
  </div>
</template>
