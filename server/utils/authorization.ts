// Phase 0 + Phase 2 of .github/docs/architecture/ownership-and-permissions.md
// (Revision 2) -- the server-side authorization enforcement skeleton, plus
// its real per-world Membership resolution. See that document's §9
// (Authorization), §11 (Enforcement), §12 Phase 0, and §8.5/§12 Phase 2 for
// the design this implements.
//
// PHASE 1 (Eldra Account Foundation) CHANGED TWO THINGS HERE, AND NOTHING
// ELSE. The capability vocabulary, WORLD_ROLE_CAPABILITIES, Scope, and
// can()'s signature and role semantics are untouched. What changed is
// identity resolution:
//
// 1. `Principal.accountId` is now an ELDRA Account id
//    (server/utils/eldra-accounts.ts), not the Directus user id this file
//    used to read straight off `/users/me`. The Directus user is now just
//    one IdentityLink pointing at that Account (architecture doc
//    §6.1/§6.2), and is the only place a Directus user id survives.
//
// 2. `temporarySingleUserMode` IS GONE, and with it the implicit grant it
//    carried. It was set from Directus's own `admin_access` policy flag,
//    which meant "whoever Directus calls an Administrator is an Eldra
//    platform administrator, and is additionally a superuser on every
//    World that happens to have no membership row." Eldra platform
//    capability is now exclusively what `eldra_platform_grants` says it
//    is -- granted deliberately, per capability, per Account, and never
//    derived from Directus's role or policy model. One human may
//    administer both systems; granting one no longer grants the other.
//
// FAIL-CLOSED MEMBERSHIP DATA. resolveWorldCapabilities used to swallow a
// failed membership read and return an empty map, after which can()'s
// world branch fell through to temporarySingleUserMode -- so a Directus
// outage or a missing collection WIDENED an administrator's access from
// "whatever their memberships say" to "everything, everywhere." It now
// propagates, resolvePrincipal fails the request, and no caller can
// mistake "I could not read your memberships" for "you have none."
//
// OIDC (this task) ADDED ONE THING: resolvePrincipal now resolves an
// Account from EITHER a Directus session OR an Eldra-issued one
// (server/utils/eldra-sessions.ts), via the shared
// `resolveAuthenticatedAccount` below. Directus remains the credential
// verifier for its own session kind (§6.3) -- `eldra_session` still
// carries a raw Directus access token, validated by calling Directus,
// completely unchanged. An OIDC-authenticated session was the one case
// with no Directus credential to validate at all, which is why it needed
// its own session mechanism rather than reusing this one.
//
// WHAT STILL DID NOT NEED TO CHANGE, AND WHY THAT MATTERS: everything
// below `resolveAuthenticatedAccount` -- accountLookupKeys,
// resolveWorldCapabilities, listPlatformGrants, buildPrincipal, can() --
// operates ONLY on an already-resolved `EldraAccount`, never on how it
// was authenticated. Tracing confirmed that no business-data read or
// write anywhere in this codebase depends on a user's own Directus
// credential either (directusRequest, the user-scoped Directus client,
// has exactly 5 call sites, all inside login/logout/session-validation
// itself) -- every actual data operation already goes through the
// service-token client, independent of which human is signed in. That is
// why adding a second, provider-neutral way to arrive at a Principal did
// not require touching the authorization boundary, can()'s semantics, or
// a single one of the 62+ directusServiceRequest call sites: that
// boundary was never coupled to Directus's own per-user credential in
// the first place.
//
// WHAT THIS FILE STILL DELIBERATELY DOES NOT DO: no credential storage
// for OIDC (no OIDC access/refresh token is ever written to a cookie or a
// database row -- see server/utils/oidc.ts's own header), no
// Invitations, no repository extraction, no entity/character ownership.
// can() stays a pure function with no I/O; the membership DATA it reads
// is fetched by resolvePrincipal (already infrastructure-adjacent, per
// §9.3) before can() ever runs, matching the architecture doc's rule
// that policy is domain logic and data access is a port (§9.1/§9.2).

// createError is imported explicitly (rather than relied on as a Nitro
// auto-import, the convention server/utils/directus.ts uses) because this
// module -- unlike directus.ts -- is meant to be unit-tested directly under
// plain Vitest, which has no Nuxt/Nitro auto-import shims. h3's createError
// is the exact function Nitro auto-imports at runtime, so this changes
// nothing about production behavior.
import { createHash } from 'node:crypto'
import { appendResponseHeader, createError, getResponseHeader, type H3Event } from 'h3'
import { directusRequest, fetchDirectusMe, getSessionToken } from './directus'
import { formatAccountDisplayName } from './accounts'
import {
  DIRECTUS_PROVIDER,
  getAccountById,
  listLegacyDirectusUuidSubjectsForAccount,
  listPlatformGrants,
  resolveAccountForIdentity,
  type EldraAccount
} from './eldra-accounts'
import { getEldraSessionToken, resolveEldraSession } from './eldra-sessions'
import { getLocalSessionToken, refreshLocalSessionCredential, resolveLocalSession } from './local-sessions'
import { listMembershipsForAccount, type WorldMembershipRole } from './world-memberships'

// ---------------------------------------------------------------------------
// Capability -- the full vocabulary from the architecture doc §8.7. Declaring
// the whole enum now, even though Phase 0 enforces only authentication (not
// individual capabilities) at the route level, is what lets a future route
// call requireCapability(principal, 'world.rules.activate', scope) without
// this file changing shape.
//
// `platform.world.create` is the one addition beyond §8.7's own table: the
// architecture doc names "create a world" as an action a bare Account may
// take (§5.3) but its capability table only ever enumerated
// platform.world.list/.delete, not .create. Completing that pair is a
// naming-consistent gap fix, not a new capability namespace -- flagged here
// since it is the one place this task touched the vocabulary rather than
// just consuming it.
// ---------------------------------------------------------------------------

