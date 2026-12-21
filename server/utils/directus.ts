import type { H3Event } from 'h3'
import { isRollPerfVerbose } from './roll-perf-flag'
import type { ofetch } from 'ofetch'

// Every URL here is the external Directus server, never one of this app's own
// routes. Typing the call as plain ofetch stops TypeScript matching a
// `${string}/...` URL against every server route's types (which exceeds its
// instantiation limit as routes are added). Same global `$fetch` at runtime.
// `{}` is what these calls have always typed as here; callers are unchanged.
function directusFetch(url: string, options?: Parameters<typeof ofetch>[1]): Promise<NonNullable<unknown>> {
  return ($fetch as unknown as typeof ofetch)(url, options)
}

function getRuntimeDirectusConfig() {
  const config = useRuntimeConfig()

  const baseUrl = String(
    process.env.DIRECTUS_URL ||
    (config as any).directusUrl ||
    process.env.NUXT_PUBLIC_DIRECTUS_URL ||
    config.public.directusUrl ||
    ''
  ).replace(/\/$/, '')

  const serviceToken = String(
    process.env.DIRECTUS_TOKEN ||
    config.directusToken ||
    ''
  )

  if (!baseUrl) {
    throw createError({
      statusCode: 500,
      statusMessage: 'Directus URL is not configured'
    })
  }

  return { baseUrl, serviceToken }
}

export function getSessionToken(event: H3Event) {
  return getCookie(event, 'eldra_session') || ''
}

export function getRefreshToken(event: H3Event) {
  return getCookie(event, 'eldra_refresh') || ''
}

// Cookie shape shared by login (server/api/auth/login.post.ts) and refresh
// (refreshDirectusSession, below) so the two can never drift apart --
// exactly the trap DIRECTUS_ME_FIELDS's own comment already warns about
// for a different pair of call sites. Exported so login.post.ts uses this
// SAME function rather than a second, independently-maintained copy of the
// cookie config -- the ad-hoc inline setCookie login.post.ts had before
// this fix is exactly the kind of drift this prevents.
export function setSessionCookies(event: H3Event, accessToken: string, refreshToken: string) {
  setCookie(event, 'eldra_session', accessToken, {
    httpOnly: true,
    secure: false,
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 8
  })

  if (refreshToken) {
    // Directus's default REFRESH_TOKEN_TTL is 7 days -- this deployment
    // does not override it (verified: no REFRESH_TOKEN_TTL/ACCESS_TOKEN_TTL
    // env var on the live Directus container), so the cookie's own maxAge
    // matches that default rather than inventing a different one.
    setCookie(event, 'eldra_refresh', refreshToken, {
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24 * 7
    })
  }
}

// Exported (one-active-login-session-per-browser, OIDC session-precedence
// task) so a route outside this module -- server/api/auth/oidc/callback.get.ts,
// clearing a DISPLACED Directus session on a successful OIDC login -- can
// clear both Directus cookies without re-stating their names. Still the
// same two deleteCookie calls refreshDirectusSession already made locally.
export function clearSessionCookies(event: H3Event) {
  deleteCookie(event, 'eldra_session', { path: '/' })
  deleteCookie(event, 'eldra_refresh', { path: '/' })
}

