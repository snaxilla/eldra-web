// Password Recovery for Invited Players -- local session custody.
//
// ---------------------------------------------------------------------------
// WHY THIS MODULE EXISTS, AND WHY IT IS NOT eldra-sessions.ts
// ---------------------------------------------------------------------------
// A recovery-eligible account (one with `emailVerifiedAt` set -- see
// server/utils/eldra-accounts.ts) must never have its session built from a
// browser-presented Directus credential cookie at all. Round 2's design
// ("local session + separately-presented Directus cookie, cross-checked")
// still let a stale Directus credential be paired with someone else's
// fresh local-session cookie, because any two independently-presented
// cookies can always be recombined by an attacker who has captured one of
// each. This module closes that by construction instead: for a
// recovery-eligible account, the browser is handed exactly ONE opaque,
// hashed, per-session token (`eldra_local_session` cookie) -- there is
// nothing else to present, so there is nothing to mismatch. The row behind
// that token holds the LIVE Directus access/refresh token pair, server-side
// only, never returned in any API response.
//
// This is why it is a NEW collection (`eldra_local_sessions`) rather than
// an extension of `eldra_sessions`: eldra_sessions' own standing invariant
// is "no external token to manage" (see its own header) -- an OIDC
// principal has no Directus credential at all. Folding a live Directus
// credential pair into that collection would break that invariant for
// every OIDC session too. Kept separate instead.
//
// ---------------------------------------------------------------------------
// THE LOGIN RACE, CLOSED BY issueLocalSessionAtomic
// ---------------------------------------------------------------------------
// A login for a recovery-eligible account must capture the account's
// CURRENT `reset_generation` BEFORE calling Directus's own `/auth/login`
// (see server/api/auth/login.post.ts) -- not read it again later, and
// never derive it fresh inside this function's own transaction, because
// that would "bless" a login that started before a reset with the reset's
// own post-acquire generation. `issueLocalSessionAtomic` below takes a
// REAL row lock (`SELECT ... FOR UPDATE`) on the account row before
// deciding whether to insert -- a bare `INSERT ... WHERE (SELECT ...)`
// subselect takes no lock and would not actually serialize against a
// concurrent password-reset-atomic.ts fence-acquire transaction on the
// same row. The insert only happens if, under that lock, the generation
// still matches the value the caller captured earlier AND no reset fence
// is held AND the account is not blocked. Any of those failing means no
// session is issued and the caller must set no cookie of any kind.
//
// ---------------------------------------------------------------------------
// WHY ONLY ISSUANCE USES RAW SQL
// ---------------------------------------------------------------------------
// Resolving, refreshing, and revoking rows in this collection are ordinary,
// non-conditional writes -- no compare-and-swap is needed for "read this
// row," "overwrite these two token columns," or "mark every row for this
// account revoked." Those stay on the service-token Directus REST client,
// the same tier of trust eldra_sessions already uses for its own
// resolve/revoke. Only the one generation-gated issuance statement needs a
// genuine transaction against raw Postgres -- see
// scripts/directus/create-eldra-recovery-writer-role.mjs's grants: this
// role has INSERT only on eldra_local_sessions, deliberately not
// SELECT/UPDATE (those go through the service token's own Directus-level
// permissions instead).
//
// NEVER STORES THE RAW SESSION TOKEN -- hashed before every read/write,
// exactly eldra-sessions.ts's own discipline. FAIL CLOSED throughout:
// resolveLocalSession returns null for anything that is not an exact,
// unrevoked, unexpired, generation-matching row.
import { createError, deleteCookie, getCookie, setCookie, type H3Event } from 'h3'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { directusRequest, directusServiceRequest } from './directus'
import { getRecoveryPool, withPersistenceFailureHandling } from './recovery-pool'

const LOCAL_SESSIONS_COLLECTION = 'eldra_local_sessions'
const LOCAL_SESSION_FIELDS =
  'id,account_id,token_hash,directus_access_token,directus_refresh_token,reset_generation_at_issue,created_at,expires_at,revoked_at,last_used_at'