export type PlatformCapability =
  | 'platform.account.manage'
  | 'platform.package.install'
  | 'platform.package.publish'
  | 'platform.package.remove'
  | 'platform.contentpack.install'
  | 'platform.contentpack.publish'
  | 'platform.contentpack.remove'
  // Content Workspaces & Studio, Phases 1-3 (content-workspaces-and-studio.md
  // §14.2). Authoring a platform-scoped content library is deliberately NOT
  // derivable from any World role: a World entity editor curates their own
  // World's wiki, which says nothing about whether they may edit a library
  // every World can bind. These are platform-scope only, and nobody holds
  // them until they are explicitly granted.
  //
  // Only view/create/edit exist here. The rest of §14.2's table
  // (platform.content.slug_change, platform.content.facet_author,
  // platform.contentpack.promote/.export, world.content.bind_workspace) is
  // deliberately absent until the phase that enforces it -- a capability
  // nothing checks is a claim the code does not keep. Adopting or
  // transferring a lineage uses the EXISTING platform.contentpack.publish
  // (§14.3), because deciding who publishes a lineage is a publishing
  // decision.
  | 'platform.contentworkspace.view'
  | 'platform.contentworkspace.create'
  | 'platform.contentworkspace.edit'
  | 'platform.world.create'
  | 'platform.world.list'
  | 'platform.world.delete'
  | 'platform.settings.manage'
  | 'platform.breakglass.enter'
  // Player Management (Game Admin): reassign or delete a Player Character
  // regardless of which account currently owns it, or which (if any)
  // World role the admin performing the action holds. PLATFORM scope,
  // not world scope -- deliberately, because "regardless of... ordinary
  // World role" is exactly the property a world.* capability cannot give:
  // can()'s world branch is authoritative only when a membership row
  // exists for that World, and a Platform Admin may hold none at all
  // (architecture doc §8.1 -- Platform Admin is not a World superuser).
  // Granting world.character.edit_any instead would have silently handed
  // this authority to every ordinary GM/Owner too, which the brief this
  // capability was added for explicitly rules out ("do not silently
  // broaden World GM capabilities"). A fresh, narrow capability --
  // nobody, including the already-bootstrapped platform administrator,
  // holds it until it is explicitly granted (see
  // scripts/directus/bootstrap-eldra-platform-admin.mjs's own
  // PLATFORM_CAPABILITIES list, which this value was added to in the same
  // change, kept in sync by tests/scripts/platform-admin-plan.test.ts's
  // drift check).
  | 'platform.character.manage'

export type WorldCapability =
  | 'world.read'
  | 'world.settings.edit'
  | 'world.delete'
  | 'world.transfer_ownership'
  | 'world.member.invite'
  | 'world.member.remove'
  | 'world.member.assign_role'
  | 'world.rules.activate'
  | 'world.rules.configure'
  | 'world.content.bind_pack'
  // Content Workspaces & Studio Phase 6 (content-workspaces-and-studio.md
  // §14.2). Deliberately separate from `world.content.bind_pack`: binding
  // an immutable, integrity-verified release and binding a mutable live
  // workspace (no integrity witness -- §10.1) carry different risk, and a
  // World that trusts the former should not automatically trust the
  // latter. Derived from ALL_WORLD_CAPABILITIES like every other World
  // capability -- owner/gm hold it structurally; worldbuilder/player/
  // observer do not, since neither their explicit list below nor
  // `world.content.bind_pack` itself is in WORLDBUILDER_CAPABILITIES.
  | 'world.content.bind_workspace'
  | 'world.entity.create'
  | 'world.entity.edit'
  | 'world.entity.delete'
  | 'world.homebrew.manage'
  | 'world.map.edit'
  | 'world.scene.edit'
  | 'world.timeline.edit'
  | 'world.npc.manage'
  | 'world.character.create'
  | 'world.character.edit_own'
  | 'world.character.edit_any'
  | 'world.character.approve'
  | 'world.grant.issue'
  | 'world.roll.execute'
  | 'world.roll.see_gm'
  | 'world.roll.override'
  | 'world.session.run'
  // Campaigns & Parties foundation. Owner/GM manage Campaigns, Campaign
  // rosters, Parties, and character placement within their own World --
  // structurally derived from ALL_WORLD_CAPABILITIES below exactly like
  // every other owner/gm-only World capability, so owner holds it via the
  // full list and gm holds it via GM_CAPABILITIES' delete/transfer_ownership
  // exclusion (neither applies here). Deliberately absent from
  // WORLDBUILDER_CAPABILITIES/PLAYER_CAPABILITIES/OBSERVER_CAPABILITIES --
  // a Player's own ability to VIEW a Campaign they belong to is a
  // membership-row check (campaign_memberships), not a capability; nobody
  // gets blanket manage authority who isn't already Owner/GM.
  | 'world.campaign.manage'

export type Capability = PlatformCapability | WorldCapability

// Exported so a provisioning script (scripts/directus/bootstrap-eldra-platform-admin.mjs)
// and its own test (tests/scripts/platform-admin-plan.test.ts) can assert
// their hand-copied PLATFORM_CAPABILITIES list never drifts from this one
// -- the actual vocabulary resolvePlatformCapabilities filters grants
// against lives here, once.
export const ALL_PLATFORM_CAPABILITIES: readonly PlatformCapability[] = [
  'platform.account.manage',
  'platform.package.install',
  'platform.package.publish',
  'platform.package.remove',
  'platform.contentpack.install',
  'platform.contentpack.publish',
  'platform.contentpack.remove',
  'platform.contentworkspace.view',
  'platform.contentworkspace.create',
  'platform.contentworkspace.edit',
  'platform.world.create',
  'platform.world.list',
  'platform.world.delete',
  'platform.settings.manage',
  'platform.breakglass.enter',
  'platform.character.manage'
]

// Exported so a route can compute "every capability this Principal holds
// in this World" (Beta Zero audit, Issue 2 -- the Build workspace needs to
// ask can() the same question for a small set of capabilities, not
// re-derive role/membership logic of its own) by filtering this list
// through can(), rather than the route inventing its own enumeration that
// could drift from the real vocabulary.
export const ALL_WORLD_CAPABILITIES: readonly WorldCapability[] = [
  'world.read',
  'world.settings.edit',
  'world.delete',
  'world.transfer_ownership',
  'world.member.invite',
  'world.member.remove',
  'world.member.assign_role',
  'world.rules.activate',
  'world.rules.configure',
  'world.content.bind_pack',
  'world.content.bind_workspace',
  'world.entity.create',
  'world.entity.edit',
  'world.entity.delete',
  'world.homebrew.manage',
  'world.map.edit',
  'world.scene.edit',
  'world.timeline.edit',
  'world.npc.manage',
  'world.character.create',
  'world.character.edit_own',
  'world.character.edit_any',
  'world.character.approve',
  'world.grant.issue',
  'world.roll.execute',
  'world.roll.see_gm',
  'world.roll.override',
  'world.session.run',
  'world.campaign.manage'
]

