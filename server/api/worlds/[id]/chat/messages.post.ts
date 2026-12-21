// POST /api/worlds/:id/chat/messages -- idempotent per clientMessageId.
import { defineEventHandler, readBody } from 'h3'
import { requireChatContext, sendChatMessage } from '../../../../utils/chat'

export default defineEventHandler(async (event) => {
  const context = requireChatContext(event)
  return sendChatMessage(context, (await readBody(event)) ?? {})
})