// Matches the existing `eldra_refresh` cookie's own lifetime
// (server/utils/directus.ts) -- this row's own Directus refresh token is
// exactly that same kind of credential, just held server-side instead of
// in the browser.
const LOCAL_SESSION_TTL_SECONDS = 60 * 60 * 24 * 7

export const LOCAL_SESSION_COOKIE = 'eldra_local_session'

export function getLocalSessionToken(event: H3Event): string {
  return getCookie(event, LOCAL_SESSION_COOKIE) || ''
}

export function setLocalSessionCookie(event: H3Event, token: string, expiresAt: string): void {
  const maxAge = Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000))

  setCookie(event, LOCAL_SESSION_COOKIE, token, {
    httpOnly: true,
    secure: false,
    sameSite: 'lax',
    path: '/',
    maxAge
  })
}

export function clearLocalSessionCookie(event: H3Event): void {
  deleteCookie(event, LOCAL_SESSION_COOKIE, { path: '/' })
}

// THE ERROR BOUNDARY -- mirrors eldra-sessions.ts's own
// sessionStoreRequest/sessionStoreError exactly, for the identical reason:
// an unprovisioned or inaccessible collection must never leak a raw
// Directus error to an unauthenticated caller.
const LOCAL_SESSION_STORE_UNAVAILABLE = 'Session store unavailable'

function localSessionStoreError(operation: string, error: any): never {
  const status = error?.response?.status ?? error?.statusCode ?? error?.status ?? 'unknown'
  const directusMessage =
    error?.data?.errors?.[0]?.message ??
    error?.response?._data?.errors?.[0]?.message ??
    error?.message ??
    String(error)

  console.error(
    `[local-sessions] local session store request failed (operation=${operation}, status=${status}): ${directusMessage}`,
    error
  )

  throw createError({ statusCode: 503, statusMessage: LOCAL_SESSION_STORE_UNAVAILABLE })
}

async function localSessionStoreRequest(operation: string, path: string, options: any, signal?: AbortSignal): Promise<any> {
  try {
    return await directusServiceRequest(path, signal ? { ...options, signal } : options)
  } catch (error: any) {
    localSessionStoreError(operation, error)
  }
}

function hashToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex')
}

function generateRawToken(): string {
  return randomBytes(32).toString('base64url')
}

export type LocalSessionRecord = {
  id: string
  accountId: string
  directusAccessToken: string
  directusRefreshToken: string | null
  resetGenerationAtIssue: number
  expiresAt: string
  revokedAt: string | null
}

function normalizeLocalSession(row: any): LocalSessionRecord {
  return {
    id: String(row?.id ?? ''),
    accountId: String(row?.account_id ?? ''),
    directusAccessToken: String(row?.directus_access_token ?? ''),
    directusRefreshToken: row?.directus_refresh_token ?? null,
    resetGenerationAtIssue: Number(row?.reset_generation_at_issue ?? 0),
    expiresAt: String(row?.expires_at ?? ''),
    revokedAt: row?.revoked_at ?? null
  }
}

export type IssueLocalSessionFailureReason = 'reset-in-progress' | 'blocked' | 'superseded' | 'not-found' | 'persistence-unconfigured' | 'persistence-failure'

export type IssueLocalSessionResult =
  | { ok: true; token: string; expiresAt: string }
  | { ok: false; reason: IssueLocalSessionFailureReason; message: string }

