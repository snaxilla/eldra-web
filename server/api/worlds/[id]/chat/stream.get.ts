// GET /api/worlds/:id/chat/stream -- content-free change nudges over SSE, the
// same shape as rolls/stream.get.ts. The connection is closed after five
// minutes so EventSource reconnects and the session is authenticated again.
import { defineEventHandler } from 'h3'
import { requireChatContext } from '../../../../utils/chat'
import { registerChatClient } from '../../../../utils/chat-realtime-bridge'

const MAX_STREAM_MS = 5 * 60_000

export default defineEventHandler(async (event) => {
  const { worldId, viewer } = requireChatContext(event)
  const res = event.node.res

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-store, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  })

  const write = (chunk: string) => {
    if (!res.destroyed && !res.writableEnded) res.write(chunk)
  }
  const unregister = registerChatClient({
    worldId,
    accountKeys: viewer.accountKeys,
    send: payload => write(`event: ${payload.type}\ndata: ${JSON.stringify(payload)}\n\n`)
  })
  write('retry: 2000\n: connected\n\n')

  const keepAlive = setInterval(() => write(': keep-alive\n\n'), 25_000)
  const expiry = setTimeout(() => res.end(), MAX_STREAM_MS)

  await new Promise<void>((resolve) => {
    event.node.res.on('close', () => {
      clearInterval(keepAlive)
      clearTimeout(expiry)
      unregister()
      resolve()
    })
  })
})
