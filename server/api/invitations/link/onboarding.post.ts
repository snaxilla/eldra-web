// POST /api/invitations/link/onboarding -- what a joined Account sees next:
// the destination and the characters THEY own that can be placed into the
// link's Campaign/Party. Body `{ token }`. Only an Account that has accepted
// the link gets an answer; nobody else's characters are ever listed.
import { createError, defineEventHandler, readBody } from 'h3'
import { resolveAuthenticatedAccount } from '../../../utils/authorization'
import { isInvitationsEnabled } from '../../../utils/world-invitations'
import { listOnboardingCharacters, resolveAcceptedLink } from '../../../utils/world-invite-links'

export default defineEventHandler(async (event) => {
  if (!isInvitationsEnabled()) {
    throw createError({ statusCode: 503, statusMessage: 'Player invitations are not yet enabled on this server' })
  }

  const account = await resolveAuthenticatedAccount(event)
  if (!account) throw createError({ statusCode: 401, statusMessage: 'Sign in to continue.' })

  const body = await readBody(event).catch(() => ({}))
  const link = await resolveAcceptedLink(typeof body?.token === 'string' ? body.token : '', account.id)
  if (!link) throw createError({ statusCode: 403, statusMessage: 'Join this invite first.' })

  return {
    worldId: link.worldId,
    campaignId: link.campaignId,
    partyId: link.partyId,
    characters: await listOnboardingCharacters(link, account.id)
  }
})
