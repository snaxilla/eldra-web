// Map camera memory (mobile pass): leaving the map for an article or sheet and
// coming back restores the same view, per World and map, for this session only.
import { describe, expect, it } from 'vitest'
import {
  clampRememberedZoom,
  MAP_VIEW_MEMORY_PREFIX,
  mapViewMemoryKey,
  parseRememberedMapView
} from '~/components/world/worldMapViewport'

describe('mapViewMemoryKey', () => {
  it('scopes the camera to one World and one map', () => {
    expect(mapViewMemoryKey('1', 'lantern-coast')).toBe(`${MAP_VIEW_MEMORY_PREFIX}1:lantern-coast`)
    expect(mapViewMemoryKey('2', 'lantern-coast')).not.toBe(mapViewMemoryKey('1', 'lantern-coast'))
  })

  it('gives the root map (no slug) its own key', () => {
    expect(mapViewMemoryKey('1', '')).toBe(`${MAP_VIEW_MEMORY_PREFIX}1:~root`)
  })
})

describe('parseRememberedMapView', () => {
  it('reads a stored camera', () => {
    expect(parseRememberedMapView('{"lat":738,"lng":1275,"zoom":0}')).toEqual({ lat: 738, lng: 1275, zoom: 0 })
  })

  it('ignores missing, malformed or partial values instead of moving the map', () => {
    expect(parseRememberedMapView(null)).toBeNull()
    expect(parseRememberedMapView('not json')).toBeNull()
    expect(parseRememberedMapView('{"lat":1,"lng":2}')).toBeNull()
    expect(parseRememberedMapView('{"lat":"1","lng":2,"zoom":0}')).toBeNull()
    expect(parseRememberedMapView('{"lat":null,"lng":2,"zoom":0}')).toBeNull()
  })
})

describe('clampRememberedZoom', () => {
  it('keeps a remembered zoom inside the map range', () => {
    expect(clampRememberedZoom(5, -2, 2)).toBe(2)
    expect(clampRememberedZoom(-5, -2, 2)).toBe(-2)
    expect(clampRememberedZoom(1, -2, 2)).toBe(1)
  })

  it('leaves the zoom alone when the range is not known', () => {
    expect(clampRememberedZoom(3, Number.NaN, 2)).toBe(3)
    expect(clampRememberedZoom(3, 2, 1)).toBe(3)
  })
})
