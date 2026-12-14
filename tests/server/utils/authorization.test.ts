// Unit tests for the Phase 0 + Phase 2 authorization module
// (server/utils/authorization.ts). See
// .github/docs/architecture/ownership-and-permissions.md (Revision 2) §9
// (Authorization), §12 Phase 0, and §8.5/§12 Phase 2 for the design under
// test.
//
// server/utils/directus.ts and server/utils/world-memberships.ts both rely
// on Nuxt/Nitro auto-imports and/or Directus HTTP calls that do not exist
// under plain Vitest -- the established pattern in this repo (see
// tests/server/utils/rules-packages.test.ts) is to mock both modules at
// the boundary rather than let them execute. resolvePrincipal's/can()'s
// own logic is what is under test here, not Directus's HTTP behavior.

import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  fetchDirectusMeMock,
  getSessionTokenMock,
  directusRequestMock,
  listMembershipsForAccountMock,
  resolveAccountForIdentityMock,
  getAccountByIdMock,
  listLegacyDirectusUuidSubjectsForAccountMock,
  listPlatformGrantsMock,
  getEldraSessionTokenMock,
  resolveEldraSessionMock,
  getLocalSessionTokenMock,
  resolveLocalSessionMock,
  refreshLocalSessionCredentialMock
} = vi.hoisted(() => ({
  fetchDirectusMeMock: vi.fn(),
  getSessionTokenMock: vi.fn(),
  directusRequestMock: vi.fn(),
  listMembershipsForAccountMock: vi.fn(),
  resolveAccountForIdentityMock: vi.fn(),
  getAccountByIdMock: vi.fn(),
  listLegacyDirectusUuidSubjectsForAccountMock: vi.fn(),
  listPlatformGrantsMock: vi.fn(),
  getEldraSessionTokenMock: vi.fn(),
  resolveEldraSessionMock: vi.fn(),
  getLocalSessionTokenMock: vi.fn(),
  resolveLocalSessionMock: vi.fn(),
  refreshLocalSessionCredentialMock: vi.fn()
}))

vi.mock('../../../server/utils/directus', () => ({
  fetchDirectusMe: fetchDirectusMeMock,
  getSessionToken: getSessionTokenMock,
  directusRequest: directusRequestMock
}))

// Password Recovery for Invited Players: resolveAuthenticatedAccount now
// checks a THIRD session kind first, ahead of the Eldra-OIDC and legacy
// Directus branches below -- mocked at the boundary like every other
// session kind here. The default below (empty token) is what makes every
// EXISTING test keep passing unchanged -- "no local-session cookie
// present."
vi.mock('../../../server/utils/local-sessions', () => ({
  getLocalSessionToken: getLocalSessionTokenMock,
  resolveLocalSession: resolveLocalSessionMock,
  refreshLocalSessionCredential: refreshLocalSessionCredentialMock
}))

vi.mock('../../../server/utils/world-memberships', () => ({
  listMembershipsForAccount: listMembershipsForAccountMock
}))

// Phase 1: resolvePrincipal now resolves an ELDRA Account from the
// Directus session rather than treating the Directus user id as the
// account id, and reads platform capabilities from explicit grant rows.
// Both are mocked at the module boundary, the same way the Directus and
// membership modules already are.
vi.mock('../../../server/utils/eldra-accounts', () => ({
  DIRECTUS_PROVIDER: 'directus',
  resolveAccountForIdentity: resolveAccountForIdentityMock,
  getAccountById: getAccountByIdMock,
  listLegacyDirectusUuidSubjectsForAccount: listLegacyDirectusUuidSubjectsForAccountMock,
  listPlatformGrants: listPlatformGrantsMock
}))

// OIDC (this task): resolvePrincipal now checks an Eldra-issued session
// FIRST, before ever looking at the Directus cookie. Mocked at the
// boundary like everything else here; the default below (empty token) is
// what makes every EXISTING Directus-path test keep passing unchanged --
// it is exactly "no Eldra session cookie present."
vi.mock('../../../server/utils/eldra-sessions', () => ({
  getEldraSessionToken: getEldraSessionTokenMock,
  resolveEldraSession: resolveEldraSessionMock
}))

vi.mock('../../../server/utils/accounts', () => ({
  formatAccountDisplayName: (row: any) =>
    `${String(row?.first_name ?? '').trim()} ${String(row?.last_name ?? '').trim()}`.trim() ||
    String(row?.email ?? '')
}))

import {
  can,
  MAX_TRACKED_RESOLUTIONS,
  requireCapability,
  resolvePrincipal,
  RESOLUTION_TIMEOUT_MS,
  WORLD_ROLE_CAPABILITIES,
  type Principal
} from '../../../server/utils/authorization'
import type { WorldMembershipRecord } from '../../../server/utils/world-memberships'

// resolvePrincipal only ever threads its `event` argument through to
// (mocked) getSessionToken/fetchDirectusMe/getEldraSessionToken/
// getLocalSessionToken -- it never reads anything off it directly, so an
// empty object stands in for a real H3Event here. This relies on EVERY
// cookie-reading call resolveAuthenticatedAccount makes being mocked at
// the module boundary (directus.ts, eldra-sessions.ts, local-sessions.ts)
// -- an unmocked one would call h3's real getCookie against this fake
// event and throw, which is exactly what happened when the local-session
// branch was added without its own mock here.
const fakeEvent = {} as any

// Directus wraps every /users/me response in a `{ data: {...} }` envelope
// -- these mocks return that SAME wrapped shape deliberately, matching
// what fetchDirectusMe actually returns in production. An earlier version
// of these fixtures returned the unwrapped fields directly, which let
// resolvePrincipal's missing `response?.data ?? response` unwrap (fixed
// below) pass 900+ tests while being completely broken against a real
// Directus response -- see the dedicated regression test in the
// 'resolvePrincipal -- Directus response envelope' describe block below.
function directusAdminUser(overrides: Record<string, any> = {}) {
  return {
    data: {
      id: 'admin-account-1',
      email: 'admin@example.com',
      role: {
        id: 'role-admin',
        name: 'Administrator',
        policies: [{ policy: { admin_access: true, app_access: true } }]
      },
      ...overrides
    }
  }
}

function directusNonAdminUser(overrides: Record<string, any> = {}) {
  return {
    data: {
      id: 'player-account-1',
      email: 'player@example.com',
      role: {
        id: 'role-public',
        name: 'Public',
        policies: [{ policy: { admin_access: false, app_access: true } }]
      },
      ...overrides
    }
  }
}

function membership(overrides: Partial<WorldMembershipRecord> = {}): WorldMembershipRecord {
  return {
    id: 'membership-1',
    worldId: '5',
    accountId: 'account-1',
    role: 'player',
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides
  }
}

// A promise this test controls the settlement of, so a mocked Directus
// call can be made to stay pending across several `resolvePrincipal`
// calls fired without awaiting -- the only way to prove two calls
// genuinely OVERLAPPED in time rather than one simply finishing before
// the other started.
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function expectThrowsWithStatus(fn: () => void, statusCode: number) {
  let caught: any
  try {
    fn()
    throw new Error('expected fn() to throw, but it did not')
  } catch (error) {
    caught = error
  }
  expect(caught).toBeDefined()
  expect((caught as { statusCode?: number }).statusCode).toBe(statusCode)
}

