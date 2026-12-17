// Production regression, 2026-12-17 -- the auth-loss bug (SEPARATE from
// the Campaign/Party stale-read fix; kept in its own file/commit so the two
// can be reviewed independently). Direct unit tests of
// server/utils/directus.ts's `refreshDirectusSession`, following
// directus-fetch-me-cancellation.test.ts's own convention of exercising the
// REAL implementation with Nitro/H3 auto-imports stubbed directly (no
// in-repo shared convention exists for mocking that boundary more deeply).
//
// Confirmed root cause, via a real disposable-Directus reproduction (not
// reproduced here -- that requires a real Directus instance and a short
// ACCESS_TOKEN_TTL, which this plain-Vitest file cannot provide): Directus
// rotates (invalidates) a refresh token on every successful use.
// `resolvePrincipal`'s in-flight coalescing (authorization.ts) only shares
// ONE resolution across requests that overlap WHILE it is running -- it does
// nothing for a second request that arrives holding the SAME pre-rotation
// cookie pair AFTER the first has already settled and rotated the token at
// Directus (e.g. two page loads fired moments apart, each dispatched before
// either picked up the other's Set-Cookie). That second request's own
// refresh attempt is rejected by Directus (the token it presents was
// already spent), and the old code's catch unconditionally cleared BOTH
// cookies -- destroying a perfectly good, freshly-rotated session the first
// request had just re-established. This is the confirmed mechanism behind
// "both the Campaigns page and World Map began returning Authentication
// required" during a single walkthrough.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const fetchMock = vi.fn()

vi.hoisted(() => Object.assign(globalThis as any, {
  useRuntimeConfig: () => ({ public: { directusUrl: 'https://directus.test' }, directusToken: 'service-token' }),
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input),
  getCookie: (event: any, name: string) => event?.__cookies?.[name],
  setCookie: (event: any, name: string, value: string) => {
    event.__cookies = event.__cookies || {}
    event.__cookies[name] = value
  },
  deleteCookie: (event: any, name: string) => {
    if (event.__cookies) delete event.__cookies[name]
  }
}))

function fakeEvent(cookies: Record<string, string> = {}) {
  return { __cookies: { ...cookies } }
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('$fetch', fetchMock)
})

const { refreshDirectusSession, invalidateRefreshRotationGrace } = await import('../../../server/utils/directus')

