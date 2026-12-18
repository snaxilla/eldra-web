// Unit tests for app/lib/eldra/map-visibility-refetch.ts -- the pure
// decision logic behind handleMapVisibilityStreamEvent in
// app/pages/worlds/[id]/index.vue, extracted specifically so the
// same-map-id refetch behavior can be proven without mounting that page's
// <script setup> (EventSource/onMounted lifecycle isn't testable in this
// repo's environment: 'node' Vitest setup).

import { describe, expect, it } from 'vitest'
import { resolveMapVisibilityRefetchPlan } from '../../../app/lib/eldra/map-visibility-refetch'

describe('resolveMapVisibilityRefetchPlan', () => {
  it('returns null when the active map id changed', () => {
    expect(
      resolveMapVisibilityRefetchPlan({ mapIdBefore: 'map-1', mapIdAfter: 'map-2', reason: 'broadcast', scope: 'pins' })
    ).toBeNull()
  })

  it('returns null when the active map became unreadable (empty after)', () => {
    expect(
      resolveMapVisibilityRefetchPlan({ mapIdBefore: 'map-1', mapIdAfter: '', reason: 'broadcast', scope: 'pins' })
    ).toBeNull()
  })

  it('broadcast scope "pins" refreshes only pins', () => {
    expect(
      resolveMapVisibilityRefetchPlan({ mapIdBefore: 'map-1', mapIdAfter: 'map-1', reason: 'broadcast', scope: 'pins' })
    ).toEqual({ refreshLayerObjects: false, refreshPins: true })
  })

  it('broadcast scope "layer-objects" refreshes only layer objects', () => {
    expect(
      resolveMapVisibilityRefetchPlan({ mapIdBefore: 'map-1', mapIdAfter: 'map-1', reason: 'broadcast', scope: 'layer-objects' })
    ).toEqual({ refreshLayerObjects: true, refreshPins: false })
  })

  it('broadcast scope "map" refreshes neither (loadMaps() already handled the map itself)', () => {
    expect(
      resolveMapVisibilityRefetchPlan({ mapIdBefore: 'map-1', mapIdAfter: 'map-1', reason: 'broadcast', scope: 'map' })
    ).toEqual({ refreshLayerObjects: false, refreshPins: false })
  })

  it('catch-up refreshes both regardless of scope', () => {
    expect(
      resolveMapVisibilityRefetchPlan({ mapIdBefore: 'map-1', mapIdAfter: 'map-1', reason: 'catch-up' })
    ).toEqual({ refreshLayerObjects: true, refreshPins: true })
  })

  it('catch-up with the map id unchanged still refreshes both even if a scope is somehow present', () => {
    expect(
      resolveMapVisibilityRefetchPlan({ mapIdBefore: 'map-1', mapIdAfter: 'map-1', reason: 'catch-up', scope: 'pins' })
    ).toEqual({ refreshLayerObjects: true, refreshPins: true })
  })

  it('broadcast scope "layer-stack" refreshes both pins and layer objects (placement moved)', () => {
    expect(
      resolveMapVisibilityRefetchPlan({ mapIdBefore: 'map-1', mapIdAfter: 'map-1', reason: 'broadcast', scope: 'layer-stack' })
    ).toEqual({ refreshLayerObjects: true, refreshPins: true })
  })
})
