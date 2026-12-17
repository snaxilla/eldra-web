<script setup lang="ts">
import { canManageWorldCampaigns } from '~/lib/eldra/world-campaign-eligibility'

definePageMeta({
  layout: 'world-workspace'
})

const route = useRoute()
const router = useRouter()
const worldId = computed(() => String(route.params.id || ''))

type CampaignListItem = {
  id: string
  name: string
  description: string
  status: 'active' | 'archived'
}

const { data: world } = await useFetch(() => `/api/worlds/${worldId.value}`)
const canManage = computed(() => canManageWorldCampaigns(world.value?.capabilities))

const { data, pending, refresh } = await useFetch<{ campaigns: CampaignListItem[]; isManager: boolean }>(
  () => `/api/worlds/${worldId.value}/campaigns`,
  { default: () => ({ campaigns: [], isManager: false }) }
)

const campaigns = computed(() => data.value?.campaigns ?? [])

const showCreateForm = ref(false)
const creating = ref(false)
const createError = ref('')
const form = reactive({ name: '', description: '' })

function cleanText(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function extractErrorMessage(error: unknown, fallback: string): string {
  const err = error as { data?: { statusMessage?: string; message?: string } } | null
  return err?.data?.statusMessage || err?.data?.message || fallback
}

async function createCampaign() {
  if (creating.value) return

  createError.value = ''
  const name = cleanText(form.name)
  if (!name) {
    createError.value = 'Campaign name is required.'
    return
  }

  creating.value = true
  try {
    const res = await $fetch<{ campaign: { id: string } }>(`/api/worlds/${worldId.value}/campaigns`, {
      method: 'POST',
      body: { name, description: form.description }
    })

    form.name = ''
    form.description = ''
    showCreateForm.value = false
    await refresh()

    if (res?.campaign?.id) {
      await router.push(`/worlds/${worldId.value}/campaigns/${res.campaign.id}`)
    }
  } catch (error) {
    createError.value = extractErrorMessage(error, 'Could not create Campaign.')
  } finally {
    creating.value = false
  }
}
</script>

<template>
  <div class="h-full overflow-y-auto bg-transparent">
    <div class="mx-auto max-w-[1500px] p-6">
      <section class="eldra-ornate-panel eldra-frame-corners eldra-corner-runes rounded-none border p-6 backdrop-blur-xl">
        <div class="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div class="text-xs uppercase tracking-[0.35em] text-[#9f9278]">World Campaigns</div>
            <h1 class="mt-3 text-4xl font-semibold tracking-tight text-white">Campaigns</h1>
            <p class="mt-2 max-w-3xl text-sm leading-7 text-[#d8ceb8]">
              {{ canManage
                ? 'Ongoing games within this World -- each with its own Account roster, Parties, and placed characters.'
                : 'Campaigns you belong to in this World.' }}
            </p>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <button
              v-if="canManage"
              type="button"
              class="eldra-button rounded-none px-4 py-2 text-sm font-semibold"
              @click="showCreateForm = !showCreateForm"
            >
              {{ showCreateForm ? 'Close' : 'Create Campaign' }}
            </button>

            <button
              type="button"
              class="eldra-button rounded-none px-4 py-2 text-sm"
              @click="() => refresh()"
            >
              Refresh
            </button>
          </div>
        </div>
      </section>

      <section
        v-if="showCreateForm && canManage"
        class="eldra-ornate-panel eldra-frame-corners mt-6 rounded-none border p-5 backdrop-blur-xl"
      >
        <div class="text-xs uppercase tracking-[0.3em] text-[#9f9278]">Create Campaign</div>

        <div class="mt-4 grid gap-3 lg:grid-cols-[minmax(0,1fr)_auto]">
          <input
            v-model="form.name"
            class="eldra-input rounded-none px-4 py-3 text-sm"
            placeholder="Campaign name, e.g. The Sundered Coast"
          >

          <button
            type="button"
            class="eldra-button rounded-none px-4 py-3 text-sm font-semibold disabled:opacity-50"
            :disabled="creating"
            @click="createCampaign"
          >
            {{ creating ? 'Creating...' : 'Create' }}
          </button>
        </div>

        <textarea
          v-model="form.description"
          rows="3"
          class="eldra-input mt-3 w-full rounded-none px-4 py-3 text-sm"
          placeholder="Short description..."
        />

        <div v-if="createError" class="mt-3 rounded-none border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
          {{ createError }}
        </div>
      </section>

      <section class="mt-6">
        <div
          v-if="pending"
          class="eldra-ornate-panel eldra-frame-corners rounded-none border p-8 text-center text-[#d8ceb8]"
        >
          Loading Campaigns...
        </div>

        <div
          v-else-if="!campaigns.length"
          class="eldra-ornate-panel eldra-frame-corners rounded-none border p-10 text-center"
        >
          <div class="text-xl font-semibold text-white">
            {{ canManage ? 'No Campaigns yet' : 'No Campaigns yet' }}
          </div>
          <p class="mt-2 text-sm text-[#9f9278]">
            {{ canManage
              ? 'Create your first Campaign to start organizing Parties and placing characters.'
              : 'You are not currently a member of any Campaign in this World.' }}
          </p>

          <button
            v-if="canManage"
            type="button"
            class="eldra-button mt-5 rounded-none px-4 py-2.5 text-sm font-semibold"
            @click="showCreateForm = true"
          >
            Create Campaign
          </button>
        </div>

        <div
          v-else
          class="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3"
        >
          <article
            v-for="campaign in campaigns"
            :key="campaign.id"
            class="eldra-ornate-panel eldra-frame-corners rounded-none border p-5 backdrop-blur-xl"
          >
            <div class="flex items-start justify-between gap-4">
              <div class="min-w-0">
                <div class="text-xs uppercase tracking-[0.25em] text-[#9f9278]">
                  Campaign / {{ campaign.status }}
                </div>
                <h2 class="mt-2 break-words text-2xl font-semibold text-white">
                  {{ campaign.name }}
                </h2>
              </div>
            </div>

            <p
              v-if="campaign.description"
              class="mt-4 line-clamp-4 text-sm leading-7 text-[#d8ceb8]"
            >
              {{ campaign.description }}
            </p>
            <p v-else class="mt-4 text-sm leading-7 text-[#9f9278]">
              No description yet.
            </p>

            <div class="mt-5">
              <NuxtLink
                :to="`/worlds/${worldId}/campaigns/${campaign.id}`"
                class="eldra-button rounded-none px-4 py-2 text-sm font-semibold"
              >
                Open Campaign
              </NuxtLink>
            </div>
          </article>
        </div>
      </section>
    </div>
  </div>
</template>