// ---------------------------------------------------------------------------
// Role -> capability bundles -- architecture doc §8.7's table, transcribed
// exactly. Roles are the assignment primitive (what a WorldMembership row
// stores); capabilities are the enforcement primitive (what can() checks).
// This mapping is the ONLY place that ever changes when a role's bundle is
// revised -- no enforcement site names a role.
//
// Kept in this file (not world-memberships.ts) because it is policy, not
// persistence: it has no I/O and does not know Directus exists, the same
// property can() itself has.
// ---------------------------------------------------------------------------

const GM_CAPABILITIES: readonly WorldCapability[] = ALL_WORLD_CAPABILITIES.filter(
  (capability) => capability !== 'world.delete' && capability !== 'world.transfer_ownership'
)

const WORLDBUILDER_CAPABILITIES: readonly WorldCapability[] = [
  'world.read',
  'world.entity.create',
  'world.entity.edit',
  'world.entity.delete',
  'world.homebrew.manage',
  'world.map.edit',
  'world.scene.edit',
  'world.timeline.edit',
  'world.npc.manage'
]

const PLAYER_CAPABILITIES: readonly WorldCapability[] = [
  'world.read',
  'world.character.create',
  'world.character.edit_own',
  'world.roll.execute'
]

const OBSERVER_CAPABILITIES: readonly WorldCapability[] = ['world.read']

// Observer's `world.read` is unconditional here -- the "(public only)"
// qualifier in §8.7's table is a data-visibility rule (§8.3's may_read),
// layered on top of this capability, not a reason to withhold the
// capability itself. Visibility enforcement is out of this task's scope
// (NON-GOALS: no entity ownership).
export const WORLD_ROLE_CAPABILITIES: Readonly<Record<WorldMembershipRole, readonly WorldCapability[]>> = {
  owner: ALL_WORLD_CAPABILITIES,
  gm: GM_CAPABILITIES,
  worldbuilder: WORLDBUILDER_CAPABILITIES,
  player: PLAYER_CAPABILITIES,
  observer: OBSERVER_CAPABILITIES
}

// ---------------------------------------------------------------------------
// Scope -- architecture doc §9.2/§9.4. A capability check is always against
// ONE of these two shapes; there is no capability that means "everywhere."
// ---------------------------------------------------------------------------

export type Scope = { kind: 'platform' } | { kind: 'world'; worldId: string }

// ---------------------------------------------------------------------------
// Principal -- architecture doc §8.1/§9.3. Every field is now explicit
// data: platform capabilities come from eldra_platform_grants rows, world
// capabilities from world_memberships rows mapped through
// WORLD_ROLE_CAPABILITIES. There is no longer any flag that means "and
// also allow everything else."
// ---------------------------------------------------------------------------

export type Principal = {
  // The ELDRA Account id (server/utils/eldra-accounts.ts) -- provider
  // neutral, generated by Eldra, and deliberately NOT the Directus user
  // id the session authenticated as.
  accountId: string
  platformCapabilities: ReadonlySet<PlatformCapability>
  worldCapabilities: ReadonlyMap<string, ReadonlySet<WorldCapability>>
  // Every id that may legitimately identify this Account in a store that
  // predates Phase 1: the Eldra Account id itself, plus each linked
  // DIRECTUS identity's user id -- never any other provider's subject.
  //
  // WHY THIS EXISTS. world_memberships.account_id and
  // roll_events.roller_user_id were both written with Directus user ids
  // before Phase 1, and this phase deliberately does not re-key live
  // content (that is its own approved migration). Reads against those two
  // stores therefore have to match either identifier, and this is the
  // single place that set is assembled -- so no call site re-derives it,
  // and so removing the compatibility path later means deleting one field
  // and its uses rather than hunting for ad-hoc copies.
  //
  // WORLDS-LOADING REGRESSION (generic OIDC identity linking) -- fixed at
  // the SOURCE, not here: this set used to include EVERY linked
  // provider's subject (listIdentitySubjectsForAccount), which was safe
  // only because every provider_subject in the identity-link store
  // happened to be a Directus user id until OIDC linking made that no
  // longer true. Both legacy columns above are `uuid`-typed, and an
  // OIDC/social provider's `sub` claim has no shape guarantee at all --
  // Postgres rejected the first non-UUID value outright ("invalid input
  // syntax for type uuid"), taking down the Worlds list for the account
  // that linked it. `listLegacyDirectusUuidSubjectsForAccount` (below) now
  // filters to the Directus provider specifically, with a UUID-shape
  // check as defense in depth -- see its own header in eldra-accounts.ts.
  //
  // It is NOT an authorization input: nothing grants a capability because
  // of which key matched. New rows are always written with `accountId`,
  // so the legacy half of this set only ever shrinks.
  accountLookupKeys: readonly string[]
}

declare module 'h3' {
  interface H3EventContext {
    principal?: Principal | null
  }
}

function buildPrincipal(input: {
  accountId: string
  accountLookupKeys: readonly string[]
  platformCapabilities: ReadonlySet<PlatformCapability>
  worldCapabilities: ReadonlyMap<string, ReadonlySet<WorldCapability>>
}): Principal {
  return Object.freeze({
    accountId: input.accountId,
    accountLookupKeys: Object.freeze([...input.accountLookupKeys]),
    platformCapabilities: input.platformCapabilities,
    worldCapabilities: input.worldCapabilities
  })
}

// Narrows the raw capability strings stored in eldra_platform_grants to the
// vocabulary this file actually defines, dropping anything it does not
// recognize.
//
// This is deliberately a filter and not a cast: a grant row is data in a
// store a human can edit, so a typo, a renamed capability, or an
// optimistic future value must be inert rather than trusted. A row can
// only ever grant a capability that already exists here -- it can never
// extend the vocabulary.
function resolvePlatformCapabilities(granted: readonly string[]): ReadonlySet<PlatformCapability> {
  const vocabulary = new Set<string>(ALL_PLATFORM_CAPABILITIES)
  const resolved = new Set<PlatformCapability>()

  for (const capability of granted) {
    if (vocabulary.has(capability)) {
      resolved.add(capability as PlatformCapability)
    }
  }

  return resolved
}

