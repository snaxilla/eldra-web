// GET /api/worlds/:id/invitations -- lists a World's invitations for the
// GM's Pending Invites panel, including `needs_review` rows and their
// `reviewReason`. Player Onboarding Pass 2 (Email Invite Flow).
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { requireCapability } from '../../../../utils/authorization'
import { isInvitationsEnabled, listInvitationsForWorld } from '../../../../utils/world-invitations'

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

  const invitations = await listInvitationsForWorld(worldId)
  return { invitations }
})
