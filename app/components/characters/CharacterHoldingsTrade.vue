<script setup lang="ts">
// Currency balances and trading for a V2 character's Inventory. It shows what
// the character has (labels and formatting from the ruleset's currency model),
// the offers waiting on them, and an offer form for one item or an amount of
// currency. Every decision is the server's: this component sends intent
// through useCharacterTrades and shows the answer.
import { currencyDenominationsForSystem } from '~/lib/characters/holdings'
import { useCharacterTrades } from '~/composables/useCharacterTrades'

const props = defineProps<{
  worldId: string
  characterId: string
  currency: Record<string, number>
  systemKey: string
  canTrade: boolean
  // Set by the inventory when "Offer…" is pressed on an item.
  itemOffer: { instanceId: string, title: string, max: number } | null
  // Changes whenever the sheet re-reads the character (live updates).
  refreshToken: unknown
}>()
const emit = defineEmits<{ changed: [], 'clear-item-offer': [] }>()

const worldId = toRef(props, 'worldId')
const characterId = toRef(props, 'characterId')
const trades = useCharacterTrades(worldId, characterId, () => emit('changed'))

const denominations = computed(() => currencyDenominationsForSystem(props.systemKey))
const balances = computed(() => denominations.value.map(denomination => ({
  ...denomination,
  amount: props.currency[denomination.id] ?? 0
})))

onMounted(() => trades.load())
watch(() => props.refreshToken, () => trades.load())

const mode = ref<'item' | 'currency' | null>(null)
const targetId = ref('')
const quantity = ref('1')
const denominationId = ref('')
const message = ref('')

watch(() => props.itemOffer, async (offer) => {
  if (!offer) return
  mode.value = 'item'
  quantity.value = '1'
  targetId.value = ''
  await trades.loadTargets()
}, { immediate: true })

async function startCurrency() {
  mode.value = 'currency'
  denominationId.value = denominations.value[0]?.id ?? ''
  quantity.value = '1'
  targetId.value = ''
  await trades.loadTargets()
}

function closeForm() {
  mode.value = null
  emit('clear-item-offer')
}

const whole = computed(() => /^\d+$/.test(quantity.value.trim()) && Number(quantity.value) >= 1)
const canSend = computed(() => Boolean(targetId.value) && whole.value && !trades.busy.value
  && (mode.value === 'item' ? Boolean(props.itemOffer) : Boolean(denominationId.value)))

async function send() {
  if (!canSend.value) return
  const ok = mode.value === 'item' && props.itemOffer
    ? await trades.offerItem({ targetEntityId: targetId.value, instanceId: props.itemOffer.instanceId, itemName: props.itemOffer.title, quantity: Number(quantity.value), message: message.value })
    : await trades.offerCurrency({ targetEntityId: targetId.value, denominationId: denominationId.value, amount: Number(quantity.value), message: message.value })
  if (ok) {
    message.value = ''
    closeForm()
  }
}

function describe(transfer: { kind: string, itemName: string, quantity: number }) {
  if (transfer.kind === 'currency') {
    const denomination = denominations.value.find(candidate => candidate.label === transfer.itemName)
    return denomination ? denomination.format(transfer.quantity) : `${transfer.quantity} ${transfer.itemName}`
  }
  return `${transfer.quantity} × ${transfer.itemName}`
}

const field = 'w-full border border-eldra-accent/24 bg-eldra-panel px-3 py-2 text-base text-eldra-text focus-visible:border-eldra-accent/65 focus-visible:outline-none md:text-sm'
const button = 'min-h-11 border border-eldra-accent/32 px-3 text-sm font-semibold text-eldra-text-strong disabled:opacity-50'
</script>

