<script setup lang="ts">
// World-GM-reachable ownership management -- Eldra 2.0 character ownership
// slice. Presentation only (business logic + API calls live in
// entities/[entityId]/sheet.vue's own <script setup>, matching this
// codebase's established "business logic in pages, presentation in
// components" convention, the same split SheetLevelManager.vue already
// uses). Shown only to this World's Owner/GM (gated by the parent via the
// server-derived `permissions.canManage` flag, never by `play`/`build`
// mode -- Play/Build is a map-only concept here, not a capability check).
type OwnershipMember = {
  accountId: string
  displayName: string
  role: string
}

const props = withDefaults(
  defineProps<{
    ownerAccountId?: string | null
    ownerDisplayName?: string | null
    members: OwnershipMember[]
    loading?: boolean
    saving?: boolean
    error?: string | null
  }>(),
  {
    ownerAccountId: null,
    ownerDisplayName: null,
    loading: false,
    saving: false,
    error: null
  }
)

const emit = defineEmits<{
  (event: 'assign', accountId: string): void
  (event: 'unassign'): void
}>()

const selectedAccountId = ref('')

const eligibleMembers = computed(() =>
  props.members.filter((member) => member.accountId !== props.ownerAccountId)
)

function assign() {
  if (!selectedAccountId.value) return
  emit('assign', selectedAccountId.value)
}

function unassign() {
  emit('unassign')
}
</script>

<template>
  <div class="eldra-codex-soft rounded-none p-4">
    <div class="text-xs uppercase tracking-[0.3em] text-[#9f9278]">Ownership</div>
    <div class="mt-1 text-sm text-[#d8ceb8]">
      Assign this Player Character to a World member, or transfer/unassign its current owner.
    </div>

    <div v-if="error" class="mt-3 rounded-none border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-200">
      {{ error }}
    </div>

    <div class="mt-3 rounded-none border border-[rgba(65,82,103,0.62)] bg-[rgba(8,17,27,0.68)] p-3">
      <div class="text-[11px] uppercase tracking-[0.18em] text-[#9f9278]">Current Owner</div>
      <div class="mt-1 text-sm font-semibold text-white">
        {{ ownerDisplayName || (ownerAccountId ? 'Unknown member' : 'Unassigned') }}
      </div>
    </div>

    <div class="mt-3 flex flex-wrap items-center gap-2">
      <select
        v-model="selectedAccountId"
        class="eldra-input min-w-[200px] flex-1 rounded-none px-3 py-2 text-sm"
        :disabled="loading || saving"
      >
        <option value="" disabled>Select a World member…</option>
        <option v-for="member in eligibleMembers" :key="member.accountId" :value="member.accountId">
          {{ member.displayName }} ({{ member.role }})
        </option>
      </select>

      <button
        type="button"
        class="eldra-button shrink-0 rounded-none px-3 py-2 text-xs font-semibold disabled:opacity-50"
        :disabled="!selectedAccountId || saving || loading"
        @click="assign"
      >
        {{ ownerAccountId ? 'Transfer' : 'Assign' }}
      </button>

      <button
        v-if="ownerAccountId"
        type="button"
        class="shrink-0 rounded-none border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-100 transition hover:bg-red-500/20 disabled:opacity-50"
        :disabled="saving || loading"
        @click="unassign"
      >
        Unassign
      </button>
    </div>
  </div>
</template>
