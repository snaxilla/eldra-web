// GET /api/worlds/:id/chat/messages?conversation=&before= -- one page of history.
import { defineEventHandler, getQuery } from 'h3'
import { getChatMessages, requireChatContext } from '../../../../utils/chat'

export default defineEventHandler((event) => {
  const context = requireChatContext(event)
  const query = getQuery(event)
  return getChatMessages(context, { conversation: query.conversation, before: query.before })
})