<template>
  <section class="mt-6 grid gap-4" aria-label="Currency and trades" data-testid="holdings-trade">
    <div v-if="denominations.length" class="eldra-well p-3" data-testid="holdings-currency">
      <h3 class="text-xs uppercase tracking-[0.2em] text-eldra-text-faint">Currency</h3>
      <ul class="mt-2 grid gap-1">
        <li v-for="balance in balances" :key="balance.id" class="flex items-baseline justify-between gap-3 text-sm">
          <span class="text-eldra-text-soft">{{ balance.label }}</span>
          <span class="font-semibold text-eldra-text-strong" :data-currency-id="balance.id">{{ balance.amount }} {{ balance.unit }}</span>
        </li>
      </ul>
      <p v-if="balances.some(balance => balance.amount >= 10)" class="mt-1 text-xs text-eldra-text-faint">
        {{ balances.map(balance => balance.format(balance.amount)).join(' · ') }}
      </p>
      <button v-if="canTrade" type="button" :class="[button, 'mt-3']" data-testid="offer-currency" @click="startCurrency">
        Offer currency…
      </button>
    </div>

    <form v-if="mode && canTrade" class="eldra-well grid gap-3 p-3" data-testid="offer-form" @submit.prevent="send">
      <h3 class="text-sm font-semibold text-eldra-text-strong">
        {{ mode === 'item' ? `Offer ${itemOffer?.title}` : 'Offer currency' }}
      </h3>
      <label class="grid gap-1 text-xs uppercase tracking-[0.16em] text-eldra-text-faint">
        To
        <select v-model="targetId" :class="field" data-testid="offer-target">
          <option value="">Choose a character…</option>
          <option v-for="target in trades.targets.value" :key="String(target.entityId)" :value="String(target.entityId)">{{ target.name }}</option>
        </select>
      </label>
      <label v-if="mode === 'currency'" class="grid gap-1 text-xs uppercase tracking-[0.16em] text-eldra-text-faint">
        Currency
        <select v-model="denominationId" :class="field">
          <option v-for="denomination in denominations" :key="denomination.id" :value="denomination.id">{{ denomination.label }}</option>
        </select>
      </label>
      <label class="grid gap-1 text-xs uppercase tracking-[0.16em] text-eldra-text-faint">
        {{ mode === 'item' ? `Quantity (up to ${itemOffer?.max})` : 'Amount' }}
        <input v-model="quantity" :class="field" inputmode="numeric" data-testid="offer-quantity">
      </label>
      <label class="grid gap-1 text-xs uppercase tracking-[0.16em] text-eldra-text-faint">
        Message (optional)
        <input v-model="message" :class="field" maxlength="200">
      </label>
      <p class="text-xs text-eldra-text-faint">Nothing moves until they accept. The giver and the receiver are updated together.</p>
      <div class="flex gap-2">
        <button type="submit" :class="button" :disabled="!canSend" data-testid="offer-send">Send offer</button>
        <button type="button" :class="button" @click="closeForm">Cancel</button>
      </div>
    </form>

    <p v-if="trades.error.value" class="border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200" role="alert" data-testid="trade-error">{{ trades.error.value }}</p>
    <p v-if="trades.notice.value" class="border border-emerald-400/20 bg-emerald-400/10 px-3 py-2 text-sm text-emerald-100" role="status" data-testid="trade-notice">{{ trades.notice.value }}</p>

    <div v-if="trades.incoming.value.length" class="eldra-well p-3" data-testid="incoming-offers">
      <h3 class="text-xs uppercase tracking-[0.2em] text-eldra-text-faint">Offers to you</h3>
      <ul class="mt-2 grid gap-2">
        <li v-for="transfer in trades.incoming.value" :key="transfer.id" class="grid gap-2 border border-eldra-accent/20 p-2">
          <p class="text-sm"><strong>{{ transfer.sourceName }}</strong> offers {{ describe(transfer) }}<span v-if="transfer.message"> — “{{ transfer.message }}”</span></p>
          <div v-if="canTrade" class="flex gap-2">
            <button type="button" :class="button" :disabled="trades.busy.value" data-testid="accept-offer" @click="trades.accept(transfer)">Accept</button>
            <button type="button" :class="button" :disabled="trades.busy.value" data-testid="decline-offer" @click="trades.decline(transfer)">Decline</button>
          </div>
        </li>
      </ul>
    </div>

    <div v-if="trades.outgoing.value.length" class="eldra-well p-3" data-testid="outgoing-offers">
      <h3 class="text-xs uppercase tracking-[0.2em] text-eldra-text-faint">Your offers</h3>
      <ul class="mt-2 grid gap-2">
        <li v-for="transfer in trades.outgoing.value" :key="transfer.id" class="flex items-center justify-between gap-2 border border-eldra-accent/20 p-2">
          <p class="text-sm">{{ describe(transfer) }} to <strong>{{ transfer.targetName }}</strong></p>
          <button v-if="canTrade" type="button" :class="button" :disabled="trades.busy.value" data-testid="cancel-offer" @click="trades.cancel(transfer)">Cancel</button>
        </li>
      </ul>
    </div>

    <div v-if="trades.history.value.length" class="text-xs text-eldra-text-faint" data-testid="trade-history">
      <p v-for="transfer in trades.history.value" :key="transfer.id">
        {{ transfer.direction === 'incoming' ? `${transfer.sourceName} → you` : `you → ${transfer.targetName}` }}: {{ describe(transfer) }} ({{ transfer.status }})
      </p>
    </div>
  </section>
</template>
