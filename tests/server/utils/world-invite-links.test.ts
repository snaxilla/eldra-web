// Unit tests for World invite link orchestration (server/utils/world-invite-links.ts):
// creation validation, the read-only preview, issuer authority at join and
// registration, invite-gated Account creation, and the character handoff.
// The atomic transaction (use limits, races, roles) is covered against real
// Postgres in tests/integration/world-invite-link-atomic.integration.test.ts.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createInviteLink,
  getInviteLinkPreview,
  joinInviteLink,
  listOnboardingCharacters,
  placeOwnCharacterFromInvite,
  registerViaInviteLink
} from '../../../server/utils/world-invite-links'
import { hashToken } from '../../../server/utils/world-invitations'

// Bare Nitro auto-import global used by buildAcceptUrl.
vi.hoisted(() => {
  ;(globalThis as unknown as { useRuntimeConfig: () => unknown }).useRuntimeConfig = () => ({ public: { appBaseUrl: 'https://eldra.example' } })
})

const m = vi.hoisted(() => ({
  dx: vi.fn(),
  can: vi.fn(),
  resolvePrincipal: vi.fn(),
  getCampaign: vi.fn(),
  getParty: vi.fn(),
  resolveAccount: vi.fn(),
  accept: vi.fn(),
  claim: vi.fn(),
  assign: vi.fn(),
  effectivePlacement: vi.fn(),
  getWorld: vi.fn()
}))

vi.mock('../../../server/utils/directus', () => ({ directusServiceRequest: m.dx }))
vi.mock('../../../server/utils/authorization', () => ({ can: m.can, resolvePrincipalForAccountId: m.resolvePrincipal }))
vi.mock('../../../server/utils/campaigns', () => ({ getCampaignById: m.getCampaign }))
vi.mock('../../../server/utils/parties', () => ({ getPartyById: m.getParty }))
vi.mock('../../../server/utils/eldra-accounts', () => ({ resolveAccountForIdentity: m.resolveAccount }))
vi.mock('../../../server/utils/world-invite-link-atomic', () => ({ acceptInviteLinkAtomic: m.accept, claimInviteLinkRegistrationAtomic: m.claim }))
vi.mock('../../../server/utils/character-campaign-placements', () => ({
  assignCharacterPlacement: m.assign,
  getEffectiveCharacterPlacement: m.effectivePlacement
}))
vi.mock('../../../server/utils/character-ownership', () => ({ OWNABLE_CHARACTER_ENTITY_TYPES: ['pc', 'player_character'] }))
vi.mock('../../../server/utils/worlds', () => ({ getWorldById: m.getWorld }))
// world-invitations.ts pulls in the mailer and the email atomic module; only
// its token helpers are used here.
vi.mock('../../../server/utils/mailer', () => ({ sendInvitationEmail: vi.fn() }))
vi.mock('../../../server/utils/world-invitation-atomic', () => ({}))


const TOKEN = 'raw-token'
const future = () => new Date(Date.now() + 86_400_000).toISOString()

function linkRow(over: Record<string, unknown> = {}) {
  return {
    id: 'link-1', world_id: 7, campaign_id: 'camp-1', party_id: 'party-1', status: 'active', max_uses: 8, accepted_count: 0,
    created_by_account_id: 'gm-1', created_at: new Date().toISOString(), expires_at: future(), revoked_at: null, ...over
  }
}

// Routes directus calls by collection so each test only states what differs.
function directus(opts: { link?: Record<string, unknown> | null; accepted?: boolean; entities?: unknown[]; userError?: unknown } = {}) {
  m.dx.mockImplementation(async (path: string, options: { method?: string; query?: { filter?: Record<string, unknown> } }) => {
    if (path === '/items/world_invite_links' && options.method === 'GET') return { data: opts.link === null ? [] : [opts.link ?? linkRow()] }
    if (path === '/items/world_invite_link_acceptances') return { data: opts.accepted ? [{ id: 'a' }] : [] }
    if (path === '/items/entities') return { data: opts.entities ?? [] }
    if (path === '/users') {
      if (opts.userError) throw opts.userError
      return { data: { id: 'user-1' } }
    }
    if (path === '/items/world_invite_links' && options.method === 'POST') return { data: linkRow() }
    throw new Error(`unexpected directus call ${options.method} ${path}`)
  })
}

const mutations = () => m.dx.mock.calls.filter(([, o]) => ['POST', 'PATCH', 'DELETE'].includes(o?.method))

