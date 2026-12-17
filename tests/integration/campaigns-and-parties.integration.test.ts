// Real Directus + PostgreSQL integration tests -- Campaigns & Parties
// foundation (World -> Campaigns -> Parties -> Character placement).
//
// Runs against the same DISPOSABLE Directus instance as
// character-ownership-authorization.integration.test.ts (never production,
// never the live dev Directus database) -- see that file's own header for
// the full harness rationale. This file additionally depends on the
// `campaigns`/`campaign_memberships`/`parties`/`character_campaign_placements`
// collections (scripts/directus/create-campaigns-schema.mjs) already being
// provisioned on the instance, AND on the partial unique index
// (scripts/directus/create-campaign-placement-unique-index.mjs --confirm)
// already being applied -- the concurrency test below is meaningless
// without it (a second concurrent INSERT would simply succeed).
//
// Unlike the ownership suite, this file imports the REAL
// `WORLD_ROLE_CAPABILITIES` from authorization.ts directly rather than
// hand-copying a second drift-prone duplicate of it.
//
// REQUIRES, pointing at the disposable instance (same two env vars the
// ownership suite uses):
//   OWNERSHIP_TEST_DIRECTUS_URL   e.g. http://127.0.0.1:18055
//   OWNERSHIP_TEST_DIRECTUS_TOKEN a static admin token on that instance
// Run via `pnpm run test:integration`, never as part of the ordinary
// `pnpm run test`.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { H3Event, createError, getCookie, setCookie } from 'h3'
import { $fetch } from 'ofetch'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { Client, Pool } from 'pg'
import type { Principal } from '../../server/utils/authorization'
import type { WorldMembershipRole } from '../../server/utils/world-memberships'

const DIRECTUS_URL = process.env.OWNERSHIP_TEST_DIRECTUS_URL
const DIRECTUS_TOKEN = process.env.OWNERSHIP_TEST_DIRECTUS_TOKEN
// Required for EVERY placement write in this file (assignCharacterPlacement,
// endPlacementRow, unpartyActivePlacementsForParty, and
// getEffectiveCharacterPlacement's stale-Party-cleanup all now go through
// character-campaign-placement-atomic.ts), not only the dedicated "Atomic
// placement/history persistence" section at the end of this file -- the
// raw Postgres connection string for the `eldra_campaign_placement_writer`
// role (see scripts/directus/create-eldra-campaign-placement-writer-role.mjs)
// against the SAME disposable instance's database.
const CAMPAIGN_PLACEMENT_TEST_DB_URL = process.env.CAMPAIGN_PLACEMENT_TEST_DB_URL

if (!DIRECTUS_URL || !DIRECTUS_TOKEN) {
  throw new Error(
    'OWNERSHIP_TEST_DIRECTUS_URL / OWNERSHIP_TEST_DIRECTUS_TOKEN are not both set -- this is a real ' +
    'integration test against a disposable Directus instance and cannot run without one. See this file\'s own header.'
  )
}

if (!CAMPAIGN_PLACEMENT_TEST_DB_URL) {
  throw new Error(
    'CAMPAIGN_PLACEMENT_TEST_DB_URL is not set -- EVERY placement write in this file now goes through ' +
    'character-campaign-placement-atomic.ts (the eldra_campaign_placement_writer role), not just the ' +
    '"Atomic placement/history persistence" section. See this file\'s own header.'
  )
}

// Injected directly (never via ELDRA_CAMPAIGN_PLACEMENT_DB_URL) so every
// test in this file -- not only the dedicated atomic-persistence section
// below -- can write placements against the disposable instance.
let campaignPlacementTestPool: Pool

process.env.DIRECTUS_URL = DIRECTUS_URL
process.env.DIRECTUS_TOKEN = DIRECTUS_TOKEN

const globalShims = globalThis as unknown as Record<string, unknown>
globalShims.createError = createError
globalShims.getCookie = getCookie
globalShims.setCookie = setCookie
globalShims.$fetch = $fetch
globalShims.useRuntimeConfig = () => ({ public: {}, directusToken: '' })
globalShims.defineEventHandler = <T>(fn: T): T => fn
globalShims.readBody = (await import('h3')).readBody
globalShims.readMultipartFormData = (await import('h3')).readMultipartFormData
globalShims.getRouterParam = (await import('h3')).getRouterParam
globalShims.getQuery = (await import('h3')).getQuery

const { WORLD_ROLE_CAPABILITIES } = await import('../../server/utils/authorization')

