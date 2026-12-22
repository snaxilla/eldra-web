<script setup lang="ts">
// This placement's own health. Presentation only: the page/window owns the
// requests (useEnemyTokenHealth). Shown to the Owner/GM only; never part of a
// Player's token view.
import type { TokenHealthOp, TokenHealthView } from '~/lib/eldra/map-token-health'

const props = defineProps<{
  health: TokenHealthView
  pending: boolean
  error: string
}>()

const emit = defineEmits<{ change: [TokenHealthOp] }>()

const uid = useId()
const amount = ref<number | null>(null)
const maxDraft = ref<number | null>(null)

const percent = computed(() => props.health.initialized && props.health.maxHp
  ? Math.max(0, Math.min(100, Math.round((props.health.currentHp! / props.health.maxHp) * 100)))
  : 0)

function submit(op: 'damage' | 'heal') {
  const value = Number(amount.value)
  if (!Number.isInteger(value) || value < 0) return
  emit('change', { op, amount: value })
  amount.value = null
}

function submitTemp() {
  const value = Number(amount.value)
  if (!Number.isInteger(value) || value < 0) return
  emit('change', { op: 'set-temp', value })
  amount.value = null
}

function submitMax() {
  const value = Number(maxDraft.value)
  if (!Number.isInteger(value) || value < 1) return
  emit('change', { op: 'set-max', value })
  maxDraft.value = null
}
</script>

<template>
  <section
    class="eldra-corner-runes border border-eldra-accent/22 bg-eldra-panel/70 p-4"
    aria-label="Hit points for this enemy"
    data-enemy-health
  >
    <div class="mb-2 flex items-baseline justify-between">
      <div class="text-xs uppercase tracking-[0.25em] text-eldra-text-muted">
        This enemy's HP
      </div>
      <div
        v-if="health.initialized"
        class="text-lg font-semibold text-eldra-text-strong"
        data-enemy-hp-value
      >
        {{ health.currentHp }}<span class="text-eldra-text-faint"> / {{ health.maxHp }}</span>
        <span
          v-if="health.tempHp"
          class="ml-2 text-sm text-eldra-accent"
        >+{{ health.tempHp }} temp</span>
      </div>
    </div>

    <template v-if="health.initialized">
      <div
        class="h-2 w-full bg-black/40"
        role="progressbar"
        :aria-valuenow="health.currentHp ?? 0"
        :aria-valuemin="0"
        :aria-valuemax="health.maxHp ?? 0"
        aria-label="Current hit points"
      >
        <div
          class="h-full bg-eldra-accent transition-[width]"
          :style="{ width: `${percent}%` }"
        />
      </div>

      <div class="mt-3 flex flex-wrap items-center gap-2">
        <label class="sr-only" :for="`${uid}-amount`">Amount</label>
        <input
          :id="`${uid}-amount`"
          v-model.number="amount"
          type="number"
          min="0"
          inputmode="numeric"
          placeholder="Amount"
          class="h-9 w-24 border border-eldra-accent/32 bg-black/30 px-2 text-sm text-eldra-text-strong"
          @keydown.enter.prevent="submit('damage')"
        >
        <button
          type="button"
          class="eldra-button h-9 px-3 text-sm disabled:opacity-50"
          :disabled="pending || amount === null"
          data-enemy-hp-damage
          @click="submit('damage')"
        >
          Damage
        </button>
        <button
          type="button"
          class="eldra-button h-9 px-3 text-sm disabled:opacity-50"
          :disabled="pending || amount === null"
          data-enemy-hp-heal
          @click="submit('heal')"
        >
          Heal
        </button>
        <button
          type="button"
          class="eldra-button h-9 px-3 text-sm disabled:opacity-50"
          :disabled="pending || amount === null"
          title="Set temporary HP to this amount"
          @click="submitTemp"
        >
          Set Temp
        </button>
      </div>
    </template>

    <template v-else>
      <p class="text-sm text-eldra-text-muted">
        This placement has no hit points of its own yet.
        <template v-if="health.sourceMaxHp === null">
          Its source has no usable hit point value, so enter one.
        </template>
      </p>
      <button
        v-if="health.sourceMaxHp !== null"
        type="button"
        class="eldra-button mt-3 h-9 px-3 text-sm disabled:opacity-50"
        :disabled="pending"
        data-enemy-hp-init
        @click="emit('change', { op: 'init-from-source' })"
      >
        Start at {{ health.sourceMaxHp }} (from the stat block)
      </button>
      <div class="mt-3 flex items-center gap-2">
        <label class="sr-only" :for="`${uid}-max`">Maximum HP</label>
        <input
          :id="`${uid}-max`"
          v-model.number="maxDraft"
          type="number"
          min="1"
          inputmode="numeric"
          placeholder="Maximum HP"
          class="h-9 w-32 border border-eldra-accent/32 bg-black/30 px-2 text-sm text-eldra-text-strong"
          @keydown.enter.prevent="submitMax"
        >
        <button
          type="button"
          class="eldra-button h-9 px-3 text-sm disabled:opacity-50"
          :disabled="pending || maxDraft === null"
          @click="submitMax"
        >
          Set Maximum
        </button>
      </div>
    </template>

    <p
      v-if="error"
      class="mt-2 text-sm text-red-300"
      role="alert"
    >
      {{ error }}
    </p>
  </section>
</template>