beforeEach(() => {
  Object.values(m).forEach(fn => fn.mockReset())
  m.can.mockReturnValue(true)
  m.resolvePrincipal.mockResolvedValue({ accountId: 'gm-1' })
  m.getCampaign.mockResolvedValue({ id: 'camp-1', name: 'Coast Campaign', status: 'active' })
  m.getParty.mockResolvedValue({ id: 'party-1', name: 'Beta Party', status: 'active' })
  m.getWorld.mockResolvedValue({ id: '7', name: 'The Shattered Coast' })
  m.effectivePlacement.mockResolvedValue(null)
  m.claim.mockResolvedValue({ ok: true })
})

describe('createInviteLink', () => {
  it('defaults to 8 uses / 7 days, stores only the hash, and returns the URL once', async () => {
    directus()
    const { url } = await createInviteLink(7, {}, 'gm-1')
    const post = m.dx.mock.calls.find(([, o]) => o?.method === 'POST')!
    const body = post[1].body
    const token = url.split('/invitations/')[1]!
    expect(body.max_uses).toBe(8)
    expect(Math.round((new Date(body.expires_at).getTime() - Date.now()) / 86_400_000)).toBe(7)
    expect(body.token_hash).toBe(hashToken(token))
    expect(JSON.stringify(body)).not.toContain(token)
    expect(url.startsWith('https://eldra.example/invitations/')).toBe(true)
  })

  it.each([[0], [51], [1.5], ['x']])('rejects maxUses %s', async (maxUses) => {
    directus()
    await expect(createInviteLink(7, { maxUses }, 'gm-1')).rejects.toMatchObject({ statusCode: 400 })
    expect(mutations()).toHaveLength(0)
  })

  it('rejects a Party without a Campaign, an archived Campaign, and an archived Party; validates Campaign/Party belong to this World', async () => {
    directus()
    await expect(createInviteLink(7, { partyId: 'party-1' }, 'gm-1')).rejects.toMatchObject({ statusCode: 400 })
    m.getCampaign.mockResolvedValueOnce({ status: 'archived' })
    await expect(createInviteLink(7, { campaignId: 'camp-1' }, 'gm-1')).rejects.toMatchObject({ statusCode: 400 })
    m.getParty.mockResolvedValueOnce({ status: 'archived' })
    await expect(createInviteLink(7, { campaignId: 'camp-1', partyId: 'party-1' }, 'gm-1')).rejects.toMatchObject({ statusCode: 400 })
    // Cross-World: the Campaign lookup is scoped to the link's World and 404s.
    m.getCampaign.mockRejectedValueOnce(Object.assign(new Error('nf'), { statusCode: 404 }))
    await expect(createInviteLink(7, { campaignId: 'other-world-campaign' }, 'gm-1')).rejects.toMatchObject({ statusCode: 404 })
    expect(m.getCampaign).toHaveBeenLastCalledWith('7', 'other-world-campaign')
    expect(mutations()).toHaveLength(0)
  })
})

describe('getInviteLinkPreview -- read only, no roster', () => {
  it('is null for an unknown token (caller falls back to the email-invitation preview)', async () => {
    directus({ link: null })
    expect(await getInviteLinkPreview(TOKEN, null)).toBeNull()
  })

  it('reports names only and never writes or lists members/characters', async () => {
    directus()
    const p = await getInviteLinkPreview(TOKEN, null)
    expect(p).toEqual({ valid: true, kind: 'link', worldId: '7', worldName: 'The Shattered Coast', campaignName: 'Coast Campaign', partyName: 'Beta Party', alreadyAccepted: false })
    expect(mutations()).toHaveLength(0)
    expect(m.dx.mock.calls.every(([path]) => ['/items/world_invite_links', '/items/world_invite_link_acceptances'].includes(path))).toBe(true)
  })

  it.each([
    [{ status: 'revoked' }, 'revoked'],
    [{ expires_at: new Date(Date.now() - 1000).toISOString() }, 'expired'],
    [{ max_uses: 2, accepted_count: 2 }, 'exhausted']
  ])('%j -> %s for a stranger, but an Account that already joined still sees a resumable invite', async (over, reason) => {
    directus({ link: linkRow(over) })
    expect(await getInviteLinkPreview(TOKEN, null)).toEqual({ valid: false, kind: 'link', reason })
    directus({ link: linkRow(over), accepted: true })
    expect(await getInviteLinkPreview(TOKEN, 'acct-1')).toMatchObject({ valid: true, alreadyAccepted: true })
  })

  it('an archived destination Campaign is unavailable', async () => {
    directus()
    m.getCampaign.mockResolvedValue({ name: 'x', status: 'archived' })
    expect(await getInviteLinkPreview(TOKEN, null)).toEqual({ valid: false, kind: 'link', reason: 'unavailable' })
  })
})

