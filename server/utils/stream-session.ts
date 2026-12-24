// Session validation for long-lived streams.
//
// A stream authenticates ONCE, when it connects. Without this module a
// session that is revoked afterwards (logout elsewhere, a password reset
// revoking every session, an expired credential) would keep receiving events
// until the connection happened to end, because the per-delivery permission
// check (character-sync-bridge.ts) is keyed by ACCOUNT, not by session.
//
// This re-asks the question the request path asks, with the same stores,
// WITHOUT the request path's side effects: no cookie is written (a stream's
// headers are long gone) and no refresh token is ever consumed (that would
// rotate the credential out from under the browser).
//
//   Eldra OIDC session   eldra_sessions row: revoked/expired/unknown -> revoked.
//   Local session        eldra_local_sessions row (revoked, expired, or issued
//                        under an older reset generation) -> revoked.
//   Legacy Directus      The access token is the only thing that can be probed
//                        without side effects. Directus keeps honouring an
//                        access token for its TTL (15 min here) after its
//                        refresh token is revoked -- verified against a real
//                        Directus 11.12 -- so a revocation of ONLY the refresh
//                        token cannot be seen sooner than that by anyone,
//                        including the ordinary request path. What the stream
//                        CAN do is stop outliving the token: a rejected token
//                        answers 'refresh', which makes the stream end and the
//                        browser reconnect through the normal authentication
//                        path (which refreshes, or refuses).
//
// Verdicts: 'valid' | 'revoked' (end the stream, access lost) | 'refresh'
// (end the stream, reconnect through normal auth).
import { createHash } from 'node:crypto'
import type { H3Event } from 'h3'
import { getCookie } from 'h3'

export type SessionVerdict = 'valid' | 'revoked' | 'refresh'

export type StreamSession = {
  // sha256 of each credential the connection authenticated with, so a logout
  // that presents any of them can end exactly this connection.
  keys: string[]
  validate: () => Promise<SessionVerdict>
}

export type StreamSessionDeps = {
  resolveLocal: (token: string) => Promise<{ accountId: string; resetGenerationAtIssue: number } | null>
  resolveEldra: (token: string) => Promise<{ accountId: string } | null>
  getAccount: (accountId: string) => Promise<{ status: string; resetGeneration?: number } | null>
  probeDirectus: (accessToken: string) => Promise<'ok' | 'rejected' | 'unreachable'>
}

export const hashSessionKey = (token: string) => createHash('sha256').update(token).digest('hex')

const TRANSIENT_FAILURES_BEFORE_REFRESH = 3

export function buildStreamSession(
  tokens: { local: string; eldra: string; directusAccess: string; directusRefresh: string },
  deps: StreamSessionDeps
): StreamSession {
  const keys = [tokens.local, tokens.eldra, tokens.directusAccess, tokens.directusRefresh]
    .filter(Boolean)
    .map(hashSessionKey)
  let unreachable = 0

  // Same precedence as resolveAuthenticatedAccount: local, then Eldra OIDC,
  // then the legacy Directus cookie. Never cross-trusted.
  const validate = async (): Promise<SessionVerdict> => {
    if (tokens.local) {
      const row = await deps.resolveLocal(tokens.local)
      if (!row) return 'revoked'
      const account = await deps.getAccount(row.accountId)
      if (!account || account.status !== 'active') return 'revoked'
      if (account.resetGeneration !== row.resetGenerationAtIssue) return 'revoked'
      return 'valid'
    }
    if (tokens.eldra) {
      const row = await deps.resolveEldra(tokens.eldra)
      if (!row) return 'revoked'
      const account = await deps.getAccount(row.accountId)
      return account && account.status === 'active' ? 'valid' : 'revoked'
    }
    if (tokens.directusAccess) {
      const result = await deps.probeDirectus(tokens.directusAccess)
      if (result === 'ok') { unreachable = 0; return 'valid' }
      if (result === 'rejected') return 'refresh'
      // Directus unreachable: do not drop everyone on a blip, but do not let a
      // dead dependency keep a stream alive indefinitely either.
      unreachable += 1
      return unreachable >= TRANSIENT_FAILURES_BEFORE_REFRESH ? 'refresh' : 'valid'
    }
    return 'revoked'
  }

  return { keys, validate }
}

// Cookies a request presents, as the stream-session keys (used by logout).
export function buildStreamSessionKeys(event: H3Event): string[] {
  return [
    getCookie(event, 'eldra_local_session'),
    getCookie(event, 'eldra_oidc_session'),
    getCookie(event, 'eldra_session'),
    getCookie(event, 'eldra_refresh')
  ].filter((value): value is string => Boolean(value)).map(hashSessionKey)
}

export async function createStreamSessionFromEvent(event: H3Event): Promise<StreamSession> {
  const [{ getLocalSessionToken, resolveLocalSession }, { getEldraSessionToken, resolveEldraSession }, { getAccountById }, { directusRequest }] =
    await Promise.all([
      import('./local-sessions'),
      import('./eldra-sessions'),
      import('./eldra-accounts'),
      import('./directus')
    ])

  return buildStreamSession(
    {
      local: getLocalSessionToken(event),
      eldra: getEldraSessionToken(event),
      directusAccess: getCookie(event, 'eldra_session') || '',
      directusRefresh: getCookie(event, 'eldra_refresh') || ''
    },
    {
      resolveLocal: (token) => resolveLocalSession(token),
      resolveEldra: (token) => resolveEldraSession(token),
      getAccount: (id) => getAccountById(id),
      probeDirectus: async (accessToken) => {
        try {
          await directusRequest('/users/me?fields=id', {
            method: 'GET',
            headers: { Authorization: `Bearer ${accessToken}` }
          })
          return 'ok'
        } catch (error) {
          const failure = error as { response?: { status?: number }; statusCode?: number }
          const status = failure?.response?.status ?? failure?.statusCode
          return status === 401 || status === 403 ? 'rejected' : 'unreachable'
        }
      }
    }
  )
}
