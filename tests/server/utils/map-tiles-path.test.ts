// Tile path resolution (server/utils/map-tiles.ts).
//
// The tile ROUTE used to rebuild this path from its own hardcoded copy
// of the tile root, so the serving path and the generating path could
// drift. `mapTileFilePath` is now the single source of truth for where
// one tile lives, which makes two properties worth pinning down: every
// path segment is sanitized (a tile request is the only place untrusted
// z/x/y values reach the filesystem), and the root honors
// ELDRA_MAP_TILES_ROOT so a fixture can serve real tiles from a
// temporary directory instead of a deployment's own tile store.
import { describe, expect, it, vi } from 'vitest'
import { mapTileFilePath, mapTilePaths } from '../../../server/utils/map-tiles'

const DEFAULT_ROOT = '/opt/eldra/maps'

describe('mapTileFilePath', () => {
  it('resolves a tile under the map\'s own tile directory', () => {
    expect(mapTileFilePath('map-1', '3', '4', '5')).toBe(`${DEFAULT_ROOT}/tiles/map-1/3/4/5.webp`)
  })

  it('agrees with mapTilePaths -- one source of truth, so serving and generating cannot drift', () => {
    expect(mapTileFilePath('map-1', '0', '0', '0')).toBe(`${mapTilePaths('map-1').tileDir}/0/0/0.webp`)
  })

  // Dots and separators are removed outright rather than replaced, so a
  // hostile segment can collapse to an empty string -- harmless here
  // (the route rejects empty z/x/y with a 400 before calling this), and
  // what matters is that no input can escape the tile root.
  it('strips traversal and separators from every segment', () => {
    const path = mapTileFilePath('../../etc', '..', '/etc/passwd', '..%2f..')
    expect(path).toBe(`${DEFAULT_ROOT}/tiles/etc//etcpasswd/2f.webp`)
    expect(path.startsWith(`${DEFAULT_ROOT}/tiles/`)).toBe(true)
    expect(path).not.toContain('..')
  })

  it('no segment can escape the tile root', () => {
    for (const hostile of ['../../../etc/passwd', '..', '....//....//', '%2e%2e%2f', 'a/../../b']) {
      const path = mapTileFilePath(hostile, hostile, hostile, hostile)
      expect(path.startsWith(`${DEFAULT_ROOT}/tiles/`)).toBe(true)
      expect(path).not.toContain('..')
      expect(path.endsWith('.webp')).toBe(true)
    }
  })

  it('keeps a uuid map id intact', () => {
    const id = 'eb6384a1-39ba-409f-87a8-cab1080dbf30'
    expect(mapTileFilePath(id, '2', '1', '1')).toBe(`${DEFAULT_ROOT}/tiles/${id}/2/1/1.webp`)
  })
})

describe('ELDRA_MAP_TILES_ROOT', () => {
  it('overrides the tile root, so a fixture never touches a deployment\'s tile store', async () => {
    const previous = process.env.ELDRA_MAP_TILES_ROOT
    process.env.ELDRA_MAP_TILES_ROOT = '/tmp/eldra-fixture-tiles'
    try {
      // The root is read at module load, so the override only applies to
      // a freshly-evaluated module.
      vi.resetModules()
      const { mapTileFilePath: overridden } = await import('../../../server/utils/map-tiles')
      expect(overridden('map-1', '3', '4', '5')).toBe('/tmp/eldra-fixture-tiles/tiles/map-1/3/4/5.webp')
    } finally {
      if (previous === undefined) delete process.env.ELDRA_MAP_TILES_ROOT
      else process.env.ELDRA_MAP_TILES_ROOT = previous
      vi.resetModules()
    }
  })

  it('unset leaves the deployment path exactly as it has always been', () => {
    expect(process.env.ELDRA_MAP_TILES_ROOT).toBeUndefined()
    expect(mapTilePaths('map-1').tileDir).toBe(`${DEFAULT_ROOT}/tiles/map-1`)
  })
})
