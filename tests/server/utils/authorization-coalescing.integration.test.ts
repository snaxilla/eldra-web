// READ-VISIBILITY POLICY pass, principal-coalescing follow-up, item 3.
// The main authorization.test.ts suite mocks eldra-accounts.ts/
// eldra-sessions.ts/world-memberships.ts WHOLESALE at the module
// boundary -- which means `resolveAccountForIdentity` is exercised there
// as ONE opaque mocked call, hiding that its own real implementation
// performs TWO real Directus round trips (findIdentityLinkByKey,
// findAccountById) on the hot "existing identity" path. That is exactly
// why an earlier report measured "5" (five mocked collaborator
// functions) while narrating "6" (the real round-trip count) -- the two
// numbers were never actually the same claim. This file closes that gap:
// it mocks ONLY the true I/O boundary (directus.ts's own
// `directusServiceRequest`/`fetchDirectusMe`/`getSessionToken`), and lets
// the REAL eldra-accounts.ts/eldra-sessions.ts/world-memberships.ts code
// run, so the reduction claim is measured against the actual chain
// `resolvePrincipal` really executes -- for BOTH session kinds, not only
// the Directus one.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  directusServiceRequestMock,
  fetchDirectusMeMock,
  getSessionTokenMock,
  getEldraSessionTokenMock,
  getLocalSessionTokenMock
} = vi.hoisted(() => ({
  directusServiceRequestMock: vi.fn(),
  fetchDirectusMeMock: vi.fn(),
  getSessionTokenMock: vi.fn(),
  getEldraSessionTokenMock: vi.fn(),
  getLocalSessionTokenMock: vi.fn()
}))

// `directusServiceRequest` is the one function eldra-accounts.ts,
// eldra-sessions.ts, AND world-memberships.ts all import from this SAME
// module -- mocking it here intercepts every one of their real calls,
// since those are cross-module imports (unlike fetchDirectusMe's own
// internal call to directusRequest, a same-file reference this boundary
// does not reach -- which is exactly why fetchDirectusMe itself is still
// mocked as one opaque unit below, matching authorization.test.ts's own
// established convention and resolveAuthenticatedAccount's own documented
// cancellation-limitation boundary).
vi.mock('../../../server/utils/directus', () => ({
  directusServiceRequest: directusServiceRequestMock,
  fetchDirectusMe: fetchDirectusMeMock,
  getSessionToken: getSessionTokenMock
}))

vi.mock('../../../server/utils/eldra-sessions', async () => {
  const actual = await vi.importActual<typeof import('../../../server/utils/eldra-sessions')>(
    '../../../server/utils/eldra-sessions'
  )
  return {
    ...actual,
    getEldraSessionToken: getEldraSessionTokenMock
    // resolveEldraSession is NOT overridden -- its real implementation
    // runs, hitting the mocked directusServiceRequest above.
  }
})

vi.mock('../../../server/utils/accounts', () => ({
  formatAccountDisplayName: (row: any) =>
    `${String(row?.first_name ?? '').trim()} ${String(row?.last_name ?? '').trim()}`.trim() || String(row?.email ?? '')
}))

// Password Recovery for Invited Players: resolveAuthenticatedAccount now
// checks a local-session cookie FIRST, ahead of both branches this file
// measures. Mocked to report "no local-session cookie present" (this
// file's own real-chain measurement is about the OIDC/Directus chains,
// not this feature) -- without this, the real h3 getCookie call inside
// local-sessions.ts throws against the bare `fakeEvent` object below.
vi.mock('../../../server/utils/local-sessions', () => ({
  getLocalSessionToken: getLocalSessionTokenMock
}))

const { resolvePrincipal } = await import('../../../server/utils/authorization')

const fakeEvent = {} as any
const WORLD_ID = '5'
const ELDRA_ACCOUNT_ID = 'eldra-account-real-0001'

function directusMeResponse() {
  return {
    data: {
      id: 'directus-user-real-1',
      email: 'admin@example.com',
      role: { id: 'role-admin', name: 'Administrator', policies: [{ policy: { admin_access: true, app_access: true } }] }
    }
  }
}

beforeEach(() => {
  directusServiceRequestMock.mockReset()
  fetchDirectusMeMock.mockReset()
  getSessionTokenMock.mockReset()
  getEldraSessionTokenMock.mockReset().mockReturnValue('') // no Eldra session by default
  getLocalSessionTokenMock.mockReset().mockReturnValue('') // no local session by default
})