// The ONE atomic statement this module needs. `expectedGeneration` MUST be
// captured by the caller before calling Directus's own `/auth/login` --
// see this module's own header. Takes a real row lock on the account row
// before deciding whether to insert.
export async function issueLocalSessionAtomic(
  accountId: string,
  expectedGeneration: number,
  directusAccessToken: string,
  directusRefreshToken: string | null
): Promise<IssueLocalSessionResult> {
  const result = await withPersistenceFailureHandling(async () => {
    const client = await getRecoveryPool().connect()
    try {
      const now = new Date()
      const nowIso = now.toISOString()
      const expiresAt = new Date(now.getTime() + LOCAL_SESSION_TTL_SECONDS * 1000).toISOString()

      await client.query('BEGIN')
      try {
        const accountRows = await client.query(
          `SELECT id, reset_generation, active_reset_token_hash, reset_blocked_reason
             FROM eldra_accounts
            WHERE id = $1
            FOR UPDATE`,
          [accountId]
        )

        if ((accountRows.rowCount ?? 0) === 0) {
          await client.query('ROLLBACK')
          return { ok: false as const, reason: 'not-found' as const, message: 'Account not found.' }
        }

        const accountRow = accountRows.rows[0]

        if (accountRow.reset_blocked_reason) {
          await client.query('ROLLBACK')
          return { ok: false as const, reason: 'blocked' as const, message: 'This account needs administrator review before signing in again.' }
        }

        if (accountRow.active_reset_token_hash !== null) {
          await client.query('ROLLBACK')
          return { ok: false as const, reason: 'reset-in-progress' as const, message: 'A password reset is in progress for this account. Try signing in again shortly.' }
        }

        if (Number(accountRow.reset_generation ?? 0) !== expectedGeneration) {
          // The account's password was reset between this login's own
          // generation capture and this exact statement -- even if that
          // reset's fence has already been released. Reject unconditionally.
          await client.query('ROLLBACK')
          return { ok: false as const, reason: 'superseded' as const, message: 'This sign-in attempt was superseded by a password reset. Please sign in again with your new password.' }
        }

        const token = generateRawToken()
        const id = randomUUID()

        await client.query(
          `INSERT INTO eldra_local_sessions
             (id, account_id, token_hash, directus_access_token, directus_refresh_token, reset_generation_at_issue, created_at, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [id, accountId, hashToken(token), directusAccessToken, directusRefreshToken, expectedGeneration, nowIso, expiresAt]
        )

        await client.query('COMMIT')
        return { ok: true as const, token, expiresAt }
      } catch (txError) {
        await client.query('ROLLBACK').catch(() => {})
        throw txError
      }
    } finally {
      client.release()
    }
  })

  return result
}

// Fail-closed: null for anything that is not an exact, unrevoked,
// unexpired match. Does NOT itself check reset_generation against the
// account's current value -- callers (resolveAuthenticatedAccount) do that
// belt-and-suspenders check against the live account row, since this
// function has no reason to make an extra account read on every request
// when the caller is already loading the account.
export async function resolveLocalSession(rawToken: string, signal?: AbortSignal): Promise<LocalSessionRecord | null> {
  const token = String(rawToken ?? '').trim()
  if (!token) return null

  const tokenHash = hashToken(token)

  const res: any = await localSessionStoreRequest('resolveLocalSession', `/items/${LOCAL_SESSIONS_COLLECTION}`, {
    method: 'GET',
    query: {
      filter: { token_hash: { _eq: tokenHash } },
      limit: 1,
      fields: LOCAL_SESSION_FIELDS
    }
  }, signal)

  const row = Array.isArray(res?.data) ? res.data[0] : null
  if (!row) return null

  const session = normalizeLocalSession(row)

  if (session.revokedAt) return null
  if (!session.expiresAt || new Date(session.expiresAt).getTime() <= Date.now()) return null

  // Best-effort only, matches eldra-sessions.ts's own resolveEldraSession.
  directusServiceRequest(`/items/${LOCAL_SESSIONS_COLLECTION}/${session.id}`, {
    method: 'PATCH',
    body: { last_used_at: new Date().toISOString() }
  }).catch((error) => {
    console.error(`[local-sessions] failed to update last_used_at for local session ${session.id}:`, error)
  })

  return session
}

// Called after a successful refresh-on-401 against the row's OWN stored
// refresh token (never a cookie) -- see server/api/auth/authorization.ts's
// local-session branch. Writes the new pair back onto the same row; the
// browser's own cookie never changes.
export async function updateLocalSessionDirectusTokens(id: string, newAccessToken: string, newRefreshToken: string | null): Promise<void> {
  await localSessionStoreRequest('updateLocalSessionDirectusTokens', `/items/${LOCAL_SESSIONS_COLLECTION}/${id}`, {
    method: 'PATCH',
    body: { directus_access_token: newAccessToken, directus_refresh_token: newRefreshToken }
  })
}

// The refresh-on-401 logic for a local session, operating on the ROW's own
// stored refresh token -- never a cookie, since a recovery-eligible
// session's browser cookie never carries a Directus credential at all.
// Mirrors server/utils/directus.ts's own refreshDirectusSession shape
// against a different token source; a small, deliberate duplication,
// same justification server/api/invitations/[token]/accept.post.ts's own
// header already gives for duplicating login.post.ts's login step. Returns
// null (never throws) for a refresh failure -- the caller treats that
// exactly like an invalid session, same as the legacy Directus-cookie
// branch already does when its own refresh attempt fails.
export async function refreshLocalSessionCredential(row: LocalSessionRecord): Promise<{ accessToken: string; refreshToken: string | null } | null> {
  if (!row.directusRefreshToken) return null

  try {
    const response: any = await directusRequest('/auth/refresh', {
      method: 'POST',
      unauthenticated: true,
      body: { refresh_token: row.directusRefreshToken }
    })

    const newAccessToken = response?.data?.access_token || response?.access_token
    const newRefreshToken = response?.data?.refresh_token || response?.refresh_token || row.directusRefreshToken
    if (!newAccessToken) return null

    await updateLocalSessionDirectusTokens(row.id, newAccessToken, newRefreshToken)
    return { accessToken: newAccessToken, refreshToken: newRefreshToken }
  } catch {
    return null
  }
}

// Logout, and a completed password reset, both revoke by account -- no CAS
// needed for "mark everything revoked." Directus has no single-call
// "PATCH everything matching this filter" here (that shape takes
// `{query:{filter}, data}` in the BODY, not a `query` fetch option
// alongside a separate `body` -- see content-workspace-entity-atomic.ts's
// own comment on that contract), and this codebase's own convention
// everywhere else is look-up-then-PATCH-by-id (see eldra-sessions.ts's
// revokeEldraSession for the single-row version this generalizes).
export async function revokeAllLocalSessionsForAccount(accountId: string): Promise<void> {
  const res: any = await localSessionStoreRequest('revokeAllLocalSessionsForAccount', `/items/${LOCAL_SESSIONS_COLLECTION}`, {
    method: 'GET',
    query: {
      filter: { account_id: { _eq: accountId }, revoked_at: { _null: true } },
      limit: -1,
      fields: 'id'
    }
  })

  const rows = Array.isArray(res?.data) ? res.data : []
  const revokedAt = new Date().toISOString()

  await Promise.all(
    rows.map((row: any) =>
      localSessionStoreRequest('revokeAllLocalSessionsForAccount', `/items/${LOCAL_SESSIONS_COLLECTION}/${row.id}`, {
        method: 'PATCH',
        body: { revoked_at: revokedAt }
      })
    )
  )
}

// Revokes exactly one session by its raw cookie token -- logout for the
// current browser only. Idempotent, mirrors revokeEldraSession.
export async function revokeLocalSession(rawToken: string): Promise<void> {
  const token = String(rawToken ?? '').trim()
  if (!token) return

  const tokenHash = hashToken(token)

  const res: any = await localSessionStoreRequest('revokeLocalSession', `/items/${LOCAL_SESSIONS_COLLECTION}`, {
    method: 'GET',
    query: {
      filter: { token_hash: { _eq: tokenHash } },
      limit: 1,
      fields: 'id,revoked_at'
    }
  })

  const row = Array.isArray(res?.data) ? res.data[0] : null
  if (!row || row.revoked_at) return

  await localSessionStoreRequest('revokeLocalSession', `/items/${LOCAL_SESSIONS_COLLECTION}/${row.id}`, {
    method: 'PATCH',
    body: { revoked_at: new Date().toISOString() }
  })
}
