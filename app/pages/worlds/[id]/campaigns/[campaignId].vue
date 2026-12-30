<script setup lang="ts">
definePageMeta({
  layout: 'world-workspace'
})

type CampaignDetail = {
  id: string
  name: string
  description: string
  status: 'active' | 'archived'
}

type CampaignMember = {
  id: string
  accountId: string
  status: 'active' | 'removed'
  displayName: string
}

type Party = {
  id: string
  name: string
  description: string
  status: 'active' | 'archived'
}

type RosterCharacter = {
  id: string
  entityId: string
  partyId: string | null
  characterTitle: string
  ownerAccountId: string | null
}

type WorldMember = {
  accountId: string
  displayName: string
  role: string
}

type WorldPcSummary = {
  id: string | number
  title: string
  ownerAccountId: string | null
}

function extractErrorMessage(error: unknown, fallback: string): string {
  const err = error as { data?: { statusMessage?: string; message?: string } } | null
  return err?.data?.statusMessage || err?.data?.message || fallback
}

const route = useRoute()
const worldId = computed(() => String(route.params.id || ''))
const campaignId = computed(() => String(route.params.campaignId || ''))

const { data, pending, error, refresh } = await useFetch<{
  campaign: CampaignDetail
  members: CampaignMember[]
  parties: Party[]
  characters: RosterCharacter[]
  isManager: boolean
}>(() => `/api/worlds/${worldId.value}/campaigns/${campaignId.value}`)

const campaign = computed(() => data.value?.campaign ?? null)
const members = computed(() => data.value?.members ?? [])
const parties = computed(() => data.value?.parties ?? [])
const characters = computed(() => data.value?.characters ?? [])
const isManager = computed(() => Boolean(data.value?.isManager))

const errorMessage = computed(() => {
  const err = error.value as { data?: { statusMessage?: string } } | null
  return err?.data?.statusMessage || 'Campaign not found, or you do not have access to it.'
})

const activeMembers = computed(() => members.value.filter((m: CampaignMember) => m.status === 'active'))
const activeMemberAccountIds = computed(() => new Set(activeMembers.value.map((m: CampaignMember) => m.accountId)))

function memberDisplayName(accountId: string | null): string {
  if (!accountId) return 'no owner'
  const match = members.value.find((m: CampaignMember) => m.accountId === accountId)
  return match?.displayName || accountId
}

const activeParties = computed(() => parties.value.filter((p: Party) => p.status === 'active'))
const archivedParties = computed(() => parties.value.filter((p: Party) => p.status === 'archived'))

function charactersForParty(partyId: string | null) {
  return characters.value.filter((c: RosterCharacter) => (c.partyId || null) === partyId)
}

const unpartiedCharacters = computed(() => charactersForParty(null))

// ---------------------------------------------------------------------
// Campaign edit / archive / unarchive
// ---------------------------------------------------------------------
const editing = ref(false)
const editSaving = ref(false)
const editError = ref('')
const editForm = reactive({ name: '', description: '' })

function startEdit() {
  editForm.name = campaign.value?.name || ''
  editForm.description = campaign.value?.description || ''
  editError.value = ''
  editing.value = true
}

async function saveEdit() {
  if (editSaving.value) return
  editSaving.value = true
  editError.value = ''
  try {
    await $fetch(`/api/worlds/${worldId.value}/campaigns/${campaignId.value}`, {
      method: 'PATCH',
      body: { name: editForm.name, description: editForm.description }
    })
    editing.value = false
    await refresh()
  } catch (err) {
    editError.value = extractErrorMessage(err, 'Could not save changes.')
  } finally {
    editSaving.value = false
  }
}

const archiveToggling = ref(false)
const archiveError = ref('')