describe('joinInviteLink -- issuer authority', () => {
  it('refuses (and never reaches the transaction) when the issuer lost world.member.invite', async () => {
    directus()
    m.can.mockImplementation((_p: unknown, cap: string) => cap !== 'world.member.invite')
    expect(await joinInviteLink(TOKEN, 'acct-1')).toMatchObject({ ok: false, reason: 'issuer-unavailable' })
    expect(m.accept).not.toHaveBeenCalled()
  })

  it('a Campaign-targeted link also needs the issuer to still hold world.campaign.manage', async () => {
    directus()
    m.can.mockImplementation((_p: unknown, cap: string) => cap !== 'world.campaign.manage')
    expect(await joinInviteLink(TOKEN, 'acct-1')).toMatchObject({ ok: false, reason: 'issuer-unavailable' })
    directus({ link: linkRow({ campaign_id: null, party_id: null }) })
    m.accept.mockResolvedValue({ ok: true })
    expect(await joinInviteLink(TOKEN, 'acct-1')).toMatchObject({ ok: true })
  })

  it('an issuer who is no longer an active Account blocks new joins', async () => {
    directus()
    m.resolvePrincipal.mockResolvedValue(null)
    expect(await joinInviteLink(TOKEN, 'acct-1')).toMatchObject({ ok: false, reason: 'issuer-unavailable' })
  })

  it('an Account that already joined resumes even after the issuer lost authority', async () => {
    directus({ accepted: true })
    m.can.mockReturnValue(false)
    m.accept.mockResolvedValue({ ok: true, alreadyAccepted: true })
    expect(await joinInviteLink(TOKEN, 'acct-1')).toMatchObject({ ok: true })
    expect(m.accept).toHaveBeenCalledWith(expect.objectContaining({ tokenHash: hashToken(TOKEN), accountId: 'acct-1', verifiedIssuerAccountId: 'gm-1' }))
  })

  it('reads link/acceptance state past the Directus cache and never attempts a cache clear', async () => {
    directus()
    m.accept.mockResolvedValue({ ok: true, alreadyAccepted: false })
    await joinInviteLink(TOKEN, 'acct-1')
    const reads = m.dx.mock.calls.filter(([p, o]) => o?.method === 'GET' && String(p).startsWith('/items/world_invite_link'))
    expect(reads.length).toBeGreaterThan(0)
    expect(reads.every(([, o]) => JSON.stringify(o.query.filter).includes('uncached:'))).toBe(true)
    expect(m.dx.mock.calls.some(([p]) => p === '/utils/cache/clear')).toBe(false)

    m.dx.mockClear()
    directus({ accepted: true })
    m.accept.mockResolvedValue({ ok: true, alreadyAccepted: true })
    await joinInviteLink(TOKEN, 'acct-1')
    expect(m.dx.mock.calls.some(([p]) => p === '/utils/cache/clear')).toBe(false)
  })

  it('a persistence outage is a 503, not a silent success', async () => {
    directus()
    m.accept.mockResolvedValue({ ok: false, reason: 'persistence-failure', message: 'boom' })
    await expect(joinInviteLink(TOKEN, 'acct-1')).rejects.toMatchObject({ statusCode: 503 })
  })
})

