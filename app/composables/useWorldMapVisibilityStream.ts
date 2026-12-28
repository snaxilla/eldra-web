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
//
// The EventSource itself is shared and reference-counted per World
// (lib/eldra/world-stream-registry.ts): this composable and the workspace's
// useWorldActivation attach as listeners to ONE connection.
import { subscribeToWorldStream } from '~/lib/eldra/world-stream-registry'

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
  // A GM asked this viewer to open a map (and maybe an encounter). Targeted, sent
  // once, never replayed. `ageMs`/`ttlMs` are relative so clock skew cannot make
  // an expired command fire.
  | { reason: 'activation'; activation: MapActivation }

export type MapActivation = {
  id: string
  worldId: string
  mapId: string
  mapKey: string
  mapTitle: string
  encounterId: string | null
  ttlMs: number
  ageMs: number
}

export function useWorldMapVisibilityStream(
  worldId: Ref<string> | string,
  onEvent: (event: MapVisibilityStreamEvent) => void
) {
  // The connection itself is shared and ref-counted (lib/eldra/world-stream-registry.ts):
  // this composable only attaches a listener for its owner's lifetime.
  let unsubscribe: (() => void) | null = null

  onMounted(() => {
    unsubscribe = subscribeToWorldStream(typeof worldId === 'string' ? worldId : worldId.value, onEvent)
  })
  onBeforeUnmount(() => {
    unsubscribe?.()
    unsubscribe = null
  })
}