// Every world_memberships row for this Account, mapped through
// WORLD_ROLE_CAPABILITIES.
//
// NO LONGER SWALLOWS FAILURES (Phase 1 authorization preflight, finding
// B). This function used to catch a failed membership read and return an
// empty map, on the reasoning that a missing collection should not break
// every authenticated request. The consequence was the opposite of safe:
// an empty map sent can()'s world branch into its temporarySingleUserMode
// fallback, so a transport error or an unprovisioned collection silently
// promoted an administrator from "membership-limited" to "superuser on
// every World." A read failure and a genuinely empty membership list are
// not the same fact and must not produce the same Principal.
//
// It therefore propagates. resolvePrincipal turns that into a failed
// request (see its own handling), which is the fail-closed direction: a
// caller is told the decision could not be made, rather than handed a
// Principal that quietly means more than the data supports. An
// unprovisioned `world_memberships` collection is now a deployment error
// that surfaces immediately instead of a silent widening -- which is what
// CLAUDE.md's Deployment Checklist step 3 ("verify schema-dependent
// features actually work") exists to catch.
//
// `accountLookupKeys` rather than a single id: see Principal's own field
// comment for why rows written before Phase 1 must still resolve.
async function resolveWorldCapabilities(
  accountLookupKeys: readonly string[],
  signal?: AbortSignal
): Promise<Map<string, ReadonlySet<WorldCapability>>> {
  const memberships = await listMembershipsForAccount(accountLookupKeys, signal)

  const result = new Map<string, ReadonlySet<WorldCapability>>()
  for (const membership of memberships) {
    const existing = result.get(membership.worldId)
    const granted = WORLD_ROLE_CAPABILITIES[membership.role]

    if (!existing) {
      result.set(membership.worldId, new Set(granted))
      continue
    }

    // Two rows for one World can only happen while both a legacy
    // Directus-keyed row and an Eldra-keyed row exist for the same
    // Account -- the transitional state accountLookupKeys exists to read
    // across. Union rather than last-write-wins, so the transition can
    // never silently REMOVE a capability the Account already had; the
    // one-row-per-(world, account) invariant world-memberships.ts
    // enforces for writes makes this unreachable once the legacy rows are
    // re-keyed.
    const merged = new Set(existing)
    for (const capability of granted) {
      merged.add(capability)
    }
    result.set(membership.worldId, merged)
  }

  return result
}

// ---------------------------------------------------------------------------
// resolvePrincipal -- architecture doc §9.3. Infrastructure-adjacent by
// necessity (it reads an H3Event, a session cookie, Eldra Account rows and
// World Membership rows), but everything it DECIDES is delegated: whether
// a session is valid comes from Directus (§6.3, unchanged -- Directus is
// still the credential verifier during Beta); WHICH Account that session
// belongs to comes from the IdentityLink store; which platform
// capabilities it holds comes from explicit grant rows; which capabilities
// a World grants comes from WORLD_ROLE_CAPABILITIES (pure, above).
//
// THREE DISTINCT OUTCOMES, deliberately not collapsed:
//   null    -- not authenticated (no cookie, or Directus rejected it).
//              Exactly what server/api/auth/me.get.ts already treats as
//              signed out.
//   throws  -- authenticated, but the authorization data needed to decide
//              anything could not be read. Fail closed and loudly: the
//              caller gets an error, never a thinner Principal that would
//              read as "this user legitimately has no access."
//   Principal -- authenticated, and every capability in it is backed by a
//              row.
// ---------------------------------------------------------------------------

