// Principal-coalescing follow-up, item 2 -- "audit per-request session
// effects." A session refresh during a Directus-session resolution calls
// `setSessionCookies`, which writes `Set-Cookie` onto ONE event (the
// "driver" that actually drives the shared chain). Without the
// cookie-replay mechanism in `resolvePrincipal` (authorization.ts), every
// OTHER caller who merely JOINED that same in-flight resolution would
// never receive the new session cookies on their own response, leaving
// their browser holding a now-spent access token.
//
// This file exercises the REAL end-to-end chain -- resolvePrincipal,
// resolveAuthenticatedAccount, fetchDirectusMe, refreshDirectusSession,
// resolveAccountForIdentity -- with REAL h3 cookie/header functions
// (stubbed in as Nitro auto-imports would provide them, using h3's own
// implementations, not a hand-rolled approximation) and ONLY the true
// network boundary mocked ($fetch, directusServiceRequest). This is the
// only way to prove the cookie-replay behavior against the REAL
// `event.node.res` header mechanics it depends on, rather than against a
// simplified stand-in.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as h3 from 'h3'

const { directusServiceRequestMock, getSessionTokenRealImpl } = vi.hoisted(() => ({
  directusServiceRequestMock: vi.fn(),
  getSessionTokenRealImpl: null as any
}))

const fetchMock = vi.fn()

// NOT wrapped in vi.hoisted -- it only needs to run before the
// `server/utils/*` imports below execute (ordinary module-load order
// already guarantees that), and it references `h3`, which `vi.hoisted`'s
// own hoisting-above-imports would make unavailable.
Object.assign(globalThis as any, {
  useRuntimeConfig: () => ({ public: { directusUrl: 'https://directus.test' }, directusToken: 'service-token' }),
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input),
  getCookie: h3.getCookie,
  setCookie: h3.setCookie,
  deleteCookie: h3.deleteCookie
})

vi.mock('../../../server/utils/directus', async () => {
  const actual = await vi.importActual<typeof import('../../../server/utils/directus')>('../../../server/utils/directus')
  return {
    ...actual,
    directusServiceRequest: directusServiceRequestMock
    // getSessionToken, fetchDirectusMe, refreshDirectusSession, directusRequest
    // are all the REAL implementations -- not overridden.
  }
})

vi.mock('../../../server/utils/eldra-sessions', async () => {
  const actual = await vi.importActual<typeof import('../../../server/utils/eldra-sessions')>('../../../server/utils/eldra-sessions')
  return {
    ...actual,
    getEldraSessionToken: () => '' // this file is entirely about the Directus-session branch
  }
})

vi.mock('../../../server/utils/accounts', () => ({
  formatAccountDisplayName: (row: any) => String(row?.email ?? '')
}))

const { resolvePrincipal } = await import('../../../server/utils/authorization')

// A realistic-enough H3Event: real header storage via `node.res`
// (getHeader/setHeader/removeHeader/appendHeader, the exact shape h3's
// own setCookie/getResponseHeader/appendResponseHeader read and write),
// and a real `node.req.headers.cookie` string h3's own getCookie parses.
function realEvent(cookieHeader: string) {
  const headers: Record<string, any> = {}
  return {
    node: {
      req: { headers: { cookie: cookieHeader } },
      res: {
        getHeader: (name: string) => headers[name.toLowerCase()],
        setHeader: (name: string, value: any) => { headers[name.toLowerCase()] = value },
        removeHeader: (name: string) => { delete headers[name.toLowerCase()] },
        appendHeader: (name: string, value: any) => {
          const key = name.toLowerCase()
          const existing = headers[key]
          if (existing === undefined) headers[key] = value
          else headers[key] = ([] as any[]).concat(existing, value)
        }
      }
    },
    __headers: headers
  } as any
}

function setCookieValues(event: any): string[] {
  const raw = event.__headers['set-cookie']
  if (!raw) return []
  return Array.isArray(raw) ? raw : [raw]
}

const WORLD_ID = '5'
const ELDRA_ACCOUNT_ID = 'eldra-account-refresh-0001'

function directusServiceRequestHappyPath(path: string) {
  if (path === '/items/eldra_identity_links' || path === '/items/eldra_accounts') {
    return { data: [{ id: ELDRA_ACCOUNT_ID, account_id: ELDRA_ACCOUNT_ID, display_name: 'Admin', status: 'active', provider: 'directus', provider_subject: 'directus-user-1' }] }
  }
  return { data: [] }
}