// Best-effort server-side revocation of whichever Directus session the
// CURRENT request's own eldra_session/eldra_refresh cookies identify, if
// any. Factored out of server/api/auth/logout.post.ts's own inline
// `/auth/logout` call (same request shape, same "no refresh token means
// nothing to revoke" and "Directus rejecting/unreachable is not this
// caller's problem" behavior) so server/api/auth/oidc/callback.get.ts can
// reuse it for a NEW case logout.post.ts doesn't have: revoking a
// Directus session that a successful OIDC login is about to DISPLACE,
// where a revocation failure must never turn that otherwise-successful
// OIDC login into a failed one.
//
// NEVER THROWS. Logs the failure (status/message only -- never the
// access/refresh token themselves) and returns, exactly like
// logout.post.ts's own swallow, so a Directus outage or an already-
// expired refresh token degrades to "the old session just expires on its
// own later" rather than blocking the new login.
export async function revokeDirectusSession(event: H3Event): Promise<void> {
  const accessToken = getSessionToken(event)
  const refreshToken = getRefreshToken(event)

  if (!refreshToken) return

  // Purged regardless of whether the Directus call below succeeds or
  // fails -- the refresh-rotation grace window (see
  // invalidateRefreshRotationGrace's own header) must not survive the
  // caller's INTENT to revoke this session even if Directus itself is
  // unreachable, same "best-effort, but this side effect still happens"
  // posture this function already documents for everything else.
  invalidateRefreshRotationGrace(refreshToken)

  try {
    await directusRequest('/auth/logout', {
      method: 'POST',
      unauthenticated: true,
      headers: accessToken
        ? { Authorization: `Bearer ${accessToken}` }
        : undefined,
      body: {
        refresh_token: refreshToken
      }
    })
  } catch (error: any) {
    const status = error?.statusCode ?? error?.status ?? error?.response?.status ?? 'unknown'
    console.error(`[directus] failed to revoke a displaced Directus session (status=${status}):`, error?.message || error?.statusMessage || 'unknown error')
  }
}

