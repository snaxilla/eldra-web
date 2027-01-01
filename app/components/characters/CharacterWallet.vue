<script setup lang="ts">
// The compact wallet in a V2 character's header. Currency is not an inventory
// item: it is ONE stored total of the ruleset's base denomination (copper for
// D&D 2024), shown here in the ruleset's own display units (gp / sp / cp),
// zeros included, by exact integer division (see breakdownCurrency). Nothing
// here is stored or edited; offering coin to another character opens the same
// trade form the sheet already uses.
import { breakdownCurrency, currencyDenominationsForSystem } from '~/lib/characters/holdings'
import CharacterCurrencyOffer from '~/components/characters/CharacterCurrencyOffer.vue'

const props = defineProps<{
  worldId: string
  characterId: string
  currency: Record<string, number>
  systemKey: string
  canTrade: boolean
  compact?: boolean
}>()
const emit = defineEmits<{ changed: [] }>()

const denomination = computed(() => currencyDenominationsForSystem(props.systemKey)[0] ?? null)
const total = computed(() => (denomination.value ? props.currency[denomination.value.id] ?? 0 : 0))
const parts = computed(() => denomination.value ? breakdownCurrency(denomination.value.units, total.value) : [])
const label = computed(() => denomination.value
  ? `Currency: ${parts.value.map(part => `${part.amount} ${part.label.toLowerCase()}`).join(', ')}`
  : 'Currency')
const open = ref(false)
</script>

<template>
  <div v-if="denomination" class="inline-flex">
  <UPopover
    v-model:open="open"
    :content="{ align: 'end', side: 'bottom', sideOffset: 6 }"
  >
    <button
      type="button"
      class="inline-flex min-h-8 items-center gap-2 border border-eldra-accent/30 bg-eldra-accent/8 px-2.5 text-xs tabular-nums text-eldra-text-strong transition hover:border-eldra-accent/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-eldra-accent pointer-coarse:min-h-11"
      :aria-label="`${label}. Open wallet`"
      aria-haspopup="dialog"
      :aria-expanded="open"
      data-testid="wallet"
    >
      <UIcon name="i-lucide-coins" class="h-3.5 w-3.5 text-eldra-accent-text" aria-hidden="true" />
      <span v-for="part in parts" :key="part.unit" class="inline-flex items-baseline gap-0.5" :data-wallet-unit="part.unit">
        <span class="font-semibold">{{ part.amount }}</span>
        <span class="text-[0.6rem] uppercase tracking-[0.08em] text-eldra-text-faint">{{ part.unit }}</span>
      </span>
    </button>

    <template #content>
      <div class="w-72 p-3 text-eldra-text" role="group" aria-label="Wallet">
        <div class="flex items-baseline justify-between">
          <span class="text-[0.6rem] uppercase tracking-[0.16em] text-eldra-text-faint">Wallet</span>
          <span class="text-xs tabular-nums text-eldra-text-soft" data-testid="wallet-total">{{ total }} {{ denomination.unit }}</span>
        </div>
        <ul class="mt-2 grid gap-1 text-sm">
          <li v-for="part in parts" :key="part.unit" class="flex justify-between">
            <span class="text-eldra-text-soft">{{ part.label }}</span>
            <span class="font-semibold tabular-nums text-eldra-text-strong">{{ part.amount }} {{ part.unit }}</span>
          </li>
        </ul>
        <CharacterCurrencyOffer
          v-if="canTrade"
          class="mt-3 border-t border-eldra-accent/14 pt-3"
          :world-id="worldId"
          :character-id="characterId"
          :denomination="denomination"
          :total="total"
          @changed="emit('changed'); open = false"
        />
      </div>
    </template>
  </UPopover>
  </div>
</template>