describe('resolvePrincipal -- Directus-session branch, REAL resolveAccountForIdentity (not mocked away)', () => {
  it('measures the TRUE round-trip count: fetchDirectusMe(1) + identity-link-by-key(1) + account-by-id(1) + identity-links-by-account(1) + memberships(1) + platform-grants(1) = 6', async () => {
    getSessionTokenMock.mockReturnValue('directus-token')
    fetchDirectusMeMock.mockResolvedValue(directusMeResponse())

    // Real `directusServiceRequest` call sites hit, in the order
    // resolveAccountForIdentity/resolvePrincipalUncached actually make
    // them: identity-link lookup, account lookup, legacy-subjects lookup,
    // memberships, platform grants.
    directusServiceRequestMock.mockImplementation(async (path: string, options: any) => {
      if (path === '/items/eldra_identity_links' && options?.query?.filter?.identity_key) {
        return { data: [{ id: 'link-1', account_id: ELDRA_ACCOUNT_ID, provider: 'directus', provider_subject: 'directus-user-real-1' }] }
      }
      if (path === '/items/eldra_accounts') {
        return { data: [{ id: ELDRA_ACCOUNT_ID, display_name: 'Admin', status: 'active' }] }
      }
      if (path === '/items/eldra_identity_links' && options?.query?.filter?.account_id) {
        return { data: [{ id: 'link-1', account_id: ELDRA_ACCOUNT_ID, provider: 'directus', provider_subject: 'directus-user-real-1' }] }
      }
      if (path === '/items/world_memberships') {
        return { data: [{ id: 'm-1', world_id: WORLD_ID, account_id: ELDRA_ACCOUNT_ID, role: 'gm', created_at: '2026-01-01T00:00:00Z' }] }
      }
      if (path === '/items/eldra_platform_grants') {
        return { data: [{ capability: 'platform.settings.manage' }] }
      }
      throw new Error(`Unexpected directusServiceRequest call in test: ${path} ${JSON.stringify(options?.query ?? {})}`)
    })

    const principal = await resolvePrincipal(fakeEvent)

    expect(principal).not.toBeNull()
    expect(principal!.accountId).toBe(ELDRA_ACCOUNT_ID)
    expect(fetchDirectusMeMock).toHaveBeenCalledTimes(1)
    expect(directusServiceRequestMock).toHaveBeenCalledTimes(5)
    // 1 (fetchDirectusMe, opaque) + 5 (real directusServiceRequest calls) = 6 --
    // the number the module header and incident report now both state.
  })

  it('concurrent requests on this SAME real chain still execute it exactly once -- coalescing holds even with resolveAccountForIdentity\'s real internal structure, not just its mock', async () => {
    getSessionTokenMock.mockReturnValue('directus-token-concurrent')
    fetchDirectusMeMock.mockResolvedValue(directusMeResponse())
    directusServiceRequestMock.mockImplementation(async (path: string, options: any) => {
      if (path === '/items/eldra_identity_links' && options?.query?.filter?.identity_key) {
        return { data: [{ id: 'link-1', account_id: ELDRA_ACCOUNT_ID, provider: 'directus', provider_subject: 'directus-user-real-1' }] }
      }
      if (path === '/items/eldra_accounts') {
        return { data: [{ id: ELDRA_ACCOUNT_ID, display_name: 'Admin', status: 'active' }] }
      }
      if (path === '/items/eldra_identity_links') {
        return { data: [] }
      }
      if (path === '/items/world_memberships') {
        return { data: [] }
      }
      if (path === '/items/eldra_platform_grants') {
        return { data: [] }
      }
      return { data: [] }
    })

    const [p1, p2, p3] = await Promise.all([
      resolvePrincipal(fakeEvent),
      resolvePrincipal(fakeEvent),
      resolvePrincipal(fakeEvent)
    ])

    expect(p1!.accountId).toBe(p2!.accountId)
    expect(p1!.accountId).toBe(p3!.accountId)
    expect(fetchDirectusMeMock).toHaveBeenCalledTimes(1)
    expect(directusServiceRequestMock).toHaveBeenCalledTimes(5) // not 15
  })
})

