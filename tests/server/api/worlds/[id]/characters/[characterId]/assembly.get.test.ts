// Unit tests for GET /api/worlds/:id/characters/:characterId/assembly.
// assembleCharacter is mocked at the module boundary (already independently
// tested by tests/server/utils/character-assembly.test.ts) -- this file is
// about param parsing and HTTP status translation only.
//
// World Read Authorization pass: this route now requires `world.read` on
// the requested World (see the route's own updated header comment for why
// the old "no requireCapability here" rationale was itself a gap, not a
// design). Every pre-existing test below was updated to pass an authorized
// principal, so "existing valid response behavior remains intact" is
// actually exercised, not merely asserted.
//
// APPROVED READ-VISIBILITY POLICY pass: the route now also calls
// `fetchCharacterVisibilityRecord` before `assembleCharacter` at all --
// mocked here too, defaulting to an "owned by the caller" record so every
// pre-existing test keeps exercising the real assembly path unchanged. The
// third `describe` block below covers the new visibility-gate behavior
// specifically.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import type { Principal, WorldCapability } from '../../../../../../../server/utils/authorization'

const { assembleCharacterMock, fetchCharacterVisibilityRecordMock } = vi.hoisted(() => ({
  assembleCharacterMock: vi.fn(),
  fetchCharacterVisibilityRecordMock: vi.fn()
}))

vi.mock('../../../../../../../server/utils/character-assembly', () => ({
  assembleCharacter: assembleCharacterMock,
  fetchCharacterVisibilityRecord: fetchCharacterVisibilityRecordMock
}))

import handler from '../../../../../../../server/api/worlds/[id]/characters/[characterId]/assembly.get'

const OWNER_ACCOUNT_ID = 'acct-1'

function principal(worldCaps: Record<string, WorldCapability[]>, accountId = OWNER_ACCOUNT_ID): Principal {
  return {
    accountId,
    accountLookupKeys: [accountId],
    platformCapabilities: new Set(),
    worldCapabilities: new Map(Object.entries(worldCaps).map(([world, caps]) => [world, new Set(caps)]))
  }
}

const AUTHORIZED = principal({ '5': ['world.read'] })

function fakeEvent(worldId: string, characterId: string, p: Principal | null = AUTHORIZED): H3Event {
  return {
    context: { params: { id: worldId, characterId }, principal: p },
    node: { req: {}, res: { statusCode: 200 } }
  } as unknown as H3Event
}

beforeEach(() => {
  assembleCharacterMock.mockReset()
  // Default: the character is owned by AUTHORIZED's own account, visible
  // to it under the approved policy's "private + owned" branch -- every
  // pre-existing test below exercises the real assembly path exactly as
  // it did before this column/check existed.
  fetchCharacterVisibilityRecordMock.mockReset().mockResolvedValue({
    worldId: '5',
    visibility: 'world',
    ownerAccountId: OWNER_ACCOUNT_ID
  })
})

describe('GET /api/worlds/:id/characters/:characterId/assembly', () => {
  it('returns the assembled blueprint verbatim when available', async () => {
    const blueprint = {
      worldId: '5',
      characterId: '42',
      characterTitle: 'Aria',
      species: { status: 'resolved', entry: {} },
      class: { status: 'resolved', entry: {} },
      background: { status: 'resolved', entry: {} },
      packs: []
    }
    assembleCharacterMock.mockResolvedValue({ available: true, blueprint })

    const result = await handler(fakeEvent('5', '42'))

    expect(assembleCharacterMock).toHaveBeenCalledWith('5', '42')
    expect(result).toEqual({
      available: true,
      blueprint,
      // AUTHORIZED owns the mocked record (OWNER_ACCOUNT_ID) but holds
      // only `world.read` -- no `world.character.edit_own` -- so it can
      // see but not edit, matching every other reader until that
      // capability is actually granted.
      permissions: { isOwner: true, canManage: false, canEdit: false }
    })
  })

  it('translates character-not-found into a 404', async () => {
    assembleCharacterMock.mockResolvedValue({ available: false, reason: 'character-not-found' })

    await expect(handler(fakeEvent('5', '999'))).rejects.toMatchObject({ statusCode: 404 })
  })

  it('returns 200 with available:false for no-catalogue-selection -- not an error', async () => {
    assembleCharacterMock.mockResolvedValue({
      available: false,
      reason: 'no-catalogue-selection',
      message: 'This character has no recorded choices.'
    })

    const result = await handler(fakeEvent('5', '42'))

    expect(result).toEqual({
      available: false,
      reason: 'no-catalogue-selection',
      message: 'This character has no recorded choices.',
      permissions: { isOwner: true, canManage: false, canEdit: false }
    })
  })

  it('fails with 400 when the world or character id is missing', async () => {
    await expect(handler(fakeEvent('', '42'))).rejects.toMatchObject({ statusCode: 400 })
    await expect(handler(fakeEvent('5', ''))).rejects.toMatchObject({ statusCode: 400 })
    expect(assembleCharacterMock).not.toHaveBeenCalled()
  })
})