// The Eldra Account the mocked identity store resolves a Directus subject
// to. Deliberately NOT shaped like a Directus uuid, and deliberately
// unrelated to the `id` the Directus fixtures above return -- every
// assertion that accountId is the Eldra id rather than the Directus one
// depends on the two being visibly different.
const ELDRA_ACCOUNT_ID = 'eldra-account-0001'

beforeEach(() => {
  fetchDirectusMeMock.mockReset()
  getSessionTokenMock.mockReset()
  directusRequestMock.mockReset()
  listMembershipsForAccountMock.mockReset()
  resolveAccountForIdentityMock.mockReset()
  getAccountByIdMock.mockReset()
  listLegacyDirectusUuidSubjectsForAccountMock.mockReset()
  listPlatformGrantsMock.mockReset()
  getEldraSessionTokenMock.mockReset()
  resolveEldraSessionMock.mockReset()
  getLocalSessionTokenMock.mockReset()
  resolveLocalSessionMock.mockReset()
  refreshLocalSessionCredentialMock.mockReset()

  listMembershipsForAccountMock.mockResolvedValue([]) // no memberships, unless a test overrides it
  resolveAccountForIdentityMock.mockResolvedValue({
    id: ELDRA_ACCOUNT_ID,
    displayName: 'Admin User',
    status: 'active'
  })
  listLegacyDirectusUuidSubjectsForAccountMock.mockResolvedValue([])
  listPlatformGrantsMock.mockResolvedValue([]) // no platform grants, unless a test overrides it
  // No Eldra session cookie by default -- every EXISTING test below is a
  // Directus-session test and must fall through to that branch exactly
  // as before OIDC existed.
  getEldraSessionTokenMock.mockReturnValue('')
  // No local-session cookie by default, for the identical reason --
  // Password Recovery for Invited Players added this as the FIRST branch
  // resolveAuthenticatedAccount checks, so every EXISTING test (Directus
  // or OIDC) must fall through it exactly as before this feature existed.
  getLocalSessionTokenMock.mockReturnValue('')
})

