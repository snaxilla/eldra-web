// Campaigns & Parties foundation -- Character <-> Campaign/Party placement.
// See scripts/directus/create-campaigns-schema.mjs's own header for the
// full schema design (one row per CONTINUOUS Campaign-assignment span;
// party_id mutable in place within an active span; campaign moves always
// end-and-recreate) and create-campaign-placement-unique-index.mjs for the
// partial UNIQUE INDEX this module's writes depend on for concurrency
// safety.
//
// A character may have at most ONE active Campaign assignment, and at
// most ONE active Party within it, at any time -- both facts live on the
// SAME row (campaign_id + party_id together), so holding one row is
// holding both. The partial unique index on `entity_id WHERE status =
// 'active'` is what makes two concurrent assignments for the same
// character provably impossible at the database level, not just unlikely
// under an application-level check-then-write.
//
// READ-SIDE REVALIDATION, ALWAYS. A stored `status: 'active'` row is a
// claim, not a guarantee, that the character's live owner still holds a
// current Campaign membership -- the owner can be reassigned/unassigned
// (character-ownership.ts), or removed from the Campaign roster
// (campaigns.ts's removeCampaignMember), through paths that attempt a
// best-effort cascade cleanup but do not guarantee it succeeds (see each
// cascade hook's own comment). `getEffectiveCharacterPlacement` is the one
// function every READ path (the Campaign detail route, the character
// sheet's own placement display) must call -- it re-derives the real
// answer from the live owner/membership facts every time, and opportunistically
// (best-effort, never blocking the read) ends a row that is stale,
// matching the brief's own instruction: "Always recheck current
// membership/ownership when reading or acting; correctness must not
// depend solely on cleanup succeeding."
import { createError } from 'h3'
import { directusServiceRequest } from './directus'
import { isOwnableCharacterEntityType } from './character-ownership'
import { getCampaignById, isActiveCampaignMember } from './campaigns'
import { getPartyById } from './parties'
import { isDirectusUniqueViolation } from './content-workspace-schema'

export type PlacementStatus = 'active' | 'ended'

export type CharacterCampaignPlacementRecord = {
  id: string
  entityId: string
  worldId: string
  campaignId: string
  partyId: string | null
  status: PlacementStatus
  endedReason: string | null
  actorAccountId: string
  endedByAccountId: string | null
  startedAt: string | null
  endedAt: string | null
}

const PLACEMENTS_COLLECTION = 'character_campaign_placements'
const PLACEMENT_FIELDS =
  'id,entity_id,world_id,campaign_id,party_id,status,ended_reason,actor_account_id,ended_by_account_id,started_at,ended_at'
const ENTITY_FIELDS = 'id,world_id,entity_type,title,owner_account_id'

function normalizePlacement(row: any): CharacterCampaignPlacementRecord {
  return {
    id: String(row?.id ?? ''),
    entityId: String(row?.entity_id ?? ''),
    worldId: String(row?.world_id ?? ''),
    campaignId: String(row?.campaign_id ?? ''),
    partyId: row?.party_id ? String(row.party_id) : null,
    status: row?.status === 'ended' ? 'ended' : 'active',
    endedReason: row?.ended_reason ?? null,
    actorAccountId: String(row?.actor_account_id ?? ''),
    endedByAccountId: row?.ended_by_account_id ? String(row.ended_by_account_id) : null,
    startedAt: row?.started_at ?? null,
    endedAt: row?.ended_at ?? null
  }
}

type CharacterForPlacement = {
  entityId: string
  worldId: string
  entityType: string
  title: string
  ownerAccountId: string | null
}

async function loadCharacterForPlacement(worldId: string | number, entityId: string | number): Promise<CharacterForPlacement> {
  const res: any = await directusServiceRequest(`/items/entities/${entityId}`, {
    method: 'GET',
    query: { fields: ENTITY_FIELDS }
  }).catch(() => null)

  const row = res?.data ?? null
  if (!row || String(row.world_id) !== String(worldId)) {
    throw createError({ statusCode: 404, statusMessage: 'Character not found in this world' })
  }

  if (!isOwnableCharacterEntityType(row.entity_type)) {
    throw createError({
      statusCode: 400,
      statusMessage: `Entity type "${row.entity_type}" is not an ownable character -- Campaign placement applies only to Player Characters`
    })
  }

  return {
    entityId: String(row.id),
    worldId: String(row.world_id),
    entityType: String(row.entity_type),
    title: String(row.title ?? ''),
    ownerAccountId: row.owner_account_id ? String(row.owner_account_id) : null
  }
}

