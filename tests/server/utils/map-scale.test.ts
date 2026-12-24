// Per-map scale persistence (server/utils/map-scale.ts): validation is the
// pure lib's job (tests/lib/eldra/map-scale.test.ts); this covers what the
// server adds -- writing ONLY the scale fields, the stale-save conflict, the
// server-resolved extent check, and serialization of concurrent saves.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearMapScale, parseExpected, sameScaleValue, saveMapScale } from '../../../server/utils/map-scale'

vi.hoisted(() => Object.assign(globalThis, {
  createError: (input: { statusCode: number, statusMessage?: string, data?: unknown }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }))
vi.mock('../../../server/utils/directus', () => ({ directusServiceRequest: requestMock }))

const calibration = (over: Record<string, unknown> = {}) => ({
  pointA: { x: 0, y: 0 }, pointB: { x: 600, y: 800 }, distance: 500, unit: 'ft', extent: { width: 4096, height: 3072 }, ...over
})

let row: Record<string, unknown>
// What Directus holds for the map's image file (GET /files/:id); null = file missing.
let file: Record<string, unknown> | null
let patches: Array<Record<string, unknown>>

beforeEach(() => {
  row = { id: 'm1', world: 7, image_file: 'f1', tile_enabled: true, tile_original_width: 4096, tile_original_height: 3072,
    scale_meters_per_unit: null, scale_display_unit: null, scale_extent_width: null, scale_extent_height: null }
  file = { id: 'f1', width: 4096, height: 3072 }
  patches = []
  requestMock.mockReset().mockImplementation(async (path: string, options?: { method?: string, body?: Record<string, unknown> }) => {
    if (options?.method === 'PATCH') {
      patches.push(options.body)
      row = { ...row, ...options.body }
      return { data: row }
    }
    if (path.startsWith('/files/')) {
      if (!file) throw new Error('404')
      return { data: file }
    }
    return { data: [row] }
  })
})

describe('saveMapScale', () => {
  it('writes exactly the four scale fields and nothing else', async () => {
    const scale = await saveMapScale({ mapId: 'm1', expected: null, calibration: calibration() })
    expect(scale.metersPerUnit).toBeCloseTo(0.3048 * 0.5, 12)
    expect(patches).toHaveLength(1)
    expect(Object.keys(patches[0]!).sort()).toEqual(['scale_display_unit', 'scale_extent_height', 'scale_extent_width', 'scale_meters_per_unit'])
  })

  it('an invalid calibration is a 400 and writes nothing, keeping the previous scale', async () => {
    await saveMapScale({ mapId: 'm1', expected: null, calibration: calibration() })
    const before = row.scale_meters_per_unit
    for (const bad of [{ distance: 0 }, { distance: -1 }, { distance: Number.NaN }, { pointB: { x: 0, y: 0 } }, { unit: 'x' }]) {
      await expect(saveMapScale({ mapId: 'm1', expected: before as number, calibration: calibration(bad) })).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(patches).toHaveLength(1)
    expect(row.scale_meters_per_unit).toBe(before)
  })

  it('a save based on a stale view is a 409 carrying the current scale, and writes nothing', async () => {
    await saveMapScale({ mapId: 'm1', expected: null, calibration: calibration() })
    await expect(saveMapScale({ mapId: 'm1', expected: null, calibration: calibration({ distance: 900 }) }))
      .rejects.toMatchObject({ statusCode: 409, data: { code: 'map-scale-conflict', current: { displayUnit: 'ft' } } })
    expect(patches).toHaveLength(1)
  })

  it('two editors saving from the same view: exactly one wins, the other conflicts', async () => {
    const results = await Promise.allSettled([
      saveMapScale({ mapId: 'm1', expected: null, calibration: calibration({ distance: 100 }) }),
      saveMapScale({ mapId: 'm1', expected: null, calibration: calibration({ distance: 200 }) })
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((r) => r.status === 'rejected' && (r.reason as { statusCode?: number }).statusCode === 409)).toHaveLength(1)
    expect(patches).toHaveLength(1)
  })

  it('refuses a tab that measured a different image size than the tiled map has now', async () => {
    await expect(saveMapScale({ mapId: 'm1', expected: null, calibration: calibration({ extent: { width: 2048, height: 1536 }, pointB: { x: 300, y: 400 } }) }))
      .rejects.toMatchObject({ statusCode: 409, data: { code: 'map-extent-mismatch' } })
    expect(patches).toHaveLength(0)
  })

  describe('untiled map: the server resolves the size from the image file', () => {
    beforeEach(() => {
      row.tile_enabled = false; row.tile_original_width = null; row.tile_original_height = null
      file = { id: 'f1', width: 1800, height: 1100 }
    })

    it('a valid calibration is stamped with the server-resolved extent', async () => {
      const scale = await saveMapScale({ mapId: 'm1', expected: null, calibration: calibration({ extent: { width: 1800, height: 1100 }, pointB: { x: 900, y: 500 } }) })
      expect(scale).toMatchObject({ extentWidth: 1800, extentHeight: 1100 })
      expect(patches).toHaveLength(1)
    })

    it('a fabricated client extent is a 409 and writes nothing', async () => {
      await expect(saveMapScale({ mapId: 'm1', expected: null, calibration: calibration({ extent: { width: 1000, height: 1000 }, pointB: { x: 500, y: 500 } }) }))
        .rejects.toMatchObject({ statusCode: 409, data: { code: 'map-extent-mismatch' } })
      expect(patches).toHaveLength(0)
    })

    it('points outside the SERVER dimensions are refused, even if inside the claimed extent', async () => {
      // claimed extent matches the server (so it passes), but the point is off the real image
      await expect(saveMapScale({ mapId: 'm1', expected: null, calibration: calibration({ extent: { width: 1800, height: 1100 }, pointB: { x: 1900, y: 500 } }) }))
        .rejects.toMatchObject({ statusCode: 400 })
      expect(patches).toHaveLength(0)
    })

    it('a map with no image file is a 422', async () => {
      row.image_file = null
      await expect(saveMapScale({ mapId: 'm1', expected: null, calibration: calibration({ extent: { width: 1800, height: 1100 } }) }))
        .rejects.toMatchObject({ statusCode: 422, data: { code: 'map-extent-unavailable' } })
    })

    it('a malformed extent is a 400', async () => {
      await expect(saveMapScale({ mapId: 'm1', expected: null, calibration: calibration({ extent: { width: 'x' } }) }))
        .rejects.toMatchObject({ statusCode: 400 })
      expect(patches).toHaveLength(0)
    })

    it.each([
      ['the file lookup fails', null],
      ['a file without recorded dimensions (non-image)', { id: 'f1', width: null, height: null }],
      ['a file with zero dimensions', { id: 'f1', width: 0, height: 0 }]
    ])('unverifiable dimensions (%s) is a clear 422, never silently accepted', async (_label, f) => {
      file = f
      await expect(saveMapScale({ mapId: 'm1', expected: null, calibration: calibration({ extent: { width: 1800, height: 1100 } }) }))
        .rejects.toMatchObject({ statusCode: 422, data: { code: 'map-extent-unavailable' } })
      expect(patches).toHaveLength(0)
    })
  })

  it('a tiled map uses its recorded original size even when the image file reports another', async () => {
    file = { id: 'f1', width: 999, height: 999 }
    await expect(saveMapScale({ mapId: 'm1', expected: null, calibration: calibration() })).resolves.toMatchObject({ extentWidth: 4096 })
  })

  it('a missing map is 404', async () => {
    requestMock.mockResolvedValue({ data: [] })
    await expect(saveMapScale({ mapId: 'nope', expected: null, calibration: calibration() })).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('clearMapScale', () => {
  it('nulls all four fields, only when the editor saw the current scale', async () => {
    const scale = await saveMapScale({ mapId: 'm1', expected: null, calibration: calibration() })
    await expect(clearMapScale({ mapId: 'm1', expected: null })).rejects.toMatchObject({ statusCode: 409 })
    await clearMapScale({ mapId: 'm1', expected: scale.metersPerUnit })
    expect(patches.at(-1)).toEqual({ scale_meters_per_unit: null, scale_display_unit: null, scale_extent_width: null, scale_extent_height: null })
  })
})

describe('expected', () => {
  it('must be a number or null -- absent is a client bug, never "skip the check"', () => {
    expect(parseExpected(null)).toBeNull()
    expect(parseExpected(0.5)).toBe(0.5)
    for (const bad of [undefined, 'x', Number.NaN, Infinity, {}]) expect(() => parseExpected(bad)).toThrow()
    expect(sameScaleValue(0.1 + 0.2, 0.3)).toBe(true)
    expect(sameScaleValue(null, 1)).toBe(false)
  })
})
