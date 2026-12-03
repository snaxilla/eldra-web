// Final timeout/session-refresh check -- principal-coalescing follow-up.
// Direct unit tests of server/utils/directus.ts's `fetchDirectusMe` and
// `refreshDirectusSession`, exercising their REAL implementations (not
// mocked away, unlike every other test file in this repo that treats
// directus.ts as an opaque boundary). These two functions are the ones
// resolvePrincipal's own documented cancellation limitation used to name
// as unreachable by its AbortSignal; this file proves that limitation is
// now closed, and audits the per-request cookie effect a session refresh
// has.
//
// Nitro/H3 auto-imports ($fetch, useRuntimeConfig, getCookie, setCookie,
// deleteCookie, createError) do not exist under plain Vitest -- stubbed
// here directly, since no other test file in this repo exercises
// directus.ts's own internals closely enough to have established a
// shared convention for it.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const fetchMock = vi.fn()

vi.hoisted(() => Object.assign(globalThis as any, {
  useRuntimeConfig: () => ({ public: { directusUrl: 'https://directus.test' }, directusToken: 'service-token' }),
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input),
  // Cookie reads/writes operate on a plain map hung directly off the fake
  // event -- real cookie-header parsing/serialization is not what this
  // file tests; `fetchDirectusMe`'s/`refreshDirectusSession`'s OWN logic
  // (what they call, in what order, with what signal) is.
  getCookie: (event: any, name: string) => event?.__cookies?.[name],
  setCookie: (event: any, name: string, value: string) => {
    event.__cookies = event.__cookies || {}
    event.__cookies[name] = value
    event.__setCookieHeaders = event.__setCookieHeaders || []
    event.__setCookieHeaders.push(`${name}=${value}`)
  },
  deleteCookie: (event: any, name: string) => {
    if (event.__cookies) delete event.__cookies[name]
  }
}))

function fakeEvent(cookies: Record<string, string> = {}) {
  return { __cookies: { ...cookies }, __setCookieHeaders: [] as string[] }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('$fetch', fetchMock)
})

const { fetchDirectusMe, refreshDirectusSession } = await import('../../../server/utils/directus')

describe('fetchDirectusMe -- genuine invalid/expired credential (no abort involved): EXISTING behavior, unchanged', () => {
  it('a plain 401 with no refresh token available still throws the original error (existing session behavior)', async () => {
    const event = fakeEvent({ eldra_session: 'expired-access-token' }) // no eldra_refresh
    fetchMock.mockRejectedValue(Object.assign(new Error('Unauthorized'), { statusCode: 401 }))

    await expect(fetchDirectusMe(event)).rejects.toThrow('Unauthorized')
    expect(fetchMock).toHaveBeenCalledTimes(1) // no refresh attempted -- no refresh token to use
  })

  it('a 401 WITH a refresh token still recovers via refresh, exactly as before this check -- no signal involved at all', async () => {
    const event = fakeEvent({ eldra_session: 'expired-access-token', eldra_refresh: 'good-refresh-token' })
    fetchMock
      .mockRejectedValueOnce(Object.assign(new Error('Unauthorized'), { statusCode: 401 }))
      .mockResolvedValueOnce({ data: { access_token: 'new-access-token', refresh_token: 'new-refresh-token' } })
      .mockResolvedValueOnce({ data: { id: 'directus-user-1' } })

    const result: any = await fetchDirectusMe(event)

    expect(result?.data?.id).toBe('directus-user-1')
    expect(fetchMock).toHaveBeenCalledTimes(3) // failed /users/me, /auth/refresh, retried /users/me
    expect(event.__cookies.eldra_session).toBe('new-access-token')
  })
})

describe('fetchDirectusMe -- /users/me stalled: the DEADLINE is distinguished from an invalid credential', () => {
  it('an already-aborted signal makes NO network call at all', async () => {
    const event = fakeEvent({ eldra_session: 'some-token' })
    const controller = new AbortController()
    controller.abort(new Error('deadline already passed'))

    await expect(fetchDirectusMe(event, controller.signal)).rejects.toThrow('deadline already passed')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('a stall during /users/me itself: aborting rejects with the abort reason, NOT swallowed into "invalid session" -- and triggers no refresh/second call', async () => {
    const event = fakeEvent({ eldra_session: 'some-token', eldra_refresh: 'some-refresh-token' })
    const controller = new AbortController()
    const gate = deferred<any>()

    fetchMock.mockImplementation((_url: string, options: any) => {
      // A real fetch rejects with the signal's own reason once aborted --
      // modeled directly here rather than depending on ofetch's exact
      // internals, which this unit test does not exercise.
      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener?.('abort', () => reject(options.signal.reason))
        gate.promise.then(_resolve, reject)
      })
    })

    const call = fetchDirectusMe(event, controller.signal)
    const reason = new Error('resolvePrincipal: resolution exceeded 10000ms')
    controller.abort(reason)

    await expect(call).rejects.toBe(reason)
    // Exactly the one stalled call was made -- no refresh was attempted,
    // because the deadline (not a 401) is what ended this attempt.
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Cleanup/recovery: the stalled call's own promise settles once the
    // gate does (simulating the real request eventually finishing on the
    // wire, uncancelled at the socket level -- see this file's own
    // report for the precise cancellation limit) -- a SUBSEQUENT, fresh
    // call for the same event, with a NEW signal, succeeds normally.
    gate.resolve({ data: { id: 'late-but-harmless' } })
    fetchMock.mockReset().mockResolvedValueOnce({ data: { id: 'directus-user-fresh' } })
    const fresh: any = await fetchDirectusMe(event)
    expect(fresh?.data?.id).toBe('directus-user-fresh')
  })
})

