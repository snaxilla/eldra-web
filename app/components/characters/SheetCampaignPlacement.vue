<script setup lang="ts">
// Campaigns & Parties foundation -- the Character Sheet's own small
// "Campaign: X / Party: Y" display, shared verbatim by both sheet
// implementations (sheet-v2.vue's Details tab and the legacy
// entities/[entityId]/sheet.vue) rather than duplicated. Fetches
// GET /api/worlds/:id/characters/:characterId/campaign-placement, which
// already returns `{ placement: null }` for both "not placed anywhere"
// and "placed, but you may not see which Campaign" -- this component
// renders nothing in either case, never a broken or empty-looking link.
const props = defineProps<{
  worldId: string
  characterId: string
}>()

type CampaignPlacementDisplay = {
  campaignId: string
  partyId: string | null
  campaignName: string
  partyName: string | null
} | null

const { data } = await useFetch<{ placement: CampaignPlacementDisplay }>(
  () => `/api/worlds/${props.worldId}/characters/${props.characterId}/campaign-placement`,
  { default: () => ({ placement: null }) }
)

const placement = computed(() => data.value?.placement ?? null)
</script>

<template>
  <p v-if="placement" class="text-xs text-eldra-text-faint">
    Campaign:
    <NuxtLink
      :to="`/worlds/${worldId}/campaigns/${placement.campaignId}`"
      class="text-eldra-accent underline underline-offset-2 hover:text-eldra-accent-text"
    >
      {{ placement.campaignName || 'View Campaign' }}
    </NuxtLink>
    <span v-if="placement.partyName"> &middot; Party: {{ placement.partyName }}</span>
  </p>
</template>
