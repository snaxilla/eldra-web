<script setup lang="ts">
import { CHARACTER_SHEET_INTERACTION_KEY, emptyInventoryAddState } from './characterSheetInteractionState'
// Inventory for Character Sheet V2 -- the first V1 feature rebuilt on the
// new Character Architecture.
//
// V1's INFORMATION ARCHITECTURE is preserved deliberately, because it is the
// part of V1 worth keeping: an "Add" panel above a dense item grid; each item
// a card carrying name, quantity, container, equipped/attuned state and
// notes; two columns where there is room, one where there is not. A player
// moving from V1 should recognise this immediately.
//
// V1's PLUMBING is not preserved at all. This component:
//   - receives items already joined to the World Content Catalogue by
//     Character Assembly, rather than reading a `character_sheets` row
//   - offers catalogue items as options, rather than a `sheet-options`
//     endpoint's normalized 5etools payloads
//   - emits intent and computes nothing; every list change is decided by the
//     pure module (app/lib/characters/inventory.ts) and every rules
//     consequence belongs to the Rules Engine
//
// NO ARITHMETIC HAPPENS HERE. No total weight, no carrying capacity, no
// attunement limit, no armour class -- those remain Rules Engine output
// (the Equipment region of the Sheet's derived panel), never computed in
// this file. The Category badge and "Requires Attunement" note below ARE
// new: the active package's `collection:equipment` itemSchema, and the Item
// Rules Facets that populate it, both now exist -- so this surface reads
// `item.entry.rulesFacet.collectionFields` (the same field Character
// Assembly already relays) and displays it verbatim. That is relaying data,
// not deriving it: the facet already says "category: weapon"; this file
// does not decide what a weapon is.
//
// ---------------------------------------------------------------------------
// ALWAYS EDITABLE, UNLIKE THE REST OF THE SHEET
// ---------------------------------------------------------------------------
// Sheet-V2's standing rule is "the Sheet displays, the Builder edits", and
// ability scores and proficiencies both link out to a Builder page for that
// reason. Inventory is the deliberate exception: picking up a sword, drinking
// a potion, and equipping a shield are things that happen DURING PLAY, at the
// table, mid-session. Routing them through a character-creation surface would
// be wrong about when they happen. V1 made the same call.
//
// (V1 additionally gated its edit controls behind the workspace's `build`
// mode. That gate is not reproduced: V2 does not participate in play/build
// mode, and hiding the equip button during play is precisely backwards.)
//
// ---------------------------------------------------------------------------
// MOBILE
// ---------------------------------------------------------------------------
// One column on phones, two where there is room -- the same `md:grid-cols-2`
// V1 uses. Every control is a real button at min-h-11 (44px, the iOS
// guidance) rather than an icon-sized target, quantity is a stepper rather
// than a text field so it needs no keyboard, and equipped/attuned are native
// checkboxes so they are reachable by keyboard and announced correctly. No
// control is desktop-only and nothing depends on hover.
//
// ---------------------------------------------------------------------------
// MATERIAL -- WELL FOR THE ADD FORM AND EVERY CARRIED-ITEM CARD
// ---------------------------------------------------------------------------
// Material Phase 1 (eldra-design-language.md §2/§8). The Add form and every
// carried-item card exist so the player can act on them (add, remove,
// adjust quantity, equip, attune) -- both carry the reusable `eldra-well`
// primitive instead of the flat Reference-Surface box used identically
// before this phase. A "missing" item keeps its own danger tint, which
// already communicates something more urgent than "you can act here."

import { catalogueOptionKey, searchCatalogueOptions } from '~/lib/characters/catalogue-option-search'
import { equipmentCollectionFields, isItemAttunable, isItemEquippable, itemImageUrl as resolveItemImageUrl, type AssembledInventoryItem } from '~/lib/characters/inventory'

const props = withDefaults(defineProps<{
  items: readonly AssembledInventoryItem[]
  // Catalogue-published items this World can offer, already resolved by the
  // assembly endpoint. Empty is legal -- a World with no item content bound
  // still supports custom items, which is what makes the panel useful before
  // any Content Pack ships equipment.
  options?: readonly { packageId: string; slug: string; title: string; sourceBook?: string }[]
  // Inventory bug-fix pass -- true while the catalogue fetch `options`
  // comes from is still in flight (useCharacterSheet.ts's own lazy
  // fetch, a real multi-second wait for a World with a large bound
  // pack). Distinguishes "still loading" from "nothing published is
  // bound to this World at all" -- before this prop existed, the two
  // were visually identical: an empty, disabled search box, so a search
  // typed during that window looked like a permanently broken feature
  // rather than one that would start working moments later.
  optionsLoading?: boolean
  saving?: boolean
  errorMessage?: string
  // Show "Offer…" on items (a V2 character the viewer controls).
  canTrade?: boolean
}>(), {
  canTrade: false,
  options: () => [],
  optionsLoading: false,
  saving: false,
  errorMessage: ''
})