// TWO SESSION KINDS, RESOLVED IN A DEFINED ORDER (OIDC, this task).
// Directus-authenticated sessions still carry a raw Directus access
// token in `eldra_session`, validated via Directus `/users/me` --
// completely unchanged. An OIDC-authenticated session instead carries an
// Eldra-ISSUED opaque token in a SEPARATE cookie
// (server/utils/eldra-sessions.ts's ELDRA_SESSION_COOKIE), because there
// is no Directus credential to validate it against. The two cookies are
// checked independently, in a fixed order, and NEVER cross-trusted: a
// request with a valid Eldra-session cookie is never ALSO re-validated
// against Directus, and vice versa.
//
// Exported so server/api/auth/me.get.ts can ask the SAME question
// ("which Account, if any, authenticates this request") without
// re-implementing either branch -- the one thing that must never drift
// between the two is which cookie wins when (it can't: only one will
// ever be present for a given login, but a stale leftover from switching
// auth methods must not silently grant something the live method
// didn't).
// `signal` is optional and purely additive (principal-coalescing
// follow-up, authorization.ts's own resolvePrincipal header) -- every
// EXISTING caller omitting it is unaffected. See that header for exactly
// which hop it does NOT reach and why (fetchDirectusMe's own pre-existing,
// unchanged catch below).
export async function resolveAuthenticatedAccount(event: H3Event, signal?: AbortSignal): Promise<EldraAccount | null> {
  // THREE SESSION KINDS, NOW (Password Recovery for Invited Players).
  // Checked FIRST, ahead of the Eldra-OIDC and legacy-Directus branches
  // below: a recovery-eligible account's browser holds ONLY this cookie --
  // never eldra_session/eldra_refresh, never eldra_oidc_session -- so
  // there is no ordering conflict with the other two, but checking it
  // first keeps the fail-closed discipline uniform (resolve the narrowest,
  // most purpose-built credential kind before falling back to a more
  // general one). See server/utils/local-sessions.ts's own header for why
  // this cookie carries no Directus credential at all -- the row behind it
  // does, server-side only.
  const localSessionToken = getLocalSessionToken(event)
  if (localSessionToken) {
    const session = await resolveLocalSession(localSessionToken, signal)
    if (!session) {
      return null
    }

    const account = await getAccountById(session.accountId, signal)
    if (!account || account.status !== 'active') {
      return null
    }

    // Belt-and-suspenders alongside revokeAllLocalSessionsForAccount's own
    // explicit bulk revoke: a session validly issued under an OLDER
    // generation must never authenticate once a reset has since bumped the
    // account's current one, even if its own row was somehow missed by
    // that revoke.
    if (account.resetGeneration !== session.resetGenerationAtIssue) {
      return null
    }

    let accessToken = session.directusAccessToken
    try {
      await directusRequest('/users/me?fields=id', {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
        ...(signal ? { signal } : {})
      })
    } catch (error: any) {
      if (signal?.aborted && (error === signal.reason || error?.name === 'AbortError')) {
        throw error
      }

      const statusCode = error?.response?.status ?? error?.statusCode
      if (statusCode !== 401) {
        return null
      }

      const refreshed = await refreshLocalSessionCredential(session)
      if (!refreshed) {
        return null
      }
      accessToken = refreshed.accessToken
    }

    return account
  }

  const eldraSessionToken = getEldraSessionToken(event)
  if (eldraSessionToken) {
    // Not wrapped in try/catch: a session-STORE failure (not "no
    // session," an actual read error) must fail the request, the same
    // fail-loud choice the Directus branch below already makes for its
    // own /users/me call failing for a reason other than "invalid token."
    // Safe to thread `signal` here for exactly that reason: an abort
    // propagates as a genuine failure, never swallowed into "no session."
    const session = await resolveEldraSession(eldraSessionToken, signal)
    if (!session) {
      return null
    }

    const account = await getAccountById(session.accountId, signal)
    if (!account || account.status !== 'active') {
      return null
    }
    return account
  }

  const token = getSessionToken(event)
  if (!token) {
    return null
  }

  // FINAL TIMEOUT/SESSION-REFRESH CHECK, CORRECTED -- the earlier
  // cancellation-limitation note here (this function's own catch treating
  // ANY failure as "invalid session," abort included) is now resolved at
  // the source instead of merely documented: `fetchDirectusMe` (and
  // `refreshDirectusSession` beneath it) now throw an abort straight
  // through, UNTRANSLATED, whenever `signal.aborted` is true -- never
  // shaped to look like a 401. The narrow correction authorized for this
  // check is right here: this catch now checks `signal?.aborted` FIRST
  // and re-throws in that case (fail closed with a controlled "could not
  // resolve in time" error, matching this file's own pre-existing
  // "propagate, never degrade to null" convention for every OTHER
  // failure on this chain) -- and ONLY when the signal was never aborted
  // does it fall through to the exact original behavior: ANY other
  // failure of this call (network error, Directus down, a genuinely
  // expired/invalid token that survived its one refresh attempt) still
  // means "not authenticated" (null), byte-for-byte unchanged from
  // before this check.
  let user: any
  try {
    const response = await fetchDirectusMe(event, signal)
    // Directus wraps single-item responses in a `data` envelope
    // (`{ data: { id, email, role, policies, ... } }`) -- fetchDirectusMe
    // returns that envelope AS-IS, unwrapped, exactly like
    // server/api/auth/me.get.ts's own `user` field does. Every other
    // consumer of this exact shape already unwraps it this same way:
    // server/api/auth/login.post.ts's `me?.data || me`, and
    // app/composables/useAuth.ts's `normalizeUser`
    // (`input?.data ? input.data : input`). This file was the one place
    // that read `user.id` directly on the STILL-WRAPPED envelope, where
    // `id` actually lives at `user.data.id` -- so `accountId` was always
    // undefined and resolvePrincipal always returned null, for every real
    // Directus response, regardless of session validity. THE regression.
    user = response?.data ?? response
  } catch (error: any) {
    // Precise, matching fetchDirectusMe's own identical check (directus.ts)
    // -- only an error that IS the abort itself is reclassified, not
    // merely "the signal happens to be aborted by the time this catch
    // runs." fetchDirectusMe already performs this exact distinction
    // internally and only ever throws the abort's own reason/shape when
    // IT determines abort is the cause, so this outer check can rely on
    // that rather than re-deciding from timing alone.
    if (signal?.aborted && (error === signal.reason || error?.name === 'AbortError')) {
      // Deadline, not an invalid credential -- fail closed and loudly,
      // exactly like every other hop on this chain, never relaxed into
      // "not authenticated."
      throw error
    }
    // Expired/invalid session token -- the same failure
    // server/api/auth/me.get.ts already treats as "not authenticated."
    return null
  }

  const directusUserId = user?.id
  if (!directusUserId) {
    return null
  }

  // The Directus user id is a PROVIDER SUBJECT from here on, never an
  // account id. resolveAccountForIdentity matches only on
  // (provider, provider_subject) -- never on email or display name, which
  // is the account-takeover rule the architecture doc states as §6.2 rule
  // 2 and which that function enforces by not accepting an email at all.
  // The display name is passed for first-sight provisioning only.
  //
  // Not wrapped in a try/catch: a failure here is "authenticated, but I
  // cannot tell which Account you are", which must fail the request rather
  // than degrade to an anonymous or empty Principal. Safe to thread
  // `signal` here for the same reason -- unlike fetchDirectusMe just
  // above, this call propagates a failure (abort included), never
  // swallows one into null.
  const account = await resolveAccountForIdentity({
    provider: DIRECTUS_PROVIDER,
    providerSubject: String(directusUserId),
    displayName: formatAccountDisplayName(user)
  }, signal)

  if (account.status !== 'active') {
    // A suspended Account authenticates against Directus perfectly well
    // -- Directus knows nothing about Eldra Account status. Treating it
    // as unauthenticated is the fail-closed reading, and keeps
    // suspension a single Eldra-owned fact rather than something that
    // also has to be mirrored into Directus.
    return null
  }

  // Password Recovery for Invited Players, round-3 correction: a
  // recovery-eligible account (emailVerifiedAt set) must NEVER
  // authenticate through this legacy Directus-cookie branch -- regardless
  // of whether the local-session branch above was skipped because its own
  // cookie was absent, invalid, or expired. Without this check, a
  // recovery-eligible account that still happened to carry a legacy
  // eldra_session/eldra_refresh cookie (e.g. one that predates becoming
  // recovery-eligible, or one left over after a local-session cookie was
  // stripped) would fall through and authenticate here, bypassing every
  // protection the local-session design exists to provide -- the exact
  // gap this round's security review found. This branch refuses on its
  // own terms rather than relying on cookie-presence ordering to keep a
  // recovery-eligible account out.
  if (account.emailVerifiedAt) {
    return null
  }

  return account
}

