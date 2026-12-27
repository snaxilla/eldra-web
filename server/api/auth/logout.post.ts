// getCookie/deleteCookie/defineEventHandler are imported explicitly (see
// server/api/auth/me.get.ts's identical note) so this route -- which now
// also revokes the OIDC session, security-critical logic with no prior
// test coverage -- is directly unit-testable under plain Vitest.
import { defineEventHandler, deleteCookie, getCookie } from 'h3'
import { directusRequest, getSessionToken, invalidateRefreshRotationGrace } from '../../utils/directus'
import { clearEldraSessionCookie, getEldraSessionToken, revokeEldraSession } from '../../utils/eldra-sessions'
import { clearLocalSessionCookie, getLocalSessionToken, resolveLocalSession, revokeLocalSession } from '../../utils/local-sessions'

export default defineEventHandler(async (event) => {
  // End this browser's live character streams on the server too, so a logout
  // from one tab/device does not leave another tab's stream delivering. Runs
  // first, while the cookies are still readable; never blocks the logout.
  try {
    const { buildStreamSessionKeys } = await import('../../utils/stream-session')
    const { closeCharacterSyncStreamsForSession } = await import('../../utils/character-sync-bridge')
    closeCharacterSyncStreamsForSession(buildStreamSessionKeys(event))
    const { closeMapRealtimeStreamsForSession } = await import('../../utils/map-realtime-bridge')
    closeMapRealtimeStreamsForSession(buildStreamSessionKeys(event))
  } catch {
    // Best-effort: ending streams must never block or fail a logout.
  }

  // Password Recovery for Invited Players: a local session, if any.
  // Checked and cleared independently of the other two branches below --
  // a recovery-eligible account's login only ever set this ONE cookie
  // (never eldra_session/eldra_refresh/eldra_oidc_session), but logout
  // must be safe to call regardless of which cookie kind (or a stale
  // leftover from switching auth methods) is present. Best-effort revokes
  // the row's own live Directus credential at Directus itself too --
  // this row held a real, usable Directus session server-side, the same
  // class of credential the legacy branch below revokes for itself.
  const localSessionToken = getLocalSessionToken(event)
  if (localSessionToken) {
    const session = await resolveLocalSession(localSessionToken).catch(() => null)
    if (session?.directusRefreshToken) {
      try {
        await directusRequest('/auth/logout', {
          method: 'POST',
          unauthenticated: true,
          headers: { Authorization: `Bearer ${session.directusAccessToken}` },
          body: { refresh_token: session.directusRefreshToken }
        })
      } catch {}
    }
    await revokeLocalSession(localSessionToken).catch(() => {})
  }
  clearLocalSessionCookie(event)

  // OIDC-issued session, if any. Checked and cleared independently of the
  // Directus branch below -- a given login only ever set one of the two
  // cookies, but logout must be safe to call regardless of which one (or
  // neither, or a stale leftover from switching auth methods) is present.
  const eldraSessionToken = getEldraSessionToken(event)
  if (eldraSessionToken) {
    await revokeEldraSession(eldraSessionToken)
  }
  clearEldraSessionCookie(event)

  const accessToken = getSessionToken(event)
  const refreshToken = getCookie(event, 'eldra_refresh') || ''

  if (refreshToken) {
    // Purged BEFORE the (best-effort, catch-swallowed) Directus call below
    // -- a remembered rotation for this session must not outlive the
    // caller's explicit logout even if the Directus call itself fails or
    // the process crashes between the two. See
    // server/utils/directus.ts's refreshDirectusSession header ("REUSABLE
    // WITHIN THE WINDOW, NOT SINGLE-USE") for why this matters: without
    // it, a straggler request still holding this session's pre-rotation
    // cookie could be handed a working session back within the grace
    // window even after the user explicitly logged out.
    invalidateRefreshRotationGrace(refreshToken)

    try {
      // `unauthenticated: true` for the same reason as
      // server/api/auth/login.post.ts: `/auth/logout` authenticates by
      // the refresh_token in its body, so a logout whose access token has
      // already expired (the common case -- 15-minute Directus access
      // tokens behind an 8-hour cookie) must still be able to revoke the
      // refresh token. Without the opt-in, fail-closed directusRequest
      // would reject exactly that call; with it, no Authorization header
      // is sent at all rather than the service token being substituted.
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
    } catch {}
  }

  deleteCookie(event, 'eldra_session', { path: '/' })
  deleteCookie(event, 'eldra_refresh', { path: '/' })

  return {
    ok: true
  }
})