async function toggleArchive() {
  if (archiveToggling.value || !campaign.value) return

  if (campaign.value.status === 'active') {
    const activeCount = characters.value.length
    const warning = activeCount
      ? `Archiving "${campaign.value.name}" will release ${activeCount} currently-placed character${activeCount === 1 ? '' : 's'} from active placement (their history is preserved). Continue?`
      : `Archive "${campaign.value.name}"?`
    if (!window.confirm(warning)) return
  }

  archiveToggling.value = true
  archiveError.value = ''
  const action = campaign.value.status === 'active' ? 'archive' : 'unarchive'
  try {
    await $fetch(`/api/worlds/${worldId.value}/campaigns/${campaignId.value}/${action}`, { method: 'POST' })
    await refresh()
  } catch (err) {
    archiveError.value = extractErrorMessage(err, 'Could not update Campaign status.')
  } finally {
    archiveToggling.value = false
  }
}

// ---------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------
const { data: worldMembersData } = await useFetch<{ members: WorldMember[] }>(() => `/api/worlds/${worldId.value}/members`, {
  default: () => ({ members: [] })
})
const worldMembers = computed(() => worldMembersData.value?.members ?? [])

const memberSearch = ref('')
const addMemberError = ref('')
const addingMemberId = ref('')

const addableWorldMembers = computed(() => {
  const query = memberSearch.value.trim().toLowerCase()
  return worldMembers.value.filter((m: WorldMember) => {
    if (activeMemberAccountIds.value.has(m.accountId)) return false
    if (!query) return true
    return String(m.displayName || '').toLowerCase().includes(query)
  })
})

async function addMember(accountId: string) {
  if (addingMemberId.value) return
  addingMemberId.value = accountId
  addMemberError.value = ''
  try {
    await $fetch(`/api/worlds/${worldId.value}/campaigns/${campaignId.value}/members`, {
      method: 'POST',
      body: { accountId }
    })
    memberSearch.value = ''
    await refresh()
  } catch (err) {
    addMemberError.value = extractErrorMessage(err, 'Could not add member.')
  } finally {
    addingMemberId.value = ''
  }
}

const removingMemberId = ref('')
const removeMemberError = ref('')

async function removeMember(accountId: string) {
  const ownedActiveCount = characters.value.filter((c: RosterCharacter) => c.ownerAccountId === accountId).length
  const warning = ownedActiveCount
    ? `Removing ${memberDisplayName(accountId)} will end ${ownedActiveCount} of their character${ownedActiveCount === 1 ? '' : 's'}' active placement in this Campaign (history is preserved). Continue?`
    : `Remove ${memberDisplayName(accountId)} from this Campaign?`
  if (!window.confirm(warning)) return

  removingMemberId.value = accountId
  removeMemberError.value = ''
  try {
    await $fetch(`/api/worlds/${worldId.value}/campaigns/${campaignId.value}/members/${accountId}`, { method: 'DELETE' })
    await refresh()
  } catch (err) {
    removeMemberError.value = extractErrorMessage(err, 'Could not remove member.')
  } finally {
    removingMemberId.value = ''
  }
}

// ---------------------------------------------------------------------
// Parties
// ---------------------------------------------------------------------
const showCreateParty = ref(false)
const partyForm = reactive({ name: '', description: '' })
const partySaving = ref(false)
const partyError = ref('')

async function createParty() {
  if (partySaving.value) return
  const name = partyForm.name.trim()
  if (!name) {
    partyError.value = 'Party name is required.'
    return
  }
  partySaving.value = true
  partyError.value = ''
  try {
    await $fetch(`/api/worlds/${worldId.value}/campaigns/${campaignId.value}/parties`, {
      method: 'POST',
      body: { name, description: partyForm.description }
    })
    partyForm.name = ''
    partyForm.description = ''
    showCreateParty.value = false
    await refresh()
  } catch (err) {
    partyError.value = extractErrorMessage(err, 'Could not create Party.')
  } finally {
    partySaving.value = false
  }
}

const partyActionError = ref('')
const togglingPartyId = ref('')