// ---------------------------------------------------------------------------
// IN-FLIGHT RESOLUTION COALESCING -- Eldra production outage, 2026-12-02.
// Directus access logs during the outage window showed `eldra_identity_links`
// / `eldra_accounts` / `eldra_platform_grants` / `world_memberships` traffic
// at roughly 6.5x every content/Gallery-relevant collection combined --
// every `/api/**` request (including the several a single page fires in
// parallel) independently re-ran this entire chain from scratch, with no
// caching of any kind. That is a CONFIRMED AMPLIFICATION DEFECT: it is not
// itself proven to be what caused that specific outage (Directus's pressure
// limiter trips on event-loop delay/utilization, and no measurement from
// that incident isolates this fan-out as the trigger rather than, say, the
// Media Gallery scanner or ordinary traffic growth) -- but it is a real,
// demonstrated multiplier that serves no correctness purpose, since two
// concurrent requests presenting the IDENTICAL session cookie are asking
// the exact same question of Directus at the exact same moment.
//
// SCOPE, DELIBERATELY NARROW: in-flight reuse only, keyed on the session
// credential, covering exactly the repeated chain
// (resolveAuthenticatedAccount -> listLegacyDirectusUuidSubjectsForAccount
// -> resolveWorldCapabilities + listPlatformGrants) this function already
// ran per call. No completed-result TTL cache -- a request that arrives
// after the in-flight resolution has settled always triggers a brand-new
// one, so stale session/membership/grant data is never served merely
// because a recent prior resolution succeeded. No change to
// resolveAuthenticatedAccount, resolveWorldCapabilities, listPlatformGrants,
// can(), or any route's own authorization logic -- `resolvePrincipalUncached`
// below is byte-for-byte this function's PREVIOUS entire body, unmoved.
//
// KEY: `${mode}:${sha256(rawToken)}` -- `mode` ('eldra' | 'directus') keeps
// the two session kinds that resolveAuthenticatedAccount itself "never
// cross-trusts" (its own header, above) from EVER sharing a coalescing slot
// even in the cryptographically-impossible event of a hash collision across
// modes; the sha256 digest means the raw session token is never the map
// key, never logged, and never otherwise observable -- only its hash is
// held, in memory, for the entry's own short lifetime. Two DIFFERENT
// accounts' requests always hash to different keys and are never coalesced
// together; an anonymous request (no cookie at all) never touches this map,
// matching its pre-existing fast path exactly.
//
// LIFETIME/CLEANUP, CORRECTED (overload/lifetime follow-up). Earlier, a
// caller's own wait was capped at RESOLUTION_TIMEOUT_MS, but the
// UNDERLYING chain was not -- a genuinely stalled backend left the real
// work running forever, uncancelled, with every caller merely giving up
// on watching it. This now bounds the CHAIN ITSELF: `resolvePrincipal`
// creates one `AbortController` per new resolution and arms a timer that
// calls `.abort()` at RESOLUTION_TIMEOUT_MS from when the chain STARTED
// (not per-joiner), passing `.signal` all the way down to every
// Directus-layer call that can safely propagate a failure (see each of
// their own updated headers) -- fetch/`$fetch`/`directusServiceRequest`
// already support `AbortSignal` natively, so aborting genuinely cancels
// the in-flight HTTP request rather than merely abandoning it, which is
// what makes this REAL cancellation, not a soft give-up.
// CANCELLATION NOW REACHES /users/me AND ITS REFRESH TOO (final
// timeout/session-refresh check -- this was previously a documented
// limitation, now closed at the source rather than merely noted). Both
// `fetchDirectusMe` and `refreshDirectusSession` (server/utils/directus.ts)
// throw an abort straight through, untranslated, whenever `signal.aborted`
// is true -- never shaped to look like a 401 or an invalid refresh token --
// and resolveAuthenticatedAccount's own catch around `fetchDirectusMe`
// checks `signal?.aborted` first and re-throws rather than falling through
// to its pre-existing "any failure here means not authenticated" read. An
// already-aborted signal makes NO network call at all (checked before the
// first `/users/me` attempt, and again before any refresh attempt), so a
// deadline never triggers a refresh it has no time left to use anyway. A
// GENUINE invalid/expired token -- one that was never near the deadline --
// keeps its exact pre-existing meaning and recovery path (refresh once,
// then null), byte-for-byte unchanged.
//
// PER-REQUEST COOKIE EFFECT, AUDITED AND HANDLED SEPARATELY. A successful
// refresh calls `setSessionCookies`, which writes `Set-Cookie` directly
// onto the ONE `H3Event` passed to it. Coalescing shares ONE underlying
// resolution (and therefore one "driver" event that actually drives the
// network calls) across every joined caller's OWN, DIFFERENT event -- so
// a refresh happening during a shared resolution would, without the
// mechanism below, write the new session cookies onto only the driver's
// response, leaving every OTHER joined caller's browser still holding the
// now-spent old access token. `resolvePrincipal` below tracks every
// joined event per key and, once the resolution settles, replays any
// `set-cookie` header the driver event gained during the call onto each
// of them -- see its own `replayNewSetCookieHeaders` comment.
// Every entry's `.finally()` cleanup is now guarded (`if (map.get(key)
// === resolution)`) so it can NEVER delete a different, newer entry that
// has since been stored at the same key -- structurally impossible given
// this module's synchronous check-then-set ordering (no `await` ever
// separates the two), but asserted explicitly rather than left to rest on
// that ordering alone.
//
// BOUND, NOW FAIL-CLOSED RATHER THAN SILENTLY UNCOALESCED:
// MAX_TRACKED_RESOLUTIONS caps how many DISTINCT sessions may have an
// entry at once. A NEW, not-yet-tracked key arriving at that cap used to
// fall through to an uncoalesced (but still real) resolution -- which
// still started a full, untracked backend chain, defeating the very bound
// meant to cap concurrent backend load. It now throws a controlled 503
// instead, starting NO backend chain at all for that caller. A key that
// is ALREADY tracked always joins its in-flight resolution regardless of
// how full the map is -- the cap limits new, distinct concurrent chains,
// never callers merely joining an existing one.
//
// PRINCIPAL SHARING IS SAFE: `buildPrincipal` already returns
// `Object.freeze`d objects with a frozen `accountLookupKeys` array, and
// `platformCapabilities`/`worldCapabilities` are typed `ReadonlySet`/
// `ReadonlyMap` -- TypeScript rejects `.add`/`.set`/`.delete` on either
// without an explicit, auditable cast. A repo-wide search confirms no call
// site anywhere performs such a cast or otherwise mutates either
// collection. Coalesced callers therefore safely share the exact same
// `Principal` instance (not a clone) with no risk that one caller's
// downstream code could alter what another caller already received or is
// about to.
// Exported for direct Vitest coverage of the bound/timeout behavior itself
// (same convention as server/api/worlds/[id]/maps/upload.post.ts's own
// MAX_MAP_UPLOAD_BYTES re-export) -- neither value is secret or
// security-sensitive; both are defensive tuning knobs.
export const MAX_TRACKED_RESOLUTIONS = 500
export const RESOLUTION_TIMEOUT_MS = 10_000

