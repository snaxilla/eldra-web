// POST /api/worlds/:id/chat/read -- move the caller's read position forward.
import { defineEventHandler, readBody } from 'h3'
import { markChatRead, requireChatContext } from '../../../../utils/chat'

export default defineEventHandler(async (event) => {
  const context = requireChatContext(event)
  return markChatRead(context, (await readBody(event)) ?? {})
})