export async function getActivePlacementForEntity(entityId: string | number): Promise<CharacterCampaignPlacementRecord | null> {
  const res: any = await directusServiceRequest(`/items/${PLACEMENTS_COLLECTION}`, {
    method: 'GET',
    query: {
      filter: { _and: [{ entity_id: { _eq: Number(entityId) } }, { status: { _eq: 'active' } }] },
      limit: 1,
      fields: PLACEMENT_FIELDS
    }
  })

  const row = Array.isArray(res?.data) ? res.data[0] : null
  return row ? normalizePlacement(row) : null
}

export async function listPlacementHistoryForEntity(entityId: string | number): Promise<CharacterCampaignPlacementRecord[]> {
  const res: any = await directusServiceRequest(`/items/${PLACEMENTS_COLLECTION}`, {
    method: 'GET',
    query: {
      filter: { entity_id: { _eq: Number(entityId) } },
      sort: '-started_at',
      limit: -1,
      fields: PLACEMENT_FIELDS
    }
  })

  return (Array.isArray(res?.data) ? res.data : []).map(normalizePlacement)
}

export type CampaignRosterCharacter = CharacterCampaignPlacementRecord & {
  characterTitle: string
  ownerAccountId: string | null
}

// Every active placement in a Campaign, with each character's title and
// current (live) owner attached -- what the Campaign detail route's roster
// (Party sections + Unpartied) renders. Does not re-validate each row's
// own ownership/membership consistency (that is getEffectiveCharacterPlacement's
// job, for a SINGLE character's read) -- a manager viewing their own
// Campaign's roster already implies world.campaign.manage, so showing a
// row that cascade cleanup has not yet caught up to is acceptable here,
// as diagnostic information a manager can act on, not a security
// boundary.
export async function listActivePlacementsForCampaign(campaignId: string): Promise<CampaignRosterCharacter[]> {
  const res: any = await directusServiceRequest(`/items/${PLACEMENTS_COLLECTION}`, {
    method: 'GET',
    query: {
      filter: { _and: [{ campaign_id: { _eq: campaignId } }, { status: { _eq: 'active' } }] },
      limit: -1,
      fields: PLACEMENT_FIELDS
    }
  })

  const rows: CharacterCampaignPlacementRecord[] = (Array.isArray(res?.data) ? res.data : []).map(normalizePlacement)

  const characters = await Promise.all(
    rows.map(async (row) => {
      const character = await loadCharacterForPlacement(row.worldId, row.entityId).catch(() => null)
      return {
        ...row,
        characterTitle: character?.title ?? '',
        ownerAccountId: character?.ownerAccountId ?? null
      }
    })
  )

  return characters
}

async function endPlacementRow(
  placement: CharacterCampaignPlacementRecord,
  reason: string,
  actorAccountId: string
): Promise<void> {
  await directusServiceRequest(`/items/${PLACEMENTS_COLLECTION}/${placement.id}`, {
    method: 'PATCH',
    body: {
      status: 'ended',
      ended_reason: reason,
      ended_by_account_id: actorAccountId,
      ended_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    }
  })
}

// Live re-validation: a stored active row is only EFFECTIVELY active if
// the character's current owner (read live from `entities`, never cached)
// still holds a CURRENT Campaign membership for that row's campaign_id.
// Ends the row (best-effort) when it is not, and returns null either way
// -- the caller never has to know whether this was a fresh end or an
// already-consistent null.
export async function getEffectiveCharacterPlacement(
  worldId: string | number,
  entityId: string | number
): Promise<CharacterCampaignPlacementRecord | null> {
  const placement = await getActivePlacementForEntity(entityId)
  if (!placement) return null

  const character = await loadCharacterForPlacement(worldId, entityId).catch(() => null)
  const ownerAccountId = character?.ownerAccountId ?? null

  const stillValid = Boolean(ownerAccountId) && (await isActiveCampaignMember(placement.campaignId, ownerAccountId as string))

  if (stillValid) {
    return placement
  }

  await endPlacementRow(placement, 'stale_revalidation', placement.actorAccountId).catch((error) => {
    console.error(`[character-campaign-placements] failed to end stale placement ${placement.id} during read-time revalidation`, error)
  })
  return null
}

export type AssignPlacementResult = {
  placement: CharacterCampaignPlacementRecord
  movedCampaign: boolean
}

