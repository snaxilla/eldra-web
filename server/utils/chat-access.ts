// World Chat -- WHO may see a conversation. The one rule both the HTTP
// routes and realtime delivery use (server/utils/chat.ts); there is no
// second copy and nothing here is cached across requests, so a membership,
// ownership, placement or role change takes effect on the next check.
//
// Every audience is made of Eldra Account ids. Rows written before Accounts
// carry a Directus user id, and are translated here for EVERY member, not only
// the caller: two participants must compute the same conversation.
//
//   table  -- current Campaign members, plus the World's Owner/GMs.
//   party  -- current owners of characters actively placed in the Party
//             (derived, never stored), plus explicitly invited Accounts.
//             Owner/GM standing alone grants nothing.
//   direct -- the two named Accounts, while both belong to the World.
//             Owner/GM standing alone grants nothing.
//
// Conversation membership never implies anything about character control.
import { directusServiceRequest } from './directus'
import type { DirectusListResponse } from './directus-row'
import { listActiveCampaignMembershipsForAccount, listCampaignMembers, listCampaignsForWorld, type CampaignRecord } from './campaigns'
import { listPartiesForCampaign, type PartyRecord } from './parties'
import { readActivePlacementsForPartyAtomic } from './character-campaign-placement-atomic'
import { isOwnableCharacterEntityType } from './character-ownership'
import { WORLD_ROLE_CAPABILITIES } from './authorization'
import { listLegacyDirectusUuidSubjectsForAccount, resolveAccountIds } from './eldra-accounts'
import { listPartyGuests } from './chat-store'
import { directConversationKey, parseConversationKey, partyConversationKey, tableConversationKey, type ChatConversationKind } from '../../app/lib/eldra/chat'
import type { WorldMembershipRole } from './world-memberships'

export type ChatViewer = { accountId: string, accountKeys: readonly string[] }

export type ResolvedConversation = {
  key: string
  // Where its messages may be stored: `key`, plus any key a private
  // conversation was saved under with a participant's legacy id.
  storageKeys: readonly string[]
  kind: ChatConversationKind
  campaignId: string | null
  campaignName: string | null
  partyName: string | null
  audience: ReadonlySet<string>
  // Party only: the derived owner-participants and the effective invitees.
  owners: ReadonlySet<string>
  guests: ReadonlySet<string>
  // Party only: stored invitations currently granting nothing, so an
  // owner-participant can still see and withdraw them.
  dormantGuests: ReadonlySet<string>
  // Party only: who an owner-participant may invite.
  eligibleGuests: ReadonlySet<string>
}

export function viewerIn(audience: ReadonlySet<string>, viewer: ChatViewer): boolean {
  return viewer.accountKeys.some(key => audience.has(key))
}

function once<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  let value = cache.get(key)
  if (!value) {
    value = load()
    cache.set(key, value)
  }
  return value
}

// Account id for each stored id; an id naming no Account is kept as it is.
async function toAccountIds(ids: string[]): Promise<string[]> {
  const known = await resolveAccountIds(ids)
  return ids.map(id => known.get(id) ?? id)
}