// THE FIX for the "authenticated, cookie present, still 401" regression:
// Directus's access tokens default to a 15-minute TTL (ACCESS_TOKEN_TTL,
// unconfigured/default on this deployment's Directus container), while
// `eldra_session` is deliberately a longer-lived cookie (8h, see
// setSessionCookies above) so a user doesn't have to re-enter a password
// every 15 minutes. Once the access token expires, Directus correctly
// rejects it (401) even though the COOKIE carrying it is still present and
// unexpired -- resolvePrincipal (server/utils/authorization.ts) then
// correctly treats that Directus 401 as "not authenticated," which is
// exactly the trace this task asked for. The actual defect is here, one
// layer below: nothing ever exchanged the refresh token Directus issues
// at login for a new access token, because login.post.ts was discarding
// it instead of storing it (server/api/auth/logout.post.ts and
// server/api/auth/me.get.ts already read/delete an `eldra_refresh` cookie
// that login.post.ts never wrote in the first place).
//
// Returns the new access token on success (having already rewritten both
// cookies so the BROWSER's *next* request carries them), or null if there
// is no refresh token or Directus rejects it too -- a null here means the
// session is genuinely over, not merely stale, and callers should treat it
// exactly like today's "invalid session" case.
// `signal` is optional and purely additive -- principal-coalescing
// deadline follow-up (authorization.ts's own resolvePrincipal header).
// Omitted (every pre-existing caller), this behaves byte-for-byte as
// before.
//
// DEADLINE vs. GENUINE REFRESH FAILURE, DISTINGUISHED. An aborted signal
// must never be treated as "this refresh token is invalid" -- that would
// clear a perfectly good session's cookies merely because OUR deadline
// elapsed before Directus answered, logging someone out for a reason
// that has nothing to do with their credential. Checked FIRST (before
// even attempting the call) so an already-aborted signal triggers no
// network call at all, and again around the catch so an abort that
// arrives WHILE the request is in flight is never swallowed into the
// pre-existing "clear cookies, return null" branch below.
// REFRESH-TOKEN-ROTATION RACE, GRACE WINDOW (production regression,
// 2026-12-17). Directus rotates (invalidates) a refresh token on every
// successful use. Two requests from the SAME browser that both still carry
// the PRE-rotation cookie pair -- e.g. two page loads fired moments apart,
// each dispatched over the wire before either had a chance to pick up the
// other's Set-Cookie response -- independently call this function with the
// IDENTICAL stale refresh token. `resolvePrincipal`'s in-flight coalescing
// (authorization.ts) only shares a resolution across requests that overlap
// WHILE one is still running; it does nothing for a second request that
// arrives after the first has already settled and rotated the token at
// Directus. Confirmed by direct reproduction on a disposable instance:
// request 1 refreshes successfully; request 2, presenting the same
// now-already-spent refresh token, gets rejected by Directus and this
// function's own catch cleared ITS caller's cookies -- destroying a
// perfectly good, freshly-rotated session the user had just re-established
// a moment earlier. This is the confirmed mechanism behind "both the
// Campaigns page and World Map began returning Authentication required"
// during a single walkthrough, with re-login being the only way out.
//
// Fix: remember the (oldRefreshToken -> new tokens) outcome of every
// successful rotation for a short grace window. A refresh call that fails
// AND whose spent refresh token matches a recent successful rotation reuses
// that rotation's result instead of clearing cookies -- the caller gets the
// SAME fresh tokens the other request already obtained, rather than being
// logged out for presenting a token that was valid until a few hundred
// milliseconds ago. This does not extend any session's actual lifetime
// (the underlying Directus session was already extended by the rotation
// that already happened) and does not weaken revocation: a refresh token
// that was NEVER successfully rotated (genuinely expired/revoked, or never
// valid) still has no cache entry and fails exactly as before --
// `clearSessionCookies` still runs for every real failure. Keyed by the
// RAW refresh token value in memory only (never persisted, never logged),
// bounded by the TTL below, so the window an attacker who somehow captured
// an already-spent token could exploit this is both short and requires the
// same token value a legitimate retry would also need.
//
// REUSABLE WITHIN THE WINDOW, NOT SINGLE-USE (correction, same day). A
// burst of more than two requests sharing the same stale cookie pair --
// reproduced directly with 4+ requests, deliberately staggered so each
// later one arrives after the previous has already settled -- is NOT
// one request racing one follower: it is one leader and MULTIPLE
// followers, all presenting the identical spent token. An earlier version
// of this fix deleted the grace entry on its first reuse, which recovered
// exactly one follower and logged every subsequent one out -- the
// burst-of-4+ case this correction closes. The entry now lives until its
// TTL expires (still bounded -- see the sweep in rememberRotation below),
// not until its first read, so every legitimate follower within the window
// recovers, not only the first.
//
// LOGOUT/REVOCATION MUST STILL WIN. A entry surviving multiple reads is
// only safe if it cannot outlive the session it belongs to --
// invalidateRefreshRotationGrace (below) is called from the two real
// revocation call sites (server/api/auth/logout.post.ts,
// revokeDirectusSession's OIDC-displacement case) with whatever refresh
// token is CURRENT at that moment, and purges that token's entire rotation
// lineage (not just the one entry keyed by the exact token revoked -- an
// EARLIER entry in the same chain, e.g. from a straggler that has not yet
// consulted the cache, still points FORWARD to the now-revoked token and
// must be purged too, or a late straggler could still receive it). Once
// purged, a later straggler presenting any token in that lineage gets a
// genuine cache miss and is logged out -- exactly as if no grace mechanism
// existed. See this file's own test (directus-refresh-rotation-race.test.ts)
// for both the burst-recovery and the post-logout-purge guarantees.
//
// RESIDUAL, PRE-EXISTING, NOT THIS MECHANISM'S DOING: Directus's own
// ACCESS tokens are not individually revocable -- confirmed directly
// against a disposable instance, an already-issued, not-yet-expired access
// token still passed `/users/me` immediately after `/auth/logout` revoked
// its refresh token/session. This grace cache never worsens that window:
// it only ever replays an access token that Directus had ALREADY legitimately
// issued before logout, for exactly as long as that token's own natural
// TTL already allowed (unaffected by whether this mechanism exists at all)
// -- never a new exchange with Directus performed on a revoked session's
// behalf. The REFRESH half is what this mechanism actually guards, and the
// purge above closes it.
const REFRESH_ROTATION_GRACE_MS = 10_000
type RotationGraceEntry = { accessToken: string; refreshToken: string; expiresAt: number }
const refreshRotationGrace = new Map<string, RotationGraceEntry>()