describe('fetchDirectusMe -- refresh stalled: the deadline is distinguished from an invalid refresh token', () => {
  it('a stall during the refresh attempt itself: aborting rejects with the abort reason, cookies are NOT cleared (unlike a genuinely invalid refresh token)', async () => {
    const event = fakeEvent({ eldra_session: 'expired-access-token', eldra_refresh: 'good-refresh-token' })
    const controller = new AbortController()
    const gate = deferred<any>()

    fetchMock.mockImplementation((url: string, options: any) => {
      if (url.includes('/users/me')) {
        return Promise.reject(Object.assign(new Error('Unauthorized'), { statusCode: 401 }))
      }
      // The /auth/refresh call stalls.
      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener?.('abort', () => reject(options.signal.reason))
        gate.promise.then(_resolve, reject)
      })
    })

    const call = fetchDirectusMe(event, controller.signal)
    const reason = new Error('resolvePrincipal: resolution exceeded 10000ms')
    controller.abort(reason)

    await expect(call).rejects.toBe(reason)
    // Cookies are UNTOUCHED -- a deadline during refresh must never look
    // like "this refresh token is invalid," which would otherwise clear
    // a perfectly good session.
    expect(event.__cookies.eldra_session).toBe('expired-access-token')
    expect(event.__cookies.eldra_refresh).toBe('good-refresh-token')
    expect(event.__setCookieHeaders).toHaveLength(0)

    // Recovery: a fresh attempt (new signal, same event) can still
    // succeed via a real refresh afterward.
    gate.resolve({}) // the stalled call's own eventual, now-irrelevant settlement
    fetchMock.mockReset()
    fetchMock
      .mockRejectedValueOnce(Object.assign(new Error('Unauthorized'), { statusCode: 401 }))
      .mockResolvedValueOnce({ data: { access_token: 'new-access-token', refresh_token: 'new-refresh-token' } })
      .mockResolvedValueOnce({ data: { id: 'directus-user-recovered' } })

    const fresh: any = await fetchDirectusMe(event)
    expect(fresh?.data?.id).toBe('directus-user-recovered')
    expect(event.__cookies.eldra_session).toBe('new-access-token')
  })

  it('an already-aborted signal reaching the refresh decision point triggers NO refresh call (and no second /users/me retry)', async () => {
    const event = fakeEvent({ eldra_session: 'expired-access-token', eldra_refresh: 'good-refresh-token' })
    const controller = new AbortController()

    fetchMock.mockImplementation((url: string) => {
      if (url.includes('/users/me')) {
        // The initial call itself is what triggers the abort -- by the
        // time fetchDirectusMe inspects signal.aborted to decide whether
        // to refresh, it is already true.
        controller.abort(new Error('deadline reached during /users/me'))
        return Promise.reject(Object.assign(new Error('Unauthorized'), { statusCode: 401 }))
      }
      throw new Error('refresh must never be called once already aborted')
    })

    await expect(fetchDirectusMe(event, controller.signal)).rejects.toThrow('deadline reached during /users/me')
    expect(fetchMock).toHaveBeenCalledTimes(1) // the one /users/me call -- no refresh attempt
  })
})

describe('refreshDirectusSession -- stalled directly, cleanup, and subsequent recovery', () => {
  it('a stalled /auth/refresh: aborting rejects with the abort reason; cookies are never cleared for it', async () => {
    const event = fakeEvent({ eldra_refresh: 'good-refresh-token' })
    const controller = new AbortController()
    const gate = deferred<any>()

    fetchMock.mockImplementation((_url: string, options: any) => new Promise((_resolve, reject) => {
      options?.signal?.addEventListener?.('abort', () => reject(options.signal.reason))
      gate.promise.then(_resolve, reject)
    }))

    const call = refreshDirectusSession(event, controller.signal)
    const reason = new Error('resolvePrincipal: resolution exceeded 10000ms')
    controller.abort(reason)

    await expect(call).rejects.toBe(reason)
    expect(event.__cookies.eldra_refresh).toBe('good-refresh-token') // untouched

    gate.resolve({}) // let the stalled call's own promise settle, harmlessly

    // Recovery: a fresh, non-aborted call for the SAME event now
    // succeeds normally.
    fetchMock.mockReset().mockResolvedValueOnce({ data: { access_token: 'new-token', refresh_token: 'new-refresh' } })
    const token = await refreshDirectusSession(event)
    expect(token).toBe('new-token')
  })

  it('a GENUINELY invalid refresh token (no abort involved) still clears cookies -- existing behavior unchanged', async () => {
    const event = fakeEvent({ eldra_session: 'old-access', eldra_refresh: 'bad-refresh-token' })
    fetchMock.mockRejectedValue(new Error('invalid_grant'))

    const token = await refreshDirectusSession(event)

    expect(token).toBeNull()
    expect(event.__cookies.eldra_session).toBeUndefined()
    expect(event.__cookies.eldra_refresh).toBeUndefined()
  })
})