describe('resolvePrincipal', () => {
  it('returns null when there is no session token (unauthenticated caller)', async () => {
    getSessionTokenMock.mockReturnValue('')

    const principal = await resolvePrincipal(fakeEvent)

    expect(principal).toBeNull()
    expect(fetchDirectusMeMock).not.toHaveBeenCalled() // deny-by-default: no session, no Directus call at all
  })

  it('returns null when the session token is invalid or expired', async () => {
    getSessionTokenMock.mockReturnValue('stale-token')
    fetchDirectusMeMock.mockRejectedValue(new Error('401 from Directus'))

    const principal = await resolvePrincipal(fakeEvent)

    expect(principal).toBeNull()
  })

  it('returns null when Directus reports no user id', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue({})

    const principal = await resolvePrincipal(fakeEvent)

    expect(principal).toBeNull()
  })

  // ---------------------------------------------------------------------
  // PHASE 1: Eldra Account identity. These replace the old
  // "temporary single-user mode" tests, which asserted that an
  // authenticated Directus Administrator implicitly held every capability
  // everywhere.
  // ---------------------------------------------------------------------

  it('Principal.accountId is the ELDRA Account id, never the Directus user id', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue(directusAdminUser())

    const principal = await resolvePrincipal(fakeEvent)

    expect(principal).not.toBeNull()
    expect(principal!.accountId).toBe(ELDRA_ACCOUNT_ID)
    expect(principal!.accountId).not.toBe('admin-account-1')
  })

  it('resolves the Account by (provider, provider_subject) only -- never by email or display name', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue(directusAdminUser())

    await resolvePrincipal(fakeEvent)

    expect(resolveAccountForIdentityMock).toHaveBeenCalledTimes(1)
    const [input] = resolveAccountForIdentityMock.mock.calls[0]
    expect(input.provider).toBe('directus')
    expect(input.providerSubject).toBe('admin-account-1')
    // The display name is provisioning seed data, not a lookup key, and
    // there is no email field at all -- matching an Account by a mutable,
    // reassignable address is the takeover vector §6.2 rule 2 forbids.
    expect(Object.keys(input).sort()).toEqual(['displayName', 'provider', 'providerSubject'])
  })

  it('a Directus ADMIN with no Eldra platform grant holds NO platform capability -- Directus admin is not Eldra admin', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue(directusAdminUser())
    listPlatformGrantsMock.mockResolvedValue([])

    const principal = await resolvePrincipal(fakeEvent)

    expect(principal).not.toBeNull()
    expect(principal!.platformCapabilities.size).toBe(0)
    expect(can(principal, 'platform.breakglass.enter', { kind: 'platform' })).toBe(false)
    expect(can(principal, 'platform.settings.manage', { kind: 'platform' })).toBe(false)
    // ...and no World-scope fallback either.
    expect(can(principal, 'world.rules.activate', { kind: 'world', worldId: 'any-world' })).toBe(false)
  })

  it('an explicit Eldra platform grant is what confers platform capability -- and only the granted ones', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue(directusAdminUser())
    listPlatformGrantsMock.mockResolvedValue(['platform.settings.manage', 'platform.world.list'])

    const principal = await resolvePrincipal(fakeEvent)

    // Second argument is the per-resolution AbortSignal the
    // overload/lifetime-bound follow-up now threads through every call on
    // this chain -- see authorization.ts's own resolvePrincipal header.
    expect(listPlatformGrantsMock).toHaveBeenCalledWith(ELDRA_ACCOUNT_ID, expect.anything())
    expect(can(principal, 'platform.settings.manage', { kind: 'platform' })).toBe(true)
    expect(can(principal, 'platform.world.list', { kind: 'platform' })).toBe(true)
    expect(can(principal, 'platform.world.delete', { kind: 'platform' })).toBe(false)
    // A platform grant is still not a World grant.
    expect(can(principal, 'world.read', { kind: 'world', worldId: 'any-world' })).toBe(false)
  })

  it('a Directus NON-admin cannot acquire platform capability by authenticating -- grants are the only source', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue(directusNonAdminUser())
    listPlatformGrantsMock.mockResolvedValue([])

    const principal = await resolvePrincipal(fakeEvent)

    expect(principal).not.toBeNull()
    expect(principal!.accountId).toBe(ELDRA_ACCOUNT_ID)
    expect(principal!.platformCapabilities.size).toBe(0)
    expect(can(principal, 'platform.settings.manage', { kind: 'platform' })).toBe(false)
    expect(can(principal, 'world.read', { kind: 'world', worldId: 'any-world' })).toBe(false)
  })

  it('an unrecognized grant row is inert -- a hand-edited capability cannot widen the vocabulary', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue(directusAdminUser())
    listPlatformGrantsMock.mockResolvedValue([
      'platform.settings.manage',
      'platform.everything',
      '*',
      'world.delete'
    ])

    const principal = await resolvePrincipal(fakeEvent)

    expect([...principal!.platformCapabilities]).toEqual(['platform.settings.manage'])
    expect(can(principal, 'platform.world.delete', { kind: 'platform' })).toBe(false)
  })

  it('a suspended Eldra Account is treated as unauthenticated even though Directus accepted the session', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue(directusAdminUser())
    resolveAccountForIdentityMock.mockResolvedValue({
      id: ELDRA_ACCOUNT_ID,
      displayName: 'Suspended Admin',
      status: 'suspended'
    })

    const principal = await resolvePrincipal(fakeEvent)

    expect(principal).toBeNull()
  })

  it('memberships are looked up by the Eldra Account id AND every linked provider subject -- pre-Phase-1 rows still resolve', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue(directusNonAdminUser())
    listLegacyDirectusUuidSubjectsForAccountMock.mockResolvedValue(['player-account-1'])
    listMembershipsForAccountMock.mockResolvedValue([
      // The row shape that exists in the live store today: keyed by the
      // DIRECTUS user id, written before Eldra Accounts existed.
      membership({ worldId: '4', accountId: 'player-account-1', role: 'player' })
    ])

    const principal = await resolvePrincipal(fakeEvent)

    expect(listMembershipsForAccountMock).toHaveBeenCalledWith([ELDRA_ACCOUNT_ID, 'player-account-1'], expect.anything())
    expect(principal!.accountLookupKeys).toEqual([ELDRA_ACCOUNT_ID, 'player-account-1'])
    // Same person, same role, same capabilities as before the account-id change.
    expect(can(principal, 'world.read', { kind: 'world', worldId: '4' })).toBe(true)
    expect(can(principal, 'world.character.create', { kind: 'world', worldId: '4' })).toBe(true)
    expect(can(principal, 'world.delete', { kind: 'world', worldId: '4' })).toBe(false)
  })

  it('deduplicates the lookup keys', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue(directusNonAdminUser())
    listLegacyDirectusUuidSubjectsForAccountMock.mockResolvedValue([ELDRA_ACCOUNT_ID, 'subject-a', 'subject-a'])

    const principal = await resolvePrincipal(fakeEvent)

    expect(principal!.accountLookupKeys).toEqual([ELDRA_ACCOUNT_ID, 'subject-a'])
  })

  it('an authenticated account with no memberships resolves to a Principal with zero world capabilities', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue(directusNonAdminUser())
    listMembershipsForAccountMock.mockResolvedValue([])

    const principal = await resolvePrincipal(fakeEvent)

    expect(principal).not.toBeNull()
    expect(can(principal, 'world.read', { kind: 'world', worldId: 'any-world' })).toBe(false)
  })

  it('a membership row gets real world capabilities from it -- world capabilities populated', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue(directusNonAdminUser({ id: 'player-account-1' }))
    listMembershipsForAccountMock.mockResolvedValue([membership({ worldId: '5', accountId: ELDRA_ACCOUNT_ID, role: 'player' })])

    const principal = await resolvePrincipal(fakeEvent)

    expect(can(principal, 'world.read', { kind: 'world', worldId: '5' })).toBe(true)
    expect(can(principal, 'world.character.create', { kind: 'world', worldId: '5' })).toBe(true)
    expect(can(principal, 'world.delete', { kind: 'world', worldId: '5' })).toBe(false) // player never gets this
    expect(can(principal, 'world.read', { kind: 'world', worldId: 'some-other-world' })).toBe(false) // no membership there
  })

  it('a fully-granted platform administrator with a lesser membership is bound by it -- Platform Admin is not a world superuser', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue(directusAdminUser({ id: 'admin-account-1' }))
    listPlatformGrantsMock.mockResolvedValue(['platform.settings.manage', 'platform.world.delete'])
    listMembershipsForAccountMock.mockResolvedValue([membership({ worldId: '5', accountId: ELDRA_ACCOUNT_ID, role: 'observer' })])

    const principal = await resolvePrincipal(fakeEvent)

    // World 5 has an explicit (observer) membership -- it governs, full stop.
    expect(can(principal, 'world.read', { kind: 'world', worldId: '5' })).toBe(true)
    expect(can(principal, 'world.delete', { kind: 'world', worldId: '5' })).toBe(false)
    expect(can(principal, 'world.rules.activate', { kind: 'world', worldId: '5' })).toBe(false)

    // PHASE 1 BEHAVIOR CHANGE: a World with no membership row used to fall
    // back to the admin bypass. It no longer does, for anyone.
    expect(can(principal, 'world.delete', { kind: 'world', worldId: 'unmigrated-world' })).toBe(false)
    expect(can(principal, 'world.read', { kind: 'world', worldId: 'unmigrated-world' })).toBe(false)
  })

  // PHASE 1 BEHAVIOR CHANGE (authorization preflight, finding B). This test
  // previously asserted that a failed membership read "degrades to zero
  // world capabilities (never throws)". That looked safe and was not: an
  // empty capability map sent can()'s world branch into the admin
  // fallback, so a Directus outage WIDENED an administrator's access to
  // every World. A failed read and an empty result are different facts and
  // must not produce the same Principal.
  it('fails closed when membership data cannot be read -- never a Principal that reads as "no memberships"', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue(directusAdminUser())
    listPlatformGrantsMock.mockResolvedValue(['platform.settings.manage'])
    listMembershipsForAccountMock.mockRejectedValue(new Error('collection does not exist yet'))

    await expect(resolvePrincipal(fakeEvent)).rejects.toThrow('collection does not exist yet')
  })

  it('fails closed when the Eldra Account itself cannot be resolved', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue(directusAdminUser())
    resolveAccountForIdentityMock.mockRejectedValue(new Error('identity store unavailable'))

    await expect(resolvePrincipal(fakeEvent)).rejects.toThrow('identity store unavailable')
  })

  it('fails closed when platform grants cannot be read -- no silent demotion either', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue(directusAdminUser())
    listPlatformGrantsMock.mockRejectedValue(new Error('grants unavailable'))

    await expect(resolvePrincipal(fakeEvent)).rejects.toThrow('grants unavailable')
  })
})

// ---------------------------------------------------------------------
// OIDC (this task): resolvePrincipal now resolves an Account from EITHER
// an Eldra-issued session OR a Directus one. These pin that the two
// branches are mutually exclusive (the Eldra-session branch, when a
// token is present, is checked FIRST and never falls through to
// Directus), and that an OIDC-authenticated Principal is built through
// the exact same path (accountLookupKeys, world/platform capabilities,
// buildPrincipal) as a Directus one -- proving OIDC authentication
// cannot bypass or shortcut Eldra's own authorization resolution.
// ---------------------------------------------------------------------

