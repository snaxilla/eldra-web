// The client's "who am I" endpoint. Public (see PUBLIC_API_ROUTES in
// server/middleware/authorize.ts), so it resolves identity itself rather
// than reading event.context.principal.
//
// PHASE 1 ADDED `accountId` AND `platformCapabilities`. Until now the
// browser decided whether to show administrative UI by reading Directus's
// own `admin_access` policy flag off the user payload
// (app/composables/useAuth.ts's `isAdmin`). That is the same implicit
// "Directus Administrator means Eldra administrator" derivation
// server/utils/authorization.ts just stopped making server-side, and
// leaving it in place on the client would have left the two disagreeing:
// the admin UI visible, every request behind it 403. The client now reads
// the SAME explicit grants the server enforces.
//
// The Directus `user` payload is still returned unchanged -- it carries
// the email and name the UI displays, and removing fields from it is not
// this phase's job.
// getCookie/deleteCookie/defineEventHandler are imported explicitly from
// h3 (rather than relied on as Nitro auto-imports) for the same reason
// server/utils/authorization.ts and server/middleware/authorize.ts
// already do: this route duplicates security-critical session-resolution
// logic (see the comment below) and needs to be directly unit-testable
// under plain Vitest, which has no Nuxt/Nitro auto-import shims. h3's
// exports are the exact functions Nitro auto-imports at runtime, so this
// changes nothing about production behavior.
import { defineEventHandler, deleteCookie, getCookie } from 'h3'
import { DIRECTUS_ME_FIELDS, directusRequest, fetchDirectusMe } from '../../utils/directus'
import { formatAccountDisplayName } from '../../utils/accounts'
import { getAccountById, listPlatformGrants, resolveAccountForIdentity } from '../../utils/eldra-accounts'
import { clearEldraSessionCookie, getEldraSessionToken, resolveEldraSession } from '../../utils/eldra-sessions'
import { clearLocalSessionCookie, getLocalSessionToken, refreshLocalSessionCredential, resolveLocalSession } from '../../utils/local-sessions'

export default defineEventHandler(async (event) => {
  // Password Recovery for Invited Players: checked FIRST, same reasoning
  // and ordering as server/utils/authorization.ts's own
  // resolveAuthenticatedAccount -- duplicated here rather than called
  // directly only because this route additionally needs to clear a
  // bad/expired cookie, which that shared function deliberately does not
  // do (see this file's own pre-existing header, just below, for why that
  // split already exists for the OIDC branch).
  const localSessionToken = getLocalSessionToken(event)
  if (localSessionToken) {
    const session = await resolveLocalSession(localSessionToken)
    const account = session ? await getAccountById(session.accountId) : null

    if (!account || account.status !== 'active' || account.resetGeneration !== session?.resetGenerationAtIssue) {
      clearLocalSessionCookie(event)
      return {
        authenticated: false,
        user: null,
        accountId: null,
        platformCapabilities: []
      }
    }

    let userRow: any
    try {
      const response = await directusRequest(`/users/me?fields=${DIRECTUS_ME_FIELDS}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${session.directusAccessToken}` }
      })
      userRow = response?.data ?? response
    } catch (error: any) {
      const statusCode = error?.response?.status ?? error?.statusCode
      const refreshed = statusCode === 401 ? await refreshLocalSessionCredential(session) : null

      if (!refreshed) {
        clearLocalSessionCookie(event)
        return {
          authenticated: false,
          user: null,
          accountId: null,
          platformCapabilities: []
        }
      }

      const response = await directusRequest(`/users/me?fields=${DIRECTUS_ME_FIELDS}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${refreshed.accessToken}` }
      })
      userRow = response?.data ?? response
    }

    const platformCapabilities = await listPlatformGrants(account.id)

    return {
      authenticated: true,
      user: userRow,
      accountId: account.id,
      platformCapabilities
    }
  }

  // OIDC-issued session, checked next and never cross-trusted with either
  // branch above/below -- same fixed order and "never both"
  // reasoning as server/utils/authorization.ts's own
  // resolveAuthenticatedAccount, which this duplicates rather than calls
  // directly only because this route additionally needs to clear a
  // bad/expired cookie, which that shared function (used by every OTHER
  // route via the deny-by-default middleware) deliberately does not do.
  const eldraSessionToken = getEldraSessionToken(event)
  if (eldraSessionToken) {
    const session = await resolveEldraSession(eldraSessionToken)
    const account = session ? await getAccountById(session.accountId) : null

    if (!account || account.status !== 'active') {
      clearEldraSessionCookie(event)
      return {
        authenticated: false,
        user: null,
        accountId: null,
        platformCapabilities: []
      }
    }

    const platformCapabilities = await listPlatformGrants(account.id)

    return {
      authenticated: true,
      // No Directus user record exists for an OIDC-only identity -- `email`
      // is the one display field app/composables/useAuth.ts's displayName
      // computed falls back to, seeded from the Account's own display
      // name rather than left null (which would otherwise render as
      // "Guest User" for a signed-in Account). Never the provider's raw
      // claims, and no token/secret of any kind.
      user: { email: account.displayName },
      accountId: account.id,
      platformCapabilities
    }
  }

  const token = getCookie(event, 'eldra_session')

  if (!token) {
    return {
      authenticated: false,
      user: null,
      accountId: null,
      platformCapabilities: []
    }
  }

  let user: any
  try {
    user = await fetchDirectusMe(event)
  } catch {
    // Only a rejected SESSION clears cookies. Everything below this point
    // is authorization data, and a failure to read it must not look like
    // being signed out -- see the next try-less block.
    deleteCookie(event, 'eldra_session', { path: '/' })
    deleteCookie(event, 'eldra_refresh', { path: '/' })

    return {
      authenticated: false,
      user: null,
      accountId: null,
      platformCapabilities: []
    }
  }

  // Deliberately NOT wrapped: if the Eldra Account or its grants cannot be
  // read, this request fails. Returning `authenticated: true` with no
  // capabilities would log the browser into a UI stripped of everything it
  // is actually allowed to do, and returning `authenticated: false` would
  // sign a valid session out over a transient read failure. Failing loudly
  // is the only answer that does not lie.
  const row = user?.data ?? user
  const account = await resolveAccountForIdentity({
    provider: 'directus',
    providerSubject: String(row?.id ?? ''),
    displayName: formatAccountDisplayName(row)
  })

  // Password Recovery for Invited Players, round-3 correction: a
  // recovery-eligible account must never be reported authenticated via
  // this legacy Directus-cookie branch -- mirrors
  // server/utils/authorization.ts's own identical guard. Also clears the
  // legacy cookies here (this route's own job, unlike the shared
  // resolveAuthenticatedAccount), so a recovery-eligible account's stale
  // legacy cookie does not keep silently reappearing as "authenticated"
  // on every subsequent /api/auth/me call.
  if (account.emailVerifiedAt) {
    deleteCookie(event, 'eldra_session', { path: '/' })
    deleteCookie(event, 'eldra_refresh', { path: '/' })
    return {
      authenticated: false,
      user: null,
      accountId: null,
      platformCapabilities: []
    }
  }

  const platformCapabilities = await listPlatformGrants(account.id)

  return {
    authenticated: true,
    user,
    accountId: account.id,
    platformCapabilities
  }
})
