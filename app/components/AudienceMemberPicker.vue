<script setup lang="ts">
// Audience Picker UX pass -- the ONE reusable "who are Specific Players"
// member-selector shared by MapPinEditor.vue (pin reveals), the whole-
// article audience editor (worlds/[id]/entities/[entityId]/index.vue), and
// EldraRichTextEditor.vue's Restricted Block toolbar. Each of those three
// previously hand-rolled its own flat `<label v-for>` checkbox list with no
// search, no chips, and no Owner/GM exclusion; this component replaces all
// three without changing any of their save semantics -- it is purely a
// controlled "which account ids are selected" editor. It never calls the
// server itself and never knows whether its caller persists a change
// immediately (MapPinEditor's live per-toggle PATCH) or only on a later,
// separate Save (the article/Restricted Block drafts) -- that distinction
// stays entirely with the parent, which decides what to do with the id
// array this component emits.
//
// Owner/GM exclusion happens HERE, not at each call site, because it is a
// property of "Specific Players" itself (their access is automatic
// regardless of selection -- see app/lib/eldra/audience.ts), not of any one
// surface. Other roles (worldbuilder, player, observer) stay exactly as
// selectable as the server already allows (`WorldMembershipRole`,
// server/utils/world-memberships.ts) -- this is a display-time filter over
// an already-fetched roster, never a change to what the server accepts.
//
// `members` is the full roster a caller already fetched from
// `GET /api/worlds/:id/members` (unfiltered, Owner/GM included) -- filtering
// happens below so a caller never needs its own copy of this rule. A
// selected accountId that is no longer present in `members` (left the
// World, or the roster failed to load) still renders as a chip via
// `labelFor`'s fallback; nothing here ever drops an id from
// `selectedAccountIds` on its own -- only an explicit toggle/remove click
// changes the emitted array, so a roster load failure (which only ever
// empties `members`, never `selectedAccountIds` -- see each call site's own
// loader) can never silently erase an existing selection.
import type { AudienceMember } from '~/lib/eldra/audience'
import {
  buildMemberLookup,
  filterEligibleMembers,
  filterMembersBySearch,
  labelForAccountId,
  removeFromSelection,
  toggleSelection
} from '~/components/audienceMemberPickerLogic'

const props = withDefaults(
  defineProps<{
    members: AudienceMember[]
    selectedAccountIds: readonly string[]
    loading?: boolean
    loadError?: string | null
    disabled?: boolean
    idPrefix?: string
  }>(),
  {
    loading: false,
    loadError: null,
    disabled: false,
    idPrefix: 'audience-picker'
  }
)

const emit = defineEmits<{
  'update:selectedAccountIds': [accountIds: string[]]
}>()

const searchQuery = ref('')

const eligibleMembers = computed(() => filterEligibleMembers(props.members))

// Indexes EVERY member passed in (including Owner/GM) -- see
// labelForAccountId's own header for why.
const memberLookup = computed(() => buildMemberLookup(props.members))

const selectedSet = computed(() => new Set(props.selectedAccountIds))

const searchResults = computed(() => filterMembersBySearch(eligibleMembers.value, searchQuery.value))

function labelFor(accountId: string): string {
  return labelForAccountId(memberLookup.value, accountId)
}

function toggle(accountId: string) {
  if (props.disabled) return
  emit('update:selectedAccountIds', toggleSelection(props.selectedAccountIds, accountId))
}

function remove(accountId: string) {
  if (props.disabled) return
  emit('update:selectedAccountIds', removeFromSelection(props.selectedAccountIds, accountId))
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <div class="flex flex-wrap items-center gap-1.5">
      <span class="text-xs font-medium text-eldra-text-soft">
        {{ selectedAccountIds.length }} selected
      </span>

      <span
        v-for="accountId in selectedAccountIds"
        :key="accountId"
        class="inline-flex items-center gap-1 rounded-full border border-eldra-accent/24 bg-eldra-panel/60 py-0.5 pl-2.5 pr-1.5 text-xs text-eldra-text-strong"
      >
        {{ labelFor(accountId) }}
        <button
          type="button"
          class="rounded-full px-1 text-eldra-text-faint hover:text-eldra-text-strong disabled:cursor-not-allowed disabled:opacity-50"
          :disabled="disabled"
          :aria-label="`Remove ${labelFor(accountId)} from Specific Players`"
          @click="remove(accountId)"
        >
          &times;
        </button>
      </span>
    </div>

    <p v-if="!selectedAccountIds.length" class="text-xs text-eldra-text-faint">
      No one selected yet -- Specific Players with no one checked reveals this to nobody beyond the GM/Owner.
    </p>

    <label :for="`${idPrefix}-search`" class="sr-only">Search world members by display name</label>
    <input
      :id="`${idPrefix}-search`"
      v-model="searchQuery"
      type="text"
      placeholder="Search members by name…"
      autocomplete="off"
      class="w-full rounded-none border border-eldra-accent/18 bg-eldra-panel/50 px-2.5 py-1.5 text-xs text-eldra-text-strong placeholder:text-eldra-text-faint focus:border-eldra-accent/45 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
      :disabled="disabled || loading"
    >

    <div
      class="max-h-36 overflow-y-auto rounded-none border border-eldra-accent/14 bg-eldra-panel/30"
      role="listbox"
      aria-multiselectable="true"
      :aria-label="`${idPrefix}-results`"
    >
      <p v-if="loading" class="px-2.5 py-2 text-xs text-eldra-text-faint">
        Loading members…
      </p>
      <p v-else-if="loadError" class="px-2.5 py-2 text-xs text-red-300">
        {{ loadError }}
      </p>
      <p v-else-if="!eligibleMembers.length" class="px-2.5 py-2 text-xs text-eldra-text-faint">
        No other eligible members in this world yet.
      </p>
      <p v-else-if="!searchResults.length" class="px-2.5 py-2 text-xs text-eldra-text-faint">
        No members match "{{ searchQuery }}".
      </p>
      <button
        v-for="member in searchResults"
        :key="member.accountId"
        type="button"
        role="option"
        :aria-selected="selectedSet.has(member.accountId)"
        class="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs transition"
        :class="selectedSet.has(member.accountId)
          ? 'bg-eldra-accent/16 text-eldra-text-strong'
          : 'text-eldra-text-soft hover:bg-eldra-accent/8'"
        :disabled="disabled"
        @click="toggle(member.accountId)"
      >
        <span>{{ member.displayName }} <span class="text-eldra-text-faint">({{ member.role }})</span></span>
        <span v-if="selectedSet.has(member.accountId)" aria-hidden="true" class="text-eldra-text-strong">✓</span>
      </button>
    </div>
  </div>
</template>