describe('resolvePrincipal -- Eldra-issued session (OIDC)', () => {
  it('resolves a Principal from an Eldra session token, never touching Directus at all', async () => {
    getEldraSessionTokenMock.mockReturnValue('raw-eldra-token')
    resolveEldraSessionMock.mockResolvedValue({ accountId: ELDRA_ACCOUNT_ID })
    getAccountByIdMock.mockResolvedValue({ id: ELDRA_ACCOUNT_ID, displayName: 'OIDC User', status: 'active' })
    listPlatformGrantsMock.mockResolvedValue(['platform.world.list'])

    const principal = await resolvePrincipal(fakeEvent)

    expect(principal).not.toBeNull()
    expect(principal!.accountId).toBe(ELDRA_ACCOUNT_ID)
    expect(can(principal, 'platform.world.list', { kind: 'platform' })).toBe(true)
    expect(fetchDirectusMeMock).not.toHaveBeenCalled()
    expect(getSessionTokenMock).not.toHaveBeenCalled()
    expect(resolveAccountForIdentityMock).not.toHaveBeenCalled()
  })

  it('returns null for an invalid/expired/revoked Eldra session token -- fail closed, never falls through to Directus', async () => {
    getEldraSessionTokenMock.mockReturnValue('stale-or-revoked-token')
    resolveEldraSessionMock.mockResolvedValue(null)
    getSessionTokenMock.mockReturnValue('a-directus-token-that-must-be-ignored')

    const principal = await resolvePrincipal(fakeEvent)

    expect(principal).toBeNull()
    expect(fetchDirectusMeMock).not.toHaveBeenCalled()
  })

  it('returns null when the session resolves but its Account no longer exists', async () => {
    getEldraSessionTokenMock.mockReturnValue('raw-eldra-token')
    resolveEldraSessionMock.mockResolvedValue({ accountId: 'deleted-account' })
    getAccountByIdMock.mockResolvedValue(null)

    const principal = await resolvePrincipal(fakeEvent)

    expect(principal).toBeNull()
  })

  it('returns null for a suspended Account, even with a valid Eldra session token', async () => {
    getEldraSessionTokenMock.mockReturnValue('raw-eldra-token')
    resolveEldraSessionMock.mockResolvedValue({ accountId: ELDRA_ACCOUNT_ID })
    getAccountByIdMock.mockResolvedValue({ id: ELDRA_ACCOUNT_ID, displayName: 'X', status: 'suspended' })

    const principal = await resolvePrincipal(fakeEvent)

    expect(principal).toBeNull()
  })

  it('a first-login OIDC Account with no grants and no memberships holds zero capabilities -- never a default/elevated Principal', async () => {
    getEldraSessionTokenMock.mockReturnValue('raw-eldra-token')
    resolveEldraSessionMock.mockResolvedValue({ accountId: ELDRA_ACCOUNT_ID })
    getAccountByIdMock.mockResolvedValue({ id: ELDRA_ACCOUNT_ID, displayName: 'New OIDC User', status: 'active' })
    listPlatformGrantsMock.mockResolvedValue([])
    listMembershipsForAccountMock.mockResolvedValue([])

    const principal = await resolvePrincipal(fakeEvent)

    expect(principal).not.toBeNull()
    expect(principal!.platformCapabilities.size).toBe(0)
    expect(can(principal, 'platform.settings.manage', { kind: 'platform' })).toBe(false)
    expect(can(principal, 'world.read', { kind: 'world', worldId: 'any-world' })).toBe(false)
  })

  it('fails closed (propagates) when the Eldra session store itself cannot be read', async () => {
    getEldraSessionTokenMock.mockReturnValue('raw-eldra-token')
    resolveEldraSessionMock.mockRejectedValue(new Error('session store unavailable'))

    await expect(resolvePrincipal(fakeEvent)).rejects.toThrow('session store unavailable')
  })

  it('an EMPTY Eldra session token cookie falls through to the Directus branch, exactly like no cookie at all', async () => {
    getEldraSessionTokenMock.mockReturnValue('')
    getSessionTokenMock.mockReturnValue('a-real-directus-token')
    fetchDirectusMeMock.mockResolvedValue(directusAdminUser())

    const principal = await resolvePrincipal(fakeEvent)

    expect(principal).not.toBeNull()
    expect(resolveEldraSessionMock).not.toHaveBeenCalled()
    expect(fetchDirectusMeMock).toHaveBeenCalled()
  })
})

describe('resolvePrincipal -- Directus response envelope (regression)', () => {
  // Directus wraps single-item responses in `{ data: {...} }`. fetchDirectusMe
  // returns that envelope as-is; resolvePrincipal previously read `user.id`
  // directly on the STILL-WRAPPED object instead of `user.data.id`, so
  // `accountId` was always undefined and resolvePrincipal always returned
  // null for every real Directus response -- authenticated or not, expired
  // token or fresh. Every other consumer of this exact shape already
  // unwrapped it correctly (server/api/auth/login.post.ts's `me?.data || me`,
  // app/composables/useAuth.ts's `normalizeUser`), which is why this was a
  // resolvePrincipal-only defect. These two tests pin both the real shape
  // and the defensive fallback so this cannot silently regress again.
  it('unwraps a real Directus-shaped { data: {...} } response', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue({
      data: {
        id: 'account-wrapped',
        role: { policies: [{ policy: { admin_access: true } }] }
      }
    })

    const principal = await resolvePrincipal(fakeEvent)

    expect(principal).not.toBeNull()
    // The Directus subject inside the envelope is what gets read and
    // handed to the identity store; the Account id it maps to is what
    // lands on the Principal.
    expect(resolveAccountForIdentityMock).toHaveBeenCalledWith(
      expect.objectContaining({ providerSubject: 'account-wrapped' }),
      expect.anything()
    )
    expect(principal!.accountId).toBe(ELDRA_ACCOUNT_ID)
  })

  it('also tolerates an already-unwrapped response (defensive fallback, not the shape Directus actually sends)', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue({
      id: 'account-flat',
      role: { policies: [{ policy: { admin_access: true } }] }
    })

    const principal = await resolvePrincipal(fakeEvent)

    expect(principal).not.toBeNull()
    expect(resolveAccountForIdentityMock).toHaveBeenCalledWith(
      expect.objectContaining({ providerSubject: 'account-flat' }),
      expect.anything()
    )
    expect(principal!.accountId).toBe(ELDRA_ACCOUNT_ID)
  })
})

describe('WORLD_ROLE_CAPABILITIES', () => {
  it('owner holds every world capability', () => {
    expect(WORLD_ROLE_CAPABILITIES.owner).toContain('world.delete')
    expect(WORLD_ROLE_CAPABILITIES.owner).toContain('world.transfer_ownership')
    expect(WORLD_ROLE_CAPABILITIES.owner).toContain('world.rules.activate')
  })

  it('gm holds everything except delete and transfer_ownership', () => {
    expect(WORLD_ROLE_CAPABILITIES.gm).not.toContain('world.delete')
    expect(WORLD_ROLE_CAPABILITIES.gm).not.toContain('world.transfer_ownership')
    expect(WORLD_ROLE_CAPABILITIES.gm).toContain('world.rules.activate')
    expect(WORLD_ROLE_CAPABILITIES.gm).toContain('world.character.approve')
  })

  it('worldbuilder holds content-authority capabilities but not table-authority ones', () => {
    expect(WORLD_ROLE_CAPABILITIES.worldbuilder).toContain('world.entity.edit')
    expect(WORLD_ROLE_CAPABILITIES.worldbuilder).toContain('world.map.edit')
    expect(WORLD_ROLE_CAPABILITIES.worldbuilder).not.toContain('world.rules.activate')
    expect(WORLD_ROLE_CAPABILITIES.worldbuilder).not.toContain('world.grant.issue')
    expect(WORLD_ROLE_CAPABILITIES.worldbuilder).not.toContain('world.roll.see_gm')
  })

  it('player can create/edit own characters and roll, nothing else', () => {
    expect(WORLD_ROLE_CAPABILITIES.player).toEqual(
      expect.arrayContaining(['world.read', 'world.character.create', 'world.character.edit_own', 'world.roll.execute'])
    )
    expect(WORLD_ROLE_CAPABILITIES.player).not.toContain('world.character.edit_any')
    expect(WORLD_ROLE_CAPABILITIES.player).not.toContain('world.entity.edit')
  })

  it('observer can only read', () => {
    expect(WORLD_ROLE_CAPABILITIES.observer).toEqual(['world.read'])
  })
})

