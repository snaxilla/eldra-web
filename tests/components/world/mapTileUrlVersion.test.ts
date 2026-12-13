// GM Visibility Controls pass -- app/components/world/mapTileUrlVersion.ts.
import { describe, expect, it } from 'vitest'
import { TILE_CACHE_VERSION, versionedTileUrlTemplate } from '../../../app/components/world/mapTileUrlVersion'

describe('versionedTileUrlTemplate', () => {
  it('appends a stable version marker as a query param', () => {
    expect(versionedTileUrlTemplate('/api/map-tiles/map-1/{z}/{x}/{y}.webp')).toBe(
      `/api/map-tiles/map-1/{z}/{x}/{y}.webp?v=${TILE_CACHE_VERSION}`
    )
  })

  it('appends with "&", not "?", when the template already has a query string', () => {
    expect(versionedTileUrlTemplate('/api/map-tiles/map-1/{z}/{x}/{y}.webp?foo=bar')).toBe(
      `/api/map-tiles/map-1/{z}/{x}/{y}.webp?foo=bar&v=${TILE_CACHE_VERSION}`
    )
  })

  it('leaves the {z}/{x}/{y} placeholders intact for Leaflet to substitute', () => {
    const result = versionedTileUrlTemplate('/api/map-tiles/map-1/{z}/{x}/{y}.webp')
    expect(result).toContain('{z}')
    expect(result).toContain('{x}')
    expect(result).toContain('{y}')
  })

  it('is a FIXED marker, not a timestamp -- calling it twice with the same input is idempotent', () => {
    const a = versionedTileUrlTemplate('/api/map-tiles/map-1/{z}/{x}/{y}.webp')
    const b = versionedTileUrlTemplate('/api/map-tiles/map-1/{z}/{x}/{y}.webp')
    expect(a).toBe(b)
  })

  it('an empty/falsy template is returned unchanged rather than becoming a bare "?v=..."', () => {
    expect(versionedTileUrlTemplate('')).toBe('')
  })
})