// Assigns (or moves, or re-parties) a character into `campaignId`
// (optionally `partyId` within it). Validates:
//   1. The character exists in this World and is an ownable PC type.
//   2. It has a current owner -- "Reject unowned PCs and explain that
//      ownership must be assigned first."
//   3. The target Campaign belongs to this World and is not archived.
//   4. The owner holds a CURRENT membership in the target Campaign --
//      "An assigned PC must have a current owner who is a current
//      Campaign member."
//   5. If partyId is given, the Party belongs to this Campaign and is not
//      archived.
//
// Same-Campaign re-call (already placed here, only partyId differs) is a
// PARTY move -- the existing row's party_id is updated in place, no new
// row, no ended span. A different-Campaign call explicitly ends the old
// active span and inserts a new one -- "Moving a character between
// Campaigns must explicitly end the old active placement and create the
// new one."
export async function assignCharacterPlacement(
  worldId: string | number,
  entityId: string | number,
  campaignId: string,
  partyId: string | null,
  actorAccountId: string
): Promise<AssignPlacementResult> {
  const character = await loadCharacterForPlacement(worldId, entityId)

  if (!character.ownerAccountId) {
    throw createError({
      statusCode: 400,
      statusMessage: 'This character has no owner -- assign ownership before placing it in a Campaign'
    })
  }

  const campaign = await getCampaignById(worldId, campaignId)
  if (campaign.status === 'archived') {
    throw createError({ statusCode: 400, statusMessage: 'Cannot place a character into an archived Campaign' })
  }

  if (!(await isActiveCampaignMember(campaign.id, character.ownerAccountId))) {
    throw createError({
      statusCode: 400,
      statusMessage: 'This character\'s owner is not a current member of this Campaign -- add them to the Campaign roster first'
    })
  }

  if (partyId) {
    const party = await getPartyById(worldId, campaignId, partyId)
    if (party.status === 'archived') {
      throw createError({ statusCode: 400, statusMessage: 'Cannot place a character into an archived Party' })
    }
  }

  const existing = await getActivePlacementForEntity(character.entityId)

  if (existing && existing.campaignId === campaign.id) {
    const res: any = await directusServiceRequest(`/items/${PLACEMENTS_COLLECTION}/${existing.id}`, {
      method: 'PATCH',
      query: { fields: PLACEMENT_FIELDS },
      body: { party_id: partyId, updated_at: new Date().toISOString() }
    })
    return { placement: normalizePlacement(res?.data ?? { ...existing, partyId }), movedCampaign: false }
  }

  if (existing) {
    await endPlacementRow(existing, 'moved', actorAccountId)
  }

  const now = new Date().toISOString()
  try {
    const res: any = await directusServiceRequest(`/items/${PLACEMENTS_COLLECTION}`, {
      method: 'POST',
      query: { fields: PLACEMENT_FIELDS },
      body: {
        entity_id: Number(character.entityId),
        world_id: Number(character.worldId),
        campaign_id: campaign.id,
        party_id: partyId,
        status: 'active',
        actor_account_id: actorAccountId,
        started_at: now,
        created_at: now,
        updated_at: now
      }
    })
    return { placement: normalizePlacement(res?.data ?? {}), movedCampaign: Boolean(existing) }
  } catch (error) {
    // The partial unique index (entity_id WHERE status='active') rejects a
    // second concurrent INSERT for the same character -- see
    // create-campaign-placement-unique-index.mjs. Confirmed directly
    // against the disposable instance: Postgres's own unique_violation
    // (23505) on that index surfaces through Directus as 400
    // RECORD_NOT_UNIQUE, the exact shape content-workspace-schema.ts's
    // isDirectusUniqueViolation already classifies -- reused here rather
    // than re-deriving a second message-sniffing check.
    if (isDirectusUniqueViolation(error)) {
      throw createError({
        statusCode: 409,
        statusMessage: 'This character was just placed into a Campaign by another request -- reload and try again'
      })
    }
    throw error
  }
}

// `expectedCampaignId`, when given (the Campaign-scoped unassign route
// always passes it), guards against a stale UI acting on a character that
// has since moved to a different Campaign -- 404s rather than silently
// unassigning from the wrong one.
export async function unassignCharacterPlacement(
  worldId: string | number,
  entityId: string | number,
  actorAccountId: string,
  options: { reason?: string; expectedCampaignId?: string } = {}
): Promise<void> {
  await loadCharacterForPlacement(worldId, entityId)
  const existing = await getActivePlacementForEntity(entityId)
  if (!existing) return

  if (options.expectedCampaignId && existing.campaignId !== options.expectedCampaignId) {
    throw createError({ statusCode: 404, statusMessage: 'This character is not currently placed in this Campaign' })
  }

  await endPlacementRow(existing, options.reason ?? 'unassigned', actorAccountId)
}

