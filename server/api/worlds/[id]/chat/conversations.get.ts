// GET /api/worlds/:id/chat/conversations -- only the caller's own.
import { defineEventHandler } from 'h3'
import { getChatOverview, requireChatContext } from '../../../../utils/chat'

export default defineEventHandler(event => getChatOverview(requireChatContext(event)))