// ---------------------------------------------------------------------------
// Admin REST helper -- fixture setup/teardown ONLY, never imported by, or
// reachable from, the modules under test.
// ---------------------------------------------------------------------------
async function admin(path: string, options: RequestInit = {}) {
  const res = await fetch(`${DIRECTUS_URL}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${DIRECTUS_TOKEN}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  })
  const text = await res.text()
  const json = text ? JSON.parse(text) : null
  if (!res.ok) {
    throw new Error(`admin ${options.method || 'GET'} ${path} -> ${res.status}: ${text}`)
  }
  return json
}

function makeEvent(opts: {
  method?: string
  params?: Record<string, string>
  body?: unknown
  principal?: Principal | null
} = {}) {
  const { method = 'GET', params = {}, body, principal = null } = opts
  const req = {
    method,
    url: '/',
    headers: body !== undefined ? { 'content-type': 'application/json' } : {}
  } as unknown as IncomingMessage
  const res = {} as unknown as ServerResponse
  const event = new H3Event(req, res)
  event.context.params = params
  event.context.principal = principal
  if (body !== undefined) (event as unknown as { _requestBody: unknown })._requestBody = body
  return event
}

async function statusOf(fn: () => Promise<unknown>): Promise<number> {
  try {
    await fn()
    return 200
  } catch (err: unknown) {
    const statusCode = (err as { statusCode?: unknown } | null)?.statusCode
    return Number(statusCode) || 500
  }
}

function principalFor(accountId: string, worldRoles: Record<string, WorldMembershipRole>, platformCapabilities: string[] = []): Principal {
  const worldCapabilities = new Map<string, Set<string>>()
  for (const [worldId, role] of Object.entries(worldRoles)) {
    worldCapabilities.set(worldId, new Set(WORLD_ROLE_CAPABILITIES[role] || []))
  }
  return Object.freeze({
    accountId,
    accountLookupKeys: Object.freeze([accountId]),
    platformCapabilities: new Set(platformCapabilities),
    worldCapabilities
  }) as unknown as Principal
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
const RUN_ID = `campaigns-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
const createdWorldIds: number[] = []
const createdAccountIds: string[] = []
const createdEntityIds: number[] = []
const createdMembershipIds: string[] = []
const createdCampaignIds: string[] = []
const createdPartyIds: string[] = []

async function createAccount(label: string) {
  const now = new Date().toISOString()
  const res = await admin('/items/eldra_accounts', {
    method: 'POST',
    body: JSON.stringify({ display_name: `${label} ${RUN_ID}`, status: 'active', created_at: now, updated_at: now })
  })
  const id = String(res.data.id)
  createdAccountIds.push(id)
  return id
}

async function createWorld(name: string) {
  const res = await admin('/items/worlds', {
    method: 'POST',
    body: JSON.stringify({ name: `${name} ${RUN_ID}`, system_key: 'dnd5e', visibility: 'private' })
  })
  const id = Number(res.data.id)
  createdWorldIds.push(id)
  return id
}

async function createMembership(worldId: number, accountId: string, role: string) {
  const now = new Date().toISOString()
  const res = await admin('/items/world_memberships', {
    method: 'POST',
    body: JSON.stringify({ world_id: worldId, account_id: accountId, role, created_at: now, updated_at: now })
  })
  const id = String(res.data.id)
  createdMembershipIds.push(id)
  return id
}

async function createEntity(worldId: number, entityType: string, title: string, ownerAccountId: string | null, visibility = 'world') {
  const res = await admin('/items/entities', {
    method: 'POST',
    body: JSON.stringify({
      world_id: worldId,
      entity_type: entityType,
      title: `${title} ${RUN_ID}`,
      status: 'published',
      visibility,
      owner_account_id: ownerAccountId
    })
  })
  const id = Number(res.data.id)
  createdEntityIds.push(id)
  return id
}

let worldId: number
let otherWorldId: number
let ownerAccount: string
let gmAccount: string
let playerAAccount: string
let playerBAccount: string
let playerCAccount: string
let nonMemberAccount: string

let ownerP: Principal
let gmP: Principal
let playerAP: Principal
let playerBP: Principal
let playerCP: Principal
let nonMemberP: Principal

beforeAll(async () => {
  const { __setCampaignPlacementPoolForTesting } = await import('../../server/utils/character-campaign-placement-atomic')
  campaignPlacementTestPool = new Pool({ connectionString: CAMPAIGN_PLACEMENT_TEST_DB_URL })
  __setCampaignPlacementPoolForTesting(campaignPlacementTestPool)

  worldId = await createWorld('Campaigns Verification')
  otherWorldId = await createWorld('Campaigns Cross-World')

  ownerAccount = await createAccount('Owner')
  gmAccount = await createAccount('GM')
  playerAAccount = await createAccount('Player A')
  playerBAccount = await createAccount('Player B')
  playerCAccount = await createAccount('Player C')
  nonMemberAccount = await createAccount('Non Member')

  await createMembership(worldId, ownerAccount, 'owner')
  await createMembership(worldId, gmAccount, 'gm')
  await createMembership(worldId, playerAAccount, 'player')
  await createMembership(worldId, playerBAccount, 'player')
  await createMembership(worldId, playerCAccount, 'player')
  // nonMemberAccount deliberately gets NO membership row in `worldId`.

  ownerP = principalFor(ownerAccount, { [String(worldId)]: 'owner' })
  gmP = principalFor(gmAccount, { [String(worldId)]: 'gm' })
  playerAP = principalFor(playerAAccount, { [String(worldId)]: 'player' })
  playerBP = principalFor(playerBAccount, { [String(worldId)]: 'player' })
  playerCP = principalFor(playerCAccount, { [String(worldId)]: 'player' })
  nonMemberP = principalFor(nonMemberAccount, {})
}, 60_000)

afterAll(async () => {
  for (const id of createdPartyIds) {
    await admin(`/items/parties/${id}`, { method: 'DELETE' }).catch(() => {})
  }
  for (const id of createdCampaignIds) {
    await admin(`/items/campaign_memberships?filter[campaign_id][_eq]=${id}&fields=id`)
      .then(async (rows) => {
        for (const row of rows?.data ?? []) {
          await admin(`/items/campaign_memberships/${row.id}`, { method: 'DELETE' }).catch(() => {})
        }
      })
      .catch(() => {})
    await admin(`/items/character_campaign_placements?filter[campaign_id][_eq]=${id}&fields=id`)
      .then(async (rows) => {
        for (const row of rows?.data ?? []) {
          await admin(`/items/character_campaign_placements/${row.id}`, { method: 'DELETE' }).catch(() => {})
        }
      })
      .catch(() => {})
    await admin(`/items/campaigns/${id}`, { method: 'DELETE' }).catch(() => {})
  }
  for (const id of createdMembershipIds) {
    await admin(`/items/world_memberships/${id}`, { method: 'DELETE' }).catch(() => {})
  }
  for (const id of createdEntityIds) {
    await admin(`/items/entities/${id}`, { method: 'DELETE' }).catch(() => {})
  }
  for (const id of createdAccountIds) {
    await admin(`/items/eldra_accounts/${id}`, { method: 'DELETE' }).catch(() => {})
  }
  for (const id of createdWorldIds) {
    await admin(`/items/worlds/${id}`, { method: 'DELETE' }).catch(() => {})
  }
  // entity_ownership_changes / character_campaign_placements history rows
  // this run wrote are intentionally left in place -- append-only audit
  // history by design, inert orphans once this run's World/entity ids are
  // gone, exactly like any other deleted-character's history today.

  const { __closeCampaignPlacementPoolForTesting } = await import('../../server/utils/character-campaign-placement-atomic')
  await __closeCampaignPlacementPoolForTesting()
}, 60_000)

// ===========================================================================
// 1. Campaign CRUD & manager-only write authorization
// ===========================================================================
describe('Campaign create/list authorization', () => {
  it('Owner/GM can create a Campaign; Player/non-member cannot', async () => {
    const createMod = await import('../../server/api/worlds/[id]/campaigns/index.post.ts')
    const asOwner = makeEvent({ method: 'POST', params: { id: String(worldId) }, body: { name: 'Owner Campaign' }, principal: ownerP })
    const result = (await createMod.default(asOwner)) as { campaign: { id: string } }
    expect(result.campaign.id).toBeTruthy()
    createdCampaignIds.push(result.campaign.id)

    const asGm = makeEvent({ method: 'POST', params: { id: String(worldId) }, body: { name: 'GM Campaign' }, principal: gmP })
    const gmResult = (await createMod.default(asGm)) as { campaign: { id: string } }
    expect(gmResult.campaign.id).toBeTruthy()
    createdCampaignIds.push(gmResult.campaign.id)

    const asPlayer = makeEvent({ method: 'POST', params: { id: String(worldId) }, body: { name: 'Nope' }, principal: playerAP })
    expect(await statusOf(() => createMod.default(asPlayer))).toBe(403)

    const asNonMember = makeEvent({ method: 'POST', params: { id: String(worldId) }, body: { name: 'Nope' }, principal: nonMemberP })
    expect(await statusOf(() => createMod.default(asNonMember))).toBe(403)

    const asAnonymous = makeEvent({ method: 'POST', params: { id: String(worldId) }, body: { name: 'Nope' }, principal: null })
    expect(await statusOf(() => createMod.default(asAnonymous))).toBe(401)
  })

  it('two Campaigns with the same name in the same World both succeed with distinct ids', async () => {
    const { createCampaign } = await import('../../server/utils/campaigns')
    const a = await createCampaign(worldId, { name: 'Twin Name' }, ownerAccount)
    const b = await createCampaign(worldId, { name: 'Twin Name' }, ownerAccount)
    createdCampaignIds.push(a.id, b.id)
    expect(a.id).not.toBe(b.id)
    expect(a.name).toBe(b.name)
  })

  it('list: manager sees every Campaign, a non-manager member sees only their own', async () => {
    const { createCampaign, addCampaignMember } = await import('../../server/utils/campaigns')
    const visibleToA = await createCampaign(worldId, { name: 'Visible To A' }, ownerAccount)
    const notVisibleToA = await createCampaign(worldId, { name: 'Not Visible To A' }, ownerAccount)
    createdCampaignIds.push(visibleToA.id, notVisibleToA.id)
    await addCampaignMember(worldId, visibleToA.id, playerAAccount)

    const listMod = await import('../../server/api/worlds/[id]/campaigns/index.get.ts')

    const asOwner = makeEvent({ method: 'GET', params: { id: String(worldId) }, principal: ownerP })
    const ownerResult = (await listMod.default(asOwner)) as { campaigns: { id: string }[], isManager: boolean }
    expect(ownerResult.isManager).toBe(true)
    expect(ownerResult.campaigns.some((c) => c.id === visibleToA.id)).toBe(true)
    expect(ownerResult.campaigns.some((c) => c.id === notVisibleToA.id)).toBe(true)

    const asPlayerA = makeEvent({ method: 'GET', params: { id: String(worldId) }, principal: playerAP })
    const playerAResult = (await listMod.default(asPlayerA)) as { campaigns: { id: string }[], isManager: boolean }
    expect(playerAResult.isManager).toBe(false)
    expect(playerAResult.campaigns.some((c) => c.id === visibleToA.id)).toBe(true)
    expect(playerAResult.campaigns.some((c) => c.id === notVisibleToA.id)).toBe(false)

    // nonMemberP holds no World membership at all, so it has no
    // `world.read` either -- the list route 403s before it ever reaches
    // Campaign-membership scoping, same as every other World-scoped route.
    const asNonMember = makeEvent({ method: 'GET', params: { id: String(worldId) }, principal: nonMemberP })
    expect(await statusOf(() => listMod.default(asNonMember))).toBe(403)

    // A real World member with no Campaign membership of their own (playerC
    // holds world.read but joined none of the Campaigns created in this
    // test) is the actual "my Campaigns is empty" case.
    const asPlayerCWithNoCampaigns = makeEvent({ method: 'GET', params: { id: String(worldId) }, principal: playerCP })
    const playerCResult = (await listMod.default(asPlayerCWithNoCampaigns)) as { campaigns: unknown[], isManager: boolean }
    expect(playerCResult.isManager).toBe(false)
    expect(playerCResult.campaigns).toEqual([])
  })
})

// ===========================================================================
// 2. Campaign detail read access, cross-World rejection, hidden-character
//    roster protection
// ===========================================================================
describe('Campaign detail read access', () => {
  let campaignId: string
  let pcOwnedByA: number
  let privatePcOwnedByB: number

  beforeAll(async () => {
    const { createCampaign, addCampaignMember } = await import('../../server/utils/campaigns')
    const { assignCharacterPlacement } = await import('../../server/utils/character-campaign-placements')

    const campaign = await createCampaign(worldId, { name: 'Detail Access Campaign' }, ownerAccount)
    campaignId = campaign.id
    createdCampaignIds.push(campaignId)

    await addCampaignMember(worldId, campaignId, playerAAccount)
    await addCampaignMember(worldId, campaignId, playerBAccount)

    pcOwnedByA = await createEntity(worldId, 'pc', 'Detail PC Owned By A', playerAAccount)
    privatePcOwnedByB = await createEntity(worldId, 'pc', 'Detail Private PC Owned By B', playerBAccount, 'private')

    await assignCharacterPlacement(worldId, pcOwnedByA, campaignId, null, ownerAccount)
    await assignCharacterPlacement(worldId, privatePcOwnedByB, campaignId, null, ownerAccount)
  }, 30_000)

  it('manager and an active member can view; a non-member gets 404 (never 403)', async () => {
    const getMod = await import('../../server/api/worlds/[id]/campaigns/[campaignId].get.ts')

    const asOwner = makeEvent({ method: 'GET', params: { id: String(worldId), campaignId }, principal: ownerP })
    expect(await statusOf(() => getMod.default(asOwner))).toBe(200)

    const asMember = makeEvent({ method: 'GET', params: { id: String(worldId), campaignId }, principal: playerAP })
    expect(await statusOf(() => getMod.default(asMember))).toBe(200)

    const asNonMember = makeEvent({ method: 'GET', params: { id: String(worldId), campaignId }, principal: playerCP })
    expect(await statusOf(() => getMod.default(asNonMember))).toBe(404)
  })

  it('a non-manager member does not see a teammate\'s private PC in the roster; manager and the owner themself do', async () => {
    const getMod = await import('../../server/api/worlds/[id]/campaigns/[campaignId].get.ts')

    const asMemberA = makeEvent({ method: 'GET', params: { id: String(worldId), campaignId }, principal: playerAP })
    const resultA = (await getMod.default(asMemberA)) as { characters: { entityId: string }[] }
    expect(resultA.characters.some((c) => c.entityId === String(privatePcOwnedByB))).toBe(false)
    expect(resultA.characters.some((c) => c.entityId === String(pcOwnedByA))).toBe(true)

    const asOwningMemberB = makeEvent({ method: 'GET', params: { id: String(worldId), campaignId }, principal: playerBP })
    const resultB = (await getMod.default(asOwningMemberB)) as { characters: { entityId: string }[] }
    expect(resultB.characters.some((c) => c.entityId === String(privatePcOwnedByB))).toBe(true)

    const asManager = makeEvent({ method: 'GET', params: { id: String(worldId), campaignId }, principal: ownerP })
    const resultManager = (await getMod.default(asManager)) as { characters: { entityId: string }[] }
    expect(resultManager.characters.some((c) => c.entityId === String(privatePcOwnedByB))).toBe(true)
  })

  it('a Campaign in another World is rejected (not found) when queried under the wrong World id', async () => {
    const { getCampaignById } = await import('../../server/utils/campaigns')
    await expect(getCampaignById(otherWorldId, campaignId)).rejects.toMatchObject({ statusCode: 404 })
    await expect(getCampaignById(worldId, campaignId)).resolves.toMatchObject({ id: campaignId })
  })
})

// ===========================================================================
// 3. Member management: write denial, World-membership prerequisite,
//    removal cascade scoped to only that member's own characters
// ===========================================================================
describe('Campaign member management', () => {
  let campaignId: string

  beforeAll(async () => {
    const { createCampaign } = await import('../../server/utils/campaigns')
    const campaign = await createCampaign(worldId, { name: 'Member Mgmt Campaign' }, ownerAccount)
    campaignId = campaign.id
    createdCampaignIds.push(campaignId)
  }, 30_000)

  it('non-manager cannot add/remove members', async () => {
    const addMod = await import('../../server/api/worlds/[id]/campaigns/[campaignId]/members.post.ts')
    const removeMod = await import('../../server/api/worlds/[id]/campaigns/[campaignId]/members/[accountId].delete.ts')

    const asPlayer = makeEvent({
      method: 'POST', params: { id: String(worldId), campaignId }, body: { accountId: playerAAccount }, principal: playerAP
    })
    expect(await statusOf(() => addMod.default(asPlayer))).toBe(403)

    const asPlayerRemove = makeEvent({
      method: 'DELETE', params: { id: String(worldId), campaignId, accountId: playerAAccount }, principal: playerAP
    })
    expect(await statusOf(() => removeMod.default(asPlayerRemove))).toBe(403)
  })

  it('adding an Account with no World membership is rejected', async () => {
    const { addCampaignMember } = await import('../../server/utils/campaigns')
    await expect(addCampaignMember(worldId, campaignId, nonMemberAccount)).rejects.toMatchObject({ statusCode: 400 })
  })

  it('removing a member ends only THEIR owned characters\' placements in this Campaign, leaving others untouched', async () => {
    const { addCampaignMember, removeCampaignMember } = await import('../../server/utils/campaigns')
    const { assignCharacterPlacement, getActivePlacementForEntity } = await import('../../server/utils/character-campaign-placements')

    await addCampaignMember(worldId, campaignId, playerAAccount)
    await addCampaignMember(worldId, campaignId, playerBAccount)

    const pcA = await createEntity(worldId, 'pc', 'Removal PC A', playerAAccount)
    const pcB = await createEntity(worldId, 'pc', 'Removal PC B', playerBAccount)

    await assignCharacterPlacement(worldId, pcA, campaignId, null, ownerAccount)
    await assignCharacterPlacement(worldId, pcB, campaignId, null, ownerAccount)

    await removeCampaignMember(worldId, campaignId, playerAAccount, ownerAccount)

    expect(await getActivePlacementForEntity(pcA)).toBeNull()
    expect(await getActivePlacementForEntity(pcB)).not.toBeNull()
  })

  it('removing an Account that is not a current member 404s', async () => {
    const { removeCampaignMember } = await import('../../server/utils/campaigns')
    await expect(removeCampaignMember(worldId, campaignId, nonMemberAccount, ownerAccount)).rejects.toMatchObject({ statusCode: 404 })
  })
})

// ===========================================================================
// 4. Parties: cross-Campaign rejection, same-name records, archive moves
//    characters to Unpartied without ending their Campaign placement
// ===========================================================================
describe('Parties', () => {
  let campaignOneId: string
  let campaignTwoId: string

  beforeAll(async () => {
    const { createCampaign, addCampaignMember } = await import('../../server/utils/campaigns')
    const campaignOne = await createCampaign(worldId, { name: 'Party Campaign One' }, ownerAccount)
    const campaignTwo = await createCampaign(worldId, { name: 'Party Campaign Two' }, ownerAccount)
    campaignOneId = campaignOne.id
    campaignTwoId = campaignTwo.id
    createdCampaignIds.push(campaignOneId, campaignTwoId)
    await addCampaignMember(worldId, campaignOneId, playerAAccount)
  }, 30_000)

  it('two Parties with the same name in the same Campaign both succeed with distinct ids', async () => {
    const { createParty } = await import('../../server/utils/parties')
    const a = await createParty(worldId, campaignOneId, { name: 'The Party' })
    const b = await createParty(worldId, campaignOneId, { name: 'The Party' })
    createdPartyIds.push(a.id, b.id)
    expect(a.id).not.toBe(b.id)
  })

  it('a Party from a different Campaign is rejected as not found', async () => {
    const { createParty, getPartyById } = await import('../../server/utils/parties')
    const party = await createParty(worldId, campaignOneId, { name: 'Campaign One Only Party' })
    createdPartyIds.push(party.id)
    await expect(getPartyById(worldId, campaignTwoId, party.id)).rejects.toMatchObject({ statusCode: 404 })
    await expect(getPartyById(worldId, campaignOneId, party.id)).resolves.toMatchObject({ id: party.id })
  })

  it('archiving a Party unparties its characters without ending their Campaign placement', async () => {
    const { createParty, archiveParty } = await import('../../server/utils/parties')
    const { assignCharacterPlacement, getActivePlacementForEntity } = await import('../../server/utils/character-campaign-placements')

    const party = await createParty(worldId, campaignOneId, { name: 'Soon Archived' })
    createdPartyIds.push(party.id)

    const pc = await createEntity(worldId, 'pc', 'Partied PC', playerAAccount)
    await assignCharacterPlacement(worldId, pc, campaignOneId, party.id, ownerAccount)

    await archiveParty(worldId, campaignOneId, party.id, ownerAccount)

    const placement = await getActivePlacementForEntity(pc)
    expect(placement).not.toBeNull()
    expect(placement?.status).toBe('active')
    expect(placement?.partyId).toBeNull()
  })

  it('a Party move within the same Campaign updates in place (no new row, no ended span)', async () => {
    const { createParty } = await import('../../server/utils/parties')
    const { assignCharacterPlacement, getActivePlacementForEntity, listPlacementHistoryForEntity } = await import('../../server/utils/character-campaign-placements')

    const partyOne = await createParty(worldId, campaignOneId, { name: 'Move Party One' })
    const partyTwo = await createParty(worldId, campaignOneId, { name: 'Move Party Two' })
    createdPartyIds.push(partyOne.id, partyTwo.id)

    const pc = await createEntity(worldId, 'pc', 'Party Moving PC', playerAAccount)
    const first = await assignCharacterPlacement(worldId, pc, campaignOneId, partyOne.id, ownerAccount)
    const second = await assignCharacterPlacement(worldId, pc, campaignOneId, partyTwo.id, ownerAccount)

    expect(second.placement.id).toBe(first.placement.id)
    expect(second.movedCampaign).toBe(false)

    const active = await getActivePlacementForEntity(pc)
    expect(active?.partyId).toBe(partyTwo.id)

    const history = await listPlacementHistoryForEntity(pc)
    expect(history.filter((h) => h.status === 'active')).toHaveLength(1)
  })

  it('Party history records entering, moving, and leaving a Party -- a retried identical move writes no duplicate row', async () => {
    const { createParty } = await import('../../server/utils/parties')
    const { assignCharacterPlacement, listPartyHistoryForEntity } = await import('../../server/utils/character-campaign-placements')

    const partyOne = await createParty(worldId, campaignOneId, { name: 'History Party One' })
    const partyTwo = await createParty(worldId, campaignOneId, { name: 'History Party Two' })
    createdPartyIds.push(partyOne.id, partyTwo.id)

    const pc = await createEntity(worldId, 'pc', 'Party History PC', playerAAccount)

    // Enter partyOne.
    await assignCharacterPlacement(worldId, pc, campaignOneId, partyOne.id, ownerAccount)
    // Retry the exact same assignment (no actual change) -- must not add a
    // second "entering" row.
    await assignCharacterPlacement(worldId, pc, campaignOneId, partyOne.id, ownerAccount)
    // Move to partyTwo.
    await assignCharacterPlacement(worldId, pc, campaignOneId, partyTwo.id, ownerAccount)
    // Leave to Unpartied.
    await assignCharacterPlacement(worldId, pc, campaignOneId, null, ownerAccount)

    const history = await listPartyHistoryForEntity(pc)
    // Newest first: leaving partyTwo, moving partyOne -> partyTwo, entering partyOne.
    expect(history).toHaveLength(3)

    expect(history[0]).toMatchObject({ previousPartyId: partyTwo.id, newPartyId: null, reason: 'unpartied' })
    expect(history[1]).toMatchObject({ previousPartyId: partyOne.id, newPartyId: partyTwo.id, reason: 'moved_party' })
    expect(history[2]).toMatchObject({ previousPartyId: null, newPartyId: partyOne.id, reason: 'assigned' })

    for (const row of history) {
      expect(row.entityId).toBe(String(pc))
      expect(row.campaignId).toBe(campaignOneId)
      expect(row.actorAccountId).toBe(ownerAccount)
      expect(row.createdAt).not.toBeNull()
    }
  })

  it('ending a Campaign placement while in a Party also logs a leaving-the-Party event', async () => {
    const { createParty } = await import('../../server/utils/parties')
    const { assignCharacterPlacement, unassignCharacterPlacement, listPartyHistoryForEntity } = await import(
      '../../server/utils/character-campaign-placements'
    )

    const party = await createParty(worldId, campaignOneId, { name: 'Unassign While Partied' })
    createdPartyIds.push(party.id)

    const pc = await createEntity(worldId, 'pc', 'Unassign While Partied PC', playerAAccount)
    await assignCharacterPlacement(worldId, pc, campaignOneId, party.id, ownerAccount)
    await unassignCharacterPlacement(worldId, pc, ownerAccount)

    const history = await listPartyHistoryForEntity(pc)
    expect(history[0]).toMatchObject({ previousPartyId: party.id, newPartyId: null, reason: 'unassigned' })
  })

  it('archiving a Party records a party_archived leaving-event for every character it moves to Unpartied', async () => {
    const { createParty, archiveParty } = await import('../../server/utils/parties')
    const { addCampaignMember } = await import('../../server/utils/campaigns')
    const { assignCharacterPlacement, listPartyHistoryForEntity } = await import('../../server/utils/character-campaign-placements')

    const party = await createParty(worldId, campaignOneId, { name: 'Archived With Members' })
    createdPartyIds.push(party.id)

    const pcOne = await createEntity(worldId, 'pc', 'Archived Party Member One', playerAAccount)
    const pcTwo = await createEntity(worldId, 'pc', 'Archived Party Member Two', playerBAccount)
    await addCampaignMember(worldId, campaignOneId, playerBAccount)
    await assignCharacterPlacement(worldId, pcOne, campaignOneId, party.id, ownerAccount)
    await assignCharacterPlacement(worldId, pcTwo, campaignOneId, party.id, ownerAccount)

    await archiveParty(worldId, campaignOneId, party.id, gmAccount)

    for (const pc of [pcOne, pcTwo]) {
      const history = await listPartyHistoryForEntity(pc)
      expect(history[0]).toMatchObject({
        previousPartyId: party.id,
        newPartyId: null,
        reason: 'party_archived',
        actorAccountId: gmAccount
      })
    }
  })
})

// ===========================================================================
// 5. Placement: ownership prerequisite, Campaign-membership prerequisite,
//    explicit Campaign moves end-and-recreate (retained history),
//    duplicate/retried requests stay idempotent, unassign guard
// ===========================================================================
describe('Character Campaign placement', () => {
  let campaignOneId: string
  let campaignTwoId: string

  beforeAll(async () => {
    const { createCampaign, addCampaignMember } = await import('../../server/utils/campaigns')
    const campaignOne = await createCampaign(worldId, { name: 'Placement Campaign One' }, ownerAccount)
    const campaignTwo = await createCampaign(worldId, { name: 'Placement Campaign Two' }, ownerAccount)
    campaignOneId = campaignOne.id
    campaignTwoId = campaignTwo.id
    createdCampaignIds.push(campaignOneId, campaignTwoId)
    await addCampaignMember(worldId, campaignOneId, playerAAccount)
    await addCampaignMember(worldId, campaignTwoId, playerAAccount)
  }, 30_000)

  it('rejects an unowned PC, explaining ownership must be assigned first', async () => {
    const { assignCharacterPlacement } = await import('../../server/utils/character-campaign-placements')
    const unownedPc = await createEntity(worldId, 'pc', 'Unowned PC', null)
    await expect(assignCharacterPlacement(worldId, unownedPc, campaignOneId, null, ownerAccount)).rejects.toMatchObject({ statusCode: 400 })
  })

  it('rejects placement when the owner is not a current Campaign member', async () => {
    const { assignCharacterPlacement } = await import('../../server/utils/character-campaign-placements')
    const pc = await createEntity(worldId, 'pc', 'Owner Not A Member PC', playerBAccount)
    await expect(assignCharacterPlacement(worldId, pc, campaignOneId, null, ownerAccount)).rejects.toMatchObject({ statusCode: 400 })
  })

  it('rejects an entity type that is not an ownable character', async () => {
    const { assignCharacterPlacement } = await import('../../server/utils/character-campaign-placements')
    const npc = await createEntity(worldId, 'npc', 'Not A PC', null)
    await expect(assignCharacterPlacement(worldId, npc, campaignOneId, null, ownerAccount)).rejects.toMatchObject({ statusCode: 400 })
  })

  it('an explicit move between Campaigns ends the old span and creates a new one, with full history retained', async () => {
    const { assignCharacterPlacement, listPlacementHistoryForEntity } = await import('../../server/utils/character-campaign-placements')
    const pc = await createEntity(worldId, 'pc', 'Moving PC', playerAAccount)

    const first = await assignCharacterPlacement(worldId, pc, campaignOneId, null, ownerAccount)
    const second = await assignCharacterPlacement(worldId, pc, campaignTwoId, null, ownerAccount)

    expect(second.movedCampaign).toBe(true)
    expect(second.placement.id).not.toBe(first.placement.id)

    const history = await listPlacementHistoryForEntity(pc)
    expect(history).toHaveLength(2)
    const ended = history.find((h) => h.id === first.placement.id)
    expect(ended?.status).toBe('ended')
    expect(ended?.endedReason).toBe('moved')
    const active = history.find((h) => h.id === second.placement.id)
    expect(active?.status).toBe('active')
    expect(active?.campaignId).toBe(campaignTwoId)
  })

  it('a duplicate/retried assign into the same Campaign+Party is idempotent (one active row)', async () => {
    const { assignCharacterPlacement, listPlacementHistoryForEntity } = await import('../../server/utils/character-campaign-placements')
    const pc = await createEntity(worldId, 'pc', 'Idempotent Assign PC', playerAAccount)

    await assignCharacterPlacement(worldId, pc, campaignOneId, null, ownerAccount)
    await assignCharacterPlacement(worldId, pc, campaignOneId, null, ownerAccount)
    await assignCharacterPlacement(worldId, pc, campaignOneId, null, ownerAccount)

    const history = await listPlacementHistoryForEntity(pc)
    expect(history.filter((h) => h.status === 'active')).toHaveLength(1)
  })

  it('unassign ends the active span; a stale expectedCampaignId 404s instead of unassigning the wrong one', async () => {
    const { assignCharacterPlacement, unassignCharacterPlacement, getActivePlacementForEntity } = await import('../../server/utils/character-campaign-placements')
    const pc = await createEntity(worldId, 'pc', 'Unassign PC', playerAAccount)
    await assignCharacterPlacement(worldId, pc, campaignOneId, null, ownerAccount)

    await expect(
      unassignCharacterPlacement(worldId, pc, ownerAccount, { expectedCampaignId: campaignTwoId })
    ).rejects.toMatchObject({ statusCode: 404 })

    await unassignCharacterPlacement(worldId, pc, ownerAccount, { expectedCampaignId: campaignOneId })
    expect(await getActivePlacementForEntity(pc)).toBeNull()

    // A second unassign of an already-unplaced character is a no-op, not an error.
    await expect(unassignCharacterPlacement(worldId, pc, ownerAccount)).resolves.toBeUndefined()
  })

  it('non-manager cannot assign or unassign via the route', async () => {
    const putMod = await import('../../server/api/worlds/[id]/campaigns/[campaignId]/characters/[characterId]/placement.put.ts')
    const deleteMod = await import('../../server/api/worlds/[id]/campaigns/[campaignId]/characters/[characterId]/placement.delete.ts')
    const pc = await createEntity(worldId, 'pc', 'Route Denied PC', playerAAccount)

    const putEvent = makeEvent({
      method: 'PUT',
      params: { id: String(worldId), campaignId: campaignOneId, characterId: String(pc) },
      body: { partyId: null },
      principal: playerAP
    })
    expect(await statusOf(() => putMod.default(putEvent))).toBe(403)

    const deleteEvent = makeEvent({
      method: 'DELETE',
      params: { id: String(worldId), campaignId: campaignOneId, characterId: String(pc) },
      principal: playerAP
    })
    expect(await statusOf(() => deleteMod.default(deleteEvent))).toBe(403)
  })

  it('single active placement is enforced under concurrent requests (real unique index)', async () => {
    const { assignCharacterPlacement, getActivePlacementForEntity } = await import('../../server/utils/character-campaign-placements')
    const pc = await createEntity(worldId, 'pc', 'Concurrent Placement PC', playerAAccount)

    // insertPlacementAtomic's own Postgres transaction now commits a new
    // row fast enough that a bare Promise.allSettled race is no longer
    // reliably won by BOTH concurrent requests' own pre-insert "existing
    // placement?" check landing before either one's INSERT -- one call can
    // legitimately see the other's already-committed row and take the
    // (equally valid) "move" branch instead of colliding at the index at
    // all. Gate the FIRST INSERT for THIS entity so the second call's own
    // existing-check is guaranteed to run (and see null) BEFORE the first
    // one's INSERT is even sent, forcing the two inserts to genuinely
    // collide at the database level -- the exact interleaving this test
    // means to prove, deterministically rather than by timing luck.
    let releaseInsert!: () => void
    const insertGate = new Promise<void>((resolve) => { releaseInsert = resolve })
    let gated = false

    const originalQuery = Client.prototype.query
    const spy = vi.spyOn(Client.prototype, 'query').mockImplementation(function (this: unknown, ...args: unknown[]) {
      const sql = String(args[0] ?? '')
      const params = (args[1] ?? []) as unknown[]
      if (!gated && sql.includes('INSERT INTO character_campaign_placements') && params[1] === Number(pc)) {
        gated = true
        return insertGate.then(() => (originalQuery as (...a: unknown[]) => unknown).apply(this, args))
      }
      return (originalQuery as (...a: unknown[]) => unknown).apply(this, args)
    })

    let results: PromiseSettledResult<unknown>[]
    try {
      const firstPromise = assignCharacterPlacement(worldId, pc, campaignOneId, null, ownerAccount)

      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(gated).toBe(true)

      // Runs to completion -- including its own INSERT -- entirely while
      // the first call's INSERT is still held open.
      const secondPromise = assignCharacterPlacement(worldId, pc, campaignTwoId, null, ownerAccount)
      await new Promise((resolve) => setTimeout(resolve, 150))

      releaseInsert()
      results = await Promise.allSettled([firstPromise, secondPromise])
    } finally {
      spy.mockRestore()
    }

    const fulfilled = results.filter((r) => r.status === 'fulfilled')
    const rejected = results.filter((r) => r.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({ statusCode: 409 })

    const active = await getActivePlacementForEntity(pc)
    expect(active).not.toBeNull()
    expect([campaignOneId, campaignTwoId]).toContain(active?.campaignId)
  }, 30_000)
})

// ===========================================================================
// 6. Ownership transfer / unassignment cascade, World-membership-removal
//    cascade, and read-time revalidation (correctness does not depend on
//    cleanup succeeding)
// ===========================================================================
describe('Ownership and World-membership cascades', () => {
  let campaignId: string

  beforeAll(async () => {
    const { createCampaign, addCampaignMember } = await import('../../server/utils/campaigns')
    const campaign = await createCampaign(worldId, { name: 'Cascade Campaign' }, ownerAccount)
    campaignId = campaign.id
    createdCampaignIds.push(campaignId)
    await addCampaignMember(worldId, campaignId, playerAAccount)
    await addCampaignMember(worldId, campaignId, playerBAccount)
    // playerC deliberately NOT a member of this Campaign, for the
    // "transfer outside the Campaign ends placement" case below.
  }, 30_000)

  it('a transfer to another eligible member of the SAME Campaign preserves placement', async () => {
    const { assignCharacterOwner } = await import('../../server/utils/character-ownership')
    const { assignCharacterPlacement, getActivePlacementForEntity } = await import('../../server/utils/character-campaign-placements')

    const pc = await createEntity(worldId, 'pc', 'Preserved Transfer PC', playerAAccount)
    await assignCharacterPlacement(worldId, pc, campaignId, null, ownerAccount)

    await assignCharacterOwner(worldId, pc, playerBAccount, ownerAccount)

    const placement = await getActivePlacementForEntity(pc)
    expect(placement).not.toBeNull()
    expect(placement?.status).toBe('active')
    expect(placement?.campaignId).toBe(campaignId)
  })

  it('a transfer OUTSIDE the Campaign ends active placement', async () => {
    const { assignCharacterOwner } = await import('../../server/utils/character-ownership')
    const { assignCharacterPlacement, getActivePlacementForEntity } = await import('../../server/utils/character-campaign-placements')

    const pc = await createEntity(worldId, 'pc', 'Ended Transfer PC', playerAAccount)
    await assignCharacterPlacement(worldId, pc, campaignId, null, ownerAccount)

    await assignCharacterOwner(worldId, pc, playerCAccount, ownerAccount)

    expect(await getActivePlacementForEntity(pc)).toBeNull()
  })

  it('unassignment ends active placement', async () => {
    const { unassignCharacterOwner } = await import('../../server/utils/character-ownership')
    const { assignCharacterPlacement, getActivePlacementForEntity } = await import('../../server/utils/character-campaign-placements')

    const pc = await createEntity(worldId, 'pc', 'Unassigned Owner PC', playerAAccount)
    await assignCharacterPlacement(worldId, pc, campaignId, null, ownerAccount)

    await unassignCharacterOwner(worldId, pc, ownerAccount)

    expect(await getActivePlacementForEntity(pc)).toBeNull()
  })

  it('World membership removal ends that Account\'s Campaign memberships and owned-character placements, without touching unrelated characters', async () => {
    const { removeMember } = await import('../../server/utils/world-memberships')
    const { assignCharacterPlacement, getActivePlacementForEntity } = await import('../../server/utils/character-campaign-placements')
    const { isActiveCampaignMember } = await import('../../server/utils/campaigns')

    const removableAccount = await createAccount('Removable')
    const removableMembershipId = await createMembership(worldId, removableAccount, 'player')
    const { addCampaignMember } = await import('../../server/utils/campaigns')
    await addCampaignMember(worldId, campaignId, removableAccount)

    const pcOwnedByRemovable = await createEntity(worldId, 'pc', 'Owned By Removable', removableAccount)
    const unrelatedPc = await createEntity(worldId, 'pc', 'Unrelated During Removal', playerBAccount)
    await assignCharacterPlacement(worldId, pcOwnedByRemovable, campaignId, null, ownerAccount)
    await assignCharacterPlacement(worldId, unrelatedPc, campaignId, null, ownerAccount)

    await removeMember(worldId, removableAccount, ownerAccount)
    createdMembershipIds.splice(createdMembershipIds.indexOf(removableMembershipId), 1)

    expect(await isActiveCampaignMember(campaignId, removableAccount)).toBe(false)
    expect(await getActivePlacementForEntity(pcOwnedByRemovable)).toBeNull()
    expect(await getActivePlacementForEntity(unrelatedPc)).not.toBeNull()
  })

  it('read-time revalidation ends a stale placement even if cascade cleanup did not run (correctness does not depend on it)', async () => {
    const { assignCharacterPlacement, getEffectiveCharacterPlacement, getActivePlacementForEntity } = await import('../../server/utils/character-campaign-placements')

    const pc = await createEntity(worldId, 'pc', 'Stale Revalidation PC', playerAAccount)
    await assignCharacterPlacement(worldId, pc, campaignId, null, ownerAccount)

    // Simulate a cascade that never ran: soft-remove the campaign_memberships
    // row directly via the admin helper (bypassing removeCampaignMember's own
    // placement-ending call entirely), leaving the placement row still
    // marked `active` even though the owner's Campaign membership is gone.
    const rows = await admin(
      `/items/campaign_memberships?filter[campaign_id][_eq]=${campaignId}&filter[account_id][_eq]=${playerAAccount}&filter[status][_eq]=active&fields=id`
    )
    for (const row of rows?.data ?? []) {
      await admin(`/items/campaign_memberships/${row.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'removed' }) })
    }

    const stillStoredActive = await getActivePlacementForEntity(pc)
    expect(stillStoredActive?.status).toBe('active')

    const effective = await getEffectiveCharacterPlacement(worldId, pc)
    expect(effective).toBeNull()

    const afterRevalidation = await getActivePlacementForEntity(pc)
    expect(afterRevalidation).toBeNull()

    // Restore the membership row for any later test in this describe block
    // that might otherwise be affected (none currently are, but keeps this
    // test's side effect contained rather than implicit).
    const { addCampaignMember } = await import('../../server/utils/campaigns')
    await addCampaignMember(worldId, campaignId, playerAAccount)
  })
})

// ===========================================================================
// 7. Campaign archive/unarchive lifecycle
// ===========================================================================
describe('Campaign archive/unarchive', () => {
  it('archiving a Campaign releases its characters from active placement while preserving history; unarchiving restores only the container', async () => {
    const { createCampaign, addCampaignMember, archiveCampaign, unarchiveCampaign, getCampaignById } = await import('../../server/utils/campaigns')
    const { assignCharacterPlacement, getActivePlacementForEntity, listPlacementHistoryForEntity } = await import('../../server/utils/character-campaign-placements')

    const campaign = await createCampaign(worldId, { name: 'Archive Lifecycle Campaign' }, ownerAccount)
    createdCampaignIds.push(campaign.id)
    await addCampaignMember(worldId, campaign.id, playerAAccount)

    const pc = await createEntity(worldId, 'pc', 'Archive Lifecycle PC', playerAAccount)
    await assignCharacterPlacement(worldId, pc, campaign.id, null, ownerAccount)

    await archiveCampaign(worldId, campaign.id, ownerAccount)

    const archived = await getCampaignById(worldId, campaign.id)
    expect(archived.status).toBe('archived')
    expect(await getActivePlacementForEntity(pc)).toBeNull()
    const history = await listPlacementHistoryForEntity(pc)
    expect(history.some((h) => h.endedReason === 'campaign_archived')).toBe(true)

    await unarchiveCampaign(worldId, campaign.id)
    const restored = await getCampaignById(worldId, campaign.id)
    expect(restored.status).toBe('active')
    // Unarchiving restores the container only -- the character is NOT
    // automatically re-placed.
    expect(await getActivePlacementForEntity(pc)).toBeNull()
  })

  it('cannot place a character into an archived Campaign or an archived Party', async () => {
    const { createCampaign, addCampaignMember, archiveCampaign } = await import('../../server/utils/campaigns')
    const { createParty, archiveParty } = await import('../../server/utils/parties')
    const { assignCharacterPlacement } = await import('../../server/utils/character-campaign-placements')

    const campaign = await createCampaign(worldId, { name: 'Archived Target Campaign' }, ownerAccount)
    createdCampaignIds.push(campaign.id)
    await addCampaignMember(worldId, campaign.id, playerAAccount)
    const party = await createParty(worldId, campaign.id, { name: 'Archived Target Party' })
    createdPartyIds.push(party.id)

    const pcForArchivedCampaign = await createEntity(worldId, 'pc', 'Target Archived Campaign PC', playerAAccount)
    await archiveCampaign(worldId, campaign.id, ownerAccount)
    await expect(assignCharacterPlacement(worldId, pcForArchivedCampaign, campaign.id, null, ownerAccount)).rejects.toMatchObject({ statusCode: 400 })

    const { unarchiveCampaign } = await import('../../server/utils/campaigns')
    await unarchiveCampaign(worldId, campaign.id)
    await archiveParty(worldId, campaign.id, party.id, ownerAccount)
    const pcForArchivedParty = await createEntity(worldId, 'pc', 'Target Archived Party PC', playerAAccount)
    await expect(assignCharacterPlacement(worldId, pcForArchivedParty, campaign.id, party.id, ownerAccount)).rejects.toMatchObject({ statusCode: 400 })
  })
})

// ===========================================================================
// 7b. Lifecycle concurrency beyond competing INSERTs into the same entity.
//
// The partial unique index (see this file's own header) only proves "at
// most one active placement row per character." It says nothing about
// whether an archived Campaign/Party, a removed Campaign member, a removed
// World member, or an ownership change can still leave behind an
// EFFECTIVELY active placement when the validating read/write and the
// cascade/archival race each other. Each test below either (a) fires the
// two real operations concurrently via Promise.allSettled and asserts the
// required invariant holds regardless of which one actually won the race
// on this run (timing against a real Directus/Postgres instance is not
// controllable from here), or (b) where the dangerous interleaving is rare
// enough that relying on timing alone would make the test flaky, directly
// constructs the exact stored state a lost race would produce (a row the
// relevant cascade's own list-read never saw) and proves every read path
// that matters -- not only the sheet-facing placement endpoint --
// corrects it.
// ===========================================================================
describe('Lifecycle concurrency beyond competing INSERTs', () => {
  let campaignId: string

  beforeAll(async () => {
    const { createCampaign, addCampaignMember } = await import('../../server/utils/campaigns')
    const campaign = await createCampaign(worldId, { name: 'Concurrency Campaign' }, ownerAccount)
    campaignId = campaign.id
    createdCampaignIds.push(campaignId)
    await addCampaignMember(worldId, campaignId, playerAAccount)
    await addCampaignMember(worldId, campaignId, playerBAccount)
  }, 30_000)

  it('assignment racing Campaign archive never leaves an effective active placement in an archived Campaign', async () => {
    const { createCampaign, addCampaignMember, archiveCampaign, getCampaignById } = await import('../../server/utils/campaigns')
    const { assignCharacterPlacement, getEffectiveCharacterPlacement, listActivePlacementsForCampaign } = await import(
      '../../server/utils/character-campaign-placements'
    )

    const campaign = await createCampaign(worldId, { name: 'Race: Assign vs Archive' }, ownerAccount)
    createdCampaignIds.push(campaign.id)
    await addCampaignMember(worldId, campaign.id, playerAAccount)

    const pc = await createEntity(worldId, 'pc', 'Race Assign-vs-Archive PC', playerAAccount)

    await Promise.allSettled([
      assignCharacterPlacement(worldId, pc, campaign.id, null, ownerAccount),
      archiveCampaign(worldId, campaign.id, ownerAccount)
    ])

    // Required outcome, regardless of which operation actually won: an
    // archived Campaign never retains an effective active placement.
    const effective = await getEffectiveCharacterPlacement(worldId, pc)
    if (effective) {
      const liveCampaign = await getCampaignById(worldId, effective.campaignId)
      expect(liveCampaign.status).toBe('active')
    }

    const roster = await listActivePlacementsForCampaign(campaign.id)
    const liveCampaign = await getCampaignById(worldId, campaign.id)
    if (liveCampaign.status === 'archived') {
      expect(roster).toHaveLength(0)
    }
  }, 30_000)

  it('a stale placement left behind by a Campaign-archive race is corrected by every read path, not only the sheet endpoint', async () => {
    const { createCampaign, addCampaignMember, archiveCampaign } = await import('../../server/utils/campaigns')
    const { getEffectiveCharacterPlacement, listActivePlacementsForCampaign, getActivePlacementForEntity } = await import(
      '../../server/utils/character-campaign-placements'
    )

    const campaign = await createCampaign(worldId, { name: 'Simulated Archive Race Leftover' }, ownerAccount)
    createdCampaignIds.push(campaign.id)
    await addCampaignMember(worldId, campaign.id, playerAAccount)
    await archiveCampaign(worldId, campaign.id, ownerAccount)

    // Two characters, each given a raw active placement row INSERTed
    // directly (bypassing assignCharacterPlacement's own "not archived"
    // check) -- simulating the exact state a race would leave: an INSERT
    // that landed after archiveCampaign's own cascade had already read its
    // "active placements in this Campaign" list, so this cascade
    // invocation never saw -- and never ended -- either row.
    const pcForDirectRead = await createEntity(worldId, 'pc', 'Archive Race Leftover - Direct Read', playerAAccount)
    const pcForRoster = await createEntity(worldId, 'pc', 'Archive Race Leftover - Roster', playerAAccount)
    const now = new Date().toISOString()
    for (const pc of [pcForDirectRead, pcForRoster]) {
      await admin('/items/character_campaign_placements', {
        method: 'POST',
        body: JSON.stringify({
          entity_id: pc,
          world_id: worldId,
          campaign_id: campaign.id,
          party_id: null,
          status: 'active',
          actor_account_id: ownerAccount,
          started_at: now,
          created_at: now,
          updated_at: now
        })
      })
    }

    // The raw row really is there as stored data.
    expect(await getActivePlacementForEntity(pcForDirectRead)).not.toBeNull()
    expect(await getActivePlacementForEntity(pcForRoster)).not.toBeNull()

    // Path 1: the single-character read (getEffectiveCharacterPlacement,
    // what the sheet-facing endpoint calls) catches and ends it.
    expect(await getEffectiveCharacterPlacement(worldId, pcForDirectRead)).toBeNull()
    expect(await getActivePlacementForEntity(pcForDirectRead)).toBeNull()

    // Path 2: the Campaign roster list, called WITHOUT ever calling
    // getEffectiveCharacterPlacement for this second character first,
    // independently catches and ends it too -- "checking only the
    // sheet-facing placement endpoint is insufficient."
    const roster = await listActivePlacementsForCampaign(campaign.id)
    expect(roster.find((r) => r.entityId === String(pcForRoster))).toBeUndefined()
    expect(await getActivePlacementForEntity(pcForRoster)).toBeNull()
  })

  it('assignment or a Party move racing that Party\'s archival never leaves an effective placement pointing at the archived Party', async () => {
    const { createParty, archiveParty } = await import('../../server/utils/parties')
    const { assignCharacterPlacement, getEffectiveCharacterPlacement } = await import('../../server/utils/character-campaign-placements')

    const party = await createParty(worldId, campaignId, { name: 'Race: Assign vs Party Archive' })
    createdPartyIds.push(party.id)

    const pc = await createEntity(worldId, 'pc', 'Race Assign-vs-PartyArchive PC', playerAAccount)

    await Promise.allSettled([
      assignCharacterPlacement(worldId, pc, campaignId, party.id, ownerAccount),
      archiveParty(worldId, campaignId, party.id, ownerAccount)
    ])

    const effective = await getEffectiveCharacterPlacement(worldId, pc)
    // Either the character ended up Unpartied (partyId null), or still in
    // some OTHER active Party -- never left pointing at the one that is
    // now archived.
    expect(effective?.partyId).not.toBe(party.id)
  }, 30_000)

  it('a stale party_id left behind by a Party-archive race is cleared (not the whole Campaign placement) by the sheet-facing read', async () => {
    const { createParty, archiveParty } = await import('../../server/utils/parties')
    const { assignCharacterPlacement, getEffectiveCharacterPlacement } = await import('../../server/utils/character-campaign-placements')

    const party = await createParty(worldId, campaignId, { name: 'Simulated Party Archive Race Leftover' })
    createdPartyIds.push(party.id)

    const pc = await createEntity(worldId, 'pc', 'Party Archive Race Leftover PC', playerAAccount)
    const { placement } = await assignCharacterPlacement(worldId, pc, campaignId, party.id, ownerAccount)

    await archiveParty(worldId, campaignId, party.id, ownerAccount)

    // Simulate the race directly: put party_id back as if a late write had
    // landed after unpartyActivePlacementsForParty's own cascade already
    // ran and cleared it the first time.
    await admin(`/items/character_campaign_placements/${placement.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ party_id: party.id })
    })

    const effective = await getEffectiveCharacterPlacement(worldId, pc)
    // The Campaign-level placement itself survives -- only the stale Party
    // reference is corrected, exactly like a normal (non-racing) Party
    // archival would have done.
    expect(effective).not.toBeNull()
    expect(effective?.campaignId).toBe(campaignId)
    expect(effective?.partyId).toBeNull()
  })

  it('assignment racing Campaign-member removal never leaves an effective placement for the removed member\'s character', async () => {
    const { addCampaignMember, removeCampaignMember, isActiveCampaignMember } = await import('../../server/utils/campaigns')
    const { assignCharacterPlacement, getEffectiveCharacterPlacement } = await import('../../server/utils/character-campaign-placements')

    const racerAccount = await createAccount('Race Member Removal')
    const racerMembershipId = await createMembership(worldId, racerAccount, 'player')
    await addCampaignMember(worldId, campaignId, racerAccount)

    const pc = await createEntity(worldId, 'pc', 'Race Assign-vs-MemberRemoval PC', racerAccount)

    await Promise.allSettled([
      assignCharacterPlacement(worldId, pc, campaignId, null, ownerAccount),
      removeCampaignMember(worldId, campaignId, racerAccount, ownerAccount)
    ])

    const effective = await getEffectiveCharacterPlacement(worldId, pc)
    if (effective) {
      expect(await isActiveCampaignMember(campaignId, racerAccount)).toBe(true)
    }

    createdMembershipIds.splice(createdMembershipIds.indexOf(racerMembershipId), 1)
    await admin(`/items/world_memberships/${racerMembershipId}`, { method: 'DELETE' }).catch(() => {})
  }, 30_000)

  it('assignment racing World-membership removal never leaves an effective placement for the removed account', async () => {
    const { addCampaignMember } = await import('../../server/utils/campaigns')
    const { removeMember } = await import('../../server/utils/world-memberships')
    const { assignCharacterPlacement, getEffectiveCharacterPlacement } = await import('../../server/utils/character-campaign-placements')

    const racerAccount = await createAccount('Race World Removal')
    const racerMembershipId = await createMembership(worldId, racerAccount, 'player')
    await addCampaignMember(worldId, campaignId, racerAccount)

    const pc = await createEntity(worldId, 'pc', 'Race Assign-vs-WorldRemoval PC', racerAccount)

    const results = await Promise.allSettled([
      assignCharacterPlacement(worldId, pc, campaignId, null, ownerAccount),
      removeMember(worldId, racerAccount, ownerAccount)
    ])

    if (results[1].status === 'fulfilled') {
      createdMembershipIds.splice(createdMembershipIds.indexOf(racerMembershipId), 1)
    }

    const effective = await getEffectiveCharacterPlacement(worldId, pc)
    expect(effective).toBeNull()
  }, 30_000)

  it('assignment racing an ownership transfer away from the current owner never leaves an effective placement under the old owner', async () => {
    const { assignCharacterOwner } = await import('../../server/utils/character-ownership')
    const { assignCharacterPlacement, getEffectiveCharacterPlacement } = await import('../../server/utils/character-campaign-placements')

    const pc = await createEntity(worldId, 'pc', 'Race Assign-vs-OwnerTransfer PC', playerAAccount)

    await Promise.allSettled([
      assignCharacterPlacement(worldId, pc, campaignId, null, ownerAccount),
      assignCharacterOwner(worldId, pc, playerCAccount, ownerAccount)
    ])

    // playerC is deliberately not a member of campaignId (see the
    // Ownership/World-membership cascades describe block's own fixture
    // comment) -- so once the transfer lands, no effective placement in
    // this Campaign may survive for this character, regardless of whether
    // the assignment or the transfer ran "first".
    const effective = await getEffectiveCharacterPlacement(worldId, pc)
    if (effective) {
      expect(effective.campaignId).not.toBe(campaignId)
    }
  }, 30_000)

  it('assignment racing unassignment resolves to exactly one consistent outcome, never a dangling or double-active row', async () => {
    const { assignCharacterPlacement, unassignCharacterPlacement, getActivePlacementForEntity } = await import(
      '../../server/utils/character-campaign-placements'
    )

    const pc = await createEntity(worldId, 'pc', 'Race Assign-vs-Unassign PC', playerAAccount)
    await assignCharacterPlacement(worldId, pc, campaignId, null, ownerAccount)

    await Promise.allSettled([
      unassignCharacterPlacement(worldId, pc, ownerAccount),
      assignCharacterPlacement(worldId, pc, campaignId, null, ownerAccount)
    ])

    // Whichever ran last wins cleanly: either unplaced, or placed exactly
    // once -- never two active rows (the partial unique index would have
    // rejected that at the database level) and never left in a
    // self-contradictory state.
    const active = await getActivePlacementForEntity(pc)
    if (active) {
      expect(active.status).toBe('active')
      expect(active.campaignId).toBe(campaignId)
    }
  }, 30_000)

  it('stale cleanup racing a fresh valid placement only ever targets the specific stale row it evaluated', async () => {
    const { createCampaign, addCampaignMember } = await import('../../server/utils/campaigns')
    const { assignCharacterPlacement, getEffectiveCharacterPlacement, getActivePlacementForEntity } = await import(
      '../../server/utils/character-campaign-placements'
    )

    // A second, separately-eligible Campaign the same owner can validly
    // move this character into -- so the "fresh valid placement" really is
    // a different active row (R2), not merely a no-op re-assert of the
    // stale one (R1).
    const otherCampaign = await createCampaign(worldId, { name: 'Stale Cleanup Race Target' }, ownerAccount)
    createdCampaignIds.push(otherCampaign.id)
    await addCampaignMember(worldId, otherCampaign.id, playerAAccount)

    const pc = await createEntity(worldId, 'pc', 'Stale Cleanup Race PC', playerAAccount)
    await assignCharacterPlacement(worldId, pc, campaignId, null, ownerAccount)
    const staleRow = await getActivePlacementForEntity(pc)

    // Make the existing placement (R1, in campaignId) stale: the owner is
    // no longer a member of campaignId, but remains valid for otherCampaign.
    const { removeCampaignMember } = await import('../../server/utils/campaigns')
    await removeCampaignMember(worldId, campaignId, playerAAccount, ownerAccount)
    // removeCampaignMember's own cascade already ends R1 for this owner --
    // reconstruct the "cascade didn't run yet" race window the same way
    // the other tests in this block do, by re-opening R1 as active again.
    await admin(`/items/character_campaign_placements/${staleRow!.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'active', ended_reason: null, ended_at: null })
    })
    await addCampaignMember(worldId, campaignId, playerAAccount)
    await removeCampaignMember(worldId, campaignId, playerAAccount, ownerAccount)
    await admin(`/items/character_campaign_placements/${staleRow!.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'active', ended_reason: null, ended_at: null })
    })

    await Promise.all([
      // Stale-cleanup contender: revalidates and ends R1 by its captured id.
      getEffectiveCharacterPlacement(worldId, pc),
      // Fresh-valid-placement contender: ends R1 (end-and-recreate, a
      // DIFFERENT Campaign) and inserts R2 into otherCampaign.
      assignCharacterPlacement(worldId, pc, otherCampaign.id, null, ownerAccount)
    ])

    const final = await getActivePlacementForEntity(pc)
    expect(final).not.toBeNull()
    // R2 (the fresh, valid placement) must still be active and in
    // otherCampaign -- stale cleanup targeted only R1's own id (every end
    // call in this module PATCHes `/items/.../${placement.id}`, the
    // specific row it read, never "whatever is currently active for this
    // entity"), so it cannot have clobbered R2 even though both
    // contenders raced to end the SAME R1.
    expect(final?.campaignId).toBe(otherCampaign.id)
    expect(final?.id).not.toBe(staleRow!.id)
  }, 30_000)
})

