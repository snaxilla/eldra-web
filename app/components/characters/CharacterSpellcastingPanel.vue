<script setup lang="ts">
import { CHARACTER_SHEET_INTERACTION_KEY, emptySpellAddState } from './characterSheetInteractionState'
// Spellcasting for Character Sheet V2 -- the Spellcasting System's editable
// surface: a read-only Rules Engine summary (Spellcasting Ability, Spell
// Save DC, Spell Attack Bonus) sitting above one editable collection
// (Known/Prepared Spells -- Inventory's carried-items role).
//
// SPELL SLOTS MOVED OUT (Command Center Reconstruction, Phase H5). This
// panel used to also own the Spell Slot tracker (`slotLevels`,
// `expend-slot`/`restore-slot`) -- H5's brief is explicit that Spell Slots
// are command-center content, alongside every other resource a player
// spends mid-combat ("Resources belong together"), so that tracker now
// lives in `CharacterCommandResources.vue` instead, wired to the exact
// same `mutations.spellcasting.expendSlot/restoreSlot` this file's own
// emits used to reach. Nothing about how a slot is spent changed, only
// where the control lives -- see that file's own header.
//
// NOT ONE NUMBER IS COMPUTED HERE. `abilityMod`/`saveDc`/`attackBonus`/
// `isCaster` all arrive as PROPS already evaluated by the Rules Engine
// (server/utils/character-derived.ts's `spellcasting` category, read via
// `findDerivedNumber`/`findDerivedBoolean` exactly as Health's own summary
// props are).
//
// ---------------------------------------------------------------------------
// KNOWN/PREPARED -- ONE SHARED SHAPE FOR EVERY 2024 CASTER ARCHETYPE
// ---------------------------------------------------------------------------
// `known`/`prepared` is the same boolean-pair shape Inventory's own
// `equipped`/`attuned` already uses, deliberately not distinguishing "prepares
// from the class list" (Wizard, Cleric, ...) from "learns a fixed spell list"
// (Warlock) -- see app/lib/characters/spellcasting.ts's own header for why.
//
// ---------------------------------------------------------------------------
// ALWAYS EDITABLE, LIKE INVENTORY AND HEALTH -- NOT LIKE ABILITY SCORES
// ---------------------------------------------------------------------------
// Learning a spell, marking one prepared, and expending a slot all happen
// DURING PLAY (or at least during downtime/level-up), not exclusively at
// character creation -- the same reasoning Inventory and Health's own headers
// already give for being the Sheet's exceptions to "the Sheet displays, the
// Builder edits."
//
// ---------------------------------------------------------------------------
// MOBILE
// ---------------------------------------------------------------------------
// Spell cards use the same one-column/two-column grid Inventory's carried
// items already use; Slot trackers use the same size-11 circular target
// CharacterHealthPanel.vue's Death Save marks already establish. Every
// control stays at min-h-11 (44px).
//
// ---------------------------------------------------------------------------
// MATERIAL -- WELL FOR SLOTS/ADD/CARDS, FRAME FOR THE READ-ONLY SUMMARY
// ---------------------------------------------------------------------------
// Material Phase 1 (eldra-design-language.md §2/§8). The Spellcasting
// summary (Ability Mod/Save DC/Attack Bonus) is pure Rules Engine output
// with no control on it -- it keeps the plain Reference Surface. Spell
// Slots (expend/restore buttons), Add Spell (a form), and every spell card
// (Remove, Known/Prepared toggles) are all things the player acts on, so
// they carry `eldra-well`. A "missing" spell keeps its own danger tint
// rather than the well material -- that color already communicates a
// different, more urgent thing than "you can act here."

import { catalogueOptionKey, searchCatalogueOptions } from '~/lib/characters/catalogue-option-search'
import type { AssembledSpellEntry, SpellFlag } from '~/lib/characters/spellcasting'

const props = withDefaults(defineProps<{
  spells: readonly AssembledSpellEntry[]
  // Catalogue-published spells this World can offer, already resolved by the
  // assembly endpoint -- mirrors CharacterInventoryPanel's own `options`.
  options?: readonly { packageId: string; slug: string; title: string; sourceBook?: string }[]
  // Inventory bug-fix pass -- mirrors CharacterInventoryPanel's own
  // `optionsLoading` exactly: true while the SAME lazy catalogue fetch
  // `options` comes from is still in flight, so this panel can say so
  // instead of looking identical to "no spell content is bound".
  optionsLoading?: boolean
  isCaster: boolean | null
  abilityMod: number | null
  saveDc: number | null
  attackBonus: number | null
  saving?: boolean
  errorMessage?: string
}>(), {
  options: () => [],
  optionsLoading: false,
  saving: false,
  errorMessage: ''
})