// One World's membership facts for the lifetime of a single request or
// delivery.
export function createChatDirectory(worldId: string) {
  let worldPromise: Promise<{ roles: Map<string, WorldMembershipRole>, accounts: Set<string> }> | null = null
  let campaignsPromise: Promise<CampaignRecord[]> | null = null
  const memberCache = new Map<string, Promise<Set<string>>>()
  const partyCache = new Map<string, Promise<PartyRecord[]>>()

  function world() {
    worldPromise ??= (async () => {
      const res = await directusServiceRequest('/items/world_memberships', {
        method: 'GET',
        query: { filter: { world_id: { _eq: Number(worldId) } }, limit: -1, fields: 'account_id,role' }
      }) as DirectusListResponse
      const rows = (res?.data ?? []).map(row => ({ id: String(row.account_id), role: row.role as WorldMembershipRole }))
      const known = await resolveAccountIds(rows.map(row => row.id))
      const roles = new Map<string, WorldMembershipRole>()
      for (const row of rows) {
        const accountId = known.get(row.id) ?? row.id
        // A row already keyed by the Account wins over a legacy one.
        if (accountId === row.id || !roles.has(accountId)) roles.set(accountId, row.role)
      }
      return { roles, accounts: new Set(known.values()) }
    })()
    return worldPromise
  }

  async function roles() {
    return (await world()).roles
  }

  async function managers(): Promise<Set<string>> {
    const all = await roles()
    return new Set([...all]
      .filter(([, role]) => WORLD_ROLE_CAPABILITIES[role]?.includes('world.campaign.manage'))
      .map(([accountId]) => accountId))
  }

  function campaigns() {
    campaignsPromise ??= listCampaignsForWorld(worldId)
    return campaignsPromise
  }

  // Active Campaign members who still belong to the World.
  function campaignMembers(campaignId: string) {
    return once(memberCache, campaignId, async () => {
      const [rows, world] = await Promise.all([listCampaignMembers(campaignId, worldId), roles()])
      const ids = await toAccountIds(rows.filter(row => row.status === 'active').map(row => row.accountId))
      return new Set(ids.filter(id => world.has(id)))
    })
  }

  function parties(campaignId: string) {
    return once(partyCache, campaignId, () => listPartiesForCampaign(worldId, campaignId))
  }

  async function partyOwners(campaignId: string, partyId: string): Promise<Set<string>> {
    let placements: Array<{ entity_id?: unknown, campaign_id?: unknown, world_id?: unknown }>
    try {
      placements = await readActivePlacementsForPartyAtomic(partyId) as typeof placements
    } catch (error) {
      // Fail closed: with placements unreadable nobody is an owner-participant.
      console.error('[chat] could not read Party placements', error instanceof Error ? error.name : 'unknown')
      return new Set()
    }
    const entityIds = placements
      .filter(row => String(row.campaign_id) === campaignId && String(row.world_id) === worldId)
      .map(row => Number(row.entity_id))
    if (entityIds.length === 0) return new Set()

    const res = await directusServiceRequest('/items/entities', {
      method: 'GET',
      query: { filter: { id: { _in: entityIds } }, limit: -1, fields: 'id,world_id,entity_type,owner_account_id' }
    }) as DirectusListResponse
    const members = await campaignMembers(campaignId)
    const owners = new Set<string>()
    const owned = (res?.data ?? []).filter(row => String(row.world_id) === worldId && isOwnableCharacterEntityType(row.entity_type))
    for (const owner of await toAccountIds(owned.map(row => String(row.owner_account_id ?? '')))) {
      if (members.has(owner)) owners.add(owner)
    }
    return owners
  }

  async function table(campaign: CampaignRecord): Promise<ResolvedConversation> {
    const audience = new Set([...await campaignMembers(campaign.id), ...await managers()])
    return {
      key: tableConversationKey(campaign.id),
      storageKeys: [tableConversationKey(campaign.id)],
      kind: 'table',
      campaignId: campaign.id,
      campaignName: campaign.name,
      partyName: null,
      audience,
      owners: new Set(),
      guests: new Set(),
      dormantGuests: new Set(),
      eligibleGuests: new Set()
    }
  }

  async function party(campaign: CampaignRecord, record: PartyRecord): Promise<ResolvedConversation> {
    const owners = await partyOwners(campaign.id, record.id)
    const eligibleGuests = new Set([...await campaignMembers(campaign.id), ...await managers()])
    // Without a single owner-participant there is no player conversation for
    // an invitee to be part of.
    const invited = owners.size > 0 ? [...new Set(await toAccountIds(await listPartyGuests(partyConversationKey(record.id))))] : []
    const guests = new Set(invited.filter(id => eligibleGuests.has(id) && !owners.has(id)))
    return {
      key: partyConversationKey(record.id),
      storageKeys: [partyConversationKey(record.id)],
      kind: 'party',
      campaignId: campaign.id,
      campaignName: campaign.name,
      partyName: record.name,
      audience: new Set([...owners, ...guests]),
      owners,
      guests,
      dormantGuests: new Set(invited.filter(id => !eligibleGuests.has(id) && !owners.has(id))),
      eligibleGuests
    }
  }

  async function direct(a: string, b: string): Promise<ResolvedConversation | null> {
    const { roles, accounts } = await world()
    // Both sides must be real Accounts, so that nothing can be "sent" to
    // someone who could never open it.
    const allowed = (id: string) => accounts.has(id) && roles.has(id) && roles.get(id) !== 'observer'
    if (a === b || !allowed(a) || !allowed(b)) return null
    const aliases = async (id: string) => [id, ...await listLegacyDirectusUuidSubjectsForAccount(id)]
    const [first, second] = await Promise.all([aliases(a), aliases(b)])
    const key = directConversationKey(worldId, a, b)
    return {
      key,
      storageKeys: [...new Set([key, ...first.flatMap(x => second.map(y => directConversationKey(worldId, x, y)))])],
      kind: 'direct',
      campaignId: null,
      campaignName: null,
      partyName: null,
      audience: new Set([a, b]),
      owners: new Set(),
      guests: new Set(),
      dormantGuests: new Set(),
      eligibleGuests: new Set()
    }
  }

  // Null for anything that does not exist in this World. Says nothing about
  // the caller: check viewerIn() against the returned audience.
  async function resolve(key: unknown): Promise<ResolvedConversation | null> {
    const ref = parseConversationKey(key)
    if (!ref) return null
    if (ref.kind === 'direct') {
      return ref.worldId === worldId ? direct(...ref.accountIds) : null
    }

    const active = (await campaigns()).filter(campaign => campaign.status === 'active')
    if (ref.kind === 'table') {
      const campaign = active.find(item => item.id === ref.campaignId)
      return campaign ? table(campaign) : null
    }
    for (const campaign of active) {
      const record = (await parties(campaign.id)).find(item => item.id === ref.partyId)
      if (record) return record.status === 'active' ? party(campaign, record) : null
    }
    return null
  }

  // The Table and Party conversations this viewer participates in.
  async function campaignConversations(forViewer: ChatViewer): Promise<ResolvedConversation[]> {
    let active = (await campaigns()).filter(campaign => campaign.status === 'active')
    if (!viewerIn(await managers(), forViewer)) {
      const mine = new Set<string>()
      for (const key of forViewer.accountKeys) {
        for (const row of await listActiveCampaignMembershipsForAccount(worldId, key)) mine.add(row.campaignId)
      }
      active = active.filter(campaign => mine.has(campaign.id))
    }

    const result: ResolvedConversation[] = []
    for (const campaign of active) {
      result.push(await table(campaign))
      for (const record of await parties(campaign.id)) {
        if (record.status === 'active') result.push(await party(campaign, record))
      }
    }
    return result.filter(conversation => viewerIn(conversation.audience, forViewer))
  }

  // The Account-keyed form of a stored private-conversation key.
  async function canonicalDirectKey(key: string): Promise<string | null> {
    const ref = parseConversationKey(key)
    if (ref?.kind !== 'direct') return null
    const [a, b] = await toAccountIds(ref.accountIds)
    return directConversationKey(worldId, a!, b!)
  }

  return { world, roles, resolve, campaignConversations, canonicalDirectKey }
}