// ===========================================================================
// 8. Sheet-facing read route: Campaign info hidden from an otherwise-
//    authorized viewer who cannot access that Campaign; existing character
//    workflows (no Campaign at all) are unaffected; Party placement grants
//    neither control nor private-sheet access
// ===========================================================================
describe('Sheet-facing placement display and non-escalation', () => {
  let campaignId: string
  let pcOwnedByA: number

  beforeAll(async () => {
    const { createCampaign, addCampaignMember } = await import('../../server/utils/campaigns')
    const { assignCharacterPlacement } = await import('../../server/utils/character-campaign-placements')

    const campaign = await createCampaign(worldId, { name: 'Sheet Display Campaign' }, ownerAccount)
    campaignId = campaign.id
    createdCampaignIds.push(campaignId)
    await addCampaignMember(worldId, campaignId, playerAAccount)

    pcOwnedByA = await createEntity(worldId, 'pc', 'Sheet Display PC', playerAAccount)
    await assignCharacterPlacement(worldId, pcOwnedByA, campaignId, null, ownerAccount)
  }, 30_000)

  it('an authorized sheet viewer who is a Campaign member sees the placement; one who is not gets null, never a 403', async () => {
    const mod = await import('../../server/api/worlds/[id]/characters/[characterId]/campaign-placement.get.ts')

    const asMember = makeEvent({ method: 'GET', params: { id: String(worldId), characterId: String(pcOwnedByA) }, principal: playerAP })
    const memberResult = (await mod.default(asMember)) as { placement: { campaignId: string } | null }
    expect(memberResult.placement?.campaignId).toBe(campaignId)

    // playerC can read this World-visibility character's sheet (world.read
    // + 'world' visibility) but is NOT a member of this specific Campaign.
    const asOutsider = makeEvent({ method: 'GET', params: { id: String(worldId), characterId: String(pcOwnedByA) }, principal: playerCP })
    const outsiderResult = (await mod.default(asOutsider)) as { placement: unknown }
    expect(outsiderResult.placement).toBeNull()
  })

  it('a character with no Campaign assignment at all reports null placement without error', async () => {
    const mod = await import('../../server/api/worlds/[id]/characters/[characterId]/campaign-placement.get.ts')
    const unplacedPc = await createEntity(worldId, 'pc', 'Never Placed PC', playerAAccount)

    const event = makeEvent({ method: 'GET', params: { id: String(worldId), characterId: String(unplacedPc) }, principal: playerAP })
    const result = (await mod.default(event)) as { placement: unknown }
    expect(result.placement).toBeNull()
  })

  it('Campaign/Party co-membership grants no character control over another member\'s PC', async () => {
    const { addCampaignMember } = await import('../../server/utils/campaigns')
    const { assignCharacterPlacement } = await import('../../server/utils/character-campaign-placements')
    const { requireCharacterControlById } = await import('../../server/utils/character-authorization')

    await addCampaignMember(worldId, campaignId, playerBAccount)
    const pcOwnedByB = await createEntity(worldId, 'pc', 'Same Campaign PC Owned By B', playerBAccount)
    await assignCharacterPlacement(worldId, pcOwnedByB, campaignId, null, ownerAccount)

    // playerA and playerB are now both active members of the SAME Campaign,
    // but playerA must still be denied control of playerB's PC.
    await expect(requireCharacterControlById(playerAP, String(worldId), String(pcOwnedByB))).rejects.toMatchObject({ statusCode: 403 })
  })

  it('Campaign/Party co-membership grants no read access to another member\'s private PC via the shared character read policy', async () => {
    // playerB is already an active Campaign member from the previous test.
    const { assignCharacterPlacement } = await import('../../server/utils/character-campaign-placements')
    const { requireCharacterReadById } = await import('../../server/utils/character-authorization')

    const privatePcOwnedByB = await createEntity(worldId, 'pc', 'Same Campaign Private PC Owned By B', playerBAccount, 'private')
    await assignCharacterPlacement(worldId, privatePcOwnedByB, campaignId, null, ownerAccount)

    // requireCharacterReadById 404s (not 403) for a private record the
    // viewer may not see -- matching record-visibility.ts's own convention
    // of never revealing that the record exists at all.
    await expect(requireCharacterReadById(playerAP, String(worldId), String(privatePcOwnedByB))).rejects.toMatchObject({ statusCode: 404 })
  })
})