const emit = defineEmits<{
  add: [{ ref?: { packageId: string; slug: string }; name?: string }]
  remove: [string]
  'toggle-flag': [{ instanceId: string; flag: SpellFlag }]
  // Desktop IA pass: the spell's name opens its full detail in Eldra's
  // shared context drawer. Intent only -- this panel does not know the
  // drawer exists, the page wires it, exactly as it already does for every
  // other emit here. Nothing about how a spell is added, removed, or
  // prepared changed.
  select: [(typeof props.spells)[number]]
}>()

// --- Add form -------------------------------------------------------------

// Phase 4C: the Add Spell form's in-progress input lives in the page's
// interaction state (characterSheetInteractionState.ts), so it survives a
// desktop/companion presentation switch. A private copy when not provided.
const addState = inject(CHARACTER_SHEET_INTERACTION_KEY, null)?.spellAdd ?? reactive(emptySpellAddState())
const search = toRef(addState, 'search')
const selectedKey = toRef(addState, 'selectedKey')
const customName = toRef(addState, 'customName')

const optionKey = catalogueOptionKey

// The actual query/filter behavior now lives in
// app/lib/characters/catalogue-option-search.ts, shared verbatim with
// CharacterInventoryPanel.vue's identical picker -- see that module's
// own header.
const filteredOptions = computed(() => searchCatalogueOptions(props.options, search.value))

// Inventory bug-fix pass -- see `optionsLoading`'s own prop comment.
const searchPlaceholder = computed(() => {
  if (props.optionsLoading) return 'Loading published spells…'
  return props.options.length ? 'Search by name…' : 'No spell content is bound to this World'
})

const canAdd = computed(() => Boolean(selectedKey.value) || Boolean(customName.value.trim()))

const addOpen = toRef(addState, 'open')

function submitAdd() {
  if (!canAdd.value || props.saving) return

  const chosen = props.options.find((option) => optionKey(option) === selectedKey.value)

  emit('add', chosen
    ? { ref: { packageId: chosen.packageId, slug: chosen.slug } }
    : { name: customName.value.trim() })

  selectedKey.value = ''
  customName.value = ''
  addOpen.value = false
}

const knownCount = computed(() => props.spells.filter((entry) => entry.known).length)
const preparedCount = computed(() => props.spells.filter((entry) => entry.prepared).length)

// --- Level grouping -- Character Sheet Body Phase 1B.1 --------------------
// Groups the flat spell list by `entry.entry?.spellMechanics?.level` (the
// canonical, structural level -- never derived from a label string). An
// entry with no resolved catalogue match (homebrew, missing/unpublished)
// has no `spellMechanics` at all and lands in "Ungrouped" -- ALWAYS shown,
// never hidden, exactly matching this phase's own "unsupported-yet spells
// remain visible/referenceable" requirement. Cantrips first, then 1st
// through 9th, then Ungrouped last; an empty level is simply skipped
// rather than rendered as an empty section.
const LEVEL_LABELS: Record<number, string> = {
  0: 'Cantrips',
  1: '1st Level', 2: '2nd Level', 3: '3rd Level', 4: '4th Level', 5: '5th Level',
  6: '6th Level', 7: '7th Level', 8: '8th Level', 9: '9th Level'
}

type SpellGroup = { key: string; label: string; entries: AssembledSpellEntry[] }

const groupedSpells = computed<SpellGroup[]>(() => {
  const byLevel = new Map<number, AssembledSpellEntry[]>()
  const ungrouped: AssembledSpellEntry[] = []

  for (const entry of props.spells) {
    const level = entry.entry?.spellMechanics?.level
    if (level == null || !(level in LEVEL_LABELS)) {
      ungrouped.push(entry)
      continue
    }
    const bucket = byLevel.get(level)
    if (bucket) bucket.push(entry)
    else byLevel.set(level, [entry])
  }

  const groups: SpellGroup[] = []
  for (let level = 0; level <= 9; level++) {
    const entries = byLevel.get(level)
    if (entries?.length) groups.push({ key: String(level), label: LEVEL_LABELS[level]!, entries })
  }
  if (ungrouped.length) groups.push({ key: 'ungrouped', label: 'Ungrouped', entries: ungrouped })

  return groups
})
</script>

