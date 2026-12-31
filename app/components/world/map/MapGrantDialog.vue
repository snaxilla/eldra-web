<script setup lang="ts">
// "Grant Items or Currency…" from a Party portrait. This is the Game Admin
// grant workflow (POST /admin/grants, the same item search, the same
// quantity/notes/currency inputs) presented over the map with ONE character
// already chosen. A reward is added to the character; nothing is taken from
// another inventory (that is a Transfer, a different workflow).
//
// The page captures the character before the menu closes and hands it in here;
// the endpoint re-checks the viewer's grant capability on every submit.
import { grantErrorMessage, useWorldGrants, type GrantItemOption, type GrantOptions } from '~/composables/useWorldGrants'

const props = defineProps<{
  worldId: string
  character: { entityId: string, name: string }
}>()
const emit = defineEmits<{ close: [], granted: [payload: { entityId: string, label: string }] }>()

const grants = useWorldGrants(() => props.worldId)
const isPhone = usePhoneLayout()
useBodyScrollLock(computed(() => isPhone.value))

const kind = ref<'item' | 'currency'>('item')
const search = ref('')
const results = ref<GrantItemOption[]>([])
const searching = ref(false)
const selected = ref<GrantItemOption | null>(null)
const customName = ref('')
const quantity = ref('1')
// What this character's ruleset and inventory model support, from the server.
const options = ref<GrantOptions | null>(null)
const optionsError = ref('')
const currency = ref('')
const amount = ref('1')
const notes = ref('Granted by Game Admin')
const busy = ref(false)
const error = ref('')
const result = ref('')

onMounted(async () => {
  try {
    options.value = await grants.loadOptions(props.character.entityId)
    currency.value = options.value.currencies[0]?.id ?? ''
  } catch (failure) {
    optionsError.value = grantErrorMessage(failure, 'Could not load what this character can receive.')
  }
})
const model = computed(() => options.value?.model ?? 'legacy')

let searchTimer: ReturnType<typeof setTimeout> | null = null
watch(search, (value) => {
  if (searchTimer) clearTimeout(searchTimer)
  if (selected.value && value === itemTitle(selected.value)) return
  selected.value = null
  searchTimer = setTimeout(async () => {
    searching.value = true
    try {
      results.value = await grants.searchItems(value, model.value)
    } finally {
      searching.value = false
    }
  }, 250)
})
onBeforeUnmount(() => {
  if (searchTimer) clearTimeout(searchTimer)
})

function itemTitle(item: GrantItemOption | null): string {
  return String(item?.title || item?.profile?.name || '')
}

function pick(item: GrantItemOption) {
  selected.value = item
  search.value = itemTitle(item)
  results.value = []
}

const itemName = computed(() => customName.value.trim() || itemTitle(selected.value))
const wholeNumber = (value: string) => /^\d+$/.test(value.trim()) && Number(value) >= 1
const canSubmit = computed(() => {
  if (busy.value || !options.value) return false
  return kind.value === 'item'
    ? Boolean(itemName.value) && wholeNumber(quantity.value)
    : Boolean(currency.value) && wholeNumber(amount.value)
})
const currencyLabel = computed(() => options.value?.currencies.find(item => item.id === currency.value)?.label ?? currency.value)
const summary = computed(() => kind.value === 'item'
  ? `${quantity.value || '?'} × ${itemName.value || 'an item'}`
  : `${amount.value || '?'} ${currencyLabel.value}`)

async function submit() {
  // A synchronous guard: a double-tap lands before the disabled state renders.
  if (busy.value || !canSubmit.value) return
  busy.value = true
  error.value = ''
  result.value = ''
  const label = summary.value
  try {
    if (kind.value === 'item') {
      await grants.grantItem({
        targetEntityId: props.character.entityId,
        item: customName.value.trim() ? null : selected.value,
        name: itemName.value,
        quantity: quantity.value,
        notes: notes.value
      })
      selected.value = null
      search.value = ''
      customName.value = ''
      results.value = []
      quantity.value = '1'
    } else {
      await grants.grantCurrency({
        targetEntityId: props.character.entityId,
        currencyId: currency.value,
        model: model.value,
        amount: amount.value,
        notes: notes.value
      })
      // Cleared so a second tap cannot grant the same amount again.
      amount.value = ''
    }
    result.value = `Granted ${label} to ${props.character.name}.`
    emit('granted', { entityId: props.character.entityId, label })
  } catch (failure) {
    error.value = grantErrorMessage(failure, 'The grant could not be saved.')
  } finally {
    busy.value = false
  }
}

const field = 'w-full border border-eldra-accent/24 bg-eldra-panel px-3 py-2 text-base text-eldra-text focus-visible:border-eldra-accent/65 focus-visible:outline-none md:text-sm'
const label = 'mb-1 block text-xs uppercase tracking-[0.18em] text-eldra-text-faint'
</script>

