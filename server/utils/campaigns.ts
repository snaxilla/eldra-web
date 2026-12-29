// Campaigns & Parties foundation -- Campaign persistence and roster
// management. See scripts/directus/create-campaigns-schema.mjs for the
// `campaigns`/`campaign_memberships` collections this module owns, and
// this file's own header there for the full design rationale.
//
// WORLD remains the shared setting/membership/content-pack/rules boundary
// (unchanged, per this task's own brief) -- a Campaign is a lighter-weight
// "ongoing game" grouping of World members and their characters, never a
// second content/rules scope. Nothing here reads or writes `worlds`,
// `world_rules_config`, or any content-pack binding.
//
// AUTHORIZATION is NOT enforced here -- every exported function assumes
// its caller (a server/api/worlds/[id]/campaigns/** route) already called
// requireCampaignManager / requireWorldReadAccess (campaign-authorization.ts)
// or isCampaignManager-based membership checks as appropriate. This module
// only enforces FACTS about the data: a Campaign belongs to the World its
// caller claims, a target Account is real/active and holds a current World
// membership, etc. -- the same split character-ownership.ts and
// world-memberships.ts already draw between "who may call this" (the
// route) and "is this request internally consistent" (the util).
import { uncachedReadClause } from './uncached-read'
import { createError } from 'h3'
import { directusServiceRequest } from './directus'
import { absentOrThrow, asStringOrNull, type DirectusItemResponse, type DirectusListResponse, type DirectusRow } from './directus-row'
import { getAccountById } from './eldra-accounts'
import { membershipExists, resolveDisplayNames } from './world-memberships'

export type CampaignStatus = 'active' | 'archived'

export type CampaignRecord = {
  id: string
  worldId: string
  name: string
  description: string
  status: CampaignStatus
  createdByAccountId: string | null
  createdAt: string | null
  updatedAt: string | null
  archivedAt: string | null
}

export type CampaignMembershipStatus = 'active' | 'removed'

export type CampaignMembershipRecord = {
  id: string
  campaignId: string
  worldId: string
  accountId: string
  status: CampaignMembershipStatus
  joinedAt: string | null
  removedAt: string | null
}

export type CampaignMemberSummary = CampaignMembershipRecord & { displayName: string }

const CAMPAIGNS_COLLECTION = 'campaigns'
const CAMPAIGN_MEMBERSHIPS_COLLECTION = 'campaign_memberships'

const CAMPAIGN_FIELDS = 'id,world_id,name,description,status,created_by_account_id,created_at,updated_at,archived_at'
const CAMPAIGN_MEMBERSHIP_FIELDS = 'id,campaign_id,world_id,account_id,status,joined_at,removed_at'

function normalizeCampaign(row: DirectusRow | null | undefined): CampaignRecord {
  return {
    id: String(row?.id ?? ''),
    worldId: String(row?.world_id ?? ''),
    name: String(row?.name ?? ''),
    description: String(row?.description ?? ''),
    status: row?.status === 'archived' ? 'archived' : 'active',
    createdByAccountId: row?.created_by_account_id ? String(row.created_by_account_id) : null,
    createdAt: asStringOrNull(row?.created_at),
    updatedAt: asStringOrNull(row?.updated_at),
    archivedAt: asStringOrNull(row?.archived_at)
  }
}

function normalizeCampaignMembership(row: DirectusRow | null | undefined): CampaignMembershipRecord {
  return {
    id: String(row?.id ?? ''),
    campaignId: String(row?.campaign_id ?? ''),
    worldId: String(row?.world_id ?? ''),
    accountId: String(row?.account_id ?? ''),
    status: row?.status === 'removed' ? 'removed' : 'active',
    joinedAt: asStringOrNull(row?.joined_at),
    removedAt: asStringOrNull(row?.removed_at)
  }
}

