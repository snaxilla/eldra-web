// POST /api/worlds/:id/invitations -- GM sends a player invite by email.
// Player Onboarding Pass 2 (Email Invite Flow). Gated the same way the
// direct-add-member route is (`world.member.invite`, Owner+GM) -- this is
// the same real-world action, just reached by email instead of knowing an
// existing account to search for. See server/utils/world-invitations.ts's
// own header for the full design.
//
// Kill switch: `isInvitationsEnabled()` must be checked FIRST, before any
// other work -- production invites stay off until password recovery and
// the Map/Layer-Object visibility gap are both verified (see this pass's
// own Final Report).
//
// createError/defineEventHandler/getRouterParam/readBody/setResponseStatus
// are imported explicitly (the same reason server/middleware/authorize.ts
// does) so this route is directly unit-testable under plain Vitest.
import { createError, defineEventHandler, getRouterParam, readBody, setResponseStatus } from 'h3'
import { requireCapability } from '../../../../utils/authorization'
import { createInvitation, isInvitationsEnabled } from '../../../../utils/world-invitations'

export default defineEventHandler(async (event) => {
  if (!isInvitationsEnabled()) {
    throw createError({ statusCode: 503, statusMessage: 'Player invitations are not yet enabled on this server' })
  }

  const worldId = getRouterParam(event, 'id') || ''
  if (!worldId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id' })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.member.invite', { kind: 'world', worldId })

  const body = await readBody(event).catch(() => ({}))
  const email = typeof body?.email === 'string' ? body.email : ''

  const { invitation } = await createInvitation(worldId, email, principal.accountId)

  setResponseStatus(event, 201)
  return { invitation }
})