// Deliberately NOT Promise.all -- a burst of real browser requests never
// arrives as one atomic batch, and Promise.all here would let Node
// interleave all four `refreshDirectusSession` calls' synchronous prologues
// before any of their mocked network calls settle, which does not exercise
// what actually matters: a LATER request arriving strictly after an
// EARLIER one has already fully settled (and therefore already rotated the
// token at Directus and already written the grace entry). `await`ing each
// call in sequence, with a real `setTimeout` gap between them, is what
// makes "staggered, not simultaneous" genuine rather than an artifact of
// microtask scheduling.
function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe('refreshDirectusSession -- a burst of 4+ sequential (non-coalesced) requests sharing one pre-rotation refresh token', () => {
  it('every legitimate follower in the burst recovers -- not only the first one to retry', async () => {
    const spentRefreshToken = 'rotation-race-burst-token'
    const events = Array.from({ length: 4 }, () => fakeEvent({ eldra_session: 'expired-access', eldra_refresh: spentRefreshToken }))

    // Only the LEADER's call actually reaches Directus successfully --
    // Directus itself only ever accepts the first presentation of a given
    // refresh token.
    fetchMock.mockResolvedValueOnce({ data: { access_token: 'rotated-access-burst', refresh_token: 'rotated-refresh-burst' } })
    const leaderResult = await refreshDirectusSession(events[0] as any)
    expect(leaderResult).toBe('rotated-access-burst')

    const followerResults: Array<string | null> = []
    for (let i = 1; i < events.length; i++) {
      // Controlled stagger: each follower's own attempt starts strictly
      // AFTER the previous one (leader included) has fully settled, and
      // after a real elapsed gap -- not a microtask-scheduling artifact.
      await wait(5)
      fetchMock.mockRejectedValueOnce(Object.assign(new Error('invalid_grant'), { statusCode: 401 }))
      followerResults.push(await refreshDirectusSession(events[i] as any))
    }

    // THE FIX: every follower recovers with the SAME tokens the leader
    // obtained -- none of them get logged out, and none of them clobber
    // the already-repaired session with a clear/overwrite.
    for (let i = 0; i < followerResults.length; i++) {
      expect(followerResults[i]).toBe('rotated-access-burst')
      expect(events[i + 1].__cookies.eldra_session).toBe('rotated-access-burst')
      expect(events[i + 1].__cookies.eldra_refresh).toBe('rotated-refresh-burst')
    }

    // The leader's own cookies are still intact too -- no follower's
    // recovery path ever touches a DIFFERENT event's cookies (each event
    // is its own response), and no follower treated its own cache hit as
    // license to clear anything.
    expect(events[0].__cookies.eldra_session).toBe('rotated-access-burst')
  })

  it('recovery still works after the grace window TTL elapses for an EARLIER, unrelated token -- the bound is per-entry, not global', async () => {
    vi.useFakeTimers()
    try {
      const earlierToken = 'rotation-race-ttl-earlier'
      const laterToken = 'rotation-race-ttl-later'

      fetchMock.mockResolvedValueOnce({ data: { access_token: 'rotated-access-earlier', refresh_token: 'rotated-refresh-earlier' } })
      await refreshDirectusSession(fakeEvent({ eldra_session: 'x', eldra_refresh: earlierToken }) as any)

      // Advance past the earlier entry's own 10s grace window.
      vi.advanceTimersByTime(11_000)

      fetchMock.mockResolvedValueOnce({ data: { access_token: 'rotated-access-later', refresh_token: 'rotated-refresh-later' } })
      await refreshDirectusSession(fakeEvent({ eldra_session: 'y', eldra_refresh: laterToken }) as any)

      const follower = fakeEvent({ eldra_session: 'y', eldra_refresh: laterToken })
      fetchMock.mockRejectedValueOnce(Object.assign(new Error('invalid_grant'), { statusCode: 401 }))
      const followerResult = await refreshDirectusSession(follower as any)

      expect(followerResult).toBe('rotated-access-later')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('refreshDirectusSession -- logout/revocation purges the grace window (cannot restore access after logout)', () => {
  it('a follower presenting a pre-rotation token AFTER the session was explicitly revoked gets a genuine cache miss, not the revoked session\'s tokens', async () => {
    const spentRefreshToken = 'rotation-race-revoked-token'
    const leader = fakeEvent({ eldra_session: 'expired-access', eldra_refresh: spentRefreshToken })

    fetchMock.mockResolvedValueOnce({ data: { access_token: 'rotated-access-revoked', refresh_token: 'rotated-refresh-revoked' } })
    await refreshDirectusSession(leader as any)

    // The user explicitly logs out using the CURRENT (post-rotation)
    // refresh token -- exactly what server/api/auth/logout.post.ts and
    // revokeDirectusSession do before this purge call.
    invalidateRefreshRotationGrace('rotated-refresh-revoked')

    // A straggler request, still holding the ORIGINAL pre-rotation cookie,
    // arrives within what would otherwise still be the grace window.
    const straggler = fakeEvent({ eldra_session: 'expired-access', eldra_refresh: spentRefreshToken })
    fetchMock.mockRejectedValueOnce(Object.assign(new Error('invalid_grant'), { statusCode: 401 }))
    const stragglerResult = await refreshDirectusSession(straggler as any)

    // No grace entry survives the revocation -- genuine failure, logged
    // out, exactly as if the grace mechanism never existed.
    expect(stragglerResult).toBeNull()
    expect(straggler.__cookies.eldra_session).toBeUndefined()
    expect(straggler.__cookies.eldra_refresh).toBeUndefined()
  })

  it('purging by the CURRENT token also removes an EARLIER entry in the same chain that still points forward to it', async () => {
    const earliestToken = 'rotation-race-chain-earliest'

    fetchMock.mockResolvedValueOnce({ data: { access_token: 'rotated-access-chain-1', refresh_token: 'rotated-refresh-chain-1' } })
    await refreshDirectusSession(fakeEvent({ eldra_session: 'x', eldra_refresh: earliestToken }) as any)

    // Revoke using the token the leader actually ended up holding --
    // nothing ever explicitly presented 'rotated-refresh-chain-1' for a
    // refresh in this test, so the ONLY way a later straggler on
    // `earliestToken` could still succeed is if the purge failed to walk
    // the chain forward from the revoked token back to this earlier entry.
    invalidateRefreshRotationGrace('rotated-refresh-chain-1')

    const straggler = fakeEvent({ eldra_session: 'x', eldra_refresh: earliestToken })
    fetchMock.mockRejectedValueOnce(Object.assign(new Error('invalid_grant'), { statusCode: 401 }))
    const stragglerResult = await refreshDirectusSession(straggler as any)

    expect(stragglerResult).toBeNull()
    expect(straggler.__cookies.eldra_session).toBeUndefined()
  })
})

describe('refreshDirectusSession -- genuinely invalid/expired/revoked refresh tokens: EXISTING behavior, unchanged', () => {
  it('a refresh token that fails with no prior successful rotation on record still clears cookies and returns null', async () => {
    const event = fakeEvent({ eldra_session: 'expired-access', eldra_refresh: 'never-rotated-token' })
    fetchMock.mockRejectedValueOnce(Object.assign(new Error('invalid_grant'), { statusCode: 401 }))

    const result = await refreshDirectusSession(event as any)

    expect(result).toBeNull()
    expect(event.__cookies.eldra_session).toBeUndefined()
    expect(event.__cookies.eldra_refresh).toBeUndefined()
  })

  it('two DIFFERENT accounts\' refresh tokens never share a grace entry', async () => {
    const accountAFirst = fakeEvent({ eldra_session: 'expired-a', eldra_refresh: 'account-a-token' })
    const accountBSecond = fakeEvent({ eldra_session: 'expired-b', eldra_refresh: 'account-b-token' })

    fetchMock.mockResolvedValueOnce({ data: { access_token: 'rotated-access-a', refresh_token: 'rotated-refresh-a' } })
    await refreshDirectusSession(accountAFirst as any)

    // Account B's own, entirely unrelated refresh token also fails --
    // must not somehow pick up account A's grace entry.
    fetchMock.mockRejectedValueOnce(Object.assign(new Error('invalid_grant'), { statusCode: 401 }))
    const resultB = await refreshDirectusSession(accountBSecond as any)

    expect(resultB).toBeNull()
    expect(accountBSecond.__cookies.eldra_session).toBeUndefined()
  })

  it('no refresh token at all still short-circuits to null with no network call, unchanged', async () => {
    const event = fakeEvent({ eldra_session: 'expired-access' })
    const result = await refreshDirectusSession(event as any)
    expect(result).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