type InFlightPrincipalResolution = {
  promise: Promise<Principal | null>
  // The ONE event that actually drives the real chain -- the only event
  // `resolvePrincipalUncached`/`resolveAuthenticatedAccount` ever touches,
  // and therefore the only one a session refresh (if one happens) writes
  // `Set-Cookie` headers onto directly.
  driverEvent: H3Event
  // Every OTHER event that joined this same resolution while it was in
  // flight -- see `replayNewSetCookieHeaders` below for why this list
  // exists and what it is used for.
  joinedEvents: H3Event[]
}

const inFlightPrincipalResolutions = new Map<string, InFlightPrincipalResolution>()

function hashSessionToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex')
}

// Defensive on purpose: this reads/writes real Node response-header state
// (`event.node.res`), which every genuine H3Event has, but which this
// repo's own test convention for resolvePrincipal (a bare `{}` standing
// in for an event, since nothing ever read H3-specific internals off it
// before this check) does not provide. A cookie-replay nicety failing to
// even INSPECT headers must never fail the resolution itself -- "could
// not tell whether a refresh happened" is not a reason to deny access --
// so any failure here degrades to "no cookies observed," logged, never
// thrown.
function readSetCookieHeaders(event: H3Event): string[] {
  try {
    const raw = getResponseHeader(event, 'set-cookie')
    if (!raw) return []
    return Array.isArray(raw) ? raw.map(String) : [String(raw)]
  } catch (error) {
    console.error('[authorization] failed to read set-cookie headers for cookie-replay bookkeeping:', error)
    return []
  }
}

// PER-REQUEST COOKIE EFFECT -- see this module's own header comment
// ("PER-REQUEST COOKIE EFFECT, AUDITED AND HANDLED SEPARATELY") for the
// full account of why this exists: a session refresh during a SHARED
// resolution calls `setSessionCookies` on the ONE driver event, and
// without this, every OTHER joined caller's own browser would never
// receive the new session cookies, leaving them holding a now-spent
// access token.
//
// Compares a `before` snapshot (taken right before the driver event was
// ever handed to the real chain) against what the driver event holds
// once the resolution settles, and replays only the DIFFERENCE --
// whatever headers were added DURING this call -- onto every joined
// event, via `appendResponseHeader` (never `setResponseHeader`, so an
// unrelated cookie a route handler already queued on a joined event's own
// response, before or after this call, is never clobbered). A resolution
// with no refresh (the overwhelming majority) finds no difference and
// touches no joined event at all.
function replayNewSetCookieHeaders(driverEvent: H3Event, before: readonly string[], joinedEvents: readonly H3Event[]): void {
  if (joinedEvents.length === 0) return

  const after = readSetCookieHeaders(driverEvent)
  if (after.length === 0) return

  const beforeSet = new Set(before)
  const added = after.filter((header) => !beforeSet.has(header))
  if (added.length === 0) return

  for (const joinedEvent of joinedEvents) {
    for (const header of added) {
      try {
        appendResponseHeader(joinedEvent, 'set-cookie', header)
      } catch (error) {
        // Same posture as readSetCookieHeaders above: a joined caller's
        // own event failing to accept the replayed header must never
        // fail (or roll back) the resolution every OTHER caller already
        // received a correct answer for.
        console.error('[authorization] failed to replay a refreshed session cookie onto a joined caller:', error)
      }
    }
  }
}

export async function resolvePrincipal(event: H3Event): Promise<Principal | null> {
  // Same fixed order, same "never both" rule resolveAuthenticatedAccount's
  // own header documents -- read here, separately, ONLY to build the
  // coalescing key before any I/O; resolveAuthenticatedAccount (inside
  // resolvePrincipalUncached) still makes its own, independent, identical
  // read and decision. Duplicating two cheap cookie reads costs nothing
  // and keeps this wrapper fully decoupled from that function's internals.
  const eldraSessionToken = getEldraSessionToken(event)
  const directusSessionToken = eldraSessionToken ? '' : getSessionToken(event)

  if (!eldraSessionToken && !directusSessionToken) {
    // No credential at all -- nothing to coalesce; resolves to null via
    // the exact same path it always has, untouched by this map.
    return resolvePrincipalUncached(event)
  }

  const mode = eldraSessionToken ? 'eldra' : 'directus'
  const key = `${mode}:${hashSessionToken(eldraSessionToken || directusSessionToken)}`

  const existing = inFlightPrincipalResolutions.get(key)
  if (existing) {
    // Joining an existing resolution is ALWAYS allowed, even at/above
    // capacity -- the cap bounds new, distinct concurrent chains, not
    // callers of one already in flight. That resolution is itself
    // guaranteed to settle within RESOLUTION_TIMEOUT_MS of its own start
    // (see the abort wiring below), so no separate per-joiner timeout is
    // needed here. This event's OWN response is never touched directly by
    // the real chain -- it is only ever written to afterward, if at all,
    // by `replayNewSetCookieHeaders` once the resolution settles.
    existing.joinedEvents.push(event)
    const principal = await existing.promise
    return clonePrincipalForCaller(principal)
  }

  if (inFlightPrincipalResolutions.size >= MAX_TRACKED_RESOLUTIONS) {
    // Fail closed, loudly, and WITHOUT starting any backend work for this
    // caller -- see this block's own header for why an uncoalesced
    // fallback here would defeat the bound's purpose.
    throw createError({
      statusCode: 503,
      statusMessage: 'Authentication service temporarily overloaded -- try again shortly'
    })
  }

  const controller = new AbortController()
  const deadline = setTimeout(
    () => controller.abort(new Error(`resolvePrincipal: resolution exceeded ${RESOLUTION_TIMEOUT_MS}ms`)),
    RESOLUTION_TIMEOUT_MS
  )

  // Snapshotted BEFORE the driver event is ever handed to the real chain,
  // so a cookie some earlier, unrelated part of request handling already
  // queued on this SAME event is never mistaken for one THIS resolution
  // added, and therefore never double-replayed onto joined events.
  const cookiesBeforeResolution = readSetCookieHeaders(event)

  const promise = resolvePrincipalUncached(event, controller.signal)
  const entry: InFlightPrincipalResolution = { promise, driverEvent: event, joinedEvents: [] }
  inFlightPrincipalResolutions.set(key, entry)
  // Cleanup (and the cookie replay) runs exactly once, when the
  // underlying work actually settles (success, failure, or the abort
  // above making it reject) -- guarded so deletion can never remove a
  // DIFFERENT, newer entry that has since replaced this one at the same
  // key (see this block's own header).
  // `.catch(() => {})` discards the derived promise `.finally()` itself
  // returns (not `promise`, which every real caller already
  // awaits/handles) so a rejection is never reported as unhandled merely
  // because this cleanup chain does not otherwise consume it.
  promise
    .finally(() => {
      clearTimeout(deadline)
      replayNewSetCookieHeaders(event, cookiesBeforeResolution, entry.joinedEvents)
      if (inFlightPrincipalResolutions.get(key) === entry) {
        inFlightPrincipalResolutions.delete(key)
      }
    })
    .catch(() => {})

  const principal = await promise
  return clonePrincipalForCaller(principal)
}

