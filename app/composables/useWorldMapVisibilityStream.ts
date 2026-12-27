// Player World Map live updates pass. The one client composable that owns
// the EventSource connection to GET /api/worlds/:id/maps/stream (the SSE
// broadcast server/utils/map-realtime-bridge.ts feeds) -- mirrors
// useWorldRolls.ts's own subscribe-on-mount/unsubscribe-on-unmount
// lifecycle for the identical reason: `EventSource` is browser-only, and
// `onMounted`/`onBeforeUnmount` already guarantee this never runs during
// SSR.
//
// DELIBERATELY MECHANICAL ONLY. Every broadcast this stream can ever
// deliver is a bare invalidation signal with no map/layer/pin content at
// all (see the bridge's own header) -- so unlike useWorldRolls.ts, there is
// no gameplay data to ingest into any shared state here, and therefore no
// business logic to own. This composable's only job is: tell the caller
// WHEN to refetch (a broadcast arrived; a dropped connection just
// reconnected; the tab just regained focus) and, for a broadcast, WHAT
// kind of write caused it. The caller (the World Map page) decides what to
// actually refetch and how to apply it without disturbing camera/pan/zoom
// -- that decision belongs where the rest of this page's map-loading logic
// already lives, per this codebase's own convention for this particular
// page.
export type MapVisibilityStreamEvent =
  // A real broadcast just arrived for this World. 'pin-settings' (Map Pin
  // Configuration pass) is a sibling to 'pins' -- see
  // server/utils/map-realtime-bridge.ts's own header for why it is kept
  // separate rather than folded in.
  | { reason: 'broadcast'; scope: 'map' | 'layer-objects' | 'pins' | 'pin-settings' | 'layer-stack' | 'tokens' | 'area-templates' | 'encounters' }
  // The connection just opened (first connect OR a reconnect after a
  // drop -- EventSource's own 'open' fires for both) or the tab just
  // regained focus after being hidden. Either way, broadcasts may have
  // been missed while disconnected/backgrounded, so the caller should
  // treat this as "refresh everything relevant," not just one scope.
  | { reason: 'catch-up' }
  // The server ended this stream because this viewer no longer has access
  // (membership removed, session revoked). The stream is NOT reopened.
  | { reason: 'access-lost' }

export function useWorldMapVisibilityStream(
  worldId: Ref<string> | string,
  onEvent: (event: MapVisibilityStreamEvent) => void
) {
  let eventSource: EventSource | null = null

  function resolvedWorldId(): string {
    return typeof worldId === 'string' ? worldId : worldId.value
  }

  function handleBroadcast(event: MessageEvent) {
    try {
      const payload = JSON.parse(event.data)
      const scope = payload?.scope
      if (scope === 'map' || scope === 'layer-objects' || scope === 'pins' || scope === 'pin-settings' || scope === 'layer-stack' || scope === 'tokens' || scope === 'area-templates' || scope === 'encounters') {
        onEvent({ reason: 'broadcast', scope })
      }
    } catch {
      // A malformed broadcast is not this composable's problem to surface
      // as an error -- the next well-formed event, or the next catch-up,
      // recovers on its own.
    }
  }

  function handleVisibilityChange() {
    if (document.visibilityState === 'visible') {
      onEvent({ reason: 'catch-up' })
    }
  }

  function subscribe() {
    if (eventSource) return

    eventSource = new EventSource(`/api/worlds/${resolvedWorldId()}/maps/stream`)
    eventSource.addEventListener('map-visibility', handleBroadcast)
    eventSource.addEventListener('access-lost', () => {
      // Stop: EventSource would otherwise reconnect and be refused again.
      eventSource?.close()
      eventSource = null
      onEvent({ reason: 'access-lost' })
    })
    // Fires on the first successful connect AND after every automatic
    // reconnect EventSource performs on its own following a dropped
    // connection -- exactly "catch up after reconnect."
    eventSource.addEventListener('open', () => onEvent({ reason: 'catch-up' }))
    // No `onerror` handling beyond letting it exist, matching
    // useWorldRolls.ts's own reasoning: EventSource retries a dropped
    // connection on its own, and `open` above already covers catching up
    // once it succeeds.

    document.addEventListener('visibilitychange', handleVisibilityChange)
  }

  function unsubscribe() {
    eventSource?.close()
    eventSource = null
    document.removeEventListener('visibilitychange', handleVisibilityChange)
  }

  onMounted(subscribe)
  onBeforeUnmount(unsubscribe)
}