// ===========================================================================
// 9. Atomic placement/history persistence (character-campaign-placement-atomic.ts)
//
// Two specific correctness gaps closed in this pass:
//   (a) recordPartyTransition used to write history AFTER the placement
//       mutation had already committed, best-effort -- a forced failure
//       there could leave a successful movement with permanently missing
//       history. Fixed by making the mutation and its history row ONE
//       Postgres transaction -- a forced failure now rolls back BOTH, so
//       there is no longer any way to have one without the other.
//   (b) getEffectiveCharacterPlacement's stale-Party-cleanup (and
//       unpartyActivePlacementsForParty's cascade) used to PATCH party_id
//       by row id with no re-check that the row's live state still
//       matched what was read earlier -- a newer, valid write from a
//       concurrent request could be silently clobbered. Fixed by a real
//       row lock (`SELECT ... FOR UPDATE`) plus an in-transaction
//       comparison against the caller's expected prior party_id before
//       the conditional UPDATE runs.
//
// Uses the SAME "intercept Client.prototype.query, gate one specific
// statement with a manually-released Promise" technique
// world-invitation-atomic.integration.test.ts's own LOCKING PROOF section
// already established, rather than bare Promise.all racing -- it proves
// the exact demonstrated interleaving, not just "it usually works out."
// ===========================================================================
describe('Atomic placement/history persistence', () => {
  // The shared pool (campaignPlacementTestPool, see this file's top-level
  // beforeAll) is already active for every test by the time this section
  // runs -- every placement write in this file goes through
  // character-campaign-placement-atomic.ts now, not just this section.
  let campaignId: string

  beforeAll(async () => {
    const { createCampaign, addCampaignMember } = await import('../../server/utils/campaigns')
    const campaign = await createCampaign(worldId, { name: 'Atomic Persistence Campaign' }, ownerAccount)
    campaignId = campaign.id
    createdCampaignIds.push(campaignId)
    await addCampaignMember(worldId, campaignId, playerAAccount)
  }, 30_000)

  it('a forced history-write failure during a Party move rolls back the move itself too -- no successful movement with missing history', async () => {
    const { assignCharacterPlacement, getActivePlacementForEntity, listPartyHistoryForEntity } = await import(
      '../../server/utils/character-campaign-placements'
    )
    const { createParty } = await import('../../server/utils/parties')

    const party = await createParty(worldId, campaignId, { name: 'Forced History Failure Party' })
    createdPartyIds.push(party.id)

    const pc = await createEntity(worldId, 'pc', 'Forced History Failure PC', playerAAccount)
    await assignCharacterPlacement(worldId, pc, campaignId, null, ownerAccount)
    const before = await getActivePlacementForEntity(pc)
    const historyBefore = await listPartyHistoryForEntity(pc)

    // Force the history INSERT (and only it) to fail inside the SAME
    // transaction movePartyAtomic uses for the party_id UPDATE -- proves
    // the whole transaction, including the mutation, rolls back together.
    const originalQuery = Client.prototype.query
    const spy = vi.spyOn(Client.prototype, 'query').mockImplementation(function (this: unknown, ...args: unknown[]) {
      const sql = String(args[0] ?? '')
      if (sql.includes('INSERT INTO character_party_placement_history')) {
        return Promise.reject(new Error('forced failure for test (h3) -- history write'))
      }
      return (originalQuery as (...a: unknown[]) => unknown).apply(this, args)
    })

    try {
      await expect(assignCharacterPlacement(worldId, pc, campaignId, party.id, ownerAccount)).rejects.toMatchObject({ statusCode: 500 })
    } finally {
      spy.mockRestore()
    }

    // Nothing committed: the party_id mutation did NOT apply either.
    const afterForcedFailure = await getActivePlacementForEntity(pc)
    expect(afterForcedFailure?.partyId).toBe(before?.partyId ?? null)
    const historyAfterForcedFailure = await listPartyHistoryForEntity(pc)
    expect(historyAfterForcedFailure.length).toBe(historyBefore.length)

    // Retrying the SAME logical move afterward (failure lifted) succeeds
    // cleanly, with exactly ONE new history row -- no duplicate from the
    // earlier, fully-rolled-back attempt.
    const { placement } = await assignCharacterPlacement(worldId, pc, campaignId, party.id, ownerAccount)
    expect(placement.partyId).toBe(party.id)
    const historyAfterRetry = await listPartyHistoryForEntity(pc)
    expect(historyAfterRetry.length).toBe(historyBefore.length + 1)
    expect(historyAfterRetry[0].newPartyId).toBe(party.id)
  }, 30_000)

  it('a forced history-write failure on a brand-new placement insert leaves neither the placement nor any history row behind', async () => {
    const { assignCharacterPlacement, getActivePlacementForEntity, listPartyHistoryForEntity } = await import(
      '../../server/utils/character-campaign-placements'
    )
    const { createParty } = await import('../../server/utils/parties')

    const party = await createParty(worldId, campaignId, { name: 'Forced Insert History Failure Party' })
    createdPartyIds.push(party.id)

    const pc = await createEntity(worldId, 'pc', 'Forced Insert History Failure PC', playerAAccount)

    const originalQuery = Client.prototype.query
    const spy = vi.spyOn(Client.prototype, 'query').mockImplementation(function (this: unknown, ...args: unknown[]) {
      const sql = String(args[0] ?? '')
      if (sql.includes('INSERT INTO character_party_placement_history')) {
        return Promise.reject(new Error('forced failure for test (h3) -- history write on insert'))
      }
      return (originalQuery as (...a: unknown[]) => unknown).apply(this, args)
    })

    try {
      await expect(assignCharacterPlacement(worldId, pc, campaignId, party.id, ownerAccount)).rejects.toMatchObject({ statusCode: 500 })
    } finally {
      spy.mockRestore()
    }

    expect(await getActivePlacementForEntity(pc)).toBeNull()
    expect(await listPartyHistoryForEntity(pc)).toHaveLength(0)

    // Retry succeeds cleanly once the failure is lifted.
    const { placement } = await assignCharacterPlacement(worldId, pc, campaignId, party.id, ownerAccount)
    expect(placement.partyId).toBe(party.id)
    expect(await listPartyHistoryForEntity(pc)).toHaveLength(1)
  }, 30_000)

  it('stale cleanup paused mid-flight, racing a real move of the SAME row to a different active Party, never overwrites the newer assignment', async () => {
    const { assignCharacterPlacement, getEffectiveCharacterPlacement, getActivePlacementForEntity } = await import(
      '../../server/utils/character-campaign-placements'
    )
    const { createParty, archiveParty } = await import('../../server/utils/parties')

    const stalePartyRef = await createParty(worldId, campaignId, { name: 'Interleaving Stale Party' })
    createdPartyIds.push(stalePartyRef.id)
    // A SECOND Party within the SAME Campaign -- the competing operation
    // below must mutate party_id IN PLACE on the SAME placement row (a
    // same-Campaign Party move), not end-and-recreate a different row
    // (that race is already covered by the pre-existing "stale cleanup
    // racing a fresh valid placement" replacement-row test above).
    const activeParty = await createParty(worldId, campaignId, { name: 'Interleaving Active Party' })
    createdPartyIds.push(activeParty.id)

    const pc = await createEntity(worldId, 'pc', 'Stale Cleanup Interleaving PC', playerAAccount)
    const { placement } = await assignCharacterPlacement(worldId, pc, campaignId, stalePartyRef.id, ownerAccount)

    // Archive the Party through the real API (so the Party row itself is
    // genuinely archived and getPartyById's own staleness check fires),
    // then put party_id back as if the archival cascade had not reached
    // this row yet -- the same "cascade didn't run yet" reconstruction
    // technique the pre-existing Party-archive-race tests in this file
    // already use, to make "cleanup reads an archived Party reference"
    // deterministic rather than racing the real cascade for it.
    await archiveParty(worldId, campaignId, stalePartyRef.id, ownerAccount)
    await admin(`/items/character_campaign_placements/${placement.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ party_id: stalePartyRef.id })
    })

    // Gate the FIRST `SELECT ... FOR UPDATE` against THIS placement row
    // (movePartyAtomic's row lock) so the competing, real move below can
    // run and fully COMMIT before the stale-cleanup's own lock is even
    // requested -- reproducing "cleanup reads an archived Party reference,
    // another request moves the row to an active Party, cleanup resumes"
    // deterministically.
    let releaseLock!: () => void
    const lockGate = new Promise<void>((resolve) => { releaseLock = resolve })
    let gated = false

    const originalQuery = Client.prototype.query
    const spy = vi.spyOn(Client.prototype, 'query').mockImplementation(function (this: unknown, ...args: unknown[]) {
      const sql = String(args[0] ?? '')
      const params = (args[1] ?? []) as unknown[]
      if (!gated && sql.includes('FOR UPDATE') && sql.includes('character_campaign_placements') && params[0] === placement.id) {
        gated = true
        return lockGate.then(() => (originalQuery as (...a: unknown[]) => unknown).apply(this, args))
      }
      return (originalQuery as (...a: unknown[]) => unknown).apply(this, args)
    })

    try {
      const cleanupPromise = getEffectiveCharacterPlacement(worldId, pc)

      // Give the gate time to actually engage before the competing move
      // fires.
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(gated).toBe(true)

      // From a separate, real request: move the SAME row to a DIFFERENT,
      // currently-active Party within the SAME Campaign. This must fully
      // commit before the stale-cleanup's own lock is released below.
      const moveResult = await assignCharacterPlacement(worldId, pc, campaignId, activeParty.id, ownerAccount)
      expect(moveResult.placement.partyId).toBe(activeParty.id)

      releaseLock()
      const cleanupResult = await cleanupPromise

      // The newer, valid Party assignment survives untouched -- stale
      // cleanup's conditional write found a mismatched party_id under its
      // own lock and skipped, rather than blindly clearing it back to
      // null.
      const final = await getActivePlacementForEntity(pc)
      expect(final?.id).toBe(placement.id)
      expect(final?.partyId).toBe(activeParty.id)
      // getEffectiveCharacterPlacement's own return value reports the
      // CURRENT truth too, not its stale pre-move guess.
      expect(cleanupResult?.partyId).toBe(activeParty.id)
    } finally {
      spy.mockRestore()
    }
  }, 30_000)
})

// ===========================================================================
// Production regression (2026-12-17): Directus response-cache coherency.
// ===========================================================================
// Directus 11.12.0's own GET-response cache invalidates ONLY as a side
// effect of its own ItemsService create/update/delete calls -- this
// module's raw-SQL writes against character_campaign_placements and
// character_party_placement_history never trigger that invalidation. In
// production (CACHE_ENABLED=true, CACHE_AUTO_PURGE=true) this produced a
// real, confirmed defect: a committed assignment/move was correct in
// Postgres but the Campaign roster kept reading back the pre-write,
// Directus-cached answer -- see character-campaign-placement-atomic.ts's
// "READS LIVE HERE TOO" header for the full root-cause writeup and direct
// reproduction. The fix moved every read of these two tables in
// character-campaign-placements.ts onto raw-SQL reads in that same module,
// exactly mirroring character-resource-atomic.ts's own precedent.
//
// Each test below primes a Directus REST response cache entry for the
// EXACT query the OLD (pre-fix) read path used to issue, performs the real
// write through the real application function, then reads IMMEDIATELY
// through the real application read path -- the thing that must now be
// fresh -- and finally re-issues the identical raw Directus REST query to
// confirm Directus's own cache genuinely is still stale at that point
// (proving the assertion above isn't an accident of the cache having
// already cleared on its own).
//
// REQUIRES the disposable instance to actually run with CACHE_ENABLED=true
// (production parity) -- without it, the "prime" reads below are never
// cached in the first place and these tests would pass vacuously even with
// the OLD, broken Directus-REST read path reinstated, silently losing all
// regression value.
describe('Read-path cache coherency (production regression, 2026-12-17)', () => {
  let campaignId: string
  let partyA: { id: string }
  let partyB: { id: string }

  beforeAll(async () => {
    const { createCampaign, addCampaignMember } = await import('../../server/utils/campaigns')
    const campaign = await createCampaign(worldId, { name: 'Cache Coherency Campaign' }, ownerAccount)
    campaignId = campaign.id
    createdCampaignIds.push(campaignId)
    await addCampaignMember(worldId, campaignId, playerAAccount)

    const { createParty } = await import('../../server/utils/parties')
    partyA = await createParty(worldId, campaignId, { name: 'Cache Coherency Party A' })
    createdPartyIds.push(partyA.id)
    partyB = await createParty(worldId, campaignId, { name: 'Cache Coherency Party B' })
    createdPartyIds.push(partyB.id)
  }, 30_000)

  it('a fresh assignment is immediately visible on the real read path (entity + Campaign roster) despite a primed, stale Directus cache entry', async () => {
    const { assignCharacterPlacement, getActivePlacementForEntity, listActivePlacementsForCampaign } = await import(
      '../../server/utils/character-campaign-placements'
    )

    const pc = await createEntity(worldId, 'pc', 'Cache Coherency Assign PC', playerAAccount)

    const entityQuery = `/items/character_campaign_placements?filter[_and][0][entity_id][_eq]=${pc}&filter[_and][1][status][_eq]=active&limit=1`
    const campaignQuery = `/items/character_campaign_placements?filter[_and][0][campaign_id][_eq]=${campaignId}&filter[_and][1][status][_eq]=active&limit=-1`

    // Prime Directus's response cache with the "nothing placed yet" answer
    // -- the exact query the old read path issued via directusServiceRequest.
    const staleEntityRead = await admin(entityQuery)
    expect(staleEntityRead.data).toHaveLength(0)
    const staleCampaignRead = await admin(campaignQuery)
    const staleCampaignCount = staleCampaignRead.data.length

    // The real write -- raw SQL, never touches ItemsService, so it can
    // never trigger CACHE_AUTO_PURGE's invalidation of the primed responses
    // above.
    const { placement } = await assignCharacterPlacement(worldId, pc, campaignId, partyA.id, ownerAccount)
    expect(placement.partyId).toBe(partyA.id)

    // The real application read path must see the fresh row immediately.
    const effective = await getActivePlacementForEntity(pc)
    expect(effective?.partyId).toBe(partyA.id)
    const roster = await listActivePlacementsForCampaign(campaignId)
    expect(roster.some((row) => row.entityId === String(pc) && row.partyId === partyA.id)).toBe(true)

    // Confirms the premise: Directus's own cache is still genuinely serving
    // the pre-write answer for the identical query at this point.
    const repeatedEntityRead = await admin(entityQuery)
    expect(repeatedEntityRead.data).toHaveLength(0)
    const repeatedCampaignRead = await admin(campaignQuery)
    expect(repeatedCampaignRead.data.length).toBe(staleCampaignCount)
  }, 30_000)

  it('a Party move is immediately visible on the real read path (placement + Party history) despite a primed, stale Directus cache entry', async () => {
    const { assignCharacterPlacement, getActivePlacementForEntity, listPartyHistoryForEntity } = await import(
      '../../server/utils/character-campaign-placements'
    )

    const pc = await createEntity(worldId, 'pc', 'Cache Coherency Move PC', playerAAccount)
    await assignCharacterPlacement(worldId, pc, campaignId, partyA.id, ownerAccount)

    const entityQuery = `/items/character_campaign_placements?filter[_and][0][entity_id][_eq]=${pc}&filter[_and][1][status][_eq]=active&limit=1`
    const historyQuery = `/items/character_party_placement_history?filter[entity_id][_eq]=${pc}&sort=-created_at&limit=-1`

    // Prime Directus's response cache with the pre-move answer (still in
    // Party A) for both the placement read and the Party-history read.
    const staleEntityRead = await admin(entityQuery)
    expect(staleEntityRead.data[0]?.party_id).toBe(partyA.id)
    const staleHistoryRead = await admin(historyQuery)
    const staleHistoryCount = staleHistoryRead.data.length

    // The real move -- raw SQL, never touches ItemsService.
    const { placement } = await assignCharacterPlacement(worldId, pc, campaignId, partyB.id, ownerAccount)
    expect(placement.partyId).toBe(partyB.id)

    // The real application read path must see the fresh partyId and the new
    // history row immediately.
    const effective = await getActivePlacementForEntity(pc)
    expect(effective?.partyId).toBe(partyB.id)
    const history = await listPartyHistoryForEntity(pc)
    expect(history.length).toBe(staleHistoryCount + 1)
    expect(history[0].newPartyId).toBe(partyB.id)

    // Confirms the premise: Directus's own cache is still genuinely serving
    // the pre-move answer for the identical queries at this point.
    const repeatedEntityRead = await admin(entityQuery)
    expect(repeatedEntityRead.data[0]?.party_id).toBe(partyA.id)
    const repeatedHistoryRead = await admin(historyQuery)
    expect(repeatedHistoryRead.data.length).toBe(staleHistoryCount)
  }, 30_000)

  it('an unassignment is immediately visible on the real read path (active placement gone, history updated) despite a primed, stale Directus cache entry', async () => {
    const { assignCharacterPlacement, getActivePlacementForEntity, listPlacementHistoryForEntity, unassignCharacterPlacement } = await import(
      '../../server/utils/character-campaign-placements'
    )

    const pc = await createEntity(worldId, 'pc', 'Cache Coherency Unassign PC', playerAAccount)
    await assignCharacterPlacement(worldId, pc, campaignId, partyA.id, ownerAccount)

    const entityQuery = `/items/character_campaign_placements?filter[_and][0][entity_id][_eq]=${pc}&filter[_and][1][status][_eq]=active&limit=1`
    const historyQuery = `/items/character_campaign_placements?filter[entity_id][_eq]=${pc}&sort=-started_at&limit=-1`

    // Prime Directus's response cache with the "still active" answer for
    // both the active-placement read and the Campaign-level placement
    // history read.
    const staleEntityRead = await admin(entityQuery)
    expect(staleEntityRead.data).toHaveLength(1)
    const staleHistoryRead = await admin(historyQuery)
    expect(staleHistoryRead.data.every((row: { status: string }) => row.status === 'active')).toBe(true)

    // The real unassignment -- raw SQL, never touches ItemsService.
    await unassignCharacterPlacement(worldId, pc, ownerAccount)

    // The real application read path must see the span ended immediately.
    expect(await getActivePlacementForEntity(pc)).toBeNull()
    const history = await listPlacementHistoryForEntity(pc)
    expect(history).toHaveLength(1)
    expect(history[0].status).toBe('ended')

    // Confirms the premise: Directus's own cache is still genuinely serving
    // the pre-unassignment answer for the identical queries at this point.
    const repeatedEntityRead = await admin(entityQuery)
    expect(repeatedEntityRead.data).toHaveLength(1)
    const repeatedHistoryRead = await admin(historyQuery)
    expect(repeatedHistoryRead.data.every((row: { status: string }) => row.status === 'active')).toBe(true)
  }, 30_000)
})
