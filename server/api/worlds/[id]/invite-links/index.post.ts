// POST /api/worlds/:id/invite-links -- create a shareable Player invite link.
// `world.member.invite` (Owner/GM), plus `world.campaign.manage` when the
// link targets a Campaign/Party. Returns the URL ONCE; only its hash is
// stored, so a lost link is revoked and replaced, never recovered.
import { createError, defineEventHandler, getRouterParam, readBody, setResponseStatus } from 'h3'
import { requireCapability } from '../../../../utils/authorization'
import { isInvitationsEnabled } from '../../../../utils/world-invitations'
import { createInviteLink } from '../../../../utils/world-invite-links'

export default defineEventHandler(async (event) => {
  if (!isInvitationsEnabled()) {
    throw createError({ statusCode: 503, statusMessage: 'Player invitations are not yet enabled on this server' })
  }

  const worldId = getRouterParam(event, 'id') || ''
  if (!worldId) throw createError({ statusCode: 400, statusMessage: 'Missing world id' })

  const principal = event.context.principal ?? null
  if (!principal) throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  requireCapability(principal, 'world.member.invite', { kind: 'world', worldId })

  const body = await readBody(event).catch(() => ({}))
  if (body?.campaignId) {
    requireCapability(principal, 'world.campaign.manage', { kind: 'world', worldId })
  }

  const { link, url } = await createInviteLink(worldId, body ?? {}, principal.accountId)
  setResponseStatus(event, 201)
  return { link, url }
})
