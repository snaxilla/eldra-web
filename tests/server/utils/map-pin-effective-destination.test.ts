// A pin opens the map it links to directly, else the map set in its linked
// article's Location Details. One rule, shared by Open Map and linked reveal.
import { describe, expect, it, vi } from 'vitest'

vi.hoisted(() => Object.assign(globalThis as Record<string, unknown>, {
  createError: (input: { statusCode: number, statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))
vi.mock('../../../server/utils/directus', () => ({ directusServiceRequest: vi.fn() }))

import { effectiveLinkedMap } from '../../../server/utils/map-pins'

describe('effectiveLinkedMap', () => {
  it('prefers the pin\'s own link and says so', () => {
    expect(effectiveLinkedMap('m1', 'm2')).toEqual({ id: 'm1', source: 'pin' })
  })
  it('falls back to the article\'s Location Details map', () => {
    expect(effectiveLinkedMap(null, 'm2')).toEqual({ id: 'm2', source: 'article' })
    expect(effectiveLinkedMap('', 'm2')).toEqual({ id: 'm2', source: 'article' })
  })
  it('is empty when neither is set', () => {
    expect(effectiveLinkedMap(null, undefined)).toEqual({ id: null, source: null })
  })
})