function cleanText(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

export async function createCampaign(
  worldId: string | number,
  input: { name: string; description?: string },
  actorAccountId: string
): Promise<CampaignRecord> {
  const name = cleanText(input.name)
  if (!name) {
    throw createError({ statusCode: 400, statusMessage: 'Campaign name is required' })
  }

  const now = new Date().toISOString()
  const res = (await directusServiceRequest(`/items/${CAMPAIGNS_COLLECTION}`, {
    method: 'POST',
    query: { fields: CAMPAIGN_FIELDS },
    body: {
      world_id: Number(worldId),
      name,
      description: cleanText(input.description),
      status: 'active',
      created_by_account_id: actorAccountId,
      created_at: now,
      updated_at: now
    }
  })) as DirectusItemResponse

  return normalizeCampaign(res?.data ?? {})
}

export async function listCampaignsForWorld(worldId: string | number): Promise<CampaignRecord[]> {
  const res = (await directusServiceRequest(`/items/${CAMPAIGNS_COLLECTION}`, {
    method: 'GET',
    query: {
      filter: { world_id: { _eq: Number(worldId) } },
      sort: '-created_at',
      limit: -1,
      fields: CAMPAIGN_FIELDS
    }
  })) as DirectusListResponse

  return (Array.isArray(res?.data) ? res.data : []).map(normalizeCampaign)
}

// The Campaign ids a given Account holds a CURRENT (active) membership in,
// across the WHOLE World -- used by the list route to scope a non-manager
// to "my Campaigns" and by campaign-placement visibility (sheet display:
// "do not expose Campaign information to an otherwise-authorized sheet
// viewer who cannot access that Campaign").
export async function listActiveCampaignMembershipsForAccount(
  worldId: string | number,
  accountId: string
): Promise<CampaignMembershipRecord[]> {
  const res = (await directusServiceRequest(`/items/${CAMPAIGN_MEMBERSHIPS_COLLECTION}`, {
    method: 'GET',
    query: {
      filter: {
        _and: [
          { world_id: { _eq: Number(worldId) } },
          { account_id: { _eq: accountId } },
          { status: { _eq: 'active' } },
          uncachedReadClause('status')
        ]
      },
      limit: -1,
      fields: CAMPAIGN_MEMBERSHIP_FIELDS
    }
  })) as DirectusListResponse

  return (Array.isArray(res?.data) ? res.data : []).map(normalizeCampaignMembership)
}

export async function getCampaignById(worldId: string | number, campaignId: string): Promise<CampaignRecord> {
  const res = (await directusServiceRequest(`/items/${CAMPAIGNS_COLLECTION}/${campaignId}`, {
    method: 'GET',
    query: { fields: CAMPAIGN_FIELDS }
  }).catch(absentOrThrow)) as DirectusItemResponse | null

  const row = res?.data ?? null
  if (!row || String(row.world_id) !== String(worldId)) {
    throw createError({ statusCode: 404, statusMessage: 'Campaign not found in this world' })
  }

  return normalizeCampaign(row)
}

export async function getActiveCampaignMembership(
  campaignId: string,
  accountId: string
): Promise<CampaignMembershipRecord | null> {
  const res = (await directusServiceRequest(`/items/${CAMPAIGN_MEMBERSHIPS_COLLECTION}`, {
    method: 'GET',
    query: {
      filter: {
        _and: [
          { campaign_id: { _eq: campaignId } },
          { account_id: { _eq: accountId } },
          { status: { _eq: 'active' } },
          uncachedReadClause('status')
        ]
      },
      limit: 1,
      fields: CAMPAIGN_MEMBERSHIP_FIELDS
    }
  })) as DirectusListResponse

  const rows = Array.isArray(res?.data) ? res.data : []
  return rows[0] ? normalizeCampaignMembership(rows[0]) : null
}

// Whether `accountId` may read `campaign` as an ordinary (non-manager)
// member -- a live check against the real row, never cached. Callers that
// already know the Principal is a Campaign manager should skip this
// entirely (managers read every Campaign in their World regardless).
export async function isActiveCampaignMember(campaignId: string, accountId: string): Promise<boolean> {
  return Boolean(await getActiveCampaignMembership(campaignId, accountId))
}

export async function updateCampaign(
  worldId: string | number,
  campaignId: string,
  input: { name?: string; description?: string }
): Promise<CampaignRecord> {
  const campaign = await getCampaignById(worldId, campaignId)

  const body: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (input.name !== undefined) {
    const name = cleanText(input.name)
    if (!name) {
      throw createError({ statusCode: 400, statusMessage: 'Campaign name is required' })
    }
    body.name = name
  }
  if (input.description !== undefined) {
    body.description = cleanText(input.description)
  }

  const res = (await directusServiceRequest(`/items/${CAMPAIGNS_COLLECTION}/${campaign.id}`, {
    method: 'PATCH',
    query: { fields: CAMPAIGN_FIELDS },
    body
  })) as DirectusItemResponse

  return normalizeCampaign(res?.data ?? { ...campaign, ...input })
}

export async function archiveCampaign(
  worldId: string | number,
  campaignId: string,
  actorAccountId: string
): Promise<CampaignRecord> {
  const campaign = await getCampaignById(worldId, campaignId)
  if (campaign.status === 'archived') {
    return campaign
  }

  const now = new Date().toISOString()
  const res = (await directusServiceRequest(`/items/${CAMPAIGNS_COLLECTION}/${campaign.id}`, {
    method: 'PATCH',
    query: { fields: CAMPAIGN_FIELDS },
    body: { status: 'archived', archived_at: now, updated_at: now }
  })) as DirectusItemResponse

  // Release every character from active placement in this Campaign --
  // "Archiving a Campaign releases its characters from active placement
  // while preserving history." Cross-module call kept lazy/dynamic to
  // avoid a static import cycle: character-campaign-placements.ts itself
  // calls back into THIS module (getCampaignById) to validate a target
  // Campaign before placing a character into it.
  const { endActivePlacementsForCampaign } = await import('./character-campaign-placements')
  await endActivePlacementsForCampaign(campaign.id, 'campaign_archived', actorAccountId)

  return normalizeCampaign(res?.data ?? { ...campaign, status: 'archived', archivedAt: now })
}

// Restores the Campaign itself only -- "Unarchiving restores the
// container, not old memberships/placements automatically." Memberships
// were never touched by archiving (only placements were), so nothing
// needs restoring on that side either.
export async function unarchiveCampaign(worldId: string | number, campaignId: string): Promise<CampaignRecord> {
  const campaign = await getCampaignById(worldId, campaignId)
  if (campaign.status === 'active') {
    return campaign
  }

  const now = new Date().toISOString()
  const res = (await directusServiceRequest(`/items/${CAMPAIGNS_COLLECTION}/${campaign.id}`, {
    method: 'PATCH',
    query: { fields: CAMPAIGN_FIELDS },
    body: { status: 'active', archived_at: null, updated_at: now }
  })) as DirectusItemResponse

  return normalizeCampaign(res?.data ?? { ...campaign, status: 'active', archivedAt: null })
}

export async function listCampaignMembers(campaignId: string, worldId: string | number): Promise<CampaignMemberSummary[]> {
  const res = (await directusServiceRequest(`/items/${CAMPAIGN_MEMBERSHIPS_COLLECTION}`, {
    method: 'GET',
    query: {
      filter: {
        _and: [{ campaign_id: { _eq: campaignId } }, { world_id: { _eq: Number(worldId) } }]
      },
      sort: '-joined_at',
      limit: -1,
      fields: CAMPAIGN_MEMBERSHIP_FIELDS
    }
  })) as DirectusListResponse

  const memberships: CampaignMembershipRecord[] = (Array.isArray(res?.data) ? res.data : []).map(normalizeCampaignMembership)
  const displayNames = await resolveDisplayNames(memberships.map((m) => m.accountId))

  return memberships.map((membership) => ({
    ...membership,
    displayName: displayNames.get(membership.accountId) || membership.accountId
  }))
}

// Adds a real, active Account to a Campaign's roster. Validates the
// Account exists/is active AND holds a CURRENT membership in the
// Campaign's own World -- "Campaign membership requires current membership
// in that same World" -- mirroring world-memberships.ts's addMember
// identity-boundary check exactly.
export async function addCampaignMember(
  worldId: string | number,
  campaignId: string,
  accountId: string
): Promise<CampaignMembershipRecord> {
  const campaign = await getCampaignById(worldId, campaignId)

  const account = await getAccountById(accountId)
  if (!account) {
    throw createError({ statusCode: 400, statusMessage: `Account ${accountId} does not exist` })
  }
  if (account.status !== 'active') {
    throw createError({ statusCode: 400, statusMessage: `Account ${accountId} is not active` })
  }
  if (!(await membershipExists(campaign.worldId, accountId))) {
    throw createError({
      statusCode: 400,
      statusMessage: `Account ${accountId} has no membership in World ${campaign.worldId} -- add it as a World member before adding it to a Campaign`
    })
  }

  const existing = await getActiveCampaignMembership(campaign.id, accountId)
  if (existing) {
    return existing
  }

  const now = new Date().toISOString()
  const res = (await directusServiceRequest(`/items/${CAMPAIGN_MEMBERSHIPS_COLLECTION}`, {
    method: 'POST',
    query: { fields: CAMPAIGN_MEMBERSHIP_FIELDS },
    body: {
      campaign_id: campaign.id,
      world_id: Number(campaign.worldId),
      account_id: accountId,
      status: 'active',
      joined_at: now,
      created_at: now,
      updated_at: now
    }
  })) as DirectusItemResponse

  return normalizeCampaignMembership(res?.data ?? {})
}

// Removes (soft) an Account from a Campaign's roster and ends every
// active placement of a character THEY OWN within this Campaign --
// "Removing a Campaign member ends that Account's owned PCs' active
// placements in that Campaign; preserve history." Does not touch
// characters owned by other members, and does not touch this Account's
// placements in any OTHER Campaign.
export async function removeCampaignMember(
  worldId: string | number,
  campaignId: string,
  accountId: string,
  actorAccountId: string
): Promise<void> {
  const campaign = await getCampaignById(worldId, campaignId)
  const existing = await getActiveCampaignMembership(campaign.id, accountId)
  if (!existing) {
    throw createError({ statusCode: 404, statusMessage: `Account ${accountId} is not an active member of this Campaign` })
  }

  const now = new Date().toISOString()
  await directusServiceRequest(`/items/${CAMPAIGN_MEMBERSHIPS_COLLECTION}/${existing.id}`, {
    method: 'PATCH',
    body: { status: 'removed', removed_at: now, updated_at: now }
  })

  const { endActivePlacementsForOwnerInCampaign } = await import('./character-campaign-placements')
  await endActivePlacementsForOwnerInCampaign(String(campaign.worldId), campaign.id, accountId, 'member_removed', actorAccountId)
}

// Cascade hook for WORLD membership removal (world-memberships.ts's own
// removeMember) -- "World membership removal... must also be accounted
// for: no stale membership or assignment may continue granting access."
// Soft-removes every Campaign membership this Account holds in this World
// and ends every placement of a character they own within each of those
// Campaigns. Best-effort from the caller's point of view (world-memberships.ts
// calls this AFTER the World membership row is already gone, and does not
// let a failure here block that removal) -- correctness does not depend on
// this succeeding; getEffectiveCharacterPlacement/isActiveCampaignMember
// always re-check live World/Campaign membership at read time regardless
// (character-campaign-placements.ts's own header).
export async function removeAccountFromAllCampaignsInWorld(
  worldId: string | number,
  accountId: string,
  actorAccountId: string
): Promise<void> {
  const memberships = await listActiveCampaignMembershipsForAccount(worldId, accountId)
  for (const membership of memberships) {
    await removeCampaignMember(worldId, membership.campaignId, accountId, actorAccountId).catch((error) => {
      console.error(
        `[campaigns] failed to remove account ${accountId} from campaign ${membership.campaignId} during World membership removal cascade`,
        error
      )
    })
  }
}
