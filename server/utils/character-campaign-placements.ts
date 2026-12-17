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
import { endPlacementAtomic, insertPlacementAtomic, movePartyAtomic } from './character-campaign-placement-atomic'
import { asStringOrNull, type DirectusItemResponse, type DirectusListResponse, type DirectusRow } from './directus-row'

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

const PARTY_HISTORY_COLLECTION = 'character_party_placement_history'
const PARTY_HISTORY_FIELDS =
  'id,entity_id,world_id,campaign_id,placement_id,previous_party_id,new_party_id,actor_account_id,reason,created_at'

export type PartyPlacementHistoryRecord = {
  id: string
  entityId: string
  worldId: string
  campaignId: string
  placementId: string
  previousPartyId: string | null
  newPartyId: string | null
  actorAccountId: string
  reason: string
  createdAt: string | null
}

function normalizePartyHistory(row: DirectusRow | null | undefined): PartyPlacementHistoryRecord {
  return {
    id: String(row?.id ?? ''),
    entityId: String(row?.entity_id ?? ''),
    worldId: String(row?.world_id ?? ''),
    campaignId: String(row?.campaign_id ?? ''),
    placementId: String(row?.placement_id ?? ''),
    previousPartyId: row?.previous_party_id ? String(row.previous_party_id) : null,
    newPartyId: row?.new_party_id ? String(row.new_party_id) : null,
    actorAccountId: String(row?.actor_account_id ?? ''),
    reason: String(row?.reason ?? ''),
    createdAt: asStringOrNull(row?.created_at)
  }
}

// Every Party-level transition (entering, moving, leaving) a character
// has ever had, newest first -- distinct from listPlacementHistoryForEntity,
// which is Campaign-level spans. A character's Campaign-level history and
// Party-level history are read separately because they answer different
// questions ("which Campaigns" vs. "which Parties within them").
export async function listPartyHistoryForEntity(entityId: string | number): Promise<PartyPlacementHistoryRecord[]> {
  const res = (await directusServiceRequest(`/items/${PARTY_HISTORY_COLLECTION}`, {
    method: 'GET',
    query: {
      filter: { entity_id: { _eq: Number(entityId) } },
      sort: '-created_at',
      limit: -1,
      fields: PARTY_HISTORY_FIELDS
    }
  })) as DirectusListResponse

  return (Array.isArray(res?.data) ? res.data : []).map(normalizePartyHistory)
}

// Every Party-level transition within a Campaign, across all its
// characters, newest first.
export async function listPartyHistoryForCampaign(campaignId: string): Promise<PartyPlacementHistoryRecord[]> {
  const res = (await directusServiceRequest(`/items/${PARTY_HISTORY_COLLECTION}`, {
    method: 'GET',
    query: {
      filter: { campaign_id: { _eq: campaignId } },
      sort: '-created_at',
      limit: -1,
      fields: PARTY_HISTORY_FIELDS
    }
  })) as DirectusListResponse

  return (Array.isArray(res?.data) ? res.data : []).map(normalizePartyHistory)
}

