// A member who joined through Postgres on ONE process must be recognised by an
// INDEPENDENT process (fresh module graph, no shared memory), even though the
// Directus response cache still holds the earlier "no membership" answer.
// Removal must be effective as well: nothing positive is cached.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  dx: vi.fn(), accept: vi.fn(), can: vi.fn(), principal: vi.fn(),
  committed: { world: [] as unknown[], campaign: [] as unknown[] }
}))

vi.mock('../../../server/utils/directus', () => ({ directusServiceRequest: m.dx }))
vi.mock('../../../server/utils/authorization', () => ({ can: m.can, resolvePrincipalForAccountId: m.principal }))
vi.mock('../../../server/utils/parties', () => ({ getPartyById: vi.fn() }))
vi.mock('../../../server/utils/eldra-accounts', () => ({ resolveAccountForIdentity: vi.fn() }))
vi.mock('../../../server/utils/world-invite-link-atomic', () => ({ acceptInviteLinkAtomic: m.accept, claimInviteLinkRegistrationAtomic: vi.fn() }))
vi.mock('../../../server/utils/character-campaign-placements', () => ({ assignCharacterPlacement: vi.fn(), getEffectiveCharacterPlacement: vi.fn() }))
vi.mock('../../../server/utils/character-ownership', () => ({ OWNABLE_CHARACTER_ENTITY_TYPES: ['pc'] }))
vi.mock('../../../server/utils/worlds', () => ({ getWorldById: vi.fn() }))
vi.mock('../../../server/utils/mailer', () => ({ sendInvitationEmail: vi.fn() }))
vi.mock('../../../server/utils/world-invitation-atomic', () => ({}))
vi.hoisted(() => {
  ;(globalThis as unknown as { useRuntimeConfig: () => unknown }).useRuntimeConfig = () => ({ public: { appBaseUrl: 'https://eldra.example' } })
})

const bypassesCache = (options: { query?: { filter?: unknown } }) => JSON.stringify(options?.query?.filter ?? {}).includes('uncached:')

beforeEach(() => {
  m.committed.world = []
  m.committed.campaign = []
  ;[m.dx, m.accept, m.can, m.principal].forEach(fn => fn.mockReset())
  m.can.mockReturnValue(true)
  m.principal.mockResolvedValue({})
  // Acceptance "commits" rows straight to the database (Postgres), which the
  // Directus cache never sees.
  m.accept.mockImplementation(async () => {
    m.committed.world = [{ id: 'm1', world_id: 7, account_id: 'acct-1', role: 'player' }]
    m.committed.campaign = [{ id: 'c1', campaign_id: 'camp-1', world_id: 7, account_id: 'acct-1', status: 'active' }]
    return { ok: true, alreadyAccepted: false }
  })
  // The Directus response cache: a read WITHOUT a cache-busting clause keeps
  // returning the stale pre-join answer. Cache clearing, if attempted, fails.
  m.dx.mockImplementation(async (path: string, options: { query?: { filter?: unknown } }) => {
    if (path === '/utils/cache/clear') throw Object.assign(new Error('forbidden'), { statusCode: 403 })
    if (path === '/items/world_invite_links') {
      return { data: [{ id: 'link-1', world_id: 7, campaign_id: 'camp-1', party_id: null, status: 'active', max_uses: 8, accepted_count: 0, created_by_account_id: 'gm-1', expires_at: new Date(Date.now() + 1e8).toISOString() }] }
    }
    if (path === '/items/world_invite_link_acceptances') return { data: [] }
    if (path === '/items/world_memberships') return { data: bypassesCache(options) ? m.committed.world : [] }
    if (path === '/items/campaign_memberships') return { data: bypassesCache(options) ? m.committed.campaign : [] }
    throw new Error(`unexpected ${path}`)
  })
})

describe('membership reads are authoritative across processes', () => {
  it('a join accepted on process A is recognised by independent process B despite a stale cache and no cache clearing; removal is effective too', async () => {
    // Process A accepts the join.
    const processA = await import('../../../server/utils/world-invite-links')
    await expect(processA.joinInviteLink('tok', 'acct-1')).resolves.toMatchObject({ ok: true })
    expect(m.dx).not.toHaveBeenCalledWith('/utils/cache/clear', expect.anything())

    // Process B: brand-new module graph, no memory shared with A.
    vi.resetModules()
    const { listMembershipsForAccount, membershipExists } = await import('../../../server/utils/world-memberships')
    const { getActiveCampaignMembership, listActiveCampaignMembershipsForAccount } = await import('../../../server/utils/campaigns')

    expect((await listMembershipsForAccount(['acct-1'])).map(r => r.role)).toEqual(['player'])
    expect(await membershipExists(7, 'acct-1')).toBe(true)
    expect(await getActiveCampaignMembership('camp-1', 'acct-1')).toMatchObject({ status: 'active' })
    expect((await listActiveCampaignMembershipsForAccount(7, 'acct-1')).length).toBe(1)

    // Removal (committed straight to Postgres) is effective immediately.
    m.committed.world = []
    m.committed.campaign = []
    expect(await listMembershipsForAccount(['acct-1'])).toEqual([])
    expect(await membershipExists(7, 'acct-1')).toBe(false)
    expect(await getActiveCampaignMembership('camp-1', 'acct-1')).toBeNull()
  })
})