describe('resolvePrincipal -- Eldra-issued (OIDC) session branch, REAL resolveEldraSession/getAccountById (not mocked away)', () => {
  it('measures the TRUE round-trip count: session lookup(1, awaited) + account-by-id(1) + identity-links-by-account(1) + memberships(1) + platform-grants(1) = 5 AWAITED round trips, plus one separate, detached, fire-and-forget last_used_at write that is never part of this chain\'s own lifetime', async () => {
    getEldraSessionTokenMock.mockReturnValue('eldra-oidc-token')

    const calls: string[] = []
    directusServiceRequestMock.mockImplementation(async (path: string, options: any) => {
      calls.push(path)
      if (path === '/items/eldra_sessions' && (options?.method ?? 'GET') === 'GET') {
        return {
          data: [{
            id: 'session-1',
            account_id: ELDRA_ACCOUNT_ID,
            expires_at: new Date(Date.now() + 60_000).toISOString(),
            revoked_at: null
          }]
        }
      }
      if (path.startsWith('/items/eldra_sessions/') && options?.method === 'PATCH') {
        // The fire-and-forget last_used_at write -- never awaited by
        // resolveEldraSession, so resolvePrincipal's own result does not
        // wait on this settling either way.
        return { data: {} }
      }
      if (path === '/items/eldra_accounts') {
        return { data: [{ id: ELDRA_ACCOUNT_ID, display_name: 'Eldra User', status: 'active' }] }
      }
      if (path === '/items/eldra_identity_links') {
        return { data: [] }
      }
      if (path === '/items/world_memberships') {
        return { data: [] }
      }
      if (path === '/items/eldra_platform_grants') {
        return { data: [] }
      }
      return { data: [] }
    })

    const principal = await resolvePrincipal(fakeEvent)

    expect(principal).not.toBeNull()
    expect(principal!.accountId).toBe(ELDRA_ACCOUNT_ID)
    // fetchDirectusMe is never called at all on this branch.
    expect(fetchDirectusMeMock).not.toHaveBeenCalled()

    const awaitedChainCalls = calls.filter((path) => !(path.startsWith('/items/eldra_sessions/')))
    expect(awaitedChainCalls).toHaveLength(5) // session lookup, account-by-id, identity-links-by-account, memberships, platform-grants

    // Give the detached PATCH -- fired but never awaited by
    // resolveEldraSession -- a chance to also have been issued, so the
    // full, honest count (5 awaited + 1 detached) is visible rather than
    // racing it.
    await new Promise((resolve) => setImmediate(resolve))
    expect(calls.filter((path) => path.startsWith('/items/eldra_sessions/'))).toHaveLength(1)
    expect(calls).toHaveLength(6) // 5 awaited + 1 detached write -- not part of the chain's own bounded lifetime
  })
})

describe('measured reduction against the REAL chain (not the wholesale-mocked one) -- the number the incident report cites', () => {
  it('a 25-way concurrent burst on one Directus session performs the SAME 6 real round trips as a single request, not 25x them', async () => {
    const BURST_SIZE = 25
    getSessionTokenMock.mockReturnValue('burst-token')
    fetchDirectusMeMock.mockResolvedValue(directusMeResponse())
    directusServiceRequestMock.mockImplementation(async (path: string, options: any) => {
      if (path === '/items/eldra_identity_links' && options?.query?.filter?.identity_key) {
        return { data: [{ id: 'link-1', account_id: ELDRA_ACCOUNT_ID, provider: 'directus', provider_subject: 'directus-user-real-1' }] }
      }
      if (path === '/items/eldra_accounts') {
        return { data: [{ id: ELDRA_ACCOUNT_ID, display_name: 'Admin', status: 'active' }] }
      }
      if (path === '/items/eldra_identity_links') {
        return { data: [] }
      }
      if (path === '/items/world_memberships') {
        return { data: [] }
      }
      if (path === '/items/eldra_platform_grants') {
        return { data: [] }
      }
      return { data: [] }
    })

    const results = await Promise.all(Array.from({ length: BURST_SIZE }, () => resolvePrincipal(fakeEvent)))

    expect(results.every((principal) => principal !== null)).toBe(true)
    expect(new Set(results.map((principal) => principal!.accountId)).size).toBe(1)

    // The measured number: BURST_SIZE requests, ONE real chain -- 1
    // fetchDirectusMe call and exactly 5 real directusServiceRequest
    // calls (6 total), not 25x either -- a 25x reduction at every hop of
    // the ACTUAL chain, not an approximation from a mocked collaborator.
    expect(fetchDirectusMeMock).toHaveBeenCalledTimes(1)
    expect(directusServiceRequestMock).toHaveBeenCalledTimes(5)
  })
})