function normalizePlacement(row: DirectusRow | null | undefined): CharacterCampaignPlacementRecord {
  return {
    id: String(row?.id ?? ''),
    entityId: String(row?.entity_id ?? ''),
    worldId: String(row?.world_id ?? ''),
    campaignId: String(row?.campaign_id ?? ''),
    partyId: row?.party_id ? String(row.party_id) : null,
    status: row?.status === 'ended' ? 'ended' : 'active',
    endedReason: asStringOrNull(row?.ended_reason),
    actorAccountId: String(row?.actor_account_id ?? ''),
    endedByAccountId: row?.ended_by_account_id ? String(row.ended_by_account_id) : null,
    startedAt: asStringOrNull(row?.started_at),
    endedAt: asStringOrNull(row?.ended_at)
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
  const res = (await directusServiceRequest(`/items/entities/${entityId}`, {
    method: 'GET',
    query: { fields: ENTITY_FIELDS }
  }).catch(() => null)) as DirectusItemResponse | null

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
  const res = (await directusServiceRequest(`/items/${PLACEMENTS_COLLECTION}`, {
    method: 'GET',
    query: {
      filter: { _and: [{ entity_id: { _eq: Number(entityId) } }, { status: { _eq: 'active' } }] },
      limit: 1,
      fields: PLACEMENT_FIELDS
    }
  })) as DirectusListResponse

  const rows = Array.isArray(res?.data) ? res.data : []
  return rows[0] ? normalizePlacement(rows[0]) : null
}

export async function listPlacementHistoryForEntity(entityId: string | number): Promise<CharacterCampaignPlacementRecord[]> {
  const res = (await directusServiceRequest(`/items/${PLACEMENTS_COLLECTION}`, {
    method: 'GET',
    query: {
      filter: { entity_id: { _eq: Number(entityId) } },
      sort: '-started_at',
      limit: -1,
      fields: PLACEMENT_FIELDS
    }
  })) as DirectusListResponse

  return (Array.isArray(res?.data) ? res.data : []).map(normalizePlacement)
}

export type CampaignRosterCharacter = CharacterCampaignPlacementRecord & {
  characterTitle: string
  ownerAccountId: string | null
}

// Every EFFECTIVELY active placement in a Campaign, with each character's
// title and current (live) owner attached -- what the Campaign detail
// route's roster (Party sections + Unpartied) renders. This route is also
// readable by an ORDINARY (non-manager) active Campaign member, not just
// a manager (server/api/worlds/[id]/campaigns/[campaignId].get.ts), so
// "the viewer already has world.campaign.manage" cannot be relied on to
// excuse stale rows here -- each row is re-validated through
// getEffectiveCharacterPlacement (the same function every other read path
// uses), which also opportunistically ends/corrects what it finds stale.
// A row revalidation moves to a DIFFERENT Campaign (a concurrent Campaign
// move landed between this query and the per-row check) is excluded from
// THIS roster, not substituted in from the stored (now stale) campaign_id.
export async function listActivePlacementsForCampaign(campaignId: string): Promise<CampaignRosterCharacter[]> {
  const res = (await directusServiceRequest(`/items/${PLACEMENTS_COLLECTION}`, {
    method: 'GET',
    query: {
      filter: { _and: [{ campaign_id: { _eq: campaignId } }, { status: { _eq: 'active' } }] },
      limit: -1,
      fields: PLACEMENT_FIELDS
    }
  })) as DirectusListResponse

  const rows: CharacterCampaignPlacementRecord[] = (Array.isArray(res?.data) ? res.data : []).map(normalizePlacement)

  const characters = await Promise.all(
    rows.map(async (row): Promise<CampaignRosterCharacter | null> => {
      const effective = await getEffectiveCharacterPlacement(row.worldId, row.entityId)
      if (!effective || effective.campaignId !== campaignId) return null

      const character = await loadCharacterForPlacement(row.worldId, row.entityId).catch(() => null)
      return {
        ...effective,
        characterTitle: character?.title ?? '',
        ownerAccountId: character?.ownerAccountId ?? null
      }
    })
  )

  return characters.filter((character): character is CampaignRosterCharacter => character !== null)
}

// Ends a Campaign-level span and, in the SAME transaction, records a
// "leaving the Party" history event using the row's OWN live party_id at
// lock time -- never the caller's possibly-stale `placement` snapshot. A
// single choke point here covers every Campaign-level end path (unassign,
// Campaign archive, member removal, stale revalidation, ownership-change
// cascade) without a change at each call site. Re-ending an already-ended
// row (two cascades racing on the same row) is a safe, silent no-op.
async function endPlacementRow(
  placement: CharacterCampaignPlacementRecord,
  reason: string,
  actorAccountId: string
): Promise<void> {
  const result = await endPlacementAtomic({ placementId: placement.id, reason, actorAccountId })

  if (!result.ok) {
    throw createError({
      statusCode: 500,
      statusMessage: `Failed to end Campaign placement ${placement.id}: ${result.message}`
    })
  }
}

// Live re-validation: a stored active row is only EFFECTIVELY active if
// (a) the character's current owner (read live from `entities`, never
// cached) still holds a CURRENT Campaign membership for that row's
// campaign_id, AND (b) that Campaign itself is still active (not
// archived). (b) closes a real race window: assignCharacterPlacement's
// own "not archived" check and archiveCampaign's cascade
// (endActivePlacementsForCampaign) each read the campaign/active-placement
// list once, at call time -- a concurrent assignment that validates
// BEFORE the archive lands, but whose INSERT completes AFTER the
// cascade's own list read, produces a stored active row for an archived
// Campaign that the cascade never saw and so never ended. Without this
// check, that row would read as "effectively active" forever (archiving a
// Campaign does not touch its memberships, so isActiveCampaignMember alone
// would keep saying yes). Ends the row (best-effort) when the Campaign
// check fails, and returns null either way -- the caller never has to
// know whether this was a fresh end or an already-consistent null.
//
// A stale Party reference is handled separately and more narrowly: an
// archived Party only ever clears party_id on its placements (see
// unpartyActivePlacementsForParty), never ends the Campaign-level span --
// so the equivalent race (assignCharacterPlacement validates a Party
// as not-yet-archived, but its INSERT/PATCH lands after archiveParty's own
// cascade already ran) is corrected the same way here: clear party_id in
// place, do not end the row.
export async function getEffectiveCharacterPlacement(
  worldId: string | number,
  entityId: string | number
): Promise<CharacterCampaignPlacementRecord | null> {
  const placement = await getActivePlacementForEntity(entityId)
  if (!placement) return null

  const character = await loadCharacterForPlacement(worldId, entityId).catch(() => null)
  const ownerAccountId = character?.ownerAccountId ?? null

  const campaign = await getCampaignById(worldId, placement.campaignId).catch(() => null)
  const ownerIsCurrentMember =
    Boolean(ownerAccountId) && campaign !== null && (await isActiveCampaignMember(placement.campaignId, ownerAccountId as string))

  if (ownerIsCurrentMember && campaign?.status === 'active') {
    if (placement.partyId) {
      const party = await getPartyById(worldId, placement.campaignId, placement.partyId).catch(() => null)
      if (!party || party.status === 'archived') {
        // Conditional on the row's party_id still being the SAME stale
        // reference we just read -- if another request already moved this
        // row to a different, currently-valid Party between our read above
        // and this write, `applied` comes back false and that newer
        // assignment is left untouched; we re-read and report the CURRENT
        // truth instead of our now-outdated guess.
        const result = await movePartyAtomic({
          placementId: placement.id,
          expectedPartyId: placement.partyId,
          newPartyId: null,
          actorAccountId: placement.actorAccountId,
          reason: 'stale_revalidation'
        })

        if (!result.ok) {
          console.error(`[character-campaign-placements] failed to clear stale party_id on placement ${placement.id}`, result.message)
          return { ...placement, partyId: null }
        }

        if (!result.applied) {
          return await getActivePlacementForEntity(entityId)
        }

        return { ...placement, partyId: null }
      }
    }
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
    const result = await movePartyAtomic({
      placementId: existing.id,
      newPartyId: partyId,
      actorAccountId,
      reason: partyId ? 'moved_party' : 'unpartied'
    })

    if (!result.ok) {
      throw createError({
        statusCode: 500,
        statusMessage: `Failed to update Campaign placement ${existing.id}: ${result.message}`
      })
    }

    if (!result.applied) {
      throw createError({
        statusCode: 409,
        statusMessage: 'This character\'s Campaign placement changed concurrently -- reload and try again'
      })
    }

    const updated: CharacterCampaignPlacementRecord = { ...existing, partyId }
    return { placement: updated, movedCampaign: false }
  }

  if (existing) {
    await endPlacementRow(existing, 'moved', actorAccountId)
  }

  // The partial unique index (entity_id WHERE status='active') rejects a
  // second concurrent INSERT for the same character -- see
  // create-campaign-placement-unique-index.mjs; insertPlacementAtomic maps
  // Postgres's own unique_violation (23505) on that index to `conflict`.
  const result = await insertPlacementAtomic({
    entityId: Number(character.entityId),
    worldId: Number(character.worldId),
    campaignId: campaign.id,
    partyId,
    actorAccountId
  })

  if (!result.ok) {
    if (result.reason === 'conflict') {
      throw createError({
        statusCode: 409,
        statusMessage: 'This character was just placed into a Campaign by another request -- reload and try again'
      })
    }
    throw createError({
      statusCode: 500,
      statusMessage: `Failed to create Campaign placement: ${result.message}`
    })
  }

  const created: CharacterCampaignPlacementRecord = {
    ...result.placement,
    endedReason: null,
    endedByAccountId: null,
    endedAt: null
  }
  return { placement: created, movedCampaign: Boolean(existing) }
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
  const res = (await directusServiceRequest(`/items/${PLACEMENTS_COLLECTION}`, {
    method: 'GET',
    query: {
      filter: { _and: [{ campaign_id: { _eq: campaignId } }, { status: { _eq: 'active' } }] },
      limit: -1,
      fields: PLACEMENT_FIELDS
    }
  })) as DirectusListResponse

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
  const res = (await directusServiceRequest(`/items/${PLACEMENTS_COLLECTION}`, {
    method: 'GET',
    query: {
      filter: { _and: [{ campaign_id: { _eq: campaignId } }, { status: { _eq: 'active' } }] },
      limit: -1,
      fields: PLACEMENT_FIELDS
    }
  })) as DirectusListResponse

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
// header on why party moves never end a span). `actorAccountId` is the
// Account archiving the Party (threaded from the route handler's
// principal) -- recorded on each resulting "party_archived" history row.
export async function unpartyActivePlacementsForParty(partyId: string, actorAccountId: string): Promise<void> {
  const res = (await directusServiceRequest(`/items/${PLACEMENTS_COLLECTION}`, {
    method: 'GET',
    query: {
      filter: { _and: [{ party_id: { _eq: partyId } }, { status: { _eq: 'active' } }] },
      limit: -1,
      fields: PLACEMENT_FIELDS
    }
  })) as DirectusListResponse

  const rows: CharacterCampaignPlacementRecord[] = (Array.isArray(res?.data) ? res.data : []).map(normalizePlacement)
  for (const row of rows) {
    // Conditional on the row still being in THIS Party -- if a concurrent
    // request already moved it to a different, currently-active Party
    // before this cascade reached it, `applied` comes back false and that
    // newer assignment is left untouched (the row is no longer "in" the
    // Party being archived, so there is nothing for this cascade to do).
    const result = await movePartyAtomic({
      placementId: row.id,
      expectedPartyId: partyId,
      newPartyId: null,
      actorAccountId,
      reason: 'party_archived'
    })

    if (!result.ok) {
      console.error(`[character-campaign-placements] failed to unparty placement ${row.id} for archived party ${partyId}`, result.message)
    }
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
