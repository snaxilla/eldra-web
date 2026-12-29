// GET /api/worlds/:id/invite-links -- the World's invite links (never their
// tokens). `world.member.invite`.
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { requireCapability } from '../../../../utils/authorization'
import { isInvitationsEnabled } from '../../../../utils/world-invitations'
import { listInviteLinks } from '../../../../utils/world-invite-links'

export default defineEventHandler(async (event) => {
  if (!isInvitationsEnabled()) {
    throw createError({ statusCode: 503, statusMessage: 'Player invitations are not yet enabled on this server' })
  }

  const worldId = getRouterParam(event, 'id') || ''
  if (!worldId) throw createError({ statusCode: 400, statusMessage: 'Missing world id' })

  const principal = event.context.principal ?? null
  if (!principal) throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  requireCapability(principal, 'world.member.invite', { kind: 'world', worldId })

  return { links: await listInviteLinks(worldId) }
})