function rememberRotation(oldRefreshToken: string, accessToken: string, refreshToken: string): void {
  refreshRotationGrace.set(oldRefreshToken, { accessToken, refreshToken, expiresAt: Date.now() + REFRESH_ROTATION_GRACE_MS })
  // Opportunistic sweep -- this map is only ever written one entry at a
  // time, right here, so an unbounded-growth scenario would require an
  // unbounded number of concurrent logins between sweeps; a sweep on every
  // write keeps it bounded by the login rate, not left to accumulate.
  const now = Date.now()
  for (const [key, entry] of refreshRotationGrace) {
    if (entry.expiresAt <= now) refreshRotationGrace.delete(key)
  }
}

// Exported so the two real revocation call sites (server/api/auth/
// logout.post.ts, this file's own revokeDirectusSession) can purge a
// session's rotation lineage the moment they revoke it at Directus --
// see the "LOGOUT/REVOCATION MUST STILL WIN" note above for why a single
// key-match delete is not enough. Walks the chain forward (a purged
// token's own cached NEW refresh token is purged too, and so on) so a
// multi-step rotation chain -- however it arose -- cannot leave a later
// link reachable after an earlier one's session was revoked. Cheap: this
// map is bounded by REFRESH_ROTATION_GRACE_MS and ordinary login volume,
// never by anything attacker-controlled.
export function invalidateRefreshRotationGrace(refreshToken: string): void {
  if (!refreshToken) return

  const toPurge = new Set<string>([refreshToken])
  let grew = true
  while (grew) {
    grew = false
    for (const [key, entry] of refreshRotationGrace) {
      if (!toPurge.has(key) && toPurge.has(entry.refreshToken)) {
        toPurge.add(key)
        grew = true
      }
    }
  }

  for (const key of toPurge) refreshRotationGrace.delete(key)
}

export async function refreshDirectusSession(event: H3Event, signal?: AbortSignal): Promise<string | null> {
  const refreshToken = getRefreshToken(event)
  if (!refreshToken) {
    return null
  }

  if (signal?.aborted) {
    throw signal.reason ?? new Error('refreshDirectusSession: aborted before any request was made')
  }

  const { baseUrl } = getRuntimeDirectusConfig()

  try {
    const response: any = await directusFetch(`${baseUrl}/auth/refresh`, {
      method: 'POST',
      body: { refresh_token: refreshToken },
      ...(signal ? { signal } : {})
    })

    const newAccessToken = response?.data?.access_token || response?.access_token
    // Directus rotates the refresh token on every use by default -- fall
    // back to the one just spent only if the response is somehow missing
    // one, rather than leaving the cookie unset.
    const newRefreshToken = response?.data?.refresh_token || response?.refresh_token || refreshToken

    if (!newAccessToken) {
      return null
    }

    setSessionCookies(event, newAccessToken, newRefreshToken)
    rememberRotation(refreshToken, newAccessToken, newRefreshToken)
    return newAccessToken
  } catch (error: any) {
    // Same precision as fetchDirectusMe's own identical check: only an
    // error that IS the abort itself is reclassified, not merely "the
    // signal happens to be aborted by the time this catch runs" -- a
    // genuinely invalid/expired refresh token that failed moments before
    // an unrelated deadline also elapsed must still clear cookies, same
    // as always.
    if (signal?.aborted && (error === signal.reason || error?.name === 'AbortError')) {
      // Our deadline, not Directus rejecting the refresh token -- the
      // session may well still be good. Propagate the abort; never clear
      // cookies for it.
      throw error
    }

    // The exact token we just tried was already rotated away by ANOTHER
    // request's own successful refresh within the last few seconds -- reuse
    // ITS result rather than treating this as a genuine failure. NOT
    // deleted on this read -- see "REUSABLE WITHIN THE WINDOW, NOT
    // SINGLE-USE" above: every follower in a burst sharing this same stale
    // token must be able to recover, not only the first one to ask.
    const graced = refreshRotationGrace.get(refreshToken)
    if (graced && graced.expiresAt > Date.now()) {
      setSessionCookies(event, graced.accessToken, graced.refreshToken)
      return graced.accessToken
    }

    // The refresh token itself is invalid/expired/already used -- the
    // session cannot be recovered. Clear both cookies rather than leaving
    // a stale, unusable pair behind (mirrors me.get.ts's existing
    // clear-on-failure behavior for the access token alone).
    clearSessionCookies(event)
    return null
  }
}

