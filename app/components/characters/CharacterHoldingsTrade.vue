<script setup lang="ts">
// Trading for a V2 character's Inventory: the offers waiting on them and an
// offer form for one item. Currency is NOT an inventory item and is not shown
// here: the balance lives in the header wallet (CharacterWallet.vue), which also
// offers coin; this panel only lists coin offers alongside item offers. Every decision is the server's: this component sends intent
// through useCharacterTrades and shows the answer.
import { currencyDenominationsForSystem } from '~/lib/characters/holdings'
import { useCharacterTrades } from '~/composables/useCharacterTrades'

const props = defineProps<{
  worldId: string
  characterId: string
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

onMounted(() => trades.load())
watch(() => props.refreshToken, () => trades.load())

const mode = ref<'item' | null>(null)
const targetId = ref('')
const quantity = ref('1')
const message = ref('')

watch(() => props.itemOffer, async (offer) => {
  if (!offer) return
  mode.value = 'item'
  quantity.value = '1'
  targetId.value = ''
  await trades.loadTargets()
}, { immediate: true })

function closeForm() {
  mode.value = null
  emit('clear-item-offer')
}

const whole = computed(() => /^\d+$/.test(quantity.value.trim()) && Number(quantity.value) >= 1)
const canSend = computed(() => Boolean(targetId.value) && whole.value && !trades.busy.value && Boolean(props.itemOffer))

async function send() {
  if (!canSend.value || !props.itemOffer) return
  const ok = await trades.offerItem({ targetEntityId: targetId.value, instanceId: props.itemOffer.instanceId, itemName: props.itemOffer.title, quantity: Number(quantity.value), message: message.value })
  if (ok) {
    message.value = ''
    closeForm()
  }
}

function describe(transfer: { kind: string, itemName: string, quantity: number }) {
  if (transfer.kind === 'currency') {
    // The stored total, in the ruleset's own words ("200 gp").
    const denomination = denominations.value[0]
    return denomination ? denomination.format(transfer.quantity) : `${transfer.quantity} ${transfer.itemName}`
  }
  return `${transfer.quantity} × ${transfer.itemName}`
}

const field = 'w-full border border-eldra-accent/24 bg-eldra-panel px-3 py-2 text-base text-eldra-text focus-visible:border-eldra-accent/65 focus-visible:outline-none md:text-sm'
const button = 'min-h-11 border border-eldra-accent/32 px-3 text-sm font-semibold text-eldra-text-strong disabled:opacity-50'
</script>

<template>
  <section class="mt-6 grid gap-4" aria-label="Currency and trades" data-testid="holdings-trade">
    <form v-if="mode && canTrade" class="eldra-well grid gap-3 p-3" data-testid="offer-form" @submit.prevent="send">
      <h3 class="text-sm font-semibold text-eldra-text-strong">
        Offer {{ itemOffer?.title }}
      </h3>
      <label class="grid gap-1 text-xs uppercase tracking-[0.16em] text-eldra-text-faint">
        To
        <select v-model="targetId" :class="field" data-testid="offer-target">
          <option value="">Choose a character…</option>
          <option v-for="target in trades.targets.value" :key="String(target.entityId)" :value="String(target.entityId)">{{ target.name }}</option>
        </select>
      </label>
      <label class="grid gap-1 text-xs uppercase tracking-[0.16em] text-eldra-text-faint">
        Quantity (up to {{ itemOffer?.max }})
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