const emit = defineEmits<{
  add: [{ ref?: { packageId: string; slug: string }; name?: string; quantity: number; notes?: string }]
  remove: [string]
  'change-quantity': [{ instanceId: string; delta: number }]
  'toggle-flag': [{ instanceId: string; flag: 'equipped' | 'attuned' }]
  // Desktop IA pass: the item's name opens its full detail in Eldra's
  // shared context drawer. Intent only -- this panel does not know the
  // drawer exists, the page wires it, exactly as it already does for every
  // other emit here. Quantity, equip, attune, add, and remove are all
  // untouched.
  select: [(typeof props.items)[number]]
  // Trade: the page opens the offer form for this item.
  offer: [(typeof props.items)[number]]
}>()

// Read straight off the SAME `item.entry.rulesFacet` prop this component
// already receives -- no new fetch, no derived value. This is what "if
// Equipment metadata naturally becomes available, display it" means in
// practice: `rulesFacet.collectionFields` reached AssembledInventoryItem
// through Character Assembly's own catalogue join, and was simply not read
// here until now.
function equipmentCategory(item: AssembledInventoryItem): string {
  const category = equipmentCollectionFields(item.entry)?.category
  // 'gear' is the itemSchema's own declared default -- not worth a badge,
  // since it is the common case (adventuring gear, tools) and would make
  // every card noisier rather than more informative.
  return typeof category === 'string' && category !== 'gear' ? category : ''
}

// Character Sheet Inventory pass -- this badge now reads
// `entry.attunementRequired` (the importer's own `reqAttune`/`attunement`
// semantics, world-content-catalogue.ts) rather than the armor-only
// `rulesFacet.collectionFields.requiresAttunement` field, which is never
// true for any real authored XPHB facet today -- see
// isItemAttunable's own header (app/lib/characters/inventory.ts) for why.
function requiresAttunement(item: AssembledInventoryItem): boolean {
  return isItemAttunable(item.entry)
}

// Character Sheet Inventory pass. A plain array, not a v-if beside v-for
// on the same element (Vue 3's v-if runs before v-for and cannot see its
// loop variable) -- filtering the source list is the correct fix, not a
// workaround.
function availableFlags(item: AssembledInventoryItem): Array<'equipped' | 'attuned'> {
  const flags: Array<'equipped' | 'attuned'> = []
  if (isItemEquippable(item.entry)) flags.push('equipped')
  if (isItemAttunable(item.entry)) flags.push('attuned')
  return flags
}

// Character Sheet item images pass -- see itemImageUrl's own header,
// app/lib/characters/inventory.ts, for what this reads and why it is
// null (not fabricated) for most items published before the item-fluff
// join existed.
function itemImageUrl(item: AssembledInventoryItem): string | null {
  return resolveItemImageUrl(item.entry)
}

// --- Add form -------------------------------------------------------------

// Phase 4C: the Add Item form's in-progress input lives in the page's
// interaction state (characterSheetInteractionState.ts), so it survives a
// desktop/companion presentation switch. A private copy when not provided.
const addState = inject(CHARACTER_SHEET_INTERACTION_KEY, null)?.inventoryAdd ?? reactive(emptyInventoryAddState())
const search = toRef(addState, 'search')
const selectedKey = toRef(addState, 'selectedKey')
const customName = toRef(addState, 'customName')
const quantity = toRef(addState, 'quantity')
const notes = toRef(addState, 'notes')

const optionKey = catalogueOptionKey

// The actual query/filter behavior (composite key, blank-vs-term search,
// the malformed-title guard) now lives in app/lib/characters/catalogue-option-search.ts,
// shared verbatim with CharacterSpellcastingPanel.vue's identical picker
// -- see that module's own header.
const filteredOptions = computed(() => searchCatalogueOptions(props.options, search.value))

// Inventory bug-fix pass -- see `optionsLoading`'s own prop comment for
// the race this closes.
const searchPlaceholder = computed(() => {
  if (props.optionsLoading) return 'Loading published items…'
  return props.options.length ? 'Search by name…' : 'No item content is bound to this World'
})

const canAdd = computed(() => Boolean(selectedKey.value) || Boolean(customName.value.trim()))

const addOpen = toRef(addState, 'open')