<template>
  <div class="grid gap-4">
    <p
      v-if="errorMessage"
      class="rounded-none border border-red-900 bg-red-950/40 p-3 text-sm text-red-300"
    >
      {{ errorMessage }}
    </p>

    <!-- Spellcasting summary -- Ability, Save DC, Attack Bonus. Read-only:
         all three are Rules Engine output. -->
    <div class="rounded-none border border-eldra-accent/20 bg-eldra-panel/55 p-4">
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <span class="text-xs uppercase tracking-[0.3em] text-eldra-text-faint">Spellcasting</span>
        <span
          v-if="isCaster === false"
          class="text-xs text-eldra-text-faint"
        >
          This character has no spellcasting ability
        </span>
      </div>

      <div class="mt-3 grid grid-cols-3 gap-3 text-center">
        <div>
          <div class="text-xs uppercase tracking-[0.22em] text-eldra-text-faint">
            Ability Mod
          </div>
          <div class="mt-1 text-lg font-semibold tabular-nums text-eldra-text-strong">
            {{ abilityMod ?? '—' }}
          </div>
        </div>
        <div>
          <div class="text-xs uppercase tracking-[0.22em] text-eldra-text-faint">
            Save DC
          </div>
          <div class="mt-1 text-lg font-semibold tabular-nums text-eldra-text-strong">
            {{ saveDc ?? '—' }}
          </div>
        </div>
        <div>
          <div class="text-xs uppercase tracking-[0.22em] text-eldra-text-faint">
            Attack Bonus
          </div>
          <div class="mt-1 text-lg font-semibold tabular-nums text-eldra-text-strong">
            {{ attackBonus != null ? (attackBonus >= 0 ? `+${attackBonus}` : attackBonus) : '—' }}
          </div>
        </div>
      </div>
    </div>

    <!-- Add -- Phase 4C: character management, not play. The same
         fields and the same `submitAdd`, behind the "Add spell" action
         beside the list instead of permanently above it. -->
    <UModal
      v-model:open="addOpen"
      title="Add spell"
      description="Add a published spell, or a homebrew spell of your own."
    >
      <template #body>
        <div class="grid gap-3">
          <div class="grid gap-3">
            <div class="block">
              <label
                for="spell-add-search"
                class="mb-2 block text-xs uppercase tracking-[0.22em] text-eldra-text-faint"
              >
                Search published spells
              </label>
              <input
                id="spell-add-search"
                v-model="search"
                type="search"
                class="eldra-input mb-2 min-h-11 w-full rounded-none px-3 py-2 text-sm text-white"
                :placeholder="searchPlaceholder"
                :disabled="!options.length"
              >

              <!-- Inventory bug-fix pass (follow-up) -- mirrors
                   CharacterInventoryPanel.vue's own identical fix: real,
                   directly-rendered rows, not a native <select> whose
                   <option> list a search term only ever filtered
                   indirectly. -->
              <fieldset
                class="max-h-48 overflow-y-auto rounded-none border border-eldra-accent/24 bg-eldra-ink/60"
                :disabled="!options.length"
              >
                <legend class="sr-only">Published spell</legend>
                <label
                  class="flex min-h-11 cursor-pointer items-center gap-2 border-b border-eldra-accent/12 px-3 py-2 text-sm text-eldra-text-faint last:border-b-0 hover:bg-eldra-accent/8"
                >
                  <input
                    type="radio"
                    name="spell-add-option"
                    class="shrink-0"
                    value=""
                    :checked="selectedKey === ''"
                    @change="selectedKey = ''"
                  >
                  No published spell selected
                </label>
                <label
                  v-for="option in filteredOptions"
                  :key="optionKey(option)"
                  class="flex min-h-11 cursor-pointer items-center gap-2 border-b border-eldra-accent/12 px-3 py-2 text-sm text-white last:border-b-0 hover:bg-eldra-accent/8"
                  :class="selectedKey === optionKey(option) ? 'bg-eldra-accent/14' : ''"
                >
                  <input
                    type="radio"
                    name="spell-add-option"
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
                No published spells match “{{ search }}”.
              </p>
            </div>

            <label class="block">
              <span class="mb-2 block text-xs uppercase tracking-[0.22em] text-eldra-text-faint">
                Homebrew spell name
              </span>
              <input
                v-model="customName"
                class="eldra-input min-h-11 w-full rounded-none px-3 py-2 text-sm text-white"
                placeholder="Used when no published spell is selected"
              >
            </label>
          </div>

          <button
            type="button"
            class="eldra-button mt-3 min-h-11 w-full rounded-none px-4 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50"
            :disabled="!canAdd || saving"
            @click="submitAdd"
          >
            {{ saving ? 'Saving…' : 'Add Spell' }}
          </button>
        </div>
      </template>
    </UModal>

    <!-- Known / Prepared ----------------------------------------------------- -->
    <div>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="text-xs uppercase tracking-[0.3em] text-eldra-text-faint">
          Spells
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <div class="eldra-gold-chip rounded-none border px-3 py-1 text-xs">
            {{ knownCount }} Known · {{ preparedCount }} Prepared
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
            Add spell
          </button>
        </div>
      </div>

      <p
        v-if="!spells.length"
        class="mt-3 text-sm text-eldra-text-faint"
      >
        No spells recorded yet.
      </p>

      <!-- Character Sheet Body Phase 1B.1: grouped by canonical spell level
           (see `groupedSpells`'s own comment) instead of one flat grid.
           "Ungrouped" (homebrew/missing/unresolved entries) always renders
           last and is never hidden -- an unsupported-yet spell remains
           fully visible and manageable, per this phase's own requirement. -->
      <div
        v-else
        class="mt-3 grid gap-5"
      >
        <div
          v-for="group in groupedSpells"
          :key="group.key"
        >
          <div class="text-[0.65rem] uppercase tracking-[0.2em] text-eldra-text-faint">
            {{ group.label }}
          </div>

          <div class="mt-2 grid gap-2 @2xl:grid-cols-2">
            <article
              v-for="entry in group.entries"
              :key="entry.instanceId"
              class="relative min-w-0 rounded-none p-3 text-sm text-eldra-text-soft"
              :class="entry.status === 'missing'
                ? 'border border-red-900/60 bg-red-950/20'
                : 'eldra-well'"
            >
              <div class="flex items-start justify-between gap-3">
                <div class="min-w-0">
                  <button
                    type="button"
                    class="block w-full truncate text-left font-semibold text-eldra-text-strong underline-offset-4 transition after:absolute after:inset-0 after:cursor-pointer after:content-[''] hover:underline focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-eldra-accent"
                    :aria-label="`${entry.title} — open details`"
                    @click="emit('select', entry)"
                  >
                    {{ entry.title }}
                  </button>
                  <div class="mt-1 flex flex-wrap gap-x-2 gap-y-1 text-xs text-eldra-text-faint">
                    <span v-if="entry.entry?.sourceBook">{{ entry.entry.sourceBook }}</span>
                    <span v-else-if="entry.status === 'custom'">Homebrew</span>
                    <!-- School, where useful -- only when the canonical
                         mechanics resolved one, never fabricated. Kept to a
                         single small muted line alongside source, not a
                         second badge, so this stays reference information
                         rather than clutter. -->
                    <span v-if="entry.entry?.spellMechanics?.school">{{ entry.entry.spellMechanics.school }}</span>
                  </div>
                </div>

                <!-- Independent controls sit ABOVE the card-wide details hit
                     area (the title button's stretched ::after): tapping them
                     never opens details and never fires twice. Info is the
                     explicit, visible phone affordance for the same action. -->
                <div class="relative z-10 flex shrink-0 items-start gap-2">
                  <button
                    type="button"
                    class="eldra-info-control hidden items-center justify-center rounded-none focus-visible:ring-2 focus-visible:ring-eldra-accent/65 max-md:flex"
                    :aria-label="`View ${entry.title} details`"
                    @click="emit('select', entry)"
                  >
                    <UIcon name="i-lucide-info" class="h-3.5 w-3.5" />
                  </button>

                  <button
                    type="button"
                    class="min-h-11 shrink-0 rounded-none border border-eldra-accent/24 px-3 text-xs font-semibold text-eldra-text-soft focus-visible:ring-2 focus-visible:ring-eldra-accent/65 disabled:opacity-50"
                    :disabled="saving"
                    @click="emit('remove', entry.instanceId)"
                  >
                    Remove
                  </button>
                </div>
              </div>

              <p
                v-if="entry.status === 'missing'"
                class="mt-2 text-xs leading-5 text-red-300"
              >
                {{ entry.reason || 'This spell is no longer published by any Content Pack bound to this World.' }}
              </p>

              <div class="relative z-10 mt-3 flex flex-wrap items-center gap-2">
                <label
                  v-for="flag in (['known', 'prepared'] as const)"
                  :key="flag"
                  class="flex min-h-11 cursor-pointer items-center gap-2 rounded-none border px-3 text-xs font-semibold capitalize"
                  :class="entry[flag]
                    ? 'border-eldra-accent/65 bg-eldra-accent/12 text-eldra-text-strong'
                    : 'border-eldra-accent/24 text-eldra-text-soft'"
                >
                  <input
                    type="checkbox"
                    class="size-4 accent-eldra-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-eldra-accent/65"
                    :checked="entry[flag]"
                    :disabled="saving"
                    @change="emit('toggle-flag', { instanceId: entry.instanceId, flag })"
                  >
                  {{ flag }}
                </label>
              </div>
            </article>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