describe('registerViaInviteLink -- invite-gated, never open registration', () => {
  const input = { displayName: 'Pip', email: ' Pip@Example.com ', password: 'longenough' }

  it.each([
    [{ status: 'revoked' }, 'revoked'],
    [{ expires_at: new Date(Date.now() - 1000).toISOString() }, 'expired'],
    [{ max_uses: 1, accepted_count: 1 }, 'exhausted']
  ])('%j refuses with %s and creates no user', async (over, reason) => {
    directus({ link: linkRow(over) })
    expect(await registerViaInviteLink(TOKEN, input)).toMatchObject({ ok: false, reason })
    expect(m.dx.mock.calls.some(([p]) => p === '/users')).toBe(false)
  })

  it('an unknown token and an unauthorized issuer create no user', async () => {
    directus({ link: null })
    expect(await registerViaInviteLink(TOKEN, input)).toMatchObject({ ok: false, reason: 'not-found' })
    directus()
    m.can.mockReturnValue(false)
    expect(await registerViaInviteLink(TOKEN, input)).toMatchObject({ ok: false, reason: 'unavailable' })
    expect(m.dx.mock.calls.some(([p]) => p === '/users')).toBe(false)
  })

  it('validates input before touching anything', async () => {
    directus()
    for (const bad of [{ ...input, displayName: ' ' }, { ...input, email: 'nope' }, { ...input, password: 'short' }]) {
      expect(await registerViaInviteLink(TOKEN, bad)).toMatchObject({ ok: false, reason: 'invalid-input' })
    }
    expect(m.dx.mock.calls.some(([p]) => p === '/users')).toBe(false)
  })

  it('creates the Directus user + Eldra Account only: no membership, no use consumed, no session, email not marked verified', async () => {
    directus()
    expect(await registerViaInviteLink(TOKEN, input)).toEqual({ ok: true, email: 'pip@example.com' })
    expect(m.dx).toHaveBeenCalledWith('/users', expect.objectContaining({ body: { email: 'pip@example.com', password: 'longenough', first_name: 'Pip' } }))
    expect(m.resolveAccount).toHaveBeenCalledWith({ provider: 'directus', providerSubject: 'user-1', displayName: 'Pip' })
    expect(m.accept).not.toHaveBeenCalled()
    expect(mutations().map(([p]) => p)).toEqual(['/users'])
  })

  it('an email that already has an Account gets the SAME answer as a new one (no existence oracle) and that Account is never touched', async () => {
    directus({ userError: { data: { errors: [{ message: 'Field "email" has to be unique.' }] } } })
    expect(await registerViaInviteLink(TOKEN, input)).toEqual({ ok: true, email: 'pip@example.com' })
    expect(m.resolveAccount).not.toHaveBeenCalled()
    expect(m.accept).not.toHaveBeenCalled()
  })

  it('claims a provisioning slot BEFORE creating the user, and an exhausted allowance creates nothing', async () => {
    directus()
    await registerViaInviteLink(TOKEN, input)
    expect(m.claim).toHaveBeenCalledWith({ tokenHash: hashToken(TOKEN) })
    expect(m.claim.mock.invocationCallOrder[0]!).toBeLessThan(m.dx.mock.invocationCallOrder.at(-1)!)

    m.dx.mockClear()
    directus()
    m.claim.mockResolvedValue({ ok: false, reason: 'allowance-used' })
    expect(await registerViaInviteLink(TOKEN, input)).toMatchObject({ ok: false, reason: 'allowance-used' })
    expect(m.dx.mock.calls.some(([p]) => p === '/users')).toBe(false)
  })

  it('a persistence outage while claiming a slot is a 503 and creates nothing', async () => {
    directus()
    m.claim.mockResolvedValue({ ok: false, reason: 'persistence-failure', message: 'down' })
    await expect(registerViaInviteLink(TOKEN, input)).rejects.toMatchObject({ statusCode: 503 })
    expect(m.dx.mock.calls.some(([p]) => p === '/users')).toBe(false)
  })
})

describe('character handoff -- only the joiner\'s own characters', () => {
  const link = () => ({ id: 'link-1', worldId: '7', campaignId: 'camp-1', partyId: 'party-1' }) as never

  it('lists only characters owned by THIS Account in this World, hiding ones placed in another Campaign', async () => {
    directus({ entities: [{ id: 1, title: 'Mine' }, { id: 2, title: 'Elsewhere' }, { id: 3, title: 'Here' }] })
    m.effectivePlacement.mockImplementation(async (_w: string, id: string) =>
      id === '2' ? { campaignId: 'other', partyId: null } : id === '3' ? { campaignId: 'camp-1', partyId: 'party-1' } : null)
    const list = await listOnboardingCharacters(link(), 'acct-1')
    expect(list.map(c => c.id)).toEqual(['1', '3'])
    const query = m.dx.mock.calls.find(([p]) => p === '/items/entities')![1].query.filter._and
    expect(query).toContainEqual({ owner_account_id: { _eq: 'acct-1' } })
    expect(query).toContainEqual({ world_id: { _eq: 7 } })
  })

  it('a link without a Campaign offers no character step', async () => {
    expect(await listOnboardingCharacters({ ...(link() as object), campaignId: null } as never, 'acct-1')).toEqual([])
  })

  it('placing requires having joined, and refuses another Account\'s character without calling the placement service', async () => {
    directus({ accepted: false })
    await expect(placeOwnCharacterFromInvite(TOKEN, 'acct-1', '1')).rejects.toMatchObject({ statusCode: 403 })
    directus({ accepted: true, entities: [{ id: 1, title: 'Mine' }] })
    await expect(placeOwnCharacterFromInvite(TOKEN, 'acct-1', '99')).rejects.toMatchObject({ statusCode: 403 })
    expect(m.assign).not.toHaveBeenCalled()
  })

  it('places an owned character through assignCharacterPlacement with the Account as actor', async () => {
    directus({ accepted: true, entities: [{ id: 1, title: 'Mine' }] })
    m.assign.mockResolvedValue({ placement: {}, movedCampaign: false })
    expect(await placeOwnCharacterFromInvite(TOKEN, 'acct-1', '1')).toEqual({ partyId: 'party-1' })
    expect(m.assign).toHaveBeenCalledWith('7', '1', 'camp-1', 'party-1', 'acct-1')
  })
})
