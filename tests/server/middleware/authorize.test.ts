// Unit tests for the Phase 0 deny-by-default enforcement middleware
// (server/middleware/authorize.ts). See
// .github/docs/architecture/ownership-and-permissions.md (Revision 2) §11
// (Enforcement) and §12 Phase 0.
//
// resolvePrincipal is mocked at the module boundary -- this file tests the
// middleware's OWN routing/deny logic (which paths are public, which
// require a Principal, what happens when one can't be resolved), not
// resolvePrincipal's internals, which tests/server/utils/authorization.test.ts
// already covers directly.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'

const { resolvePrincipalMock } = vi.hoisted(() => ({
  resolvePrincipalMock: vi.fn()
}))

vi.mock('../../../server/utils/authorization', () => ({
  resolvePrincipal: resolvePrincipalMock
}))

import authorize, { isApiRoute, isInternalApiRoute, isPublicApiRoute, requiresAuthentication } from '../../../server/middleware/authorize'
import type { Principal } from '../../../server/utils/authorization'

// getRequestURL (h3) reads event.node.req.originalUrl (falling back to
// event.path), event.node.req.headers.host, and
// event.node.req.headers['x-forwarded-proto'] /
// event.node.req.connection?.encrypted -- all absent here resolves to
// http://localhost<pathname>, which is all this middleware's own logic
// needs.
function fakeEvent(pathname: string): H3Event {
  return {
    node: { req: { headers: {}, originalUrl: pathname } },
    path: pathname,
    context: {}
  } as unknown as H3Event
}

beforeEach(() => {
  resolvePrincipalMock.mockReset()
})

describe('isApiRoute / isPublicApiRoute / requiresAuthentication -- pure routing decisions', () => {
  it('only /api/** paths are considered API routes', () => {
    expect(isApiRoute('/api/worlds')).toBe(true)
    expect(isApiRoute('/worlds/1')).toBe(false)
    expect(isApiRoute('/login')).toBe(false)
    expect(isApiRoute('/_nuxt/entry.js')).toBe(false)
  })

  it('the public allow-list is exactly the original three routes that already read the session', () => {
    expect(isPublicApiRoute('/api/auth/login')).toBe(true)
    expect(isPublicApiRoute('/api/auth/logout')).toBe(true)
    expect(isPublicApiRoute('/api/auth/me')).toBe(true)
  })

  // OIDC (this task) -- config/login/callback all run before, or without,
  // any Eldra session existing (a provider redirect to /callback carries
  // no Eldra cookie of its own), so all three had to join the allow-list.
  it('the OIDC login/discovery/callback routes are public', () => {
    expect(isPublicApiRoute('/api/auth/oidc/config')).toBe(true)
    expect(isPublicApiRoute('/api/auth/oidc/login')).toBe(true)
    expect(isPublicApiRoute('/api/auth/oidc/callback')).toBe(true)
  })

  // /link is deliberately absent: starting a 'link' flow requires an
  // ALREADY-authenticated caller (server/api/auth/oidc/link.get.ts's own
  // header), so it stays behind deny-by-default like any other route.
  it('the OIDC link route is deliberately NOT public -- linking requires an already-authenticated caller', () => {
    expect(isPublicApiRoute('/api/auth/oidc/link')).toBe(false)
    expect(requiresAuthentication('/api/auth/oidc/link')).toBe(true)
  })

  it('a route merely under /api/auth/ is NOT public unless it is exactly one of the allow-listed ones -- no prefix match', () => {
    expect(isPublicApiRoute('/api/auth/register')).toBe(false)
    expect(isPublicApiRoute('/api/auth/')).toBe(false)
    expect(isPublicApiRoute('/api/auth/oidc/')).toBe(false)
    expect(isPublicApiRoute('/api/auth/reset-password')).toBe(false)
  })

  // Password Recovery for Invited Players: a visitor who forgot their
  // password has no session to present, same reasoning as login/logout/me.
  it('the forgot-password request and its config routes are public', () => {
    expect(isPublicApiRoute('/api/auth/forgot-password')).toBe(true)
    expect(isPublicApiRoute('/api/auth/forgot-password/config')).toBe(true)
  })

  // UNLIKE the rest of /api/auth/** above, this one IS prefix-matched --
  // the raw reset token is a path segment, the same "every token value"
  // shape /api/invitations/ already has below.
  it('the public reset-password preview and confirm routes are public for any token value', () => {
    expect(isPublicApiRoute('/api/auth/reset-password/abc123')).toBe(true)
    expect(isPublicApiRoute('/api/auth/reset-password/some-other-token-value')).toBe(true)
    expect(requiresAuthentication('/api/auth/reset-password/abc123')).toBe(false)
  })

  // Player Onboarding Pass 2 (Email Invite Flow): UNLIKE /api/auth/**
  // above, these two ARE prefix-matched -- the raw invitation token is a
  // path segment, so no fixed Set of exact strings could ever cover every
  // token. Any string under /api/invitations/ is public.
  it('the public invitation preview and accept routes are public for any token value', () => {
    expect(isPublicApiRoute('/api/invitations/abc123')).toBe(true)
    expect(isPublicApiRoute('/api/invitations/abc123/accept')).toBe(true)
    expect(isPublicApiRoute('/api/invitations/some-other-token-value')).toBe(true)
    expect(requiresAuthentication('/api/invitations/abc123')).toBe(false)
    expect(requiresAuthentication('/api/invitations/abc123/accept')).toBe(false)
  })

  // The GM-facing invitation routes are a DIFFERENT path prefix
  // (/api/worlds/:id/invitations/**, not /api/invitations/**) and must
  // stay behind deny-by-default like any other route -- creating,
  // resending, revoking, or listing invitations requires an authenticated
  // GM/Owner, never an anonymous caller.
  it('the GM-facing /api/worlds/:id/invitations/** routes are NOT public -- a different path prefix entirely', () => {
    expect(isPublicApiRoute('/api/worlds/1/invitations')).toBe(false)
    expect(isPublicApiRoute('/api/worlds/1/invitations/abc123/resend')).toBe(false)
    expect(requiresAuthentication('/api/worlds/1/invitations')).toBe(true)
  })

  it('non-API paths never require authentication, regardless of the allow-list', () => {
    expect(requiresAuthentication('/worlds/1')).toBe(false)
    expect(requiresAuthentication('/login')).toBe(false)
  })

  it('public API routes do not require authentication', () => {
    expect(requiresAuthentication('/api/auth/login')).toBe(false)
    expect(requiresAuthentication('/api/auth/me')).toBe(false)
  })

  it('deny-by-default: every other /api/** route requires authentication, with no per-route opt-out', () => {
    expect(requiresAuthentication('/api/worlds')).toBe(true)
    expect(requiresAuthentication('/api/worlds/1/rules/activate')).toBe(true)
    expect(requiresAuthentication('/api/worlds/1/entities')).toBe(true)
    // A route this task's own tests never anticipated -- new routes are
    // protected automatically, not by remembering to add them somewhere.
    expect(requiresAuthentication('/api/some/brand-new/route')).toBe(true)
  })

  // REGRESSION: @nuxt/icon serves icon data from /api/_nuxt_icon/:collection
  // (node_modules/@nuxt/icon/dist/module.mjs's own default,
  // `$default: "/api/_nuxt_icon"`) -- a Nuxt-module-internal route this
  // application never owned, but the original blanket "starts with /api/"
  // check gated it behind a login anyway, since server/middleware/* runs
  // for every request Nitro handles regardless of which module registered
  // the route. A leading underscore is the Nuxt ecosystem's own convention
  // for "internal, not application-owned," which is what isInternalApiRoute
  // keys on.
  it('Nuxt/Nitro-module-internal routes (leading underscore) are excluded from the API surface entirely', () => {
    expect(isInternalApiRoute('/api/_nuxt_icon/lucide.json')).toBe(true)
    expect(isInternalApiRoute('/api/_nuxt_icon/simple-icons.json')).toBe(true)
    expect(isInternalApiRoute('/api/worlds')).toBe(false)
  })

  it('internal routes never require authentication, even though they are under /api/', () => {
    expect(requiresAuthentication('/api/_nuxt_icon/lucide.json')).toBe(false)
  })

  it('an application route that merely CONTAINS an underscore deeper in the path is unaffected -- only a /api/_ prefix is excluded', () => {
    expect(isInternalApiRoute('/api/worlds/my_world/entities')).toBe(false)
    expect(requiresAuthentication('/api/worlds/my_world/entities')).toBe(true)
  })
})

