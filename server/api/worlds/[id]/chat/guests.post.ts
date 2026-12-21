// post /api/worlds/:id/chat/guests -- add a Party chat invitee.
import { defineEventHandler, readBody } from 'h3'
import { changePartyGuest, requireChatContext } from '../../../../utils/chat'

export default defineEventHandler(async (event) => {
  const context = requireChatContext(event)
  return changePartyGuest(context, (await readBody(event)) ?? {}, 'add')
})
