<script setup lang="ts">
// Reveal confirmation + result for a pin changed from the map's context menu,
// when the Pin editor is not open. Same wording and test ids as the editor's own
// confirmation; the page owns the workflow (this only presents it).
type Target = { kind: 'map' | 'article', id: string, title: string, state: string, message?: string }

defineProps<{
  targets: Target[] | null
  busy: boolean
  result: { ok: boolean, lines: string[] } | null
}>()
const emit = defineEmits<{ confirm: [], cancel: [], dismiss: [] }>()
</script>

<template>
  <div class="fixed bottom-4 left-1/2 z-[1200] w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2">
    <div
      v-if="targets"
      class="border border-eldra-accent/40 bg-eldra-panel px-3 py-3 text-sm shadow-lg"
      role="alertdialog"
      aria-label="Confirm reveal"
      data-testid="pin-reveal-confirm"
      @keydown.esc.stop="emit('cancel')"
    >
      <p class="font-medium text-eldra-text">Revealing this pin will also change:</p>
      <ul class="mt-2 list-disc space-y-1 pl-5 text-eldra-text-soft">
        <li v-for="target in targets" :key="`${target.kind}-${target.id}`">
          {{ target.kind === 'map' ? 'Map' : 'Article' }} "{{ target.title }}" —
          <span v-if="target.state === 'will-reveal'">becomes visible to Players</span>
          <span v-else-if="target.state === 'already-visible'">already visible (no change)</span>
          <span v-else>cannot be changed: {{ target.message }}</span>
        </li>
      </ul>
      <div class="mt-3 flex gap-2">
        <button type="button" class="eldra-button rounded-none px-3 py-1.5 text-xs" :disabled="busy" autofocus data-testid="pin-reveal-confirm-yes" @click="emit('confirm')">Reveal pin and linked content</button>
        <button type="button" class="rounded-none border border-eldra-accent/24 px-3 py-1.5 text-xs text-eldra-text-faint" data-testid="pin-reveal-confirm-cancel" @click="emit('cancel')">Cancel</button>
      </div>
    </div>

    <div
      v-else-if="result"
      class="flex items-start justify-between gap-3 border bg-eldra-panel px-3 py-2 text-xs leading-5 shadow-lg"
      :class="result.ok ? 'border-eldra-accent/30 text-eldra-text-soft' : 'border-red-400/50 text-red-200'"
      :role="result.ok ? 'status' : 'alert'"
      data-testid="pin-reveal-result"
    >
      <div>
        <p v-for="(line, i) in result.lines" :key="i">{{ line }}</p>
      </div>
      <button type="button" class="shrink-0 text-eldra-text-faint" aria-label="Dismiss" @click="emit('dismiss')">×</button>
    </div>
  </div>
</template>
