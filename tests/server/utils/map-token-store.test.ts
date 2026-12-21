import { beforeEach, describe, expect, it, vi } from 'vitest'

const request = vi.fn()
vi.mock('../../../server/utils/directus', () => ({ directusServiceRequest: request }))

const { listTokenRows } = await import('../../../server/utils/map-token-store')

describe('map token reads', () => {
  beforeEach(() => request.mockReset().mockResolvedValue({ data: [] }))

  // Directus can cache a list that was in flight while a token was deleted, so
  // no two reads may share a cache key.
  it('never repeats a query, and still filters by map', async () => {
    await listTokenRows('map-1')
    await listTokenRows('map-1')
    const queries = request.mock.calls.map(call => call[1].query)
    expect(queries[0]).not.toEqual(queries[1])
    for (const query of queries) {
      expect(query.filter._and[0]).toEqual({ map_id: { _eq: 'map-1' } })
      expect(query.filter._and[1].slot_key._neq).toMatch(/^uncached:/)
    }
  })
})