describe('can', () => {
  it('denies every capability for a null principal -- deny-by-default', () => {
    expect(can(null, 'platform.account.manage', { kind: 'platform' })).toBe(false)
    expect(can(null, 'world.read', { kind: 'world', worldId: '1' })).toBe(false)
  })

  // PHASE 1 BEHAVIOR CHANGE: these two previously asserted that
  // `temporarySingleUserMode` granted every platform capability, and every
  // world capability on any World without a membership row. Both of those
  // implicit grants are gone -- platform capability comes only from
  // eldra_platform_grants, and World capability only from a membership row.
  it('platform capability comes only from explicitly granted capabilities', () => {
    const principal: Principal = {
      accountId: 'admin-1',
      platformCapabilities: new Set(['platform.world.delete']),
      worldCapabilities: new Map(),
      accountLookupKeys: ['admin-1']
    }

    expect(can(principal, 'platform.world.delete', { kind: 'platform' })).toBe(true)
    expect(can(principal, 'platform.contentpack.install', { kind: 'platform' })).toBe(false)
  })

  it('there is no admin fallback for a World with no membership row -- not even for every platform capability at once', () => {
    const principal: Principal = {
      accountId: 'admin-1',
      platformCapabilities: new Set([
        'platform.settings.manage',
        'platform.world.create',
        'platform.world.list',
        'platform.world.delete',
        'platform.breakglass.enter'
      ]),
      worldCapabilities: new Map(), // no membership rows at all
      accountLookupKeys: ['admin-1']
    }

    expect(can(principal, 'world.delete', { kind: 'world', worldId: 'world-a' })).toBe(false)
    expect(can(principal, 'world.read', { kind: 'world', worldId: 'world-b' })).toBe(false)
  })

  it('owner can(): a real owner membership grants every world capability for that world', () => {
    const principal: Principal = {
      accountId: 'account-1',
      platformCapabilities: new Set(),
      worldCapabilities: new Map([['world-5', new Set(WORLD_ROLE_CAPABILITIES.owner)]]),
      accountLookupKeys: []
    }

    expect(can(principal, 'world.delete', { kind: 'world', worldId: 'world-5' })).toBe(true)
    expect(can(principal, 'world.transfer_ownership', { kind: 'world', worldId: 'world-5' })).toBe(true)
    expect(can(principal, 'world.rules.activate', { kind: 'world', worldId: 'world-5' })).toBe(true)
  })

  it('player cannot(): a real player membership does not grant owner/gm-only capabilities', () => {
    const principal: Principal = {
      accountId: 'account-2',
      platformCapabilities: new Set(),
      worldCapabilities: new Map([['world-5', new Set(WORLD_ROLE_CAPABILITIES.player)]]),
      accountLookupKeys: []
    }

    expect(can(principal, 'world.delete', { kind: 'world', worldId: 'world-5' })).toBe(false)
    expect(can(principal, 'world.rules.activate', { kind: 'world', worldId: 'world-5' })).toBe(false)
    expect(can(principal, 'world.member.invite', { kind: 'world', worldId: 'world-5' })).toBe(false)
    // but a Player's own capabilities still work
    expect(can(principal, 'world.character.create', { kind: 'world', worldId: 'world-5' })).toBe(true)
    expect(can(principal, 'world.roll.execute', { kind: 'world', worldId: 'world-5' })).toBe(true)
  })

  it('a real membership is authoritative for a platform administrator -- an admin bound to observer stays observer for that world', () => {
    const principal: Principal = {
      accountId: 'admin-1',
      platformCapabilities: new Set(['platform.settings.manage', 'platform.world.delete']),
      worldCapabilities: new Map([['world-5', new Set(WORLD_ROLE_CAPABILITIES.observer)]]),
      accountLookupKeys: ['admin-1']
    }

    expect(can(principal, 'world.read', { kind: 'world', worldId: 'world-5' })).toBe(true)
    expect(can(principal, 'world.delete', { kind: 'world', worldId: 'world-5' })).toBe(false)
    // PHASE 1: an unmigrated World no longer falls back -- it is closed.
    expect(can(principal, 'world.delete', { kind: 'world', worldId: 'other-world' })).toBe(false)
  })

  it('a powerless (non-admin, non-temporary) principal is denied every capability', () => {
    const principal: Principal = {
      accountId: 'player-1',
      platformCapabilities: new Set(),
      worldCapabilities: new Map(),
      accountLookupKeys: []
    }

    expect(can(principal, 'world.read', { kind: 'world', worldId: '1' })).toBe(false)
    expect(can(principal, 'platform.world.list', { kind: 'platform' })).toBe(false)
  })

  it('a principal with explicit world capabilities is granted only what it holds, per world', () => {
    const principal: Principal = {
      accountId: 'player-2',
      platformCapabilities: new Set(),
      worldCapabilities: new Map([['world-5', new Set(['world.read'])]]),
      accountLookupKeys: []
    }

    expect(can(principal, 'world.read', { kind: 'world', worldId: 'world-5' })).toBe(true)
    expect(can(principal, 'world.delete', { kind: 'world', worldId: 'world-5' })).toBe(false)
    expect(can(principal, 'world.read', { kind: 'world', worldId: 'other-world' })).toBe(false)
  })

  it('a principal with explicit platform capabilities is granted only what it holds', () => {
    const principal: Principal = {
      accountId: 'staff-1',
      platformCapabilities: new Set(['platform.world.list']),
      worldCapabilities: new Map(),
      accountLookupKeys: []
    }

    expect(can(principal, 'platform.world.list', { kind: 'platform' })).toBe(true)
    expect(can(principal, 'platform.world.delete', { kind: 'platform' })).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Content Studio capability regression. A real deployment incident: the
// owner could open Game Admin (gated by platform.settings.manage) but
// Content Studio's own API calls answered "Missing capability
// 'platform.contentworkspace.view'". Root cause was an un-repeated grant
// step (see content-workspaces-pass-a-handoff.md), never a bug in can()
// itself -- this locks down that can() was never the problem, and proves
// the actual fix (a grant) is both necessary and sufficient.
// ---------------------------------------------------------------------------

describe('can -- Content Studio capability (deployment incident regression)', () => {
  it('a World-only administrator (owner role, zero platform grants) is denied platform.contentworkspace.view', () => {
    const principal: Principal = {
      accountId: 'world-owner-1',
      platformCapabilities: new Set(),
      worldCapabilities: new Map([['world-5', new Set(WORLD_ROLE_CAPABILITIES.owner)]]),
      accountLookupKeys: []
    }

    expect(can(principal, 'platform.contentworkspace.view', { kind: 'platform' })).toBe(false)
  })

  it('an ordinary player is denied platform.contentworkspace.view', () => {
    const principal: Principal = {
      accountId: 'player-3',
      platformCapabilities: new Set(),
      worldCapabilities: new Map([['world-5', new Set(WORLD_ROLE_CAPABILITIES.player)]]),
      accountLookupKeys: []
    }

    expect(can(principal, 'platform.contentworkspace.view', { kind: 'platform' })).toBe(false)
  })

  it('holding the broader Game Admin gate (platform.settings.manage) does NOT also grant platform.contentworkspace.view -- the exact gap this incident reports', () => {
    const principal: Principal = {
      accountId: 'admin-pre-phase-1',
      platformCapabilities: new Set(['platform.settings.manage', 'platform.account.manage', 'platform.world.create']),
      worldCapabilities: new Map(),
      accountLookupKeys: []
    }

    // Reaches Game Admin -- useAuth.ts's isAdmin checks exactly this.
    expect(can(principal, 'platform.settings.manage', { kind: 'platform' })).toBe(true)
    // ...but Content Studio's own routes require the specific capability,
    // which a pre-this-phase grant set never included.
    expect(can(principal, 'platform.contentworkspace.view', { kind: 'platform' })).toBe(false)
    expect(can(principal, 'platform.contentworkspace.create', { kind: 'platform' })).toBe(false)
    expect(can(principal, 'platform.contentworkspace.edit', { kind: 'platform' })).toBe(false)
  })

  it('granting exactly the three Content Studio capabilities resolves it -- confirms the fix is a grant, not a code change', () => {
    const principal: Principal = {
      accountId: 'admin-upgraded-1',
      platformCapabilities: new Set([
        'platform.settings.manage',
        'platform.contentworkspace.view',
        'platform.contentworkspace.create',
        'platform.contentworkspace.edit'
      ]),
      worldCapabilities: new Map(),
      accountLookupKeys: []
    }

    expect(can(principal, 'platform.contentworkspace.view', { kind: 'platform' })).toBe(true)
    expect(can(principal, 'platform.contentworkspace.create', { kind: 'platform' })).toBe(true)
    expect(can(principal, 'platform.contentworkspace.edit', { kind: 'platform' })).toBe(true)
  })
})

describe('requireCapability', () => {
  it('throws 401 when there is no principal (unauthenticated)', () => {
    expectThrowsWithStatus(() => requireCapability(null, 'world.read', { kind: 'world', worldId: '1' }), 401)
  })

  it('throws 403 when the principal exists but lacks the capability', () => {
    const principal: Principal = {
      accountId: 'player-1',
      platformCapabilities: new Set(),
      worldCapabilities: new Map(),
      accountLookupKeys: []
    }

    expectThrowsWithStatus(() => requireCapability(principal, 'world.read', { kind: 'world', worldId: '1' }), 403)
  })

  it('does not throw when the principal holds the capability', () => {
    const principal: Principal = {
      accountId: 'admin-1',
      platformCapabilities: new Set(),
      worldCapabilities: new Map([['1', new Set(WORLD_ROLE_CAPABILITIES.gm)]]),
      accountLookupKeys: ['admin-1']
    }

    expect(() => requireCapability(principal, 'world.rules.activate', { kind: 'world', worldId: '1' })).not.toThrow()
  })
})

// ---------------------------------------------------------------------------
// IN-FLIGHT RESOLUTION COALESCING -- Eldra production outage, 2026-12-02.
// See resolvePrincipal's own header comment in authorization.ts for the
// full account of why this exists (a confirmed, demonstrated amplification
// defect -- NOT a confirmed cause of that specific outage, which remains
// unproven). These tests prove the coalescing wrapper's own behavior in
// isolation; every test above it in this file already proves
// resolvePrincipalUncached's own authorization logic is byte-for-byte
// unchanged.
// ---------------------------------------------------------------------------

describe('resolvePrincipal -- in-flight resolution coalescing', () => {
  it('concurrent requests with the identical session token execute exactly ONE resolution chain', async () => {
    getSessionTokenMock.mockReturnValue('same-token')
    const gate = deferred<any>()
    fetchDirectusMeMock.mockImplementation(() => gate.promise)

    const call1 = resolvePrincipal(fakeEvent)
    const call2 = resolvePrincipal(fakeEvent)
    const call3 = resolvePrincipal(fakeEvent)

    // All three are already pending on the SAME underlying call --
    // fetchDirectusMe was invoked exactly once despite three callers.
    expect(fetchDirectusMeMock).toHaveBeenCalledTimes(1)

    gate.resolve(directusAdminUser())
    const [p1, p2, p3] = await Promise.all([call1, call2, call3])

    expect(fetchDirectusMeMock).toHaveBeenCalledTimes(1)
    expect(resolveAccountForIdentityMock).toHaveBeenCalledTimes(1)
    expect(p1).not.toBeNull()
    expect(p1!.accountId).toBe(p2!.accountId)
    expect(p1!.accountId).toBe(p3!.accountId)
  })

  // Measured reduction at THIS file's own mocking boundary -- five
  // mocked collaborator functions, each called once regardless of burst
  // size. Stated precisely, because an earlier version of this comment
  // conflated this "5" with the chain's real round-trip count: this file
  // mocks eldra-accounts.ts wholesale, so `resolveAccountForIdentity`
  // here is ONE opaque mocked call even though its real implementation
  // performs two real Directus round trips on the hot path. The TRUE,
  // real-chain count (6 for this branch, 5 awaited + 1 detached for the
  // Eldra-OIDC branch) is measured separately, against the REAL
  // eldra-accounts.ts/eldra-sessions.ts code, in
  // authorization-coalescing.integration.test.ts -- that file's own
  // numbers are the ones the incident report cites.
  it('measured reduction (at this file\'s mocking boundary): a 25-way concurrent burst on one session performs the SAME backend work as a single request, not 25x it', async () => {
    const BURST_SIZE = 25
    getSessionTokenMock.mockReturnValue('burst-session-token')
    const gate = deferred<any>()
    fetchDirectusMeMock.mockImplementation(() => gate.promise)
    listMembershipsForAccountMock.mockResolvedValue([membership({ role: 'gm', worldId: '5' })])
    listPlatformGrantsMock.mockResolvedValue(['platform.settings.manage'])

    const calls = Array.from({ length: BURST_SIZE }, () => resolvePrincipal(fakeEvent))
    gate.resolve(directusAdminUser())
    const results = await Promise.all(calls)

    // Every one of the 25 callers still gets a fully-formed, correct
    // Principal -- coalescing is invisible to correctness.
    expect(results.every((p) => p !== null)).toBe(true)
    expect(new Set(results.map((p) => p!.accountId)).size).toBe(1)

    // The actual measured reduction: BURST_SIZE requests, ONE backend
    // chain -- a 25x reduction at every one of the five Directus-layer
    // calls this chain makes, not merely at the first one.
    expect(fetchDirectusMeMock).toHaveBeenCalledTimes(1)
    expect(resolveAccountForIdentityMock).toHaveBeenCalledTimes(1)
    expect(listLegacyDirectusUuidSubjectsForAccountMock).toHaveBeenCalledTimes(1)
    expect(listMembershipsForAccountMock).toHaveBeenCalledTimes(1)
    expect(listPlatformGrantsMock).toHaveBeenCalledTimes(1)
  })

  it('different sessions remain isolated -- distinct tokens never share a resolution or leak into each other\'s result', async () => {
    const eventA = { session: 'A' } as any
    const eventB = { session: 'B' } as any

    getSessionTokenMock.mockImplementation((e: any) => (e.session === 'A' ? 'token-a' : 'token-b'))
    fetchDirectusMeMock.mockImplementation((e: any) =>
      Promise.resolve(e.session === 'A' ? directusAdminUser({ id: 'directus-user-a' }) : directusNonAdminUser({ id: 'directus-user-b' }))
    )
    resolveAccountForIdentityMock.mockImplementation((input: any) =>
      Promise.resolve({ id: `eldra-account-${input.providerSubject}`, displayName: 'X', status: 'active' })
    )

    const [principalA, principalB] = await Promise.all([
      resolvePrincipal(eventA),
      resolvePrincipal(eventB)
    ])

    expect(fetchDirectusMeMock).toHaveBeenCalledTimes(2) // never coalesced together
    expect(principalA!.accountId).toBe('eldra-account-directus-user-a')
    expect(principalB!.accountId).toBe('eldra-account-directus-user-b')
    expect(principalA!.accountId).not.toBe(principalB!.accountId)
  })

  it('an Eldra-issued session and a Directus session never share a coalescing slot even if their raw token strings happened to be identical', async () => {
    const eventEldra = { kind: 'eldra' } as any
    const eventDirectus = { kind: 'directus' } as any
    const sharedRawToken = 'identical-raw-value'

    getEldraSessionTokenMock.mockImplementation((e: any) => (e.kind === 'eldra' ? sharedRawToken : ''))
    getSessionTokenMock.mockImplementation((e: any) => (e.kind === 'directus' ? sharedRawToken : ''))

    resolveEldraSessionMock.mockResolvedValue({ accountId: 'eldra-session-account', expiresAt: new Date(Date.now() + 60_000).toISOString() })
    getAccountByIdMock.mockResolvedValue({ id: 'eldra-session-account', displayName: 'Eldra', status: 'active' })

    fetchDirectusMeMock.mockResolvedValue(directusAdminUser({ id: 'directus-user-x' }))
    resolveAccountForIdentityMock.mockResolvedValue({ id: 'directus-session-account', displayName: 'Directus', status: 'active' })

    const [eldraPrincipal, directusPrincipal] = await Promise.all([
      resolvePrincipal(eventEldra),
      resolvePrincipal(eventDirectus)
    ])

    expect(eldraPrincipal!.accountId).toBe('eldra-session-account')
    expect(directusPrincipal!.accountId).toBe('directus-session-account')
    // Both independently did their own I/O -- neither reused the other's
    // in-flight (or completed) resolution.
    expect(resolveEldraSessionMock).toHaveBeenCalledTimes(1)
    expect(fetchDirectusMeMock).toHaveBeenCalledTimes(1)
  })

  it('a request made after the in-flight resolution has settled performs a BRAND NEW resolution -- no completed-result TTL caching', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue(directusAdminUser())

    const first = await resolvePrincipal(fakeEvent)
    expect(fetchDirectusMeMock).toHaveBeenCalledTimes(1)

    const second = await resolvePrincipal(fakeEvent)
    expect(fetchDirectusMeMock).toHaveBeenCalledTimes(2) // a second, independent attempt -- not reused
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
  })

  it('a failed resolution clears its entry -- the next request for the SAME session resolves fresh and can succeed', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue(directusAdminUser())
    listMembershipsForAccountMock.mockRejectedValueOnce(new Error('world_memberships unavailable'))

    await expect(resolvePrincipal(fakeEvent)).rejects.toThrow('world_memberships unavailable')

    listMembershipsForAccountMock.mockResolvedValueOnce([])
    const recovered = await resolvePrincipal(fakeEvent)

    expect(recovered).not.toBeNull()
    expect(fetchDirectusMeMock).toHaveBeenCalledTimes(2) // a genuinely fresh attempt, never a cached rejection
  })

  it('concurrent waiters on a resolution that ultimately fails ALL observe the same failure -- fail-closed, no stale success for any of them', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue(directusAdminUser())
    const gate = deferred<any>()
    listMembershipsForAccountMock.mockImplementation(() => gate.promise)

    const call1 = resolvePrincipal(fakeEvent)
    const call2 = resolvePrincipal(fakeEvent)

    gate.reject(new Error('world_memberships unavailable'))

    await expect(call1).rejects.toThrow('world_memberships unavailable')
    await expect(call2).rejects.toThrow('world_memberships unavailable')
    expect(fetchDirectusMeMock).toHaveBeenCalledTimes(1) // one shared chain, not two independent failures
  })

  it('a membership change made between two settled resolutions is observed by the next fresh one -- role removal is never masked by a prior result', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue(directusAdminUser())
    listMembershipsForAccountMock.mockResolvedValueOnce([membership({ role: 'gm', worldId: '5' })])

    const before = await resolvePrincipal(fakeEvent)
    expect(can(before, 'world.rules.activate', { kind: 'world', worldId: '5' })).toBe(true)

    listMembershipsForAccountMock.mockResolvedValueOnce([]) // membership revoked between the two calls
    const after = await resolvePrincipal(fakeEvent)

    expect(can(after, 'world.rules.activate', { kind: 'world', worldId: '5' })).toBe(false)
  })

  it('an account disabled between two settled resolutions is observed by the next fresh one', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue(directusAdminUser())
    resolveAccountForIdentityMock.mockResolvedValueOnce({ id: ELDRA_ACCOUNT_ID, displayName: 'Admin', status: 'active' })

    const before = await resolvePrincipal(fakeEvent)
    expect(before).not.toBeNull()

    resolveAccountForIdentityMock.mockResolvedValueOnce({ id: ELDRA_ACCOUNT_ID, displayName: 'Admin', status: 'suspended' })
    const after = await resolvePrincipal(fakeEvent)

    expect(after).toBeNull()
  })

  // OVERLOAD/LIFETIME follow-up -- real cancellation, exercised via a mock
  // that actually listens for the abort the way a real `fetch` call would
  // (unlike fetchDirectusMeMock elsewhere in this file, which is never
  // given the signal at all -- see resolveAuthenticatedAccount's own
  // documented cancellation limitation). `listMembershipsForAccount` IS on
  // the signal-reachable part of the chain, so it is the right mock to
  // stall at for this test.
  it('a stalled backend is bounded by the CHAIN\'s own deadline (real cancellation, not merely a caller giving up) -- it cleans up, and a later request for the same session recovers', async () => {
    getSessionTokenMock.mockReturnValue('token')
    fetchDirectusMeMock.mockResolvedValue(directusAdminUser())

    let capturedSignal: AbortSignal | undefined
    listMembershipsForAccountMock.mockImplementation((_keys: string[], signal?: AbortSignal) => {
      capturedSignal = signal
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason ?? new Error('aborted')))
      })
    })

    vi.useFakeTimers()
    try {
      const waiter = resolvePrincipal(fakeEvent)
      const waiterOutcome = expect(waiter).rejects.toThrow(/exceeded/)
      await vi.advanceTimersByTimeAsync(RESOLUTION_TIMEOUT_MS + 10)
      await waiterOutcome
    } finally {
      // try/finally -- so a failed assertion above can never leave fake
      // timers active for every test that runs after this one in the file.
      vi.useRealTimers()
    }

    // REAL cancellation: the signal the stalled call actually received was
    // aborted, not merely abandoned by a caller that stopped watching it.
    expect(capturedSignal?.aborted).toBe(true)

    // Only the one underlying attempt was ever made -- the deadline did
    // not spawn a second, retried resolution for the same session while
    // the first was still (believed to be) running.
    expect(fetchDirectusMeMock).toHaveBeenCalledTimes(1)

    // Cleanup: the entry is gone once the chain itself (not a caller)
    // settled it, so a fresh request for the SAME session performs a
    // genuinely new resolution and can succeed.
    listMembershipsForAccountMock.mockReset().mockResolvedValueOnce([])
    const after = await resolvePrincipal(fakeEvent)
    expect(after).not.toBeNull()
    expect(fetchDirectusMeMock).toHaveBeenCalledTimes(2)
  })

  it('a rejected in-flight resolution produces NO unhandled promise rejection', async () => {
    const unhandled: unknown[] = []
    const onUnhandledRejection = (reason: unknown) => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandledRejection)

    try {
      getSessionTokenMock.mockReturnValue('token')
      fetchDirectusMeMock.mockResolvedValue(directusAdminUser())
      listMembershipsForAccountMock.mockRejectedValueOnce(new Error('world_memberships unavailable'))

      const call1 = resolvePrincipal(fakeEvent)
      const call2 = resolvePrincipal(fakeEvent)

      await expect(call1).rejects.toThrow('world_memberships unavailable')
      await expect(call2).rejects.toThrow('world_memberships unavailable')

      // Give any stray unhandled-rejection microtask a chance to surface
      // before asserting none did -- the cleanup chain's own discarded
      // `.finally()` promise is exactly what this would catch if its
      // `.catch(() => {})` were ever removed.
      await new Promise((resolve) => setImmediate(resolve))
    } finally {
      process.off('unhandledRejection', onUnhandledRejection)
    }

    expect(unhandled).toEqual([])
  })

  // ITEM 1 -- fail closed at capacity. Fills the map to EXACTLY
  // MAX_TRACKED_RESOLUTIONS with genuinely still-pending, distinct
  // sessions (each with its OWN deferred gate, so every one can be
  // cleanly settled afterward -- the in-flight map is module-scoped and
  // must not leak a permanently-pending entry into later tests in this
  // file).
  it('at capacity: an EXISTING key still joins its pending resolution; a NEW distinct key fails closed with a controlled error and starts NO backend chain', async () => {
    const gates = Array.from({ length: MAX_TRACKED_RESOLUTIONS }, () => deferred<any>())
    const fillEvents = Array.from({ length: MAX_TRACKED_RESOLUTIONS }, (_, index) => ({ seq: index }) as any)

    getSessionTokenMock.mockImplementation((e: any) => `token-${e.seq}`)
    fetchDirectusMeMock.mockImplementation((e: any) => gates[e.seq].promise)

    const fillCalls = fillEvents.map((event) => resolvePrincipal(event))
    expect(fetchDirectusMeMock).toHaveBeenCalledTimes(MAX_TRACKED_RESOLUTIONS)

    // An EXISTING key (one already tracked, still pending) always joins,
    // even though the map is completely full -- the cap bounds new,
    // distinct concurrent chains, never callers of one already in flight.
    const joinerCall = resolvePrincipal(fillEvents[0])
    expect(fetchDirectusMeMock).toHaveBeenCalledTimes(MAX_TRACKED_RESOLUTIONS) // no extra call for the joiner

    // A brand-new, never-before-seen key arrives now, strictly at
    // capacity -- fails closed with a controlled error, and crucially
    // starts NO backend chain for it at all (replaces the old
    // "uncoalesced fallback" behavior/test).
    const overflowEvent = { seq: 'overflow' } as any
    await expect(resolvePrincipal(overflowEvent)).rejects.toMatchObject({ statusCode: 503 })
    expect(fetchDirectusMeMock).toHaveBeenCalledTimes(MAX_TRACKED_RESOLUTIONS) // still no extra call

    // Settle everything cleanly so no entry leaks, pending, into a later
    // test in this file.
    gates.forEach((gate) => gate.resolve(directusAdminUser()))
    const fillResults = await Promise.all(fillCalls)
    const joinerResult = await joinerCall
    expect(fillResults.every((principal) => principal !== null)).toBe(true)
    expect(joinerResult).not.toBeNull()
  })

  it('one caller mutating the Set/Map inside the Principal it received cannot change what another concurrent caller already received', async () => {
    getSessionTokenMock.mockReturnValue('token')
    const gate = deferred<any>()
    fetchDirectusMeMock.mockImplementation(() => gate.promise)
    listMembershipsForAccountMock.mockResolvedValue([membership({ role: 'player', worldId: '5' })])

    const call1 = resolvePrincipal(fakeEvent)
    const call2 = resolvePrincipal(fakeEvent)
    gate.resolve(directusAdminUser())

    const [p1, p2] = await Promise.all([call1, call2])
    expect(p1).not.toBeNull()
    expect(p2).not.toBeNull()
    expect(Object.isFrozen(p1)).toBe(true)
    expect(Object.isFrozen(p2)).toBe(true)

    // Each coalesced caller received its OWN Set/Map instance, not a
    // shared reference -- a precondition for the mutation below to prove
    // anything (mutating a shared reference would trivially "work").
    expect(p1!.worldCapabilities).not.toBe(p2!.worldCapabilities)
    expect(p1!.platformCapabilities).not.toBe(p2!.platformCapabilities)

    // A hostile or buggy downstream mutation via an explicit cast --
    // exactly the kind of cast a repo-wide search (see authorization.ts's
    // own comment) confirms does not exist anywhere today, exercised
    // here directly rather than merely assumed absent.
    ;(p1!.worldCapabilities as Map<string, Set<string>>).set('999', new Set(['forged.capability']))
    ;(p1!.platformCapabilities as Set<string>).add('platform.breakglass.enter')

    expect(p2!.worldCapabilities.has('999')).toBe(false)
    expect(Array.from(p2!.platformCapabilities)).not.toContain('platform.breakglass.enter')
    expect(can(p2, 'platform.breakglass.enter', { kind: 'platform' })).toBe(false)
  })
})
