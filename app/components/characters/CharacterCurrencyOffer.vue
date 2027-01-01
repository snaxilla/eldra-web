<script setup lang="ts">
// Offer coin to another character, from the wallet. The same offer the
// Inventory's trade panel lists and the receiver accepts; the amount is entered
// in a ruleset display unit ("5 gp") and the server turns it into the exact
// stored total.
import type { CurrencyDenomination } from '~/lib/characters/holdings'
import { useCharacterTrades } from '~/composables/useCharacterTrades'

const props = defineProps<{ worldId: string, characterId: string, denomination: CurrencyDenomination, total: number }>()
const emit = defineEmits<{ changed: [] }>()

const worldId = toRef(props, 'worldId')
const characterId = toRef(props, 'characterId')
const trades = useCharacterTrades(worldId, characterId, () => emit('changed'))

const targetId = ref('')
const unit = ref(props.denomination.units[0]?.unit ?? props.denomination.unit)
const amount = ref('1')
const message = ref('')
const started = ref(false)

const factor = computed(() => props.denomination.units.find(item => item.unit === unit.value)?.factor ?? 1)
const whole = computed(() => /^\d+$/.test(amount.value.trim()) && Number(amount.value) >= 1)
const base = computed(() => (whole.value ? Number(amount.value) * factor.value : 0))
const enough = computed(() => base.value <= props.total)
const canSend = computed(() => Boolean(targetId.value) && whole.value && enough.value && !trades.busy.value)

async function start() {
  started.value = true
  await trades.loadTargets()
}

async function send() {
  if (!canSend.value) return
  const ok = await trades.offerCurrency({ targetEntityId: targetId.value, denominationId: props.denomination.id, unit: unit.value, amount: Number(amount.value), message: message.value })
  if (ok) {
    started.value = false
    amount.value = '1'
    message.value = ''
    targetId.value = ''
  }
}

const field = 'w-full border border-eldra-accent/24 bg-eldra-panel px-2 py-1.5 text-base text-eldra-text focus-visible:border-eldra-accent/65 focus-visible:outline-none md:text-sm'
</script>

<template>
  <div>
    <button
      v-if="!started"
      type="button"
      class="min-h-9 w-full border border-eldra-accent/32 px-3 text-sm font-semibold text-eldra-text-strong pointer-coarse:min-h-11"
      data-testid="offer-currency"
      @click="start"
    >
      Offer currency…
    </button>
    <form v-else class="grid gap-2" data-testid="offer-form" @submit.prevent="send">
      <label class="grid gap-1 text-[0.6rem] uppercase tracking-[0.16em] text-eldra-text-faint">
        To
        <select v-model="targetId" :class="field" data-testid="offer-target">
          <option value="">Choose a character…</option>
          <option v-for="target in trades.targets.value" :key="String(target.entityId)" :value="String(target.entityId)">{{ target.name }}</option>
        </select>
      </label>
      <div class="grid grid-cols-[1fr_auto] gap-2">
        <label class="grid gap-1 text-[0.6rem] uppercase tracking-[0.16em] text-eldra-text-faint">
          Amount
          <input v-model="amount" :class="field" inputmode="numeric" data-testid="offer-quantity">
        </label>
        <label class="grid gap-1 text-[0.6rem] uppercase tracking-[0.16em] text-eldra-text-faint">
          Coin
          <select v-model="unit" :class="field" data-testid="offer-unit">
            <option v-for="option in denomination.units" :key="option.unit" :value="option.unit">{{ option.label }} ({{ option.unit }})</option>
          </select>
        </label>
      </div>
      <p v-if="whole && factor !== 1" class="text-xs text-eldra-text-faint">= {{ base }} {{ denomination.unit }}</p>
      <p v-if="whole && !enough" class="text-xs text-red-300" role="alert">More than the wallet holds ({{ total }} {{ denomination.unit }}).</p>
      <label class="grid gap-1 text-[0.6rem] uppercase tracking-[0.16em] text-eldra-text-faint">
        Message (optional)
        <input v-model="message" :class="field" maxlength="200">
      </label>
      <p class="text-xs text-eldra-text-faint">Nothing moves until they accept.</p>
      <p v-if="trades.error.value" class="text-xs text-red-300" role="alert" data-testid="trade-error">{{ trades.error.value }}</p>
      <div class="flex gap-2">
        <button type="submit" class="min-h-9 flex-1 border border-eldra-accent/32 px-3 text-sm font-semibold text-eldra-text-strong disabled:opacity-50 pointer-coarse:min-h-11" :disabled="!canSend" data-testid="offer-send">Send offer</button>
        <button type="button" class="min-h-9 border border-eldra-accent/32 px-3 text-sm pointer-coarse:min-h-11" @click="started = false">Cancel</button>
      </div>
    </form>
  </div>
</template>
