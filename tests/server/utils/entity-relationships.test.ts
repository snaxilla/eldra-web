// World-Wide Search context-details pass -- regression coverage for
// listEntityRelationships()'s own id-validation fix. A catalogue search
// result's id is a pseudo-id like "catalogue:phb:longsword" (never a
// Directus row id); before this fix, passing one as `entityId` silently
// fell through to the "no entityId" branch and returned EVERY
// relationship in the World, unscoped -- see
// world-wide-search-trace-and-plan.md's own trace of this bug. These
// tests mock the single I/O boundary (directusServiceRequest) so they
// exercise the REAL validation/filter-building logic.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { directusServiceRequestMock } = vi.hoisted(() => ({
  directusServiceRequestMock: vi.fn()
}))

vi.mock('../../../server/utils/directus', () => ({
  directusServiceRequest: directusServiceRequestMock
}))

const { listEntityRelationships } = await import('../../../server/utils/entity-relationships')

const WORLD_ID = '5'

beforeEach(() => {
  directusServiceRequestMock.mockReset()
  directusServiceRequestMock.mockResolvedValue({ data: [] })
})

describe('listEntityRelationships -- entityId validation', () => {
  it('rejects a non-empty, non-numeric entityId (e.g. a catalogue pseudo-id) rather than silently returning every relationship', async () => {
    await expect(
      listEntityRelationships(WORLD_ID, { entityId: 'catalogue:phb:longsword' })
    ).rejects.toThrow()

    // Never reached the "list everything" query at all.
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('still accepts a plain numeric entityId (string or number)', async () => {
    await listEntityRelationships(WORLD_ID, { entityId: '42' })
    const call = directusServiceRequestMock.mock.calls.find(([path]: [string]) => path === '/items/entity_relationships')
    expect(call![1].query.filter._or).toEqual([
      { source_entity_id: { _eq: 42 } },
      { target_entity_id: { _eq: 42 } }
    ])
  })

  it('an entity:-prefixed id is not accepted by this layer -- callers must strip that prefix first', async () => {
    // entity-relationships.ts itself does no prefix-stripping (that is
    // the DRAWER's/PANEL's own `activeEntityId`/`entityId` computed
    // responsibility, see WorldEntityContextDrawer.vue and
    // WorldEntityRelationshipsPanel.vue) -- confirms this server-side
    // guard is a defense-in-depth backstop, not a silent normalizer that
    // could mask a caller bug.
    await expect(
      listEntityRelationships(WORLD_ID, { entityId: 'entity:42' })
    ).rejects.toThrow()
  })

  it('an omitted entityId (no caller ever does this today) still returns the unscoped read unchanged', async () => {
    await listEntityRelationships(WORLD_ID, {})
    const call = directusServiceRequestMock.mock.calls.find(([path]: [string]) => path === '/items/entity_relationships')
    expect(call![1].query.filter._or).toBeUndefined()
  })
})
