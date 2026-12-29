// Regression: read-time revalidation must not END a placement because a lookup
// FAILED. A Directus outage (5xx / timeout) while checking the character, its
// Campaign or its Party used to be read as "owner is not a member", and the
// placement was ended with reason stale_revalidation (no longer on any roster).
import { beforeEach, describe, expect, it, vi } from 'vitest'

const request = vi.fn()
const endPlacementAtomic = vi.fn()
const movePartyAtomic = vi.fn()
const readActive = vi.fn()

vi.mock('../../../server/utils/directus', () => ({ directusServiceRequest: (...args: unknown[]) => request(...args) }))
vi.mock('../../../server/utils/character-campaign-placement-atomic', () => ({
  endPlacementAtomic: (...a: unknown[]) => endPlacementAtomic(...a),
  movePartyAtomic: (...a: unknown[]) => movePartyAtomic(...a),
  readActivePlacementForEntityAtomic: (...a: unknown[]) => readActive(...a),
  insertPlacementAtomic: vi.fn(),
  readActivePlacementsForCampaignAtomic: vi.fn(),
  readActivePlacementsForPartyAtomic: vi.fn(),
  readPartyHistoryForCampaignAtomic: vi.fn(),
  readPartyHistoryForEntityAtomic: vi.fn(),
  readPlacementHistoryForEntityAtomic: vi.fn()
}))

const row = { id: 'p1', entity_id: 7, world_id: 4, campaign_id: 'c1', party_id: 'party1', status: 'active', actor_account_id: 'gm' }
const upstream = (status: number) => Object.assign(new Error(`HTTP ${status}`), { statusCode: status })
const entity = { data: { id: 7, world_id: 4, entity_type: 'pc', title: 'Bragon', owner_account_id: 'sam2' } }
const campaign = { data: { id: 'c1', world_id: 4, name: 'Beta', status: 'active' } }
const membership = { data: [{ id: 'm1', campaign_id: 'c1', account_id: 'sam2', status: 'active' }] }
const party = { data: { id: 'party1', campaign_id: 'c1', name: 'Beta Party', status: 'active' } }

function route(overrides: Record<string, unknown>) {
  request.mockImplementation(async (path: string) => {
    const key = path.startsWith('/items/entities') ? 'entity' : path.startsWith('/items/campaign_memberships') ? 'membership' : path.startsWith('/items/parties') ? 'party' : 'campaign'
    const value = key in overrides ? overrides[key] : ({ entity, membership, party, campaign } as Record<string, unknown>)[key]
    if (value instanceof Error) throw value
    return value
  })
}

async function effective() {
  const { getEffectiveCharacterPlacement } = await import('../../../server/utils/character-campaign-placements')
  return getEffectiveCharacterPlacement(4, 7)
}

describe('getEffectiveCharacterPlacement under a failing lookup', () => {
  beforeEach(() => {
    request.mockReset(); endPlacementAtomic.mockReset(); movePartyAtomic.mockReset(); readActive.mockReset()
    readActive.mockResolvedValue(row)
    endPlacementAtomic.mockResolvedValue({ ok: true, applied: true })
  })

  it('keeps a valid placement when everything checks out', async () => {
    route({})
    expect((await effective())?.id).toBe('p1')
    expect(endPlacementAtomic).not.toHaveBeenCalled()
  })

  // A refused lookup (403) says nothing about whether the record exists, so it is
  // a failure like a 5xx: no placement ended, no Party cleared (history writes
  // go through exactly these two calls).
  for (const status of [503, 403]) {
    for (const [name, key] of [['the character', 'entity'], ['the Campaign', 'campaign'], ['the Party', 'party'], ['the membership', 'membership']] as const) {
      it(`does NOT end or edit the placement when the lookup of ${name} fails with a ${status}`, async () => {
        route({ [key]: upstream(status) })
        await expect(effective()).rejects.toBeTruthy()
        expect(endPlacementAtomic).not.toHaveBeenCalled()
        expect(movePartyAtomic).not.toHaveBeenCalled()
      })
    }
  }

  it('does NOT end the placement on a dropped connection (no status)', async () => {
    route({ entity: new Error('fetch failed') })
    await expect(effective()).rejects.toBeTruthy()
    expect(endPlacementAtomic).not.toHaveBeenCalled()
  })

  it('still ends it when the character is definitely gone (404)', async () => {
    route({ entity: upstream(404) })
    expect(await effective()).toBeNull()
    expect(endPlacementAtomic).toHaveBeenCalledWith(expect.objectContaining({ placementId: 'p1', reason: 'stale_revalidation' }))
  })

  it('clears only the Party (placement kept) when the Party is definitely gone (404)', async () => {
    route({ party: upstream(404) })
    movePartyAtomic.mockResolvedValue({ ok: true, applied: true })
    expect((await effective())?.partyId).toBeNull()
    expect(movePartyAtomic).toHaveBeenCalledWith(expect.objectContaining({ newPartyId: null, reason: 'stale_revalidation' }))
    expect(endPlacementAtomic).not.toHaveBeenCalled()
  })

  it('still ends it when the owner is genuinely no longer a member', async () => {
    route({ membership: { data: [] } })
    expect(await effective()).toBeNull()
    expect(endPlacementAtomic).toHaveBeenCalledTimes(1)
  })
})
