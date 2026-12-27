// Player World Map live updates pass -- the one piece of real decision
// logic behind `handleMapVisibilityStreamEvent` in
// app/pages/worlds/[id]/index.vue, pulled out into its own pure function
// so it can be unit-tested directly under plain Vitest (that page's
// `<script setup>` has no supported way to mount in this repo's test
// setup -- see vitest.config.ts's own "no DOM/browser environment" scope
// and useWorldRolls.ts's own precedent of having no dedicated test file
// for the same reason).
//
// Answers exactly one question: given a map-visibility stream event and
// the active map's id before/after the page's own `loadMaps()` call, what
// (if anything) should be re-fetched WITHOUT touching the map itself
// (pan/zoom, the Leaflet instance, the empty-state transition -- all of
// that is already handled by `loadMaps()` re-running the page's existing
// `activeMap`/`mapImageUrl` computeds, see that handler's own comment).
//
// Returns `null` when the active map id changed (including becoming
// unreadable, i.e. `mapIdAfter` is empty) -- the page's own
// `watch(() => activeMap.value?.id, ...)` blocks already fetch pins and
// layer objects for a NEWLY active map on their own, so refetching here
// too would just be a redundant second fetch for that case.
export type MapVisibilityStreamReason = 'broadcast' | 'catch-up'
export type MapVisibilityStreamScope = 'map' | 'layer-objects' | 'pins' | 'layer-stack' | 'tokens' | 'area-templates' | 'encounters'

export type MapVisibilityRefetchPlan = {
  refreshLayerObjects: boolean
  refreshPins: boolean
}

export function resolveMapVisibilityRefetchPlan(input: {
  mapIdBefore: string
  mapIdAfter: string
  reason: MapVisibilityStreamReason
  scope?: MapVisibilityStreamScope
}): MapVisibilityRefetchPlan | null {
  if (!input.mapIdAfter || input.mapIdBefore !== input.mapIdAfter) return null

  return {
    // A catch-up (reconnect or tab-focus) may have missed a broadcast of
    // ANY scope while disconnected/backgrounded, so it always refreshes
    // both -- an ordinary broadcast only refreshes the one scope that
    // actually changed.
    // 'layer-stack' (layer list/order/membership) moves where pins and
    // objects render, so it refreshes both; the page re-fetches the stack
    // itself whenever either flag is set.
    refreshLayerObjects: input.reason === 'catch-up' || input.scope === 'layer-objects' || input.scope === 'layer-stack',
    refreshPins: input.reason === 'catch-up' || input.scope === 'pins' || input.scope === 'layer-stack'
  }
}