// Cascade hook for campaigns.ts's archiveCampaign -- ends every active
// placement row for this Campaign, regardless of owner.
export async function endActivePlacementsForCampaign(
  campaignId: string,
  reason: string,
  actorAccountId: string
): Promise<void> {
  const res: any = await directusServiceRequest(`/items/${PLACEMENTS_COLLECTION}`, {
    method: 'GET',
    query: {
      filter: { _and: [{ campaign_id: { _eq: campaignId } }, { status: { _eq: 'active' } }] },
      limit: -1,
      fields: PLACEMENT_FIELDS
    }
  })

  const rows: CharacterCampaignPlacementRecord[] = (Array.isArray(res?.data) ? res.data : []).map(normalizePlacement)
  for (const row of rows) {
    await endPlacementRow(row, reason, actorAccountId).catch((error) => {
      console.error(`[character-campaign-placements] failed to end placement ${row.id} for archived campaign ${campaignId}`, error)
    })
  }
}

// Cascade hook for campaigns.ts's removeCampaignMember -- ends only the
// placements of characters OWNED by the removed Account, within THIS
// Campaign. Characters owned by other members, and this Account's
// placements in other Campaigns, are untouched.
export async function endActivePlacementsForOwnerInCampaign(
  worldId: string | number,
  campaignId: string,
  ownerAccountId: string,
  reason: string,
  actorAccountId: string
): Promise<void> {
  const res: any = await directusServiceRequest(`/items/${PLACEMENTS_COLLECTION}`, {
    method: 'GET',
    query: {
      filter: { _and: [{ campaign_id: { _eq: campaignId } }, { status: { _eq: 'active' } }] },
      limit: -1,
      fields: PLACEMENT_FIELDS
    }
  })

  const rows: CharacterCampaignPlacementRecord[] = (Array.isArray(res?.data) ? res.data : []).map(normalizePlacement)
  for (const row of rows) {
    const character = await loadCharacterForPlacement(worldId, row.entityId).catch(() => null)
    if (character?.ownerAccountId === ownerAccountId) {
      await endPlacementRow(row, reason, actorAccountId).catch((error) => {
        console.error(`[character-campaign-placements] failed to end placement ${row.id} for removed member ${ownerAccountId}`, error)
      })
    }
  }
}

// Cascade hook for parties.ts's archiveParty -- clears party_id on every
// active placement row currently in this Party, WITHOUT ending the row
// (the character's Campaign assignment continues; see this module's own
// header on why party moves never end a span).
export async function unpartyActivePlacementsForParty(partyId: string): Promise<void> {
  const res: any = await directusServiceRequest(`/items/${PLACEMENTS_COLLECTION}`, {
    method: 'GET',
    query: {
      filter: { _and: [{ party_id: { _eq: partyId } }, { status: { _eq: 'active' } }] },
      limit: -1,
      fields: PLACEMENT_FIELDS
    }
  })

  const rows: CharacterCampaignPlacementRecord[] = (Array.isArray(res?.data) ? res.data : []).map(normalizePlacement)
  for (const row of rows) {
    await directusServiceRequest(`/items/${PLACEMENTS_COLLECTION}/${row.id}`, {
      method: 'PATCH',
      body: { party_id: null, updated_at: new Date().toISOString() }
    }).catch((error) => {
      console.error(`[character-campaign-placements] failed to unparty placement ${row.id} for archived party ${partyId}`, error)
    })
  }
}

// Cascade/reconcile hook for character-ownership.ts's assign/unassign --
// "A transfer to another eligible member of the SAME Campaign may preserve
// placement. A transfer outside that Campaign, or unassignment, ends
// active placement." Called AFTER the ownership write itself has already
// succeeded; `newOwnerAccountId` is null for an unassignment.
export async function reconcilePlacementAfterOwnershipChange(
  entityId: string | number,
  newOwnerAccountId: string | null,
  actorAccountId: string
): Promise<void> {
  const existing = await getActivePlacementForEntity(entityId)
  if (!existing) return

  if (newOwnerAccountId && (await isActiveCampaignMember(existing.campaignId, newOwnerAccountId))) {
    // Preserved: the new owner is already an active member of the SAME
    // Campaign this character is placed in.
    return
  }

  await endPlacementRow(existing, 'ownership_transferred', actorAccountId)
}