// Roll System Phase 3C/3D/3E/3F (Roll Performance Audit) -- OPT-IN, verbose
// per-call stage diagnostics. Default OFF (see click-to-dice-latency-trace.md
// §13's own capture instructions). Logs only `path`/`method`/duration -- NEVER
// `options.body`/`query`/response data, so this is safe to enable in
// production for a short, deliberate capture window without risking a
// credential or full-payload leak into logs. A per-process monotonic
// sequence number (never a request/roll id -- none exists at this layer) is
// the only correlation mechanism: the owner capture procedure already
// requires performing rolls strictly one-at-a-time, so sequence order alone
// is enough to attribute a run of lines to one roll.
let rollPerfVerboseSeq = 0

// Every call site on the roll-resolution path that interpolates anything
// into its own `path` argument interpolates only a Directus row id
// (`/items/entities/${characterId}`, `/items/${COLLECTION}/${existing.id}`)
// -- confirmed by grepping every `directusServiceRequest(\`...\`` call site
// reachable from a roll. Never a name, slug, email, or filter value (those
// always travel in `options.query`/`options.body`, which this logger never
// reads). Redacted anyway before logging, since an opaque row id is still
// an identifier the owner's capture should not need to paste back verbatim.
//
// Diagnostic Safety Review -- the original version of this function only
// matched NUMERIC id segments. A real capture still showed a concrete
// identifier verbatim: eldra-sessions.ts's own `last_used_at` touch-up PATCH
// (`/items/eldra_sessions/${session.id}`), which fires as an ordinary side
// effect of handling an authenticated request -- including a roll request
// -- and so can appear interleaved in a roll-perf capture window even though
// it is not part of the roll-resolution call graph itself. `eldra_sessions`
// rows use a UUID primary key (scripts/directus/create-eldra-sessions-schema.mjs),
// which `\d+` never matches. The UUID pattern below closes that gap; it is
// deliberately as general as the numeric one -- ANY UUID-shaped path
// segment is redacted, not just this one known case, since this logger has
// no way to know every collection's primary key shape in advance.
const UUID_SEGMENT = /\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi

// Exported ONLY so it is directly unit-testable without standing up a
// `$fetch`/network mock -- every other test of this module's behavior
// mocks `./directus` wholesale rather than exercising its internals (see
// this module's own header precedent), which has no way to assert on a
// private string-transform helper. Not part of this module's intended
// public API in any other sense -- no production code outside this file
// calls it.
export function sanitizePathForLogging(path: string): string {
  return path.replace(/\/\d+(?=\/|$)/g, '/:id').replace(UUID_SEGMENT, '/:id')
}

export async function directusServiceRequest(path: string, options: any = {}) {
  const { baseUrl, serviceToken } = getRuntimeDirectusConfig()

  const headers: Record<string, string> = {
    ...(options.headers || {})
  }

  if (!headers.Authorization && serviceToken) {
    headers.Authorization = `Bearer ${serviceToken}`
  }

  if (!isRollPerfVerbose()) {
    return await directusFetch(`${baseUrl}${path}`, {
      ...options,
      headers
    })
  }

  const seq = ++rollPerfVerboseSeq
  const start = performance.now()
  try {
    return await directusFetch(`${baseUrl}${path}`, {
      ...options,
      headers
    })
  } finally {
    const elapsed = performance.now() - start
    console.log(`[roll-perf:directus#${seq}] ${options.method ?? 'GET'} ${sanitizePathForLogging(path)} ${elapsed.toFixed(1)}ms`)
  }
}