function submitAdd() {
  if (!canAdd.value || props.saving) return

  const chosen = props.options.find((option) => optionKey(option) === selectedKey.value)
  const parsed = Number(quantity.value)

  emit('add', {
    ...(chosen ? { ref: { packageId: chosen.packageId, slug: chosen.slug } } : { name: customName.value.trim() }),
    quantity: Number.isFinite(parsed) ? parsed : 1,
    notes: notes.value.trim() || undefined
  })

  selectedKey.value = ''
  customName.value = ''
  quantity.value = '1'
  notes.value = ''
  addOpen.value = false
}
</script>

<template>
  <div class="grid gap-4">
    <p
      v-if="errorMessage"
      class="rounded-none border border-red-900 bg-red-950/40 p-3 text-sm text-red-300"
    >
      {{ errorMessage }}
    </p>

    <!-- Add -- Phase 4C: character management, not play. The same
         fields and the same `submitAdd`, behind the "Add item" action
         beside the list instead of permanently above it. -->
    <UModal
      v-model:open="addOpen"
      title="Add item"
      description="Add published equipment, or a custom item of your own."
    >
      <template #body>
        <div class="grid gap-3">
          <div class="grid gap-3 lg:grid-cols-[minmax(0,1fr)_140px]">
            <div class="block">
              <label
                for="inventory-add-search"
                class="mb-2 block text-xs uppercase tracking-[0.22em] text-eldra-text-faint"
              >
                Search published items
              </label>
              <input
                id="inventory-add-search"
                v-model="search"
                type="search"
                class="eldra-input mb-2 min-h-11 w-full rounded-none px-3 py-2 text-sm text-white"
                :placeholder="searchPlaceholder"
                :disabled="!options.length"
              >

              <!-- Inventory bug-fix pass (follow-up) -- real, directly-rendered
                   rows (radio + label), not a native <select> whose <option>
                   list a search term only ever filtered indirectly. Same
                   accessible pattern CharacterBuilderOptionPicker.vue's own
                   `list` variant already uses successfully for Species/
                   Background during Character Creation: what is on screen
                   IS what `filteredOptions` says, always, with no separate
                   native-widget contract in between to go stale. -->
              <fieldset
                class="max-h-48 overflow-y-auto rounded-none border border-eldra-accent/24 bg-eldra-ink/60"
                :disabled="!options.length"
              >
                <legend class="sr-only">Published item</legend>
                <label
                  class="flex min-h-11 cursor-pointer items-center gap-2 border-b border-eldra-accent/12 px-3 py-2 text-sm text-eldra-text-faint last:border-b-0 hover:bg-eldra-accent/8"
                >
                  <input
                    type="radio"
                    name="inventory-add-option"
                    class="shrink-0"
                    value=""
                    :checked="selectedKey === ''"
                    @change="selectedKey = ''"
                  >
                  No published item selected
                </label>
                <label
                  v-for="option in filteredOptions"
                  :key="optionKey(option)"
                  class="flex min-h-11 cursor-pointer items-center gap-2 border-b border-eldra-accent/12 px-3 py-2 text-sm text-white last:border-b-0 hover:bg-eldra-accent/8"
                  :class="selectedKey === optionKey(option) ? 'bg-eldra-accent/14' : ''"
                >
                  <input
                    type="radio"
                    name="inventory-add-option"
                    class="shrink-0"
                    :value="optionKey(option)"
                    :checked="selectedKey === optionKey(option)"
                    @change="selectedKey = optionKey(option)"
                  >
                  <span class="min-w-0 truncate">
                    {{ option.title }}<template v-if="option.sourceBook"> · {{ option.sourceBook }}</template>
                  </span>
                </label>
              </fieldset>
              <p
                v-if="options.length && !filteredOptions.length"
                class="mt-1 text-xs text-eldra-text-faint"
              >
                No published items match “{{ search }}”.
              </p>
            </div>

            <label class="block">
              <span class="mb-2 block text-xs uppercase tracking-[0.22em] text-eldra-text-faint">
                Quantity
              </span>
              <input
                v-model="quantity"
                inputmode="numeric"
                class="eldra-input min-h-11 w-full rounded-none px-3 py-2 text-sm text-white"
              >
            </label>

            <label class="block lg:col-span-2">
              <span class="mb-2 block text-xs uppercase tracking-[0.22em] text-eldra-text-faint">
                Custom item name
              </span>
              <input
                v-model="customName"
                class="eldra-input min-h-11 w-full rounded-none px-3 py-2 text-sm text-white"
                placeholder="Used when no published item is selected"
              >
            </label>

            <label class="block lg:col-span-2">
              <span class="mb-2 block text-xs uppercase tracking-[0.22em] text-eldra-text-faint">
                Notes
              </span>
              <input
                v-model="notes"
                class="eldra-input min-h-11 w-full rounded-none px-3 py-2 text-sm text-white"
                placeholder="Optional"
              >
            </label>
          </div>

          <button
            type="button"
            class="eldra-button mt-3 min-h-11 w-full rounded-none px-4 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50"
            :disabled="!canAdd || saving"
            @click="submitAdd"
          >
            {{ saving ? 'Saving…' : 'Add Item' }}
          </button>
        </div>
      </template>
    </UModal>

    <!-- Carried ------------------------------------------------------------ -->
    <div>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="text-xs uppercase tracking-[0.3em] text-eldra-text-faint">
          Carried
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <div class="eldra-gold-chip rounded-none border px-3 py-1 text-xs">
            {{ items.length }} Item{{ items.length === 1 ? '' : 's' }}
          </div>
          <button
            type="button"
            class="eldra-button inline-flex min-h-9 items-center gap-1.5 rounded-none px-3 text-xs font-semibold pointer-coarse:min-h-11"
            aria-haspopup="dialog"
            @click="addOpen = true"
          >
            <UIcon
              name="i-lucide-plus"
              class="h-3.5 w-3.5"
              aria-hidden="true"
            />
            Add item
          </button>
        </div>
      </div>

      <p
        v-if="!items.length"
        class="mt-3 text-sm text-eldra-text-faint"
      >
        Nothing carried yet.
      </p>

      <div
        v-else
        class="mt-3 grid gap-2 @2xl:grid-cols-2"
      >
        <article
          v-for="item in items"
          :key="item.instanceId"
          class="min-w-0 cursor-pointer rounded-none p-3 text-sm text-eldra-text-soft"
          :class="item.status === 'missing'
            ? 'border border-red-900/60 bg-red-950/20'
            : 'eldra-well'"
          @click="emit('select', item)"
        >
          <!-- Item image -- Character Sheet item images pass. `gap-3`
               applies only BETWEEN flex children, so when the `<img>`
               below does not render at all (v-if false, not hidden/
               zero-width), the content div is this row's only child and
               simply fills the full width -- no blank column, no
               reserved space, the exact "preserve the current layout"
               behavior asked for. Sourced from the resolved catalogue
               entry's presentation (item.entry.presentation.image,
               app/lib/content-presentation's existing PresentationEntry
               field -- the SAME field/URL shape CharacterPortrait.vue and
               every other Sheet image already renders; no second image
               field, no new upload path). A missing/custom item has no
               `entry` at all and so never reaches this branch. -->
          <div class="flex gap-3">
            <img
              v-if="itemImageUrl(item)"
              :src="itemImageUrl(item)!"
              :alt="item.title"
              loading="lazy"
              class="aspect-square w-16 shrink-0 self-center rounded-none border border-eldra-accent/18 bg-black/25 object-cover sm:w-20"
            >

            <div class="min-w-0 flex-1">
              <div class="flex items-start justify-between gap-3">
                <div class="min-w-0">
                  <button
                    type="button"
                    class="block w-full truncate text-left font-semibold text-eldra-text-strong underline-offset-4 transition hover:underline"
                    :aria-label="`${item.title} — open details`"
                    @click="emit('select', item)"
                  >
                    {{ item.title }}
                  </button>
                  <div class="mt-1 flex flex-wrap gap-x-2 gap-y-1 text-xs text-eldra-text-faint">
                    <!-- Quantity used to live here too (`x{{ item.quantity }}`),
                         faint and tiny beside Container/Category/Source --
                         Sam's reported bug. It is now the prominent number in
                         the stepper below (the one place a player actually
                         needs to read or change it); repeating it here added
                         nothing a card already uncluttered needed back. -->
                    <span v-if="item.container">Container: {{ item.container }}</span>
                    <!-- Category, when the item's Rules Facet naturally carries
                         one -- Rules Engine output relayed as-is, not derived
                         here. Absent for adventuring gear, custom items, and
                         anything the corpus has no facet for, which is legal
                         (§8.2 rule 4): the row simply says less about it. -->
                    <span
                      v-if="equipmentCategory(item)"
                      class="capitalize"
                    >{{ equipmentCategory(item) }}</span>
                    <span v-if="requiresAttunement(item)">Requires Attunement</span>
                    <!-- Provenance, exactly as the Sheet's content cards show it:
                         which pack an item came from is what makes a later
                         "unavailable" intelligible. -->
                    <span v-if="item.entry?.sourceBook">{{ item.entry.sourceBook }}</span>
                    <span v-else-if="item.status === 'custom'">Custom</span>
                  </div>
                </div>

                <div class="flex shrink-0 flex-col gap-1">
                  <button
                    v-if="canTrade"
                    type="button"
                    class="min-h-11 rounded-none border border-eldra-accent/24 px-3 text-xs font-semibold text-eldra-text-soft focus-visible:ring-2 focus-visible:ring-eldra-accent/65 disabled:opacity-50"
                    :disabled="saving || item.equipped || item.attuned"
                    :title="item.equipped || item.attuned ? 'Unequip this item before offering it.' : undefined"
                    data-testid="offer-item"
                    @click.stop="emit('offer', item)"
                  >
                    Offer…
                  </button>
                  <button
                    type="button"
                    class="min-h-11 shrink-0 rounded-none border border-eldra-accent/24 px-3 text-xs font-semibold text-eldra-text-soft focus-visible:ring-2 focus-visible:ring-eldra-accent/65 disabled:opacity-50"
                    :disabled="saving"
                    @click.stop="emit('remove', item.instanceId)"
                  >
                    Remove
                  </button>
                </div>
              </div>

              <!-- A reference whose Content Pack is gone is stated, never hidden. -->
              <p
                v-if="item.status === 'missing'"
                class="mt-2 text-xs leading-5 text-red-300"
              >
                {{ item.reason || 'This item is no longer published by any Content Pack bound to this World.' }}
              </p>

              <p
                v-if="item.notes"
                class="mt-2 rounded-none border border-eldra-accent/14 bg-eldra-well/42 p-2 text-xs leading-5 text-eldra-text-faint"
              >
                {{ item.notes }}
              </p>

              <div class="mt-3 flex flex-wrap items-center gap-2">
                <!-- Quantity stepper -- Sam's reported bug: the only count shown
                     used to be the small, faint "x1" up in the metadata row,
                     with nothing between these two buttons at all. The count now
                     sits directly between them, large enough to read without
                     looking away, with `tabular-nums` so the buttons do not
                     shift sideways as the digit count changes. Same
                     `change-quantity` event/delta contract, same disabled-at-1
                     floor, same `saving` gate -- this is a layout change only. -->
                <div class="flex items-center gap-1">
                  <button
                    type="button"
                    class="min-h-11 min-w-11 rounded-none border border-eldra-accent/24 text-sm font-semibold text-eldra-text-strong focus-visible:ring-2 focus-visible:ring-eldra-accent/65 disabled:opacity-50"
                    :disabled="saving || item.quantity <= 1"
                    :aria-label="`Decrease quantity of ${item.title}`"
                    @click.stop="emit('change-quantity', { instanceId: item.instanceId, delta: -1 })"
                  >
                    −
                  </button>
                  <span
                    class="flex min-h-11 min-w-11 items-center justify-center px-1 text-base font-bold tabular-nums text-eldra-text-strong"
                    aria-live="polite"
                    :aria-label="`Quantity: ${item.quantity}`"
                  >
                    {{ item.quantity }}
                  </span>
                  <button
                    type="button"
                    class="min-h-11 min-w-11 rounded-none border border-eldra-accent/24 text-sm font-semibold text-eldra-text-strong focus-visible:ring-2 focus-visible:ring-eldra-accent/65 disabled:opacity-50"
                    :disabled="saving"
                    :aria-label="`Increase quantity of ${item.title}`"
                    @click.stop="emit('change-quantity', { instanceId: item.instanceId, delta: 1 })"
                  >
                    +
                  </button>
                </div>

                <!-- Equipped/Attuned -- Sam's other reported bug: both controls
                     used to render for every item, including Potion of Healing
                     and Arrows. `availableFlags` (below) shows each control only
                     for the item kinds that actually have equip/attunement
                     semantics today -- see isItemEquippable/isItemAttunable's
                     own header, app/lib/characters/inventory.ts. -->
                <label
                  v-for="flag in availableFlags(item)"
                  :key="flag"
                  class="flex min-h-11 cursor-pointer items-center gap-2 rounded-none border px-3 text-xs font-semibold capitalize"
                  :class="item[flag]
                    ? 'border-eldra-accent/65 bg-eldra-accent/12 text-eldra-text-strong'
                    : 'border-eldra-accent/24 text-eldra-text-soft'"
                  @click.stop
                >
                  <input
                    type="checkbox"
                    class="size-4 accent-eldra-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-eldra-accent/65"
                    :checked="item[flag]"
                    :disabled="saving"
                    @change="emit('toggle-flag', { instanceId: item.instanceId, flag })"
                  >
                  {{ flag }}
                </label>
              </div>
            </div>
          </div>
        </article>
      </div>
    </div>
  </div>
</template>