async function toggleArchiveParty(party: Party) {
  if (togglingPartyId.value) return

  if (party.status === 'active') {
    const count = charactersForParty(party.id).length
    const warning = count
      ? `Archiving "${party.name}" will move ${count} character${count === 1 ? '' : 's'} to this Campaign's Unpartied roster. Continue?`
      : `Archive "${party.name}"?`
    if (!window.confirm(warning)) return
  }

  togglingPartyId.value = party.id
  partyActionError.value = ''
  const action = party.status === 'active' ? 'archive' : 'unarchive'
  try {
    await $fetch(`/api/worlds/${worldId.value}/campaigns/${campaignId.value}/parties/${party.id}/${action}`, { method: 'POST' })
    await refresh()
  } catch (err) {
    partyActionError.value = extractErrorMessage(err, 'Could not update Party status.')
  } finally {
    togglingPartyId.value = ''
  }
}

// ---------------------------------------------------------------------
// Character placement -- assign, move between Parties, unassign
// ---------------------------------------------------------------------
const { data: worldPcsData, pending: entitiesPending } = await useFetch<WorldPcSummary[]>(
  () => `/api/worlds/${worldId.value}/entities?summary=1&type=pc,player_character`,
  { default: () => [] }
)
const worldPcs = computed(() => (Array.isArray(worldPcsData.value) ? worldPcsData.value : []))

const placedEntityIds = computed(() => new Set(characters.value.map((c: RosterCharacter) => String(c.entityId))))

const characterSearch = ref('')
const eligibleCharacters = computed(() => {
  const query = characterSearch.value.trim().toLowerCase()
  return worldPcs.value.filter((pc: WorldPcSummary) => {
    const ownerAccountId = pc.ownerAccountId
    if (!ownerAccountId || !activeMemberAccountIds.value.has(ownerAccountId)) return false
    if (placedEntityIds.value.has(String(pc.id))) return false
    if (!query) return true
    return String(pc.title || '').toLowerCase().includes(query)
  })
})

const placementSaving = ref('')
const placementError = ref('')

async function assignCharacter(entityId: string, partyId: string | null = null) {
  if (placementSaving.value) return
  if (!window.confirm('If this character is currently assigned to another Campaign, that assignment will end (history is preserved). Continue?')) return

  placementSaving.value = entityId
  placementError.value = ''
  try {
    await $fetch(`/api/worlds/${worldId.value}/campaigns/${campaignId.value}/characters/${entityId}/placement`, {
      method: 'PUT',
      body: { partyId }
    })
    characterSearch.value = ''
    await refresh()
  } catch (err) {
    placementError.value = extractErrorMessage(err, 'Could not place this character.')
  } finally {
    placementSaving.value = ''
  }
}

async function moveCharacterToParty(entityId: string, partyId: string | null) {
  if (placementSaving.value) return
  placementSaving.value = entityId
  placementError.value = ''
  try {
    await $fetch(`/api/worlds/${worldId.value}/campaigns/${campaignId.value}/characters/${entityId}/placement`, {
      method: 'PUT',
      body: { partyId }
    })
    await refresh()
  } catch (err) {
    placementError.value = extractErrorMessage(err, 'Could not move this character.')
  } finally {
    placementSaving.value = ''
  }
}

async function unassignCharacter(entityId: string, title: string) {
  if (placementSaving.value) return
  if (!window.confirm(`Remove ${title || 'this character'} from this Campaign?`)) return

  placementSaving.value = entityId
  placementError.value = ''
  try {
    await $fetch(`/api/worlds/${worldId.value}/campaigns/${campaignId.value}/characters/${entityId}/placement`, {
      method: 'DELETE'
    })
    await refresh()
  } catch (err) {
    placementError.value = extractErrorMessage(err, 'Could not remove this character.')
  } finally {
    placementSaving.value = ''
  }
}
</script>

