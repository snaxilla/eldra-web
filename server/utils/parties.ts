// Campaigns & Parties foundation -- Party persistence. See
// scripts/directus/create-campaigns-schema.mjs for the `parties` collection
// and server/utils/campaigns.ts for the Campaign this module's every Party
// belongs to.
//
// AUTHORIZATION is NOT enforced here -- same split as campaigns.ts; every
// caller (server/api/worlds/[id]/campaigns/[campaignId]/parties/** routes)
// already called requireCampaignManager.
import { createError } from 'h3'
import { directusServiceRequest } from './directus'
import { absentOrThrow, asStringOrNull, type DirectusItemResponse, type DirectusListResponse, type DirectusRow } from './directus-row'
import { getCampaignById } from './campaigns'

export type PartyStatus = 'active' | 'archived'

export type PartyRecord = {
  id: string
  campaignId: string
  worldId: string
  name: string
  description: string
  status: PartyStatus
  createdAt: string | null
  updatedAt: string | null
  archivedAt: string | null
}

const PARTIES_COLLECTION = 'parties'
const PARTY_FIELDS = 'id,campaign_id,world_id,name,description,status,created_at,updated_at,archived_at'

function normalizeParty(row: DirectusRow | null | undefined): PartyRecord {
  return {
    id: String(row?.id ?? ''),
    campaignId: String(row?.campaign_id ?? ''),
    worldId: String(row?.world_id ?? ''),
    name: String(row?.name ?? ''),
    description: String(row?.description ?? ''),
    status: row?.status === 'archived' ? 'archived' : 'active',
    createdAt: asStringOrNull(row?.created_at),
    updatedAt: asStringOrNull(row?.updated_at),
    archivedAt: asStringOrNull(row?.archived_at)
  }
}

function cleanText(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

export async function createParty(
  worldId: string | number,
  campaignId: string,
  input: { name: string; description?: string }
): Promise<PartyRecord> {
  const campaign = await getCampaignById(worldId, campaignId)

  const name = cleanText(input.name)
  if (!name) {
    throw createError({ statusCode: 400, statusMessage: 'Party name is required' })
  }

  const now = new Date().toISOString()
  const res = (await directusServiceRequest(`/items/${PARTIES_COLLECTION}`, {
    method: 'POST',
    query: { fields: PARTY_FIELDS },
    body: {
      campaign_id: campaign.id,
      world_id: Number(campaign.worldId),
      name,
      description: cleanText(input.description),
      status: 'active',
      created_at: now,
      updated_at: now
    }
  })) as DirectusItemResponse

  return normalizeParty(res?.data ?? {})
}

export async function listPartiesForCampaign(worldId: string | number, campaignId: string): Promise<PartyRecord[]> {
  const campaign = await getCampaignById(worldId, campaignId)

  const res = (await directusServiceRequest(`/items/${PARTIES_COLLECTION}`, {
    method: 'GET',
    query: {
      filter: { campaign_id: { _eq: campaign.id } },
      sort: 'name',
      limit: -1,
      fields: PARTY_FIELDS
    }
  })) as DirectusListResponse

  return (Array.isArray(res?.data) ? res.data : []).map(normalizeParty)
}

export async function getPartyById(worldId: string | number, campaignId: string, partyId: string): Promise<PartyRecord> {
  const campaign = await getCampaignById(worldId, campaignId)

  const res = (await directusServiceRequest(`/items/${PARTIES_COLLECTION}/${partyId}`, {
    method: 'GET',
    query: { fields: PARTY_FIELDS }
  }).catch(absentOrThrow)) as DirectusItemResponse | null

  const row = res?.data ?? null
  if (!row || String(row.campaign_id) !== String(campaign.id)) {
    throw createError({ statusCode: 404, statusMessage: 'Party not found in this Campaign' })
  }

  return normalizeParty(row)
}

export async function updateParty(
  worldId: string | number,
  campaignId: string,
  partyId: string,
  input: { name?: string; description?: string }
): Promise<PartyRecord> {
  const party = await getPartyById(worldId, campaignId, partyId)

  const body: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (input.name !== undefined) {
    const name = cleanText(input.name)
    if (!name) {
      throw createError({ statusCode: 400, statusMessage: 'Party name is required' })
    }
    body.name = name
  }
  if (input.description !== undefined) {
    body.description = cleanText(input.description)
  }

  const res = (await directusServiceRequest(`/items/${PARTIES_COLLECTION}/${party.id}`, {
    method: 'PATCH',
    query: { fields: PARTY_FIELDS },
    body
  })) as DirectusItemResponse

  return normalizeParty(res?.data ?? { ...party, ...input })
}

// Archiving moves every active character in this Party to the Campaign's
// unpartied roster -- "Archiving a Party moves its active characters to
// the Campaign's unpartied roster." Their Campaign-level placement is
// NEVER ended by this; only party_id is cleared (character-campaign-
// placements.ts's own unpartyActivePlacementsForParty).
export async function archiveParty(
  worldId: string | number,
  campaignId: string,
  partyId: string,
  actorAccountId: string
): Promise<PartyRecord> {
  const party = await getPartyById(worldId, campaignId, partyId)
  if (party.status === 'archived') {
    return party
  }

  const now = new Date().toISOString()
  const res = (await directusServiceRequest(`/items/${PARTIES_COLLECTION}/${party.id}`, {
    method: 'PATCH',
    query: { fields: PARTY_FIELDS },
    body: { status: 'archived', archived_at: now, updated_at: now }
  })) as DirectusItemResponse

  const { unpartyActivePlacementsForParty } = await import('./character-campaign-placements')
  await unpartyActivePlacementsForParty(party.id, actorAccountId)

  return normalizeParty(res?.data ?? { ...party, status: 'archived', archivedAt: now })
}

// Restores the Party itself only -- "Unarchiving restores the container,
// not old memberships/placements automatically." No character is
// automatically moved back into a re-activated Party.
export async function unarchiveParty(worldId: string | number, campaignId: string, partyId: string): Promise<PartyRecord> {
  const party = await getPartyById(worldId, campaignId, partyId)
  if (party.status === 'active') {
    return party
  }

  const now = new Date().toISOString()
  const res = (await directusServiceRequest(`/items/${PARTIES_COLLECTION}/${party.id}`, {
    method: 'PATCH',
    query: { fields: PARTY_FIELDS },
    body: { status: 'active', archived_at: null, updated_at: now }
  })) as DirectusItemResponse

  return normalizeParty(res?.data ?? { ...party, status: 'active', archivedAt: null })
}