describe('GET /api/worlds/:id/characters/:characterId/assembly -- authorization boundary', () => {
  it('unauthenticated caller: 401, no backend read attempted', async () => {
    await expect(handler(fakeEvent('5', '42', null))).rejects.toMatchObject({ statusCode: 401 })
    expect(assembleCharacterMock).not.toHaveBeenCalled()
  })

  it('authenticated nonmember: 403, no backend read attempted', async () => {
    await expect(handler(fakeEvent('5', '42', principal({})))).rejects.toMatchObject({ statusCode: 403 })
    expect(assembleCharacterMock).not.toHaveBeenCalled()
  })

  it('member of a DIFFERENT World only: 403 for this World', async () => {
    const p = principal({ '999': ['world.read'] })
    await expect(handler(fakeEvent('5', '42', p))).rejects.toMatchObject({ statusCode: 403 })
    expect(assembleCharacterMock).not.toHaveBeenCalled()
  })
})

describe('GET /api/worlds/:id/characters/:characterId/assembly -- read-visibility policy', () => {
  it('a private character owned by someone else: 404, real assembly never attempted', async () => {
    const other = principal({ '5': ['world.read'] }, 'acct-someone-else')
    fetchCharacterVisibilityRecordMock.mockResolvedValue({
      worldId: '5',
      visibility: 'private',
      ownerAccountId: OWNER_ACCOUNT_ID
    })

    await expect(handler(fakeEvent('5', '42', other))).rejects.toMatchObject({ statusCode: 404 })
    expect(assembleCharacterMock).not.toHaveBeenCalled()
  })

  it('a private character owned by the caller: assembly proceeds', async () => {
    fetchCharacterVisibilityRecordMock.mockResolvedValue({
      worldId: '5',
      visibility: 'private',
      ownerAccountId: OWNER_ACCOUNT_ID
    })
    assembleCharacterMock.mockResolvedValue({ available: true, blueprint: {} })

    const result = await handler(fakeEvent('5', '42'))
    expect(result).toEqual({
      available: true,
      blueprint: {},
      permissions: { isOwner: true, canManage: false, canEdit: false }
    })
    expect(assembleCharacterMock).toHaveBeenCalledWith('5', '42')
  })

  it('a private, UNOWNED character: denied for an ordinary Player, allowed for Owner/GM', async () => {
    fetchCharacterVisibilityRecordMock.mockResolvedValue({
      worldId: '5',
      visibility: 'private',
      ownerAccountId: null
    })

    const player = principal({ '5': ['world.read', 'world.character.edit_own'] }, 'acct-player')
    await expect(handler(fakeEvent('5', '42', player))).rejects.toMatchObject({ statusCode: 404 })
    expect(assembleCharacterMock).not.toHaveBeenCalled()

    assembleCharacterMock.mockResolvedValue({ available: true, blueprint: {} })
    const gm = principal({ '5': ['world.read', 'world.character.edit_any'] }, 'acct-gm')
    await expect(handler(fakeEvent('5', '42', gm))).resolves.toEqual({
      available: true,
      blueprint: {},
      permissions: { isOwner: false, canManage: true, canEdit: true }
    })
  })

  it('no visibility record resolvable (character genuinely absent): 404, matching the pre-existing not-found shape', async () => {
    fetchCharacterVisibilityRecordMock.mockResolvedValue(null)
    await expect(handler(fakeEvent('5', '999'))).rejects.toMatchObject({ statusCode: 404 })
    expect(assembleCharacterMock).not.toHaveBeenCalled()
  })
})
