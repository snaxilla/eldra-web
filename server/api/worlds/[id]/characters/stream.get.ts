// GET /api/worlds/:id/characters/stream -- live character-change invalidations
// (server/utils/character-sync-bridge.ts). One connection per World per
// browser tab, shared by every sheet view in that tab (see
// app/lib/characters/live-sync-registry.ts).
//
// Connecting only requires that the caller can read this World. It grants no
// access to any character: the connection receives NOTHING until it names
// characters through POST .../characters/stream/watch, which applies the
// normal per-character read check. Same SSE shape as the roll stream
// (headers, a `ready` event, a 25s keep-alive), plus a per-tick revalidation
// sweep and a maximum connection age that forces the browser to reconnect
// through full authentication.
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { requireCapability } from '../../../../utils/authorization'
import {
  registerCharacterSyncClient,
  sweepCharacterSyncClient
} from '../../../../utils/character-sync-bridge'
import { createStreamSessionFromEvent } from '../../../../utils/stream-session'

// Also the sweep period: it revalidates the session and every watched
// character, so a revoked session is noticed within about this long.
const KEEP_ALIVE_MS = 15_000

function sseEvent(eventName: string, payload: unknown) {
  return `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`
}

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  if (!worldId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id' })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.read', { kind: 'world', worldId })

  const res = event.node.res
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  })

  const send = (eventName: string, payload: unknown) => {
    if (res.destroyed || res.writableEnded) return
    res.write(sseEvent(eventName, payload))
  }

  const registration = registerCharacterSyncClient({
    worldId,
    accountId: principal.accountId,
    session: await createStreamSessionFromEvent(event),
    send,
    close: () => { if (!res.writableEnded) res.end() }
  })

  send('ready', { worldId, streamId: registration.streamId, bootId: registration.bootId })

  const keepAlive = setInterval(() => {
    if (res.destroyed || res.writableEnded) return
    res.write(`: keep-alive ${Date.now()}\n\n`)
    // A real event, not just a comment: EventSource never surfaces comments,
    // so the client's silence watchdog needs something it can observe.
    send('heartbeat', { t: Date.now() })
    void sweepCharacterSyncClient(registration.streamId).catch(() => {})
  }, KEEP_ALIVE_MS)

  await new Promise<void>((resolve) => {
    const cleanup = () => {
      clearInterval(keepAlive)
      registration.unregister()
      resolve()
    }
    event.node.req.on('close', cleanup)
    event.node.req.on('aborted', cleanup)
    res.on('close', cleanup)
  })
})
