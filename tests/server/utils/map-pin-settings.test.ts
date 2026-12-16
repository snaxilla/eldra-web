// Unit tests for Map Pin Settings persistence
// (server/utils/map-pin-settings.ts, Map Pin Configuration pass). Directus
// is mocked at the module boundary, and `createError` is stubbed, exactly
// as tests/server/utils/world-presentation-settings.test.ts does.

import { beforeEach, describe, expect, it, vi } from 'vitest'

const { directusServiceRequestMock } = vi.hoisted(() => ({
  directusServiceRequestMock: vi.fn()
}))

vi.mock('../../../server/utils/directus', () => ({
  directusServiceRequest: directusServiceRequestMock
}))

;(globalThis as any).createError = (input: { statusCode: number; statusMessage?: string; data?: unknown }) => {
  const error = new Error(input.statusMessage || `Error ${input.statusCode}`) as Error & {
    statusCode: number
    statusMessage?: string
    data?: unknown
  }
  error.statusCode = input.statusCode
  error.statusMessage = input.statusMessage
  error.data = input.data
  return error
}

import {
  loadMapPinSettings,
  parseMapPinSettingsPatch,
  saveMapPinSettings
} from '../../../server/utils/map-pin-settings'
import { DEFAULT_MAP_PIN_SETTINGS } from '../../../app/lib/eldra/map-pin-styles'

type FakeRow = Record<string, any>

function createFakeDirectusStore(initialRows: FakeRow[] = []) {
  const rows: FakeRow[] = initialRows.map((row) => ({ ...row }))
  let nextId = 100

  directusServiceRequestMock.mockImplementation(async (path: string, options: any = {}) => {
    const method = options.method || 'GET'
    expect(path.startsWith('/items/world_map_pin_settings')).toBe(true)

    if (method === 'GET') {
      const worldId = options.query?.filter?.world_id?._eq
      return { data: rows.filter((row) => row.world_id === worldId).slice(0, options.query?.limit ?? undefined) }
    }

    if (method === 'POST') {
      const row = { id: nextId++, ...options.body }
      rows.push(row)
      return { data: row }
    }

    if (method === 'PATCH') {
      const id = Number(path.split('/').pop())
      const row = rows.find((candidate) => candidate.id === id)
      Object.assign(row!, options.body)
      return { data: row }
    }

    throw new Error(`unexpected ${method} ${path}`)
  })

  return rows
}

beforeEach(() => {
  directusServiceRequestMock.mockReset()
})

// A round trip through the persistence layer always makes `retired`
// explicit (false, not absent) -- DEFAULT_MAP_PIN_SETTINGS itself leaves it
// unset on the happy path, so comparisons against the defaults need the
// same normalization applied before an exact-shape `toEqual`.
function withExplicitRetired<T extends { retired?: boolean }>(list: readonly T[]): T[] {
  return list.map((option) => ({ ...option, retired: option.retired ?? false }))
}

describe('loadMapPinSettings', () => {
  it('returns the built-in defaults when the World has no row (absence is legal, not an error)', async () => {
    createFakeDirectusStore()
    const settings = await loadMapPinSettings('7')
    expect(settings).toEqual(DEFAULT_MAP_PIN_SETTINGS)
  })

  it('queries by integer world_id', async () => {
    createFakeDirectusStore()
    await loadMapPinSettings('7')
    expect(directusServiceRequestMock.mock.calls[0]![1].query.filter.world_id._eq).toBe(7)
  })

  it('normalizes a stored row, including JSON stored as a string', async () => {
    createFakeDirectusStore([
      {
        id: 1,
        world_id: 7,
        pin_types: JSON.stringify([{ id: 'shrine', label: 'Shrine' }]),
        marker_styles: JSON.stringify([{ id: 'custom', label: 'Custom', icon: 'sword' }]),
        pin_colors: JSON.stringify([{ id: '#111111', label: 'Night', hex: '#111111' }])
      }
    ])

    expect(await loadMapPinSettings(7)).toEqual({
      pinTypes: [{ id: 'shrine', label: 'Shrine', retired: false }],
      markerStyles: [{ id: 'custom', label: 'Custom', icon: 'sword', retired: false }],
      pinColors: [{ id: '#111111', label: 'Night', hex: '#111111', retired: false }]
    })
  })

  it('drops a malformed entry (missing required field) rather than crashing', async () => {
    createFakeDirectusStore([
      {
        id: 1,
        world_id: 7,
        pin_types: [{ id: 'shrine', label: 'Shrine' }, { id: '', label: 'Bad -- blank id' }, { label: 'Bad -- no id at all' }],
        marker_styles: [],
        pin_colors: []
      }
    ])

    const settings = await loadMapPinSettings(7)
    expect(settings.pinTypes).toEqual([{ id: 'shrine', label: 'Shrine', retired: false }])
    // Empty lists fall back to defaults rather than persisting as "no options at all".
    expect(settings.markerStyles).toEqual(DEFAULT_MAP_PIN_SETTINGS.markerStyles)
    expect(settings.pinColors).toEqual(DEFAULT_MAP_PIN_SETTINGS.pinColors)
  })

  // Custom Pin Artwork Sizing pass -- normalizeMarkerStyleRow's own
  // defensive-degrade posture for artworkAdjustment, same shape its
  // existing artworkFileId coverage already has.
  it('normalizes a stored artworkAdjustment, degrading a malformed one to absent rather than dropping the whole style', async () => {
    createFakeDirectusStore([
      {
        id: 1,
        world_id: 7,
        pin_types: [],
        marker_styles: [
          { id: 'ok', label: 'OK', icon: 'sword', artworkAdjustment: { zoom: 150, offsetX: 10, offsetY: -10, trim: true } },
          { id: 'bad', label: 'Bad', icon: 'sword', artworkAdjustment: 'not-an-object' }
        ],
        pin_colors: []
      }
    ])

    const settings = await loadMapPinSettings(7)
    expect(settings.markerStyles.find((o) => o.id === 'ok')?.artworkAdjustment).toEqual({ zoom: 150, offsetX: 10, offsetY: -10, trim: true, area: 'box', frame: 'fit' })
    expect(settings.markerStyles.find((o) => o.id === 'bad')?.artworkAdjustment).toBeUndefined()
  })

  it('re-throws a Directus failure as a labeled 502, never as "no row"', async () => {
    directusServiceRequestMock.mockRejectedValue(Object.assign(new Error('Forbidden'), { statusCode: 403 }))
    await expect(loadMapPinSettings(7)).rejects.toMatchObject({
      statusCode: 502,
      data: { collection: 'world_map_pin_settings', upstreamStatus: 403 }
    })
  })
})

