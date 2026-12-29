// POST /api/worlds/:id/invite-links/:linkId/revoke -- stops FUTURE joins via
// this link. Anyone who already joined keeps their access; removing a member
// is a separate action. `world.member.invite`.
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { requireCapability } from '../../../../../utils/authorization'
import { isInvitationsEnabled } from '../../../../../utils/world-invitations'
import { revokeInviteLink } from '../../../../../utils/world-invite-links'

export default defineEventHandler(async (event) => {
  if (!isInvitationsEnabled()) {
    throw createError({ statusCode: 503, statusMessage: 'Player invitations are not yet enabled on this server' })
  }

  const worldId = getRouterParam(event, 'id') || ''
  const linkId = getRouterParam(event, 'linkId') || ''
  if (!worldId || !linkId) throw createError({ statusCode: 400, statusMessage: 'Missing world id or link id' })

  const principal = event.context.principal ?? null
  if (!principal) throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  requireCapability(principal, 'world.member.invite', { kind: 'world', worldId })

  return { link: await revokeInviteLink(worldId, linkId) }
})
