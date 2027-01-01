// GET /api/worlds/:id/notices/:noticeId -- the recipient's private notice for a
// reward (see server/utils/holdings-notices.ts). 404 for anyone who is not the
// character's CURRENT owner, whether or not the notice exists.
import { createError, defineEventHandler, getRouterParam, setResponseHeader } from 'h3'
import { requireCapability } from '../../../../utils/authorization'
import { readGrantNotice } from '../../../../utils/holdings-notices'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const noticeId = Number(getRouterParam(event, 'noticeId'))
  if (!/^\d+$/.test(worldId) || !Number.isInteger(noticeId) || noticeId < 1) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid notice' })
  }
  const principal = event.context.principal ?? null
  if (!principal) throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  requireCapability(principal, 'world.read', { kind: 'world', worldId })
  setResponseHeader(event, 'Cache-Control', 'private, no-store')

  const notice = await readGrantNotice(worldId, principal.accountLookupKeys, noticeId)
  if (!notice) throw createError({ statusCode: 404, statusMessage: 'Notice not found' })
  return notice
})