describe('parseMapPinSettingsPatch', () => {
  it('accepts a patch touching only one list', () => {
    const patch = parseMapPinSettingsPatch({ pinColors: [{ id: '#3b82f6', label: 'Blue', hex: '#3b82f6' }] })
    expect(patch).toEqual({ pinColors: [{ id: '#3b82f6', label: 'Blue', hex: '#3b82f6' }] })
  })

  it('rejects a non-array value for a list', () => {
    expect(() => parseMapPinSettingsPatch({ pinTypes: 'not-an-array' })).toThrowError(
      expect.objectContaining({ statusCode: 400 })
    )
  })

  it('rejects an empty patch (nothing to apply)', () => {
    expect(() => parseMapPinSettingsPatch({})).toThrowError(expect.objectContaining({ statusCode: 400 }))
    expect(() => parseMapPinSettingsPatch(undefined)).toThrowError(expect.objectContaining({ statusCode: 400 }))
  })
})

describe('saveMapPinSettings', () => {
  it('seeds a full row from the built-in defaults on first save, not just the one changed list', async () => {
    const rows = createFakeDirectusStore()
    const saved = await saveMapPinSettings('7', {
      pinTypes: [...DEFAULT_MAP_PIN_SETTINGS.pinTypes, { label: 'Shrine' }]
    })

    expect(saved.pinTypes).toHaveLength(22)
    expect(saved.markerStyles).toEqual(withExplicitRetired(DEFAULT_MAP_PIN_SETTINGS.markerStyles))
    expect(saved.pinColors).toEqual(withExplicitRetired(DEFAULT_MAP_PIN_SETTINGS.pinColors))
    expect(rows).toHaveLength(1)
    expect(rows[0]!.world_id).toBe(7)
    expect(rows[0]!.created_at).toBeTruthy()
  })

  it('updates the existing row in place (one row per World) and keeps omitted lists', async () => {
    const rows = createFakeDirectusStore([
      {
        id: 1,
        world_id: 7,
        pin_types: DEFAULT_MAP_PIN_SETTINGS.pinTypes,
        marker_styles: DEFAULT_MAP_PIN_SETTINGS.markerStyles,
        pin_colors: DEFAULT_MAP_PIN_SETTINGS.pinColors
      }
    ])

    const retired = DEFAULT_MAP_PIN_SETTINGS.pinColors.map((c) => (c.id === '#3b82f6' ? { ...c, retired: true } : c))
    const saved = await saveMapPinSettings(7, { pinColors: retired })

    expect(rows).toHaveLength(1)
    expect(saved.pinColors.find((c) => c.id === '#3b82f6')?.retired).toBe(true)
    expect(saved.pinTypes).toEqual(withExplicitRetired(DEFAULT_MAP_PIN_SETTINGS.pinTypes))
    expect(saved.markerStyles).toEqual(withExplicitRetired(DEFAULT_MAP_PIN_SETTINGS.markerStyles))
  })

  it('maps a domain validation error (blank/duplicate name, bad hex, unknown icon) to a 400, not a 500', async () => {
    createFakeDirectusStore()
    await expect(
      saveMapPinSettings('7', { pinTypes: [...DEFAULT_MAP_PIN_SETTINGS.pinTypes, { label: '' }] })
    ).rejects.toMatchObject({ statusCode: 400 })

    await expect(
      saveMapPinSettings('7', { pinColors: [...DEFAULT_MAP_PIN_SETTINGS.pinColors, { label: 'Bad', hex: 'not-a-hex' }] })
    ).rejects.toMatchObject({ statusCode: 400 })

    await expect(
      saveMapPinSettings('7', { markerStyles: [...DEFAULT_MAP_PIN_SETTINGS.markerStyles, { label: 'Bad', icon: 'nope' }] })
    ).rejects.toMatchObject({ statusCode: 400 })
  })

  it('a rejected write never persists a row at all', async () => {
    const rows = createFakeDirectusStore()
    await expect(
      saveMapPinSettings('7', { pinTypes: [...DEFAULT_MAP_PIN_SETTINGS.pinTypes, { label: '' }] })
    ).rejects.toBeTruthy()
    expect(rows).toHaveLength(0)
  })

  it('persists and clamps a shared-default artworkAdjustment for a Marker Style', async () => {
    createFakeDirectusStore()
    const saved = await saveMapPinSettings('7', {
      markerStyles: DEFAULT_MAP_PIN_SETTINGS.markerStyles.map((o) => (o.id === 'castle'
        ? { ...o, artworkFileId: undefined, artworkAdjustment: { zoom: 9999, offsetX: 0, offsetY: 0, trim: true } }
        : o))
    })

    expect(saved.markerStyles.find((o) => o.id === 'castle')?.artworkAdjustment).toEqual({ zoom: 300, offsetX: 0, offsetY: 0, trim: true, area: 'box', frame: 'fit' })
  })
})