// The USER-SCOPED Directus client: it sends the caller's own session token
// and nothing else. `directusServiceRequest` above is the service-token
// client, and the separation between the two is now absolute.
//
// FAIL-CLOSED (Phase 1 authorization preflight, finding A). This function
// used to end with `const tokenToUse = sessionToken || serviceToken` -- so
// a request that was meant to run as the logged-in user, but reached here
// with no `event` (or with an expired/absent `eldra_session` cookie),
// silently ran with the *service* token instead: full Directus privileges,
// bypassing every per-user permission, with no error and nothing in the
// response to distinguish it. Confirmed reachable today, and a trap for
// every future caller that forgets the third argument.
//
// Now: an absent user token is an error, not a downgrade to a stronger
// credential. Three cases, in order:
//   1. The caller supplied its own Authorization header -> use it verbatim
//      (server/api/auth/login.post.ts does this with the access token it
//      just received, before any cookie exists).
//   2. A session token is resolvable from `event` -> use it.
//   3. Neither -> throw 401, UNLESS the caller passed
//      `unauthenticated: true`, which is the explicit opt-in for Directus
//      endpoints that take no credential at all (`/auth/login`,
//      `/auth/logout`, which authenticate by request body). Opting in
//      sends NO Authorization header -- it never substitutes the service
//      token either.
//
// Anything that genuinely wants service-token privileges must say so by
// calling directusServiceRequest. That is the whole point: privilege is
// now something a call site states, never something it inherits by
// omission.
export type UserRequestCredential = {
  // The Authorization header value to send, or null to send none.
  authorization: string | null
  // True when the request must not be sent at all.
  denied: boolean
}

// The credential decision, extracted as a pure function with no
// auto-imported Nitro globals so it is directly unit-testable under plain
// Vitest (the same reason server/utils/authorization.ts imports createError
// explicitly). `directusRequest` below does nothing with credentials that
// is not decided here -- which is what makes "a user-scoped request can
// never fall back to the service token" a property that is tested rather
// than merely reviewed.
export function resolveUserRequestCredential(input: {
  authorizationHeader?: string
  sessionToken?: string
  unauthenticated?: boolean
}): UserRequestCredential {
  if (input.authorizationHeader) {
    return { authorization: input.authorizationHeader, denied: false }
  }

  if (input.sessionToken) {
    return { authorization: `Bearer ${input.sessionToken}`, denied: false }
  }

  if (input.unauthenticated) {
    return { authorization: null, denied: false }
  }

  return { authorization: null, denied: true }
}

export async function directusRequest(path: string, options: any = {}, event?: H3Event) {
  const { baseUrl } = getRuntimeDirectusConfig()

  const { unauthenticated, ...fetchOptions } = options as { unauthenticated?: boolean } & Record<string, any>

  const headers: Record<string, string> = {
    ...(fetchOptions.headers || {})
  }

  const credential = resolveUserRequestCredential({
    authorizationHeader: headers.Authorization,
    sessionToken: event ? getSessionToken(event) : '',
    unauthenticated
  })

  if (credential.denied) {
    throw createError({
      statusCode: 401,
      statusMessage: 'Directus request requires an authenticated session'
    })
  }

  if (credential.authorization) {
    headers.Authorization = credential.authorization
  } else {
    delete headers.Authorization
  }

  return await directusFetch(`${baseUrl}${path}`, {
    ...fetchOptions,
    headers
  })
}

// The field set EVERY "who am I" read must request, shared so the two
// callers can never drift apart again.
//
// Two separate traps are encoded in this one string.
//
// 1. Directus returns a relational field (`role`) as a bare primary-key
//    string unless its subfields are named explicitly. `normalizeUser`
//    (app/composables/useAuth.ts) then cannot read anything off it.
//
// 2. `admin_access`/`app_access` live on `directus_policies`, NOT on
//    `directus_roles`, as of Directus 11. Verified against the deployed
//    instance (11.12.0): `GET /fields/directus_roles` lists no
//    `admin_access`. Requesting `role.admin_access` anyway does not
//    error -- Directus answers HTTP 200 and silently reduces the WHOLE
//    selection to `{ id }`:
//
//      fields=id,email,role.id,role.name              -> full record
//      fields=...,role.admin_access                   -> {"id":"..."}
//
//    That returned a user with no role at all, so `isAdmin` was false
//    while `authenticated` stayed true, and middleware/admin.ts
//    redirected every administrator out of /worlds/:id/admin to '/'.
//
// Policies are read from both the role and the user, because Directus 11
// allows either to carry them. See app/utils/directusAccess.ts for the
// matching read side.
export const DIRECTUS_ME_FIELDS =
  'id,email,first_name,last_name,role.id,role.name,' +
  'role.policies.policy.admin_access,role.policies.policy.app_access,' +
  'policies.policy.admin_access,policies.policy.app_access'