describe('the middleware itself', () => {
  it('passes through page/asset requests without resolving a principal at all', async () => {
    const event = fakeEvent('/worlds/1')

    await authorize(event)

    expect(resolvePrincipalMock).not.toHaveBeenCalled()
    expect(event.context.principal).toBeUndefined()
  })

  it('passes through Nuxt-icon-style internal routes without resolving a principal (regression)', async () => {
    const event = fakeEvent('/api/_nuxt_icon/lucide.json')

    await authorize(event)

    expect(resolvePrincipalMock).not.toHaveBeenCalled()
    expect(event.context.principal).toBeUndefined()
  })

  it('passes through public API routes without resolving a principal', async () => {
    const event = fakeEvent('/api/auth/me')

    await authorize(event)

    expect(resolvePrincipalMock).not.toHaveBeenCalled()
  })

  it('throws 401 for a protected API route when no principal resolves -- fails closed, not open', async () => {
    resolvePrincipalMock.mockResolvedValue(null)
    const event = fakeEvent('/api/worlds/1/rules/activate')

    await expect(authorize(event)).rejects.toMatchObject({ statusCode: 401 })
  })

  it('attaches the resolved principal to event.context and does not throw when one resolves', async () => {
    const principal: Principal = {
      accountId: 'admin-1',
      platformCapabilities: new Set(),
      worldCapabilities: new Map(),
      accountLookupKeys: []
    }
    resolvePrincipalMock.mockResolvedValue(principal)
    const event = fakeEvent('/api/worlds/1/rules/activate')

    await authorize(event)

    expect(event.context.principal).toBe(principal)
  })
})