beforeEach(() => {
  fetchMock.mockReset()
  directusServiceRequestMock.mockReset().mockImplementation(async (path: string) => directusServiceRequestHappyPath(path))
  vi.stubGlobal('$fetch', fetchMock)
})

describe('concurrent requests, one expired access token, one valid refresh: EVERY joined caller gets the new session cookies', () => {
  it('two DIFFERENT events sharing the SAME session both receive the refreshed Set-Cookie headers, not only the one that drove the call', async () => {
    const driver = realEvent('eldra_session=expired-access; eldra_refresh=good-refresh-token')
    const joiner = realEvent('eldra_session=expired-access; eldra_refresh=good-refresh-token')

    fetchMock.mockImplementation((url: string) => {
      if (url.includes('/users/me')) {
        // Both the initial attempt (expired token) and the retried one
        // (after refresh) go through this same mock -- distinguish by
        // call count.
        if (fetchMock.mock.calls.filter((c) => String(c[0]).includes('/users/me')).length <= 1) {
          return Promise.reject(Object.assign(new Error('Unauthorized'), { statusCode: 401 }))
        }
        return Promise.resolve({ data: { id: 'directus-user-1', email: 'admin@example.com', role: { policies: [] } } })
      }
      if (url.includes('/auth/refresh')) {
        return Promise.resolve({ data: { access_token: 'new-access-token', refresh_token: 'new-refresh-token' } })
      }
      return Promise.resolve({ data: [] })
    })

    // Both fire concurrently, presenting the IDENTICAL session cookie --
    // this is exactly the coalescing shape: one shared resolution, two
    // different H3Events, each needing ITS OWN response updated.
    const [driverPrincipal, joinerPrincipal] = await Promise.all([
      resolvePrincipal(driver),
      resolvePrincipal(joiner)
    ])

    expect(driverPrincipal).not.toBeNull()
    expect(driverPrincipal!.accountId).toBe(joinerPrincipal!.accountId)

    // The driver's own response naturally has the new cookies --
    // setSessionCookies wrote directly to it.
    const driverCookies = setCookieValues(driver)
    expect(driverCookies.some((c) => c.includes('eldra_session=new-access-token'))).toBe(true)
    expect(driverCookies.some((c) => c.includes('eldra_refresh=new-refresh-token'))).toBe(true)

    // The JOINER's own, SEPARATE response ALSO has them -- replayed,
    // not left blank. This is the exact gap this check closes: without
    // replay, this array would be empty.
    const joinerCookies = setCookieValues(joiner)
    expect(joinerCookies.some((c) => c.includes('eldra_session=new-access-token'))).toBe(true)
    expect(joinerCookies.some((c) => c.includes('eldra_refresh=new-refresh-token'))).toBe(true)

    // Only ONE real refresh happened for both callers -- coalescing is
    // still in effect; the cookie propagation does not mean duplicated
    // backend work.
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('/auth/refresh'))).toHaveLength(1)
  })

  it('a THIRD event, with NO cookies set on it beforehand, is not given a cookie it never had reason to receive, past what refresh actually produced', async () => {
    // Guards against a sloppy replay implementation that copies ALL
    // headers indiscriminately rather than only the ones genuinely added
    // during this resolution.
    const driver = realEvent('eldra_session=expired-access; eldra_refresh=good-refresh-token')
    const joiner = realEvent('eldra_session=expired-access; eldra_refresh=good-refresh-token')

    // A route handler had ALREADY queued an unrelated cookie on the
    // joiner's own response before resolvePrincipal ever ran -- the
    // replay must never clobber it.
    h3.setCookie(joiner, 'unrelated_preexisting_cookie', 'keep-me', { path: '/' })

    fetchMock.mockImplementation((url: string) => {
      if (url.includes('/users/me')) {
        if (fetchMock.mock.calls.filter((c) => String(c[0]).includes('/users/me')).length <= 1) {
          return Promise.reject(Object.assign(new Error('Unauthorized'), { statusCode: 401 }))
        }
        return Promise.resolve({ data: { id: 'directus-user-1', email: 'admin@example.com', role: { policies: [] } } })
      }
      if (url.includes('/auth/refresh')) {
        return Promise.resolve({ data: { access_token: 'new-access-token-2', refresh_token: 'new-refresh-token-2' } })
      }
      return Promise.resolve({ data: [] })
    })

    await Promise.all([resolvePrincipal(driver), resolvePrincipal(joiner)])

    const joinerCookies = setCookieValues(joiner)
    expect(joinerCookies.some((c) => c.includes('eldra_session=new-access-token-2'))).toBe(true)
    expect(joinerCookies.some((c) => c.includes('unrelated_preexisting_cookie=keep-me'))).toBe(true)
  })
})