<template>
  <div
    class="fixed inset-0 z-[1100] flex items-stretch justify-center bg-black/55 md:items-center md:p-6"
    data-testid="map-grant-dialog"
    @keydown.esc.stop="emit('close')"
  >
    <div
      class="flex min-h-0 w-full flex-col border border-eldra-accent/30 bg-eldra-panel text-eldra-text shadow-2xl max-md:h-[100dvh] md:max-h-[90vh] md:max-w-lg"
      style="padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)"
      role="dialog"
      aria-modal="true"
      aria-label="Grant Items or Currency"
    >
      <header class="flex shrink-0 items-start justify-between gap-3 border-b border-eldra-accent/20 px-4 py-3">
        <div class="min-w-0">
          <p class="text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Grant Items or Currency</p>
          <p class="mt-1 truncate text-lg font-semibold text-eldra-text-strong" data-testid="map-grant-recipient">
            Receiving: {{ character.name }}
          </p>
        </div>
        <button
          type="button"
          class="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 border border-eldra-accent/30 px-3 text-sm text-eldra-text-strong"
          data-testid="map-grant-close"
          @click="emit('close')"
        >
          <UIcon name="i-lucide-x" class="size-4" aria-hidden="true" />
          Close
        </button>
      </header>

      <div class="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        <p class="mb-3 text-xs leading-5 text-eldra-text-soft">
          A reward is added to {{ character.name }}'s sheet. Nothing is taken from another character or a treasury.
        </p>

        <div class="mb-4 grid grid-cols-2 gap-2" role="tablist" aria-label="Reward type">
          <button
            v-for="option in (['item', 'currency'] as const)"
            :key="option"
            type="button"
            role="tab"
            :aria-selected="kind === option"
            class="min-h-11 border px-3 text-sm font-semibold"
            :class="kind === option ? 'border-eldra-accent/65 bg-eldra-accent/15 text-eldra-text-strong' : 'border-eldra-accent/24 text-eldra-text-soft'"
            @click="kind = option; error = ''; result = ''"
          >
            {{ option === 'item' ? 'Item' : 'Currency' }}
          </button>
        </div>

        <div v-if="kind === 'item'" class="grid gap-3">
          <label>
            <span :class="label">Search Imported Items</span>
            <input v-model="search" :class="field" placeholder="Longsword, healing potion, wand..." autocomplete="off">
          </label>
          <p v-if="searching" class="text-xs text-eldra-text-faint">Searching items...</p>
          <div v-if="results.length" class="max-h-56 overflow-y-auto border border-eldra-accent/20">
            <button
              v-for="item in results"
              :key="item.id"
              type="button"
              class="block min-h-11 w-full border-b border-eldra-accent/10 px-3 py-2 text-left last:border-b-0 hover:bg-eldra-accent/10"
              @click="pick(item)"
            >
              <span class="block text-sm font-semibold text-eldra-text-strong">{{ itemTitle(item) }}</span>
            </button>
          </div>
          <p v-if="selected" class="border border-emerald-300/20 bg-emerald-400/10 px-3 py-2 text-sm text-emerald-100">
            Selected: {{ itemTitle(selected) }}
          </p>
          <label>
            <span :class="label">Custom Name</span>
            <input v-model="customName" :class="field" placeholder="Used instead of the selected item">
          </label>
          <label>
            <span :class="label">Quantity</span>
            <input v-model="quantity" :class="field" inputmode="numeric">
          </label>
        </div>

        <div v-else class="grid gap-3">
          <p v-if="options && !options.currencies.length" class="border border-eldra-accent/24 px-3 py-2 text-sm text-eldra-text-soft" data-testid="map-grant-no-currency">
            {{ character.name }}'s ruleset does not define currency, so there is nothing to grant here.
          </p>
          <template v-else>
            <label>
              <span :class="label">Currency</span>
              <select v-model="currency" :class="field">
                <option v-for="denomination in options?.currencies ?? []" :key="denomination.id" :value="denomination.id">{{ denomination.label }} ({{ denomination.unit }})</option>
              </select>
            </label>
            <label>
              <span :class="label">Amount</span>
              <input v-model="amount" :class="field" inputmode="numeric">
            </label>
          </template>
        </div>

        <label class="mt-3 block">
          <span :class="label">Notes</span>
          <input v-model="notes" :class="field">
        </label>

        <p v-if="optionsError" class="mt-3 border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200" role="alert">{{ optionsError }}</p>
        <p v-if="error" class="mt-3 border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200" role="alert" data-testid="map-grant-error">{{ error }}</p>
        <p v-if="result" class="mt-3 border border-emerald-400/20 bg-emerald-400/10 px-3 py-2 text-sm text-emerald-100" role="status" data-testid="map-grant-result">{{ result }}</p>
      </div>

      <footer class="shrink-0 border-t border-eldra-accent/20 px-4 py-3">
        <button
          type="button"
          class="eldra-button min-h-11 w-full rounded-none px-4 text-sm font-semibold disabled:opacity-50"
          :disabled="!canSubmit"
          data-testid="map-grant-confirm"
          @click="submit"
        >
          {{ busy ? 'Granting...' : `Grant ${summary} to ${character.name}` }}
        </button>
      </footer>
    </div>
  </div>
</template>