// `signal` is optional and purely additive -- principal-coalescing
// deadline follow-up. Omitted (server/api/auth/me.get.ts's own direct
// call, and every pre-existing caller), this behaves byte-for-byte as
// before.
//
// DEADLINE vs. GENUINE INVALID/EXPIRED CREDENTIALS, DISTINGUISHED
// PRECISELY -- this is the one call authorization.ts's own
// resolveAuthenticatedAccount documented as "the signal does not reach
// this call," because ITS OWN catch (one layer up) could not tell an
// abort apart from a bad token. That gap is closed HERE instead, at the
// source: this function itself now throws the abort through untouched
// (never translated into a 401-shaped failure resolveAuthenticatedAccount
// would read as "not authenticated") whenever `signal.aborted` is true --
// checked before the first request (an already-aborted signal makes NO
// network call at all, not even the initial `/users/me` attempt), and
// again before and around the refresh attempt, so a deadline landing at
// any point in this function surfaces as what it is: the resolution ran
// out of time, not that the session is invalid. A genuine 401 that
// arrives with no abort involved keeps its EXACT pre-existing meaning and
// recovery path (try a refresh once, then fail as before) -- this
// changes none of that.
export async function fetchDirectusMe(event: H3Event, signal?: AbortSignal) {
  if (signal?.aborted) {
    throw signal.reason ?? new Error('fetchDirectusMe: aborted before any request was made')
  }

  try {
    return await directusRequest(
      `/users/me?fields=${DIRECTUS_ME_FIELDS}`,
      { method: 'GET', ...(signal ? { signal } : {}) },
      event
    )
  } catch (error: any) {
    // Precise, not merely "is the signal currently aborted" -- a 401 that
    // genuinely came back from Directus BEFORE the deadline, with the
    // deadline only elapsing a moment later while this catch runs, must
    // still be treated as a real 401 (and get its one legitimate refresh
    // attempt below), never misread as abort-caused just because the
    // signal happens to be aborted by now for an unrelated reason. Only
    // an error that IS the abort itself -- the exact `signal.reason`
    // object, or a native AbortError -- is reclassified here.
    if (signal?.aborted && (error === signal.reason || error?.name === 'AbortError')) {
      throw error
    }

    // Only the access-token-expired case is recoverable -- anything else
    // (network failure, Directus down, a genuinely malformed request)
    // should fail exactly as it did before this fix, not trigger a
    // refresh attempt that has no chance of helping.
    const statusCode = error?.response?.status ?? error?.statusCode
    if (statusCode !== 401) {
      throw error
    }

    // An already-aborted signal must not trigger a refresh attempt (a
    // second backend call) -- the 401 above may be genuine, but there is
    // no time left to act on it either way. Unlike the check above, this
    // one deliberately tests `signal.aborted` alone: the DECISION being
    // made here is "is there time left to do more work," not "was this
    // specific error caused by the abort."
    if (signal?.aborted) {
      throw signal.reason ?? new Error('fetchDirectusMe: aborted before attempting a refresh')
    }

    const refreshedToken = await refreshDirectusSession(event, signal)
    if (!refreshedToken) {
      throw error
    }

    // Passed explicitly rather than re-read from the (unchanged, within
    // this same request) incoming cookie -- setSessionCookies wrote the
    // new token to the RESPONSE via setCookie, which the browser will
    // send back on its NEXT request, not this one. directusRequest must
    // be told the fresh token directly to actually use it now.
    return await directusRequest(
      `/users/me?fields=${DIRECTUS_ME_FIELDS}`,
      { method: 'GET', headers: { Authorization: `Bearer ${refreshedToken}` }, ...(signal ? { signal } : {}) },
      event
    )
  }
}
