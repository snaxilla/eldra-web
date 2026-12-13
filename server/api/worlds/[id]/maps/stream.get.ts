// GET /api/worlds/:id/maps/stream -- Player World Map live updates pass.
// Mirrors server/api/worlds/[id]/rolls/stream.get.ts's exact SSE shape
// (headers, a `ready` event, a 25s keep-alive comment,
// register-on-open/unregister-on-close) per this task's own instruction to
// check Eldra's existing live-update infrastructure first and reuse it
// rather than invent a new transport.
//
// THIN, ON PURPOSE, same as the roll stream route. This route's only job
// is: resolve WHO is connecting (Principal, already resolved by
// server/middleware/authorize.ts) and confirm they may read this World at
// all (`world.read` -- the same minimal bar GET /maps already requires),
// then register that connection with server/utils/map-realtime-bridge.ts
// and hold it open. No map/layer/pin content is ever read, held, or sent
// over this connection -- every broadcast is a bare invalidation signal
// (see that module's own header), and every actual visibility DECISION
// happens where it already did: the real GET routes a client calls after
// being told something changed.
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { requireCapability } from '../../../../utils/authorization'
import { mapRealtimeBridgeStatus, registerMapRealtimeClient } from '../../../../utils/map-realtime-bridge'

function sseEvent(eventName: string, payload: any) {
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

  // Identical enforcement to GET /maps: reading a live feed of
  // visibility-changed signals requires only that the requester can read
  // this World at all -- the actual content each client fetches afterward
  // is independently re-authorized by the routes it calls, same as every
  // other consumer of this bridge's bare signal.
  requireCapability(principal, 'world.read', { kind: 'world', worldId })

  const res = event.node.res

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  })

  const send = (payload: any) => {
    if (res.destroyed || res.writableEnded) return

    res.write(sseEvent('map-visibility', payload))
  }

  const unregister = registerMapRealtimeClient({ worldId, send })

  res.write(sseEvent('ready', {
    worldId,
    bridge: mapRealtimeBridgeStatus()
  }))

  const keepAlive = setInterval(() => {
    if (res.destroyed || res.writableEnded) return

    res.write(`: keep-alive ${Date.now()}\n\n`)
  }, 25000)

  await new Promise<void>((resolve) => {
    const cleanup = () => {
      clearInterval(keepAlive)
      unregister()
      resolve()
    }

    event.node.req.on('close', cleanup)
    event.node.req.on('aborted', cleanup)
  })
})