// Custom Marker Artwork pass -- `artworkFileId` ownership validation.
// Uses its own mock (rather than createFakeDirectusStore, whose own
// assertion locks every call to `/items/world_map_pin_settings`) since
// this is the one path that ALSO queries `/files` -- see
// verifyFilesBelongToWorld in server/utils/media-usage.ts, reused rather
// than reimplemented here.
describe('saveMapPinSettings -- artworkFileId ownership validation', () => {
  function mockDirectusWithFiles(options: { rows?: FakeRow[]; worldFileIds?: string[] } = {}) {
    const rows: FakeRow[] = (options.rows ?? []).map((row) => ({ ...row }))
    let nextId = 100

    directusServiceRequestMock.mockImplementation(async (path: string, init: any = {}) => {
      const method = init.method || 'GET'

      if (path === '/files') {
        const requested = (init.query?.filter?.id?._in ?? []) as string[]
        const owned = requested.filter((id) => (options.worldFileIds ?? []).includes(id))
        return { data: owned.map((id) => ({ id })) }
      }

      expect(path.startsWith('/items/world_map_pin_settings')).toBe(true)

      if (method === 'GET') {
        const worldId = init.query?.filter?.world_id?._eq
        return { data: rows.filter((row) => row.world_id === worldId) }
      }
      if (method === 'POST') {
        const row = { id: nextId++, ...init.body }
        rows.push(row)
        return { data: row }
      }
      if (method === 'PATCH') {
        const id = Number(path.split('/').pop())
        const row = rows.find((candidate) => candidate.id === id)
        Object.assign(row!, init.body)
        return { data: row }
      }
      throw new Error(`unexpected ${method} ${path}`)
    })

    return rows
  }

  it('accepts a Marker Style artworkFileId that belongs to this World', async () => {
    mockDirectusWithFiles({ worldFileIds: ['media-1'] })

    const styles = DEFAULT_MAP_PIN_SETTINGS.markerStyles.map((o, i) => (i === 0 ? { ...o, artworkFileId: 'media-1' } : o))
    const saved = await saveMapPinSettings('7', { markerStyles: styles })

    expect(saved.markerStyles[0]!.artworkFileId).toBe('media-1')
  })

  it('rejects a Marker Style artworkFileId that does not belong to this World, and persists nothing', async () => {
    const rows = mockDirectusWithFiles({ worldFileIds: [] })

    const styles = DEFAULT_MAP_PIN_SETTINGS.markerStyles.map((o, i) => (i === 0 ? { ...o, artworkFileId: 'someone-elses-file' } : o))
    await expect(saveMapPinSettings('7', { markerStyles: styles })).rejects.toMatchObject({ statusCode: 400 })

    expect(rows).toHaveLength(0)
  })

  it('never queries /files when no markerStyles patch is present', async () => {
    mockDirectusWithFiles({})
    await saveMapPinSettings('7', { pinColors: DEFAULT_MAP_PIN_SETTINGS.pinColors })
    expect(directusServiceRequestMock).not.toHaveBeenCalledWith('/files', expect.anything())
  })

  it('never queries /files when every markerStyle in the patch has no artworkFileId', async () => {
    mockDirectusWithFiles({})
    await saveMapPinSettings('7', { markerStyles: DEFAULT_MAP_PIN_SETTINGS.markerStyles })
    expect(directusServiceRequestMock).not.toHaveBeenCalledWith('/files', expect.anything())
  })
})