<template>
  <div class="h-full overflow-y-auto bg-transparent">
    <div class="mx-auto max-w-[1500px] p-6">
      <div v-if="pending" class="eldra-ornate-panel eldra-frame-corners rounded-none border p-8 text-center text-[#d8ceb8]">
        Loading Campaign...
      </div>

      <div v-else-if="error" class="eldra-ornate-panel eldra-frame-corners rounded-none border p-8 text-center text-red-200">
        {{ errorMessage }}
      </div>

      <template v-else-if="campaign">
        <section class="eldra-ornate-panel eldra-frame-corners eldra-corner-runes rounded-none border p-6 backdrop-blur-xl">
          <div class="flex flex-wrap items-start justify-between gap-4">
            <div class="min-w-0">
              <NuxtLink :to="`/worlds/${worldId}/campaigns`" class="text-xs uppercase tracking-[0.35em] text-[#9f9278] hover:text-[#d8ceb8]">
                &larr; Campaigns
              </NuxtLink>

              <div v-if="!editing">
                <h1 class="mt-3 break-words text-4xl font-semibold tracking-tight text-white">
                  {{ campaign.name }}
                  <span class="ml-2 align-middle text-sm font-normal uppercase tracking-wider text-[#9f9278]">({{ campaign.status }})</span>
                </h1>
                <p v-if="campaign.description" class="mt-2 max-w-3xl text-sm leading-7 text-[#d8ceb8]">
                  {{ campaign.description }}
                </p>
              </div>

              <div v-else class="mt-3 grid max-w-xl gap-3">
                <input v-model="editForm.name" class="eldra-input rounded-none px-4 py-3 text-sm" placeholder="Campaign name">
                <textarea v-model="editForm.description" rows="3" class="eldra-input w-full rounded-none px-4 py-3 text-sm" placeholder="Description..." />
                <div class="flex gap-2">
                  <button type="button" class="eldra-button rounded-none px-4 py-2 text-sm font-semibold disabled:opacity-50" :disabled="editSaving" @click="saveEdit">
                    {{ editSaving ? 'Saving...' : 'Save' }}
                  </button>
                  <button type="button" class="rounded-none border border-[rgba(201,164,90,0.24)] px-4 py-2 text-sm text-[#d8ceb8]" @click="editing = false">
                    Cancel
                  </button>
                </div>
                <div v-if="editError" class="rounded-none border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
                  {{ editError }}
                </div>
              </div>
            </div>

            <div v-if="isManager && !editing" class="flex flex-wrap items-center gap-2">
              <button type="button" class="eldra-button rounded-none px-4 py-2 text-sm" @click="startEdit">Edit</button>
              <button
                type="button"
                class="rounded-none border border-[rgba(201,164,90,0.24)] bg-[rgba(201,164,90,0.10)] px-4 py-2 text-sm font-semibold text-[#fff7df] disabled:opacity-50"
                :disabled="archiveToggling"
                @click="toggleArchive"
              >
                {{ campaign.status === 'active' ? 'Archive Campaign' : 'Unarchive Campaign' }}
              </button>
            </div>
          </div>

          <div v-if="archiveError" class="mt-4 rounded-none border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
            {{ archiveError }}
          </div>
        </section>

        <!-- Account roster -->
        <section class="eldra-ornate-panel eldra-frame-corners mt-6 rounded-none border p-5 backdrop-blur-xl">
          <h2 class="text-xs uppercase tracking-[0.3em] text-[#9f9278]">Account Members</h2>

          <div v-if="!activeMembers.length" class="mt-4 text-sm text-[#9f9278]">
            No Accounts in this Campaign yet.
          </div>

          <ul v-else class="mt-4 grid gap-2">
            <li
              v-for="member in activeMembers"
              :key="member.id"
              class="flex flex-wrap items-center justify-between gap-2 rounded-none border border-[rgba(201,164,90,0.14)] bg-[rgba(20,17,12,0.5)] px-3 py-2"
            >
              <span class="break-words text-sm text-white">{{ member.displayName }}</span>
              <button
                v-if="isManager"
                type="button"
                class="rounded-none border border-red-500/20 bg-red-500/10 px-3 py-1.5 text-xs text-red-200 transition hover:bg-red-500/20 disabled:opacity-50"
                :disabled="removingMemberId === member.accountId"
                @click="removeMember(member.accountId)"
              >
                {{ removingMemberId === member.accountId ? 'Removing...' : 'Remove' }}
              </button>
            </li>
          </ul>

          <div v-if="removeMemberError" class="mt-3 rounded-none border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
            {{ removeMemberError }}
          </div>

          <div v-if="isManager" class="mt-5 border-t border-[rgba(201,164,90,0.12)] pt-4">
            <label class="mb-2 block text-xs uppercase tracking-[0.2em] text-[#9f9278]">Add World Member</label>
            <input
              v-model="memberSearch"
              type="search"
              placeholder="Search World members by name..."
              class="eldra-input w-full rounded-none px-4 py-2.5 text-sm"
            >

            <div class="mt-2 max-h-56 overflow-y-auto rounded-none border border-[rgba(201,164,90,0.14)]">
              <p v-if="!worldMembers.length" class="px-3 py-2 text-xs text-[#9f9278]">Loading World members...</p>
              <p v-else-if="!addableWorldMembers.length" class="px-3 py-2 text-xs text-[#9f9278]">No matching World members to add.</p>
              <button
                v-for="wm in addableWorldMembers"
                :key="wm.accountId"
                type="button"
                class="flex w-full items-center justify-between gap-2 border-b border-[rgba(201,164,90,0.08)] px-3 py-2 text-left text-sm text-[#d8ceb8] last:border-b-0 hover:bg-[rgba(201,164,90,0.08)] disabled:opacity-50"
                :disabled="addingMemberId === wm.accountId"
                @click="addMember(wm.accountId)"
              >
                <span>{{ wm.displayName }} <span class="text-xs text-[#9f9278]">({{ wm.role }})</span></span>
                <span class="text-xs text-[#9f9278]">{{ addingMemberId === wm.accountId ? 'Adding...' : 'Add' }}</span>
              </button>
            </div>

            <div v-if="addMemberError" class="mt-3 rounded-none border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
              {{ addMemberError }}
            </div>
          </div>
        </section>

        <!-- Parties -->
        <section class="eldra-ornate-panel eldra-frame-corners mt-6 rounded-none border p-5 backdrop-blur-xl">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <h2 class="text-xs uppercase tracking-[0.3em] text-[#9f9278]">Parties</h2>
            <button
              v-if="isManager"
              type="button"
              class="eldra-button rounded-none px-3 py-1.5 text-xs font-semibold"
              @click="showCreateParty = !showCreateParty"
            >
              {{ showCreateParty ? 'Close' : 'Create Party' }}
            </button>
          </div>

          <div v-if="showCreateParty && isManager" class="mt-4 grid gap-3 border-b border-[rgba(201,164,90,0.12)] pb-4 lg:grid-cols-[minmax(0,1fr)_auto]">
            <input v-model="partyForm.name" class="eldra-input rounded-none px-4 py-2.5 text-sm" placeholder="Party name, e.g. The Vanguard">
            <button type="button" class="eldra-button rounded-none px-4 py-2.5 text-sm font-semibold disabled:opacity-50" :disabled="partySaving" @click="createParty">
              {{ partySaving ? 'Creating...' : 'Create' }}
            </button>
            <textarea v-model="partyForm.description" rows="2" class="eldra-input w-full rounded-none px-4 py-2.5 text-sm lg:col-span-2" placeholder="Description..." />
            <div v-if="partyError" class="rounded-none border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200 lg:col-span-2">
              {{ partyError }}
            </div>
          </div>

          <div v-if="partyActionError" class="mt-3 rounded-none border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
            {{ partyActionError }}
          </div>

          <p v-if="!activeParties.length && !archivedParties.length" class="mt-4 text-sm text-[#9f9278]">
            No Parties yet -- characters placed in this Campaign stay Unpartied until one exists.
          </p>

          <div v-else class="mt-4 grid gap-2">
            <div
              v-for="party in [...activeParties, ...archivedParties]"
              :key="party.id"
              class="flex flex-wrap items-center justify-between gap-2 rounded-none border border-[rgba(201,164,90,0.14)] bg-[rgba(20,17,12,0.5)] px-3 py-2"
            >
              <span class="break-words text-sm text-white">
                {{ party.name }}
                <span class="text-xs text-[#9f9278]">({{ party.status }}, {{ charactersForParty(party.id).length }} placed)</span>
              </span>
              <button
                v-if="isManager"
                type="button"
                class="rounded-none border border-[rgba(201,164,90,0.24)] px-3 py-1.5 text-xs text-[#d8ceb8] disabled:opacity-50"
                :disabled="togglingPartyId === party.id"
                @click="toggleArchiveParty(party)"
              >
                {{ party.status === 'active' ? 'Archive' : 'Unarchive' }}
              </button>
            </div>
          </div>
        </section>

        <!-- Character roster -->
        <section class="eldra-ornate-panel eldra-frame-corners mt-6 rounded-none border p-5 backdrop-blur-xl">
          <h2 class="text-xs uppercase tracking-[0.3em] text-[#9f9278]">Characters</h2>

          <div v-if="placementError" class="mt-3 rounded-none border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
            {{ placementError }}
          </div>

          <div class="mt-4 grid gap-5">
            <div v-for="party in activeParties" :key="party.id">
              <h3 class="text-sm font-semibold text-[#f5e7bd]">{{ party.name }}</h3>
              <ul v-if="charactersForParty(party.id).length" class="mt-2 grid gap-2">
                <li
                  v-for="character in charactersForParty(party.id)"
                  :key="character.id"
                  class="flex flex-wrap items-center justify-between gap-2 rounded-none border border-[rgba(201,164,90,0.14)] bg-[rgba(20,17,12,0.5)] px-3 py-2"
                >
                  <span class="min-w-0 break-words text-sm text-white">
                    {{ character.characterTitle }}
                    <span class="text-xs text-[#9f9278]">owned by {{ memberDisplayName(character.ownerAccountId) }}</span>
                  </span>
                  <div class="flex flex-wrap items-center gap-2">
                    <select
                      v-if="isManager"
                      class="eldra-input rounded-none px-2 py-1.5 text-xs text-[#f5e7bd]"
                      :value="character.partyId || ''"
                      :disabled="placementSaving === character.entityId"
                      @change="moveCharacterToParty(character.entityId, ($event.target as HTMLSelectElement).value || null)"
                    >
                      <option class="bg-[#090909]" value="">Unpartied</option>
                      <option v-for="p in activeParties" :key="p.id" class="bg-[#090909]" :value="p.id">{{ p.name }}</option>
                    </select>
                    <button
                      v-if="isManager"
                      type="button"
                      class="rounded-none border border-red-500/20 bg-red-500/10 px-3 py-1.5 text-xs text-red-200 disabled:opacity-50"
                      :disabled="placementSaving === character.entityId"
                      @click="unassignCharacter(character.entityId, character.characterTitle)"
                    >
                      Remove
                    </button>
                  </div>
                </li>
              </ul>
              <p v-else class="mt-2 text-xs text-[#9f9278]">No characters placed yet.</p>
            </div>

            <div>
              <h3 class="text-sm font-semibold text-[#f5e7bd]">Unpartied</h3>
              <ul v-if="unpartiedCharacters.length" class="mt-2 grid gap-2">
                <li
                  v-for="character in unpartiedCharacters"
                  :key="character.id"
                  class="flex flex-wrap items-center justify-between gap-2 rounded-none border border-[rgba(201,164,90,0.14)] bg-[rgba(20,17,12,0.5)] px-3 py-2"
                >
                  <span class="min-w-0 break-words text-sm text-white">
                    {{ character.characterTitle }}
                    <span class="text-xs text-[#9f9278]">owned by {{ memberDisplayName(character.ownerAccountId) }}</span>
                  </span>
                  <div class="flex flex-wrap items-center gap-2">
                    <select
                      v-if="isManager && activeParties.length"
                      class="eldra-input rounded-none px-2 py-1.5 text-xs text-[#f5e7bd]"
                      value=""
                      :disabled="placementSaving === character.entityId"
                      @change="moveCharacterToParty(character.entityId, ($event.target as HTMLSelectElement).value || null)"
                    >
                      <option class="bg-[#090909]" value="">Unpartied</option>
                      <option v-for="p in activeParties" :key="p.id" class="bg-[#090909]" :value="p.id">{{ p.name }}</option>
                    </select>
                    <button
                      v-if="isManager"
                      type="button"
                      class="rounded-none border border-red-500/20 bg-red-500/10 px-3 py-1.5 text-xs text-red-200 disabled:opacity-50"
                      :disabled="placementSaving === character.entityId"
                      @click="unassignCharacter(character.entityId, character.characterTitle)"
                    >
                      Remove
                    </button>
                  </div>
                </li>
              </ul>
              <p v-else class="mt-2 text-xs text-[#9f9278]">No unpartied characters.</p>
            </div>
          </div>

          <div v-if="isManager" class="mt-6 border-t border-[rgba(201,164,90,0.12)] pt-4">
            <label class="mb-2 block text-xs uppercase tracking-[0.2em] text-[#9f9278]">Assign a Character</label>
            <p class="mb-2 text-xs text-[#9f9278]">
              Only Player Characters owned by a current Account member of this Campaign are eligible.
            </p>
            <input
              v-model="characterSearch"
              type="search"
              placeholder="Search eligible characters by name..."
              class="eldra-input w-full rounded-none px-4 py-2.5 text-sm"
            >

            <div class="mt-2 max-h-56 overflow-y-auto rounded-none border border-[rgba(201,164,90,0.14)]">
              <p v-if="entitiesPending" class="px-3 py-2 text-xs text-[#9f9278]">Loading characters...</p>
              <p v-else-if="!eligibleCharacters.length" class="px-3 py-2 text-xs text-[#9f9278]">
                No eligible characters -- add their owner to this Campaign's roster first, or they are already placed here.
              </p>
              <button
                v-for="pc in eligibleCharacters"
                :key="pc.id"
                type="button"
                class="flex w-full items-center justify-between gap-2 border-b border-[rgba(201,164,90,0.08)] px-3 py-2 text-left text-sm text-[#d8ceb8] last:border-b-0 hover:bg-[rgba(201,164,90,0.08)] disabled:opacity-50"
                :disabled="placementSaving === String(pc.id)"
                @click="assignCharacter(String(pc.id))"
              >
                <span>{{ pc.title }} <span class="text-xs text-[#9f9278]">owned by {{ memberDisplayName(pc.ownerAccountId) }}</span></span>
                <span class="text-xs text-[#9f9278]">{{ placementSaving === String(pc.id) ? 'Assigning...' : 'Assign' }}</span>
              </button>
            </div>
          </div>
          <!-- Campaign/Party assignment is GM-only (world.campaign.manage, enforced by
               placement.put). A Player is told who does it instead of being offered an
               action the server will refuse. Placing an eligible token on a map is a
               separate, Player-allowed action and is not affected. -->
          <p
            v-else
            class="mt-6 border-t border-[rgba(201,164,90,0.12)] pt-4 text-xs text-[#9f9278]"
            data-campaign-assignment-note
          >
            Your GM assigns characters to this Campaign and its Parties. Ask them to add yours.
          </p>
        </section>
      </template>
    </div>
  </div>
</template>