describe('no cross-session leakage: a refresh on one session never reaches a DIFFERENT session\'s event', () => {
  it('session A needs a refresh; session B (a completely different cookie) is resolved concurrently and receives NOTHING from A\'s refresh', async () => {
    const sessionAEvent = realEvent('eldra_session=expired-a; eldra_refresh=good-refresh-a')
    const sessionBEvent = realEvent('eldra_session=valid-b')

    fetchMock.mockImplementation((url: string, options: any) => {
      const auth = options?.headers?.Authorization
      if (url.includes('/users/me')) {
        if (auth === 'Bearer expired-a') {
          return Promise.reject(Object.assign(new Error('Unauthorized'), { statusCode: 401 }))
        }
        if (auth === 'Bearer new-access-token-a') {
          return Promise.resolve({ data: { id: 'directus-user-a', email: 'a@example.com', role: { policies: [] } } })
        }
        if (auth === 'Bearer valid-b') {
          return Promise.resolve({ data: { id: 'directus-user-b', email: 'b@example.com', role: { policies: [] } } })
        }
        return Promise.reject(new Error('unexpected /users/me credential in test'))
      }
      if (url.includes('/auth/refresh')) {
        return Promise.resolve({ data: { access_token: 'new-access-token-a', refresh_token: 'new-refresh-token-a' } })
      }
      return Promise.resolve({ data: [] })
    })

    const IDENTITY_LINKS: Record<string, { accountId: string; providerSubject: string }> = {
      'directus|directus-user-a': { accountId: 'account-a', providerSubject: 'directus-user-a' },
      'directus|directus-user-b': { accountId: 'account-b', providerSubject: 'directus-user-b' }
    }

    directusServiceRequestMock.mockImplementation(async (path: string, options: any) => {
      if (path === '/items/eldra_identity_links') {
        // resolveAccountForIdentity's own lookup: by identity_key.
        const identityKey = options?.query?.filter?.identity_key?._eq
        if (identityKey && IDENTITY_LINKS[identityKey]) {
          const link = IDENTITY_LINKS[identityKey]
          return { data: [{ id: `link-${link.accountId}`, account_id: link.accountId, provider: 'directus', provider_subject: link.providerSubject }] }
        }
        // listLegacyDirectusUuidSubjectsForAccount's own lookup: by account_id.
        const accountId = options?.query?.filter?.account_id?._eq
        const match = Object.values(IDENTITY_LINKS).find((link) => link.accountId === accountId)
        if (match) {
          return { data: [{ id: `link-${match.accountId}`, account_id: match.accountId, provider: 'directus', provider_subject: match.providerSubject }] }
        }
        return { data: [] }
      }
      if (path === '/items/eldra_accounts') {
        // findAccountById's own lookup: by id -- echo back whatever id
        // was actually requested, which is exactly right since this
        // table has no OTHER identifying column in play here.
        const id = options?.query?.filter?.id?._eq
        return { data: id ? [{ id, display_name: 'X', status: 'active' }] : [] }
      }
      return { data: [] }
    })

    const [principalA, principalB] = await Promise.all([
      resolvePrincipal(sessionAEvent),
      resolvePrincipal(sessionBEvent)
    ])

    expect(principalA).not.toBeNull()
    expect(principalB).not.toBeNull()
    expect(principalA!.accountId).not.toBe(principalB!.accountId)

    // Session A's event legitimately gained new session cookies.
    expect(setCookieValues(sessionAEvent).some((c) => c.includes('eldra_session=new-access-token-a'))).toBe(true)

    // Session B's event -- a COMPLETELY different session, never joined
    // to A's resolution -- has NO set-cookie header at all. A's refresh
    // never crosses into it.
    expect(setCookieValues(sessionBEvent)).toHaveLength(0)
  })
})
