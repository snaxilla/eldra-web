// POST /api/invitations/link/place -- a joined Player puts ONE OF THEIR OWN
// characters into the invite's Campaign/Party. Body `{ token, characterId }`.
// All placement rules stay in assignCharacterPlacement; this only decides
// that the character is the caller's and the caller accepted this link.
import { createError, defineEventHandler, readBody } from 'h3'
import { resolveAuthenticatedAccount } from '../../../utils/authorization'
import { isInvitationsEnabled } from '../../../utils/world-invitations'
import { placeOwnCharacterFromInvite } from '../../../utils/world-invite-links'

export default defineEventHandler(async (event) => {
  if (!isInvitationsEnabled()) {
    throw createError({ statusCode: 503, statusMessage: 'Player invitations are not yet enabled on this server' })
  }

  const account = await resolveAuthenticatedAccount(event)
  if (!account) throw createError({ statusCode: 401, statusMessage: 'Sign in to continue.' })

  const body = await readBody(event).catch(() => ({}))
  const characterId = body?.characterId === undefined || body?.characterId === null ? '' : String(body.characterId)
  if (!characterId) throw createError({ statusCode: 400, statusMessage: 'Choose a character.' })

  const result = await placeOwnCharacterFromInvite(typeof body?.token === 'string' ? body.token : '', account.id, characterId)
  return { ok: true, partyId: result.partyId }
})
