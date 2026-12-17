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
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Principal } from '../../server/utils/authorization'
import type { WorldMembershipRole } from '../../server/utils/world-memberships'

const DIRECTUS_URL = process.env.OWNERSHIP_TEST_DIRECTUS_URL
const DIRECTUS_TOKEN = process.env.OWNERSHIP_TEST_DIRECTUS_TOKEN

if (!DIRECTUS_URL || !DIRECTUS_TOKEN) {
  throw new Error(
    'OWNERSHIP_TEST_DIRECTUS_URL / OWNERSHIP_TEST_DIRECTUS_TOKEN are not both set -- this is a real ' +
    'integration test against a disposable Directus instance and cannot run without one. See this file\'s own header.'
  )
}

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

    await archiveParty(worldId, campaignOneId, party.id)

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

    const results = await Promise.allSettled([
      assignCharacterPlacement(worldId, pc, campaignOneId, null, ownerAccount),
      assignCharacterPlacement(worldId, pc, campaignTwoId, null, ownerAccount)
    ])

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
    await archiveParty(worldId, campaign.id, party.id)
    const pcForArchivedParty = await createEntity(worldId, 'pc', 'Target Archived Party PC', playerAAccount)
    await expect(assignCharacterPlacement(worldId, pcForArchivedParty, campaign.id, party.id, ownerAccount)).rejects.toMatchObject({ statusCode: 400 })
  })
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