// Every caller sharing a coalesced resolution receives its OWN Principal
// instance -- a fresh `Set`/`Map` per call, never the literal object (or
// its Set/Map internals) another concurrent caller also holds. Audited
// (repo-wide search, see above): nothing today mutates
// `platformCapabilities`/`worldCapabilities` after `buildPrincipal`
// freezes them, and TypeScript's `ReadonlySet`/`ReadonlyMap` typing
// already blocks `.add`/`.set`/`.delete` without an explicit cast. This
// clone makes the "no caller can affect another's authorization state"
// property hold structurally, independent of that audit remaining true
// in the future -- the cost (copying a handful of strings and a handful
// of World entries) is negligible next to the Directus round trips this
// whole module exists to deduplicate. `accountLookupKeys` is left as-is:
// `buildPrincipal` already froze that array, and arrays have no mutating
// method a `ReadonlyArray`-typed reference exposes either.
function clonePrincipalForCaller(principal: Principal | null): Principal | null {
  if (!principal) {
    return null
  }

  return Object.freeze({
    accountId: principal.accountId,
    accountLookupKeys: principal.accountLookupKeys,
    platformCapabilities: new Set(principal.platformCapabilities),
    worldCapabilities: new Map(
      Array.from(principal.worldCapabilities, ([worldId, capabilities]) => [worldId, new Set(capabilities)] as const)
    )
  })
}

// Rebuilds a Principal for an Account that was ALREADY authenticated once
// (a long-lived realtime stream), straight from the identity/membership
// stores -- no cookie, no session refresh, no response headers touched
// (a stream has already written its headers, so re-running
// resolveAuthenticatedAccount against its original event could attempt a
// Set-Cookie on a sent response and could consume a refresh token the
// browser would never receive). Returns null when the Account no longer
// exists or is not active, so a caller revalidating live delivery treats
// that as access lost. Capability data is read fresh every call; callers
// that fan out a burst should memoize for a second or two, not longer.
export async function resolvePrincipalForAccountId(accountId: string): Promise<Principal | null> {
  const account = await getAccountById(accountId)
  if (!account || account.status !== 'active') {
    return null
  }

  const accountLookupKeys = [
    account.id,
    ...(await listLegacyDirectusUuidSubjectsForAccount(account.id))
  ].filter((key, index, keys) => Boolean(key) && keys.indexOf(key) === index)

  const [worldCapabilities, platformGrants] = await Promise.all([
    resolveWorldCapabilities(accountLookupKeys),
    listPlatformGrants(account.id)
  ])

  return buildPrincipal({
    accountId: account.id,
    accountLookupKeys,
    platformCapabilities: resolvePlatformCapabilities(platformGrants),
    worldCapabilities
  })
}

async function resolvePrincipalUncached(event: H3Event, signal?: AbortSignal): Promise<Principal | null> {
  const account = await resolveAuthenticatedAccount(event, signal)
  if (!account) {
    return null
  }

  const accountLookupKeys = [
    account.id,
    ...(await listLegacyDirectusUuidSubjectsForAccount(account.id, signal))
  ].filter((key, index, keys) => Boolean(key) && keys.indexOf(key) === index)

  const [worldCapabilities, platformGrants] = await Promise.all([
    resolveWorldCapabilities(accountLookupKeys, signal),
    listPlatformGrants(account.id, signal)
  ])

  return buildPrincipal({
    accountId: account.id,
    accountLookupKeys,
    platformCapabilities: resolvePlatformCapabilities(platformGrants),
    worldCapabilities
  })
}

// ---------------------------------------------------------------------------
// can -- architecture doc §9.2. Pure: no I/O, no H3Event, no Directus. The
// membership data it reads off `principal` was already resolved by
// resolvePrincipal before can() ever runs.
// ---------------------------------------------------------------------------

export function can(principal: Principal | null, capability: Capability, scope: Scope): boolean {
  if (!principal) {
    return false
  }

  if (scope.kind === 'platform') {
    // Platform capability is now exactly what eldra_platform_grants says
    // -- the `temporarySingleUserMode` short-circuit that used to sit here
    // ("an authenticated Directus Administrator may do anything at
    // platform scope") is gone. A Directus Administrator with no grant row
    // holds nothing here, which is the entire point of Phase 1.
    return principal.platformCapabilities.has(capability as PlatformCapability)
  }

  const worldCapabilities = principal.worldCapabilities.get(scope.worldId)

  if (!worldCapabilities) {
    // No membership row for this World means no access to it. Platform
    // Admin is not a World superuser (architecture doc §8.1) and now has
    // no fallback that could make it one -- a World this Account holds no
    // role in is closed to it, administrator or not.
    //
    // Worlds that predate world_memberships therefore need a real owner
    // row, which scripts/directus/bootstrap-eldra-platform-admin.mjs
    // backfills as a deliberate, reviewable step rather than an implicit
    // runtime grant.
    return false
  }

  // The membership row is authoritative, including when it grants LESS
  // than platform administration might suggest.
  return worldCapabilities.has(capability as WorldCapability)
}

// ---------------------------------------------------------------------------
// requireCapability -- architecture doc §9.2/§11.3. Throws rather than
// returning a boolean: authorization that returns a boolean gets ignored at
// one call site eventually, and fail-closed means every caller either gets
// the decision enforced FOR them or an exception, never a value they could
// forget to check.
// ---------------------------------------------------------------------------

export function requireCapability(principal: Principal | null, capability: Capability, scope: Scope): void {
  if (!can(principal, capability, scope)) {
    throw createError({
      statusCode: principal ? 403 : 401,
      statusMessage: principal ? `Missing capability '${capability}'` : 'Authentication required'
    })
  }
}
