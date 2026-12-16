// Unit tests for server/utils/character-assembly.ts -- Character Assembly
// Phase 1. getWorldContentCatalogue is mocked at the module boundary
// (already independently tested by world-content-catalogue.test.ts); this
// file is about resolution/reporting logic, not catalogue composition.
// directusServiceRequest (the entities/block_instances reads) is mocked as
// the Directus I/O boundary, mirroring create-v2.post.test.ts's own split.
//
// Character Sheet Homebrew Spell Picker: assembleCharacter now reads its
// catalogue through getWorldGameplayCatalogueWithHomebrewSpells
// (homebrew-spell-catalogue.ts), which itself calls getWorldContentCatalogue
// (mocked below, so it still returns exactly what every existing test in
// this file already sets up) plus a Homebrew-entities lookup that degrades
// to an empty list on any Directus error -- including this file's own
// strict directusServiceRequestMock, which throws for any path it doesn't
// recognize. No separate mock of homebrew-spell-catalogue.ts is needed.

import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getWorldContentCatalogueMock, directusServiceRequestMock, readCharacterResourcesAtomicMock } = vi.hoisted(() => ({
  getWorldContentCatalogueMock: vi.fn(),
  directusServiceRequestMock: vi.fn(),
  readCharacterResourcesAtomicMock: vi.fn()
}))

vi.mock('../../../server/utils/world-content-catalogue', () => ({
  getWorldContentCatalogue: getWorldContentCatalogueMock
}))

vi.mock('../../../server/utils/directus', () => ({
  directusServiceRequest: directusServiceRequestMock
}))

// PRODUCTION CACHE-COHERENCY HOTFIX -- `resources` no longer reads through
// Directus (see character-assembly.ts's own doc comment); it reads through
// `readCharacterResourcesAtomic` (character-resource-atomic.ts), straight
// against Postgres. Defaults to "nothing ever expended" for every test in
// this file -- none of them are about resource VALUES, only about the
// other nine blocks' own resolution/reporting logic.
vi.mock('../../../server/utils/character-resource-atomic', () => ({
  readCharacterResourcesAtomic: readCharacterResourcesAtomicMock
}))

import { assembleCharacter, fetchCharacterVisibilityRecord } from '../../../server/utils/character-assembly'
import { mayReadRecord } from '../../../server/utils/record-visibility'
import type { Principal, WorldCapability } from '../../../server/utils/authorization'
import { resolveDnd5eSpellMechanics } from '../../../app/lib/spell-mechanics/dnd5e'
import { spellIdentityOf, validateSpellRequirements } from '../../../app/lib/characters/spell-requirements'
import type { SpellRequirement } from '../../../app/lib/content-rules/types'

function catalogueEntry(overrides: Partial<{ packageId: string; slug: string; title: string }> = {}) {
  return {
    packageId: 'eldra.content.srd-5.1',
    packageVersion: '1.0.0',
    systemKey: 'dnd5e',
    title: 'Human',
    slug: 'human',
    externalId: 'Human__PHB',
    provider: '5etools-json',
    sourceBook: 'PHB',
    sourcePage: '31',
    ...overrides
  }
}

function fullCatalogue(overrides: Partial<{ species: any[]; classes: any[]; backgrounds: any[]; packs: any[] }> = {}) {
  return {
    worldId: '5',
    packs: [{ ok: true, packageId: 'eldra.content.srd-5.1', version: '1.0.0', title: 'SRD 5.1', entryCount: 3 }],
    species: [catalogueEntry({ title: 'Human', slug: 'human' })],
    classes: [catalogueEntry({ title: 'Fighter', slug: 'fighter' })],
    backgrounds: [catalogueEntry({ title: 'Acolyte', slug: 'acolyte' })],
    feats: [],
    items: [],
    spells: [],
    monsters: [],
    // Character Progression Phase 1C -- present so a test that DOES resolve
    // a non-null subclassRef against this fixture (resolveSlot's early
    // "missing" return only short-circuits for a null/empty ref) never hits
    // `catalogue.subclasses.find` on `undefined`.
    subclasses: [],
    ...overrides
  }
}

function selectionRef(entry: ReturnType<typeof catalogueEntry>) {
  return { ...entry }
}

// Phase 3: the single block_instances read now returns BOTH blocks, told
// apart by `block_key` -- so rows carry one. `abilityBlockData` is optional
// and defaults to absent, which is the state every character created before
// Phase 3 is genuinely in.
function mockEntityAndBlock(
  entity: any,
  blockData: any,
  abilityBlockData: any = null,
  inventoryBlockData: any = null,
  notesBlockData: any = null,
  healthBlockData: any = null,
  spellcastingBlockData: any = null,
  progressionBlockData: any = null
) {
  directusServiceRequestMock.mockImplementation(async (path: string) => {
    if (path === '/items/entities/42') {
      return { data: entity }
    }
    if (path === '/items/block_instances') {
      const rows: any[] = []
      if (blockData) rows.push({ block_key: 'catalogue_selection', data: blockData })
      if (abilityBlockData) rows.push({ block_key: 'ability_scores', data: abilityBlockData })
      if (inventoryBlockData) rows.push({ block_key: 'inventory', data: inventoryBlockData })
      if (notesBlockData) rows.push({ block_key: 'notes', data: notesBlockData })
      if (healthBlockData) rows.push({ block_key: 'health', data: healthBlockData })
      if (spellcastingBlockData) rows.push({ block_key: 'spellcasting', data: spellcastingBlockData })
      if (progressionBlockData) rows.push({ block_key: 'progression', data: progressionBlockData })
      return { data: rows }
    }
    throw new Error(`Unexpected Directus path in test: ${path}`)
  })
}

beforeEach(() => {
  getWorldContentCatalogueMock.mockReset()
  directusServiceRequestMock.mockReset()
  readCharacterResourcesAtomicMock.mockReset()
  readCharacterResourcesAtomicMock.mockResolvedValue({ ok: true, expended: {} })
})

describe('assembleCharacter', () => {
  it('resolves species, class, and background from the current catalogue', async () => {
    const catalogue = fullCatalogue()
    getWorldContentCatalogueMock.mockResolvedValue(catalogue)
    mockEntityAndBlock(
      { id: 42, world_id: 5, title: 'Aria' },
      { species: selectionRef(catalogue.species[0]), class: selectionRef(catalogue.classes[0]), background: selectionRef(catalogue.backgrounds[0]) }
    )

    const result = await assembleCharacter('5', '42')

    expect(result.available).toBe(true)
    if (!result.available) return

    expect(result.blueprint.worldId).toBe('5')
    expect(result.blueprint.characterId).toBe('42')
    expect(result.blueprint.characterTitle).toBe('Aria')

    expect(result.blueprint.species).toEqual({ status: 'resolved', entry: catalogue.species[0] })
    expect(result.blueprint.class).toEqual({ status: 'resolved', entry: catalogue.classes[0] })
    expect(result.blueprint.background).toEqual({ status: 'resolved', entry: catalogue.backgrounds[0] })
    expect(result.blueprint.packs).toEqual(catalogue.packs)
    // No ability_scores block in this fixture -- absent, never defaulted.
    expect(result.blueprint.abilityScores).toBeNull()
  })

  // Character Progression Phase 1A
  describe('progression', () => {
    it('synthesizes exactly one class entry at level 1 from the resolved class, when no progression block was ever recorded', async () => {
      const catalogue = fullCatalogue()
      getWorldContentCatalogueMock.mockResolvedValue(catalogue)
      mockEntityAndBlock(
        { id: 42, world_id: 5, title: 'Aria' },
        { species: selectionRef(catalogue.species[0]), class: selectionRef(catalogue.classes[0]), background: selectionRef(catalogue.backgrounds[0]) }
      )

      const result = await assembleCharacter('5', '42')
      expect(result.available).toBe(true)
      if (!result.available) return

      expect(result.blueprint.progression).toEqual({
        classes: [{ classRef: { packageId: catalogue.classes[0].packageId, slug: catalogue.classes[0].slug }, level: 1 }],
        feats: [],
        items: []
      })
    })

    it('reads a stored progression block verbatim (through normalization) rather than re-synthesizing it', async () => {
      const catalogue = fullCatalogue()
      getWorldContentCatalogueMock.mockResolvedValue(catalogue)
      const stored = { classes: [{ classRef: { packageId: catalogue.classes[0].packageId, slug: catalogue.classes[0].slug }, level: 5 }] }
      mockEntityAndBlock(
        { id: 42, world_id: 5, title: 'Aria' },
        { species: selectionRef(catalogue.species[0]), class: selectionRef(catalogue.classes[0]), background: selectionRef(catalogue.backgrounds[0]) },
        null, null, null, null, null,
        stored
      )

      const result = await assembleCharacter('5', '42')
      expect(result.available).toBe(true)
      if (!result.available) return

      // Character Progression Phase 1C -- normalizeStoredProgression always
      // fills in `subclassRef` (null here, since none was stored).
      expect(result.blueprint.progression).toEqual({
        classes: [{ ...stored.classes[0], subclassRef: null }],
        feats: [],
        items: []
      })
    })

    it('still synthesizes from the recorded classRef even when that class no longer resolves against the current catalogue -- the raw choice is a real fact independent of catalogue drift', async () => {
      const catalogue = fullCatalogue()
      getWorldContentCatalogueMock.mockResolvedValue(catalogue)
      mockEntityAndBlock(
        { id: 42, world_id: 5, title: 'Aria' },
        { species: selectionRef(catalogue.species[0]), class: { packageId: 'eldra.content.gone', slug: 'ghost-class' }, background: selectionRef(catalogue.backgrounds[0]) }
      )

      const result = await assembleCharacter('5', '42')
      expect(result.available).toBe(true)
      if (!result.available) return

      expect(result.blueprint.class.status).toBe('missing')
      expect(result.blueprint.progression).toEqual({
        classes: [{ classRef: { packageId: 'eldra.content.gone', slug: 'ghost-class' }, level: 1 }],
        feats: [],
        items: []
      })
    })

    it('synthesizes an empty classes list when no class was ever recorded at all -- nothing honest to seed a level entry from', async () => {
      const catalogue = fullCatalogue()
      getWorldContentCatalogueMock.mockResolvedValue(catalogue)
      mockEntityAndBlock(
        { id: 42, world_id: 5, title: 'Aria' },
        { species: selectionRef(catalogue.species[0]), background: selectionRef(catalogue.backgrounds[0]) }
      )

      const result = await assembleCharacter('5', '42')
      expect(result.available).toBe(true)
      if (!result.available) return

      expect(result.blueprint.progression).toEqual({ classes: [], feats: [], items: [] })
    })
  })

  // Character Sheet Header Cleanup 1 (Play-Mode Portrait Management) --
  // see this file's own note on why these two round-trip verbatim from
  // the entity row.
  it('relays entity_type and summary verbatim as characterType/characterSummary', async () => {
    getWorldContentCatalogueMock.mockResolvedValue(fullCatalogue())
    mockEntityAndBlock(
      { id: 42, world_id: 5, title: 'Aria', entity_type: 'npc', summary: 'A wandering merchant' },
      { species: selectionRef(fullCatalogue().species[0]), class: selectionRef(fullCatalogue().classes[0]), background: selectionRef(fullCatalogue().backgrounds[0]) }
    )

    const result = await assembleCharacter('5', '42')
    expect(result.available).toBe(true)
    if (!result.available) return
    expect(result.blueprint.characterType).toBe('npc')
    expect(result.blueprint.characterSummary).toBe('A wandering merchant')
  })

  it('defaults characterType to "pc" and characterSummary to null when the entity has neither', async () => {
    getWorldContentCatalogueMock.mockResolvedValue(fullCatalogue())
    mockEntityAndBlock(
      { id: 42, world_id: 5, title: 'Aria' },
      { species: selectionRef(fullCatalogue().species[0]), class: selectionRef(fullCatalogue().classes[0]), background: selectionRef(fullCatalogue().backgrounds[0]) }
    )

    const result = await assembleCharacter('5', '42')
    expect(result.available).toBe(true)
    if (!result.available) return
    expect(result.blueprint.characterType).toBe('pc')
    expect(result.blueprint.characterSummary).toBeNull()
  })

  it('reports character-not-found for an entity that does not exist', async () => {
    getWorldContentCatalogueMock.mockResolvedValue(fullCatalogue())
    directusServiceRequestMock.mockImplementation(async (path: string) => {
      if (path === '/items/entities/999') return { data: null }
      throw new Error(`Unexpected Directus path in test: ${path}`)
    })

    const result = await assembleCharacter('5', '999')

    expect(result).toEqual({ available: false, reason: 'character-not-found' })
    expect(getWorldContentCatalogueMock).not.toHaveBeenCalled()
  })

  it('reports character-not-found for an entity that exists but belongs to a different World', async () => {
    getWorldContentCatalogueMock.mockResolvedValue(fullCatalogue())
    directusServiceRequestMock.mockImplementation(async (path: string) => {
      if (path === '/items/entities/42') return { data: { id: 42, world_id: 9, title: 'Aria' } }
      throw new Error(`Unexpected Directus path in test: ${path}`)
    })

    const result = await assembleCharacter('5', '42')

    expect(result).toEqual({ available: false, reason: 'character-not-found' })
  })

  it('reports character-not-found (not a crash) when the entity lookup itself throws -- Directus returns 403, not an empty result, for a nonexistent id', async () => {
    getWorldContentCatalogueMock.mockResolvedValue(fullCatalogue())
    directusServiceRequestMock.mockImplementation(async (path: string) => {
      if (path === '/items/entities/99999999') {
        throw new Error('403 Forbidden')
      }
      throw new Error(`Unexpected Directus path in test: ${path}`)
    })

    const result = await assembleCharacter('5', '99999999')

    expect(result).toEqual({ available: false, reason: 'character-not-found' })
    expect(getWorldContentCatalogueMock).not.toHaveBeenCalled()
  })

  it('reports no-catalogue-selection for a character with no catalogue_selection block (e.g. a V1 character)', async () => {
    getWorldContentCatalogueMock.mockResolvedValue(fullCatalogue())
    mockEntityAndBlock({ id: 42, world_id: 5, title: 'Aria' }, null)

    const result = await assembleCharacter('5', '42')

    expect(result.available).toBe(false)
    if (result.available) return
    expect(result.reason).toBe('no-catalogue-selection')
    expect(getWorldContentCatalogueMock).not.toHaveBeenCalled()
  })

  it('reports a missing slot (with a clear reason) when a recorded choice is no longer offered by its pack', async () => {
    const catalogue = fullCatalogue({ species: [] }) // Human removed from the current catalogue
    getWorldContentCatalogueMock.mockResolvedValue(catalogue)
    mockEntityAndBlock(
      { id: 42, world_id: 5, title: 'Aria' },
      {
        species: { packageId: 'eldra.content.srd-5.1', slug: 'human' },
        class: selectionRef(fullCatalogue().classes[0]),
        background: selectionRef(fullCatalogue().backgrounds[0])
      }
    )

    const result = await assembleCharacter('5', '42')

    expect(result.available).toBe(true)
    if (!result.available) return
    expect(result.blueprint.species).toMatchObject({ status: 'missing', packageId: 'eldra.content.srd-5.1', slug: 'human' })
    expect((result.blueprint.species as any).reason).toMatch(/no longer offered/)
    // The other two slots are unaffected by one missing slot.
    expect(result.blueprint.class.status).toBe('resolved')
    expect(result.blueprint.background.status).toBe('resolved')
  })

  it('reports a missing slot with a distinct reason when the choice depends on a Content Pack that failed to load', async () => {
    const catalogue = fullCatalogue({
      species: [],
      packs: [
        { ok: false, packageId: 'eldra.content.srd-5.1', version: '1.0.0', failure: { stage: 'not-found', packageId: 'eldra.content.srd-5.1', version: '1.0.0' } }
      ]
    })
    getWorldContentCatalogueMock.mockResolvedValue(catalogue)
    mockEntityAndBlock(
      { id: 42, world_id: 5, title: 'Aria' },
      {
        species: { packageId: 'eldra.content.srd-5.1', slug: 'human' },
        class: selectionRef(fullCatalogue().classes[0]),
        background: selectionRef(fullCatalogue().backgrounds[0])
      }
    )

    const result = await assembleCharacter('5', '42')

    expect(result.available).toBe(true)
    if (!result.available) return
    expect(result.blueprint.species).toMatchObject({ status: 'missing', packageId: 'eldra.content.srd-5.1', slug: 'human' })
    expect((result.blueprint.species as any).reason).toMatch(/failed to load/)
    expect(result.blueprint.packs.some((p) => !p.ok)).toBe(true)
  })

  it('reports a missing slot when a choice was never recorded at all', async () => {
    const catalogue = fullCatalogue()
    getWorldContentCatalogueMock.mockResolvedValue(catalogue)
    mockEntityAndBlock(
      { id: 42, world_id: 5, title: 'Aria' },
      { class: selectionRef(catalogue.classes[0]), background: selectionRef(catalogue.backgrounds[0]) } // no species key at all
    )

    const result = await assembleCharacter('5', '42')

    expect(result.available).toBe(true)
    if (!result.available) return
    expect(result.blueprint.species).toMatchObject({ status: 'missing', packageId: '', slug: '' })
    expect((result.blueprint.species as any).reason).toMatch(/No Species was recorded/)
  })
})

// Content Workspaces & Studio Phase 5/6 (§15.3, generalized from slug
// renames to shadowing). This is Pass B's own explicit regression
// requirement: "an existing character reference resolves to the effective
// entity -- even if the winner has a workspace source address."
describe('assembleCharacter -- legacyAliases redirect (shadowed references)', () => {
  it('redirects a stored reference naming a now-shadowed legacy address to its effective winner', async () => {
    const winner = catalogueEntry({ packageId: 'workspace.w1', slug: 'human', title: 'Human (curated)' })
    const catalogue = fullCatalogue({
      species: [winner],
      legacyAliases: { 'species::eldra.content.srd-5.1::human': { packageId: 'workspace.w1', slug: 'human' } }
    })
    getWorldContentCatalogueMock.mockResolvedValue(catalogue)
    mockEntityAndBlock(
      { id: 42, world_id: 5, title: 'Aria' },
      {
        // The CHARACTER's own stored reference still names the ORIGINAL
        // pinned pack -- exactly what a character created before this
        // World ever bound a workspace would have.
        species: { packageId: 'eldra.content.srd-5.1', slug: 'human' },
        class: selectionRef(catalogue.classes[0]),
        background: selectionRef(catalogue.backgrounds[0])
      }
    )

    const result = await assembleCharacter('5', '42')

    expect(result.available).toBe(true)
    if (!result.available) return
    expect(result.blueprint.species).toMatchObject({ status: 'resolved', entry: winner })
  })

  it('does not redirect when no alias exists for that address -- reports missing exactly as before', async () => {
    const catalogue = fullCatalogue({ species: [], legacyAliases: {} })
    getWorldContentCatalogueMock.mockResolvedValue(catalogue)
    mockEntityAndBlock(
      { id: 42, world_id: 5, title: 'Aria' },
      {
        species: { packageId: 'eldra.content.srd-5.1', slug: 'human' },
        class: selectionRef(catalogue.classes[0]),
        background: selectionRef(catalogue.backgrounds[0])
      }
    )

    const result = await assembleCharacter('5', '42')

    expect(result.available).toBe(true)
    if (!result.available) return
    expect(result.blueprint.species.status).toBe('missing')
  })

  it('an alias naming an entry that is ALSO absent from the catalogue still reports missing, never throws', async () => {
    const catalogue = fullCatalogue({
      species: [],
      legacyAliases: { 'species::eldra.content.srd-5.1::human': { packageId: 'workspace.w1', slug: 'human' } }
    })
    getWorldContentCatalogueMock.mockResolvedValue(catalogue)
    mockEntityAndBlock(
      { id: 42, world_id: 5, title: 'Aria' },
      {
        species: { packageId: 'eldra.content.srd-5.1', slug: 'human' },
        class: selectionRef(catalogue.classes[0]),
        background: selectionRef(catalogue.backgrounds[0])
      }
    )

    const result = await assembleCharacter('5', '42')

    expect(result.available).toBe(true)
    if (!result.available) return
    expect(result.blueprint.species.status).toBe('missing')
  })

  it('redirects a shadowed inventory item reference the same way', async () => {
    const winnerItem = catalogueEntry({ packageId: 'workspace.w1', slug: 'shortsword-xphb', title: 'Fine Shortsword' })
    const catalogue = fullCatalogue({
      items: [winnerItem],
      legacyAliases: { 'item::eldra.content.srd-5.1::shortsword-xphb': { packageId: 'workspace.w1', slug: 'shortsword-xphb' } }
    })
    getWorldContentCatalogueMock.mockResolvedValue(catalogue)
    mockEntityAndBlock(
      { id: 42, world_id: 5, title: 'Aria' },
      { species: selectionRef(catalogue.species[0]), class: selectionRef(catalogue.classes[0]), background: selectionRef(catalogue.backgrounds[0]) },
      null,
      { items: [{ instanceId: 'i1', ref: { packageId: 'eldra.content.srd-5.1', slug: 'shortsword-xphb' }, quantity: 1, equipped: false, attuned: false }] }
    )

    const result = await assembleCharacter('5', '42')

    expect(result.available).toBe(true)
    if (!result.available) return
    const item = result.blueprint.inventory.find((i) => i.instanceId === 'i1')
    expect(item?.status).toBe('resolved')
    expect(item?.entry).toEqual(winnerItem)
  })
})

// ---------------------------------------------------------------------------
// Character Builder / Character Sheet Phase 3 -- ability scores.
// ---------------------------------------------------------------------------
// Phase 1 excluded ability scores from the blueprint entirely. Phase 3 adds
// them in the narrowest way: PASSED THROUGH from the character's own record,
// resolved against nothing, interpreted by no one. These tests pin both the
// pass-through and the fact that nothing is derived from it.

describe('assembleCharacter -- ability scores', () => {
  const SCORES = { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8 }

  function selectionFor(catalogue: ReturnType<typeof fullCatalogue>) {
    return {
      species: selectionRef(catalogue.species[0]),
      class: selectionRef(catalogue.classes[0]),
      background: selectionRef(catalogue.backgrounds[0])
    }
  }

  it('carries stored ability scores through verbatim', async () => {
    const catalogue = fullCatalogue()
    getWorldContentCatalogueMock.mockResolvedValue(catalogue)
    mockEntityAndBlock(
      { id: 42, world_id: 5, title: 'Aria' },
      {
        species: selectionRef(catalogue.species[0]),
        class: selectionRef(catalogue.classes[0]),
        background: selectionRef(catalogue.backgrounds[0])
      },
      { method: 'point-buy', scores: SCORES }
    )

    const result = await assembleCharacter('5', '42')
    expect(result.available).toBe(true)
    if (!result.available) return

    expect(result.blueprint.abilityScores).toEqual({ method: 'point-buy', scores: SCORES })
  })

  it('derives NOTHING from the scores -- no modifier, save, skill, HP, or initiative appears', async () => {
    const catalogue = fullCatalogue()
    getWorldContentCatalogueMock.mockResolvedValue(catalogue)
    mockEntityAndBlock(
      { id: 42, world_id: 5, title: 'Aria' },
      {
        species: selectionRef(catalogue.species[0]),
        class: selectionRef(catalogue.classes[0]),
        background: selectionRef(catalogue.backgrounds[0])
      },
      { method: 'manual', scores: SCORES }
    )

    const result = await assembleCharacter('5', '42')
    if (!result.available) throw new Error('expected an available blueprint')

    const stored = result.blueprint.abilityScores!
    expect(Object.keys(stored).sort()).toEqual(['method', 'scores'])
    expect(JSON.stringify(stored)).not.toMatch(/modifier|save|skill|hitPoint|initiative|armorClass/i)
  })

  it('reports null for a character that has no ability_scores block -- every pre-Phase-3 character', async () => {
    const catalogue = fullCatalogue()
    getWorldContentCatalogueMock.mockResolvedValue(catalogue)
    mockEntityAndBlock({ id: 42, world_id: 5, title: 'Aria' }, {
        species: selectionRef(catalogue.species[0]),
        class: selectionRef(catalogue.classes[0]),
        background: selectionRef(catalogue.backgrounds[0])
      })

    const result = await assembleCharacter('5', '42')
    if (!result.available) throw new Error('expected an available blueprint')

    expect(result.blueprint.abilityScores).toBeNull()
  })

  it('degrades an unreadable stored record to null rather than rendering half a row', async () => {
    const catalogue = fullCatalogue()
    getWorldContentCatalogueMock.mockResolvedValue(catalogue)
    mockEntityAndBlock(
      { id: 42, world_id: 5, title: 'Aria' },
      {
        species: selectionRef(catalogue.species[0]),
        class: selectionRef(catalogue.classes[0]),
        background: selectionRef(catalogue.backgrounds[0])
      },
      { method: 'manual', scores: { str: 15, dex: 14 } }
    )

    const result = await assembleCharacter('5', '42')
    if (!result.available) throw new Error('expected an available blueprint')

    expect(result.blueprint.abilityScores).toBeNull()
    // ...and the catalogue choices are unaffected by the bad neighbour.
    expect(result.blueprint.species.status).toBe('resolved')
  })

  it('reads the remaining nine blocks in ONE Directus round trip -- resources no longer among them', async () => {
    const catalogue = fullCatalogue()
    getWorldContentCatalogueMock.mockResolvedValue(catalogue)
    mockEntityAndBlock(
      { id: 42, world_id: 5, title: 'Aria' },
      {
        species: selectionRef(catalogue.species[0]),
        class: selectionRef(catalogue.classes[0]),
        background: selectionRef(catalogue.backgrounds[0])
      },
      { method: 'manual', scores: SCORES }
    )

    await assembleCharacter('5', '42')

    const blockCalls = directusServiceRequestMock.mock.calls.filter(([path]) => path === '/items/block_instances')
    expect(blockCalls).toHaveLength(1)
    expect(blockCalls[0][1].query.filter._and[1].block_key._in).toEqual([
      'catalogue_selection', 'ability_scores', 'rules_choices', 'inventory', 'currency', 'notes', 'health', 'spellcasting', 'progression'
    ])
  })

  // PRODUCTION CACHE-COHERENCY HOTFIX
  it('reads resources through readCharacterResourcesAtomic, never through Directus', async () => {
    const catalogue = fullCatalogue()
    getWorldContentCatalogueMock.mockResolvedValue(catalogue)
    mockEntityAndBlock(
      { id: 42, world_id: 5, title: 'Aria' },
      { species: selectionRef(catalogue.species[0]), class: selectionRef(catalogue.classes[0]), background: selectionRef(catalogue.backgrounds[0]) }
    )
    readCharacterResourcesAtomicMock.mockResolvedValue({ ok: true, expended: { 'resource:rage': 1 } })

    const result = await assembleCharacter('5', '42')
    if (!result.available) throw new Error('expected an available blueprint')

    expect(result.blueprint.resources).toEqual({ expended: { 'resource:rage': 1 } })
    expect(readCharacterResourcesAtomicMock).toHaveBeenCalledWith({ worldId: '5', characterId: '42' })
  })

  it('fails assembly closed when the resources read itself fails -- never silently reports zero expenditure', async () => {
    const catalogue = fullCatalogue()
    getWorldContentCatalogueMock.mockResolvedValue(catalogue)
    mockEntityAndBlock(
      { id: 42, world_id: 5, title: 'Aria' },
      { species: selectionRef(catalogue.species[0]), class: selectionRef(catalogue.classes[0]), background: selectionRef(catalogue.backgrounds[0]) }
    )
    readCharacterResourcesAtomicMock.mockResolvedValue({ ok: false, reason: 'persistence-failure', message: 'connection lost' })

    const result = await assembleCharacter('5', '42')
    expect(result.available).toBe(false)
    if (result.available) return
    expect(result.reason).toBe('resource-persistence-unavailable')
  })
})

// ---------------------------------------------------------------------------
// Inventory -- the first V1 feature on the new architecture
// ---------------------------------------------------------------------------

describe('assembleCharacter -- inventory', () => {
  const LONGSWORD = catalogueEntry({ title: 'Longsword', slug: 'longsword', sourceBook: 'XPHB' })

  function withItems(items: any[], catalogueItems: any[] = [LONGSWORD]) {
    const catalogue = fullCatalogue({ items: catalogueItems } as any)
    getWorldContentCatalogueMock.mockResolvedValue(catalogue)
    mockEntityAndBlock(
      { id: 42, world_id: 5, title: 'Aria' },
      {
        species: selectionRef(catalogue.species[0]),
        class: selectionRef(catalogue.classes[0]),
        background: selectionRef(catalogue.backgrounds[0])
      },
      null,
      { items }
    )
    return catalogue
  }

  it('is an empty list, never null, when nothing was ever recorded', async () => {
    const catalogue = fullCatalogue()
    getWorldContentCatalogueMock.mockResolvedValue(catalogue)
    mockEntityAndBlock({ id: 42, world_id: 5, title: 'Aria' }, {
        species: selectionRef(catalogue.species[0]),
        class: selectionRef(catalogue.classes[0]),
        background: selectionRef(catalogue.backgrounds[0])
      })

    const result = await assembleCharacter('5', '42')
    expect(result.available && result.blueprint.inventory).toEqual([])
  })

  it('resolves a reference against the catalogue and takes its title from there', async () => {
    withItems([{
      instanceId: 'item-1',
      ref: { packageId: LONGSWORD.packageId, slug: 'longsword' },
      quantity: 2,
      equipped: true,
      attuned: false
    }])

    const result = await assembleCharacter('5', '42')
    const item = result.available ? result.blueprint.inventory[0] : null

    expect(item).toMatchObject({ status: 'resolved', title: 'Longsword', quantity: 2, equipped: true })
    expect(item?.entry?.sourceBook).toBe('XPHB')
  })

  // Character Purgatory item-mechanics pass. resolveInventory passes the
  // catalogue's resolved entry through verbatim (`entry: slot.entry`), so
  // whatever getWorldContentCatalogue computed -- itemMechanics included --
  // was always reaching this boundary; this test closes the gap of nothing
  // ever asserting it, mirroring `rulesFacet`'s own relay-through coverage.
  it('relays the catalogue entry\'s itemMechanics through to the resolved inventory item, unmodified', async () => {
    const weapon = catalogueEntry({ title: 'Shortsword', slug: 'shortsword-xphb', sourceBook: 'XPHB' })
    const weaponEntry = {
      ...weapon,
      itemMechanics: {
        kind: 'weapon',
        weaponCategory: 'martial',
        range: 'melee',
        properties: ['finesse', 'light'],
        masteryProperty: 'Vex',
        proficiencyGroups: ['martial', 'martial_light', 'martial_finesse_light']
      }
    }

    withItems(
      [{ instanceId: 'item-1', ref: { packageId: weapon.packageId, slug: 'shortsword-xphb' }, quantity: 1, equipped: true, attuned: false }],
      [weaponEntry]
    )

    const result = await assembleCharacter('5', '42')
    const item: any = result.available ? result.blueprint.inventory[0] : null

    expect(item?.entry?.itemMechanics).toEqual(weaponEntry.itemMechanics)
  })

  it('reflects a repin rather than a stored copy -- the title follows the catalogue', async () => {
    // The whole point of storing a reference instead of a snapshot: rename
    // the published item and every character carrying it updates.
    withItems(
      [{ instanceId: 'item-1', ref: { packageId: LONGSWORD.packageId, slug: 'longsword' }, quantity: 1, equipped: false, attuned: false }],
      [catalogueEntry({ title: 'Longsword, +1', slug: 'longsword', sourceBook: 'XDMG' })]
    )

    const result = await assembleCharacter('5', '42')
    expect(result.available && result.blueprint.inventory[0]?.title).toBe('Longsword, +1')
  })

  it('reports a reference that no longer resolves instead of dropping it', async () => {
    withItems(
      [{ instanceId: 'item-1', ref: { packageId: LONGSWORD.packageId, slug: 'gone' }, quantity: 1, equipped: false, attuned: false }],
      [LONGSWORD]
    )

    const result = await assembleCharacter('5', '42')
    const item = result.available ? result.blueprint.inventory[0] : null

    expect(item?.status).toBe('missing')
    expect(item?.title).toContain('unavailable')
    expect(item?.reason).toBeTruthy()
  })

  it('carries a custom item through with the name the player typed', async () => {
    withItems([{ instanceId: 'item-1', name: 'Letter from the duke', quantity: 1, equipped: false, attuned: false }])

    const result = await assembleCharacter('5', '42')
    expect(result.available && result.blueprint.inventory[0]).toMatchObject({
      status: 'custom',
      title: 'Letter from the duke'
    })
  })

  it('keeps custom items usable in a World with no item content bound', async () => {
    withItems([{ instanceId: 'item-1', name: 'Rope', quantity: 1, equipped: false, attuned: false }], [])

    const result = await assembleCharacter('5', '42')
    expect(result.available && result.blueprint.inventory[0]?.status).toBe('custom')
  })

  it('derives nothing -- no weight, value, capacity, or armour class appears', async () => {
    withItems([{
      instanceId: 'item-1',
      ref: { packageId: LONGSWORD.packageId, slug: 'longsword' },
      quantity: 3,
      equipped: true,
      attuned: true
    }])

    const result = await assembleCharacter('5', '42')
    const item: any = result.available ? result.blueprint.inventory[0] : {}

    for (const derived of ['weight', 'totalWeight', 'value', 'cost', 'armorClass', 'ac', 'capacity']) {
      expect(item[derived]).toBeUndefined()
    }
  })

  it('re-validates the stored block rather than trusting it', async () => {
    // One malformed row is dropped; the readable one survives.
    withItems([
      { instanceId: 'item-1', ref: { packageId: LONGSWORD.packageId, slug: 'longsword' }, quantity: 1, equipped: false, attuned: false },
      { instanceId: 'item-2', quantity: 4 }
    ])

    const result = await assembleCharacter('5', '42')
    expect(result.available && result.blueprint.inventory).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// Notes -- the second V1 feature on the new architecture
// ---------------------------------------------------------------------------

describe('assembleCharacter -- notes', () => {
  function withNotes(notesBlockData: any) {
    const catalogue = fullCatalogue()
    getWorldContentCatalogueMock.mockResolvedValue(catalogue)
    mockEntityAndBlock(
      { id: 42, world_id: 5, title: 'Aria' },
      {
        species: selectionRef(catalogue.species[0]),
        class: selectionRef(catalogue.classes[0]),
        background: selectionRef(catalogue.backgrounds[0])
      },
      null,
      null,
      notesBlockData
    )
  }

  it('is null, never an empty record, when nothing was ever recorded', async () => {
    withNotes(null)
    const result = await assembleCharacter('5', '42')
    expect(result.available && result.blueprint.notes).toBeNull()
  })

  it('survives assembly unchanged -- notes resolve against nothing', async () => {
    const stored = {
      general: 'Reminder', appearance: 'Tall', personality: 'Blunt',
      backstory: 'Port town', goals: 'Find the sword', secrets: 'Is a spy'
    }
    withNotes(stored)

    const result = await assembleCharacter('5', '42')
    expect(result.available && result.blueprint.notes).toEqual(stored)
  })

  it('re-validates the stored block rather than trusting it', async () => {
    withNotes({ general: 'ok', appearance: 42 })
    const result = await assembleCharacter('5', '42')
    expect(result.available && result.blueprint.notes).toMatchObject({ general: 'ok', appearance: '' })
  })

  it('is independent of inventory and rules choices -- reading one does not disturb another', async () => {
    const catalogue = fullCatalogue()
    getWorldContentCatalogueMock.mockResolvedValue(catalogue)
    mockEntityAndBlock(
      { id: 42, world_id: 5, title: 'Aria' },
      {
        species: selectionRef(catalogue.species[0]),
        class: selectionRef(catalogue.classes[0]),
        background: selectionRef(catalogue.backgrounds[0])
      },
      null,
      { items: [] },
      { general: 'present' }
    )

    const result = await assembleCharacter('5', '42')
    expect(result.available && result.blueprint.notes?.general).toBe('present')
    expect(result.available && result.blueprint.inventory).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Health -- the Health System's stored half
// ---------------------------------------------------------------------------

describe('assembleCharacter -- health', () => {
  function withHealth(healthBlockData: any) {
    const catalogue = fullCatalogue()
    getWorldContentCatalogueMock.mockResolvedValue(catalogue)
    mockEntityAndBlock(
      { id: 42, world_id: 5, title: 'Aria' },
      {
        species: selectionRef(catalogue.species[0]),
        class: selectionRef(catalogue.classes[0]),
        background: selectionRef(catalogue.backgrounds[0])
      },
      null,
      null,
      null,
      healthBlockData
    )
  }

  it('is null, never an empty record, when nothing was ever recorded', async () => {
    withHealth(null)
    const result = await assembleCharacter('5', '42')
    expect(result.available && result.blueprint.health).toBeNull()
  })

  it('survives assembly unchanged -- health resolves against nothing', async () => {
    const stored = { currentHp: 18, temporaryHp: 4, hitDiceSpent: 1, deathSaves: { successes: 0, failures: 1 } }
    withHealth(stored)

    const result = await assembleCharacter('5', '42')
    expect(result.available && result.blueprint.health).toEqual(stored)
  })

  it('re-validates the stored block rather than trusting it', async () => {
    withHealth({ currentHp: -5, temporaryHp: 2 })
    const result = await assembleCharacter('5', '42')
    expect(result.available && result.blueprint.health).toMatchObject({ currentHp: 0, temporaryHp: 2 })
  })

  it('is independent of notes and inventory -- reading one does not disturb another', async () => {
    const catalogue = fullCatalogue()
    getWorldContentCatalogueMock.mockResolvedValue(catalogue)
    mockEntityAndBlock(
      { id: 42, world_id: 5, title: 'Aria' },
      {
        species: selectionRef(catalogue.species[0]),
        class: selectionRef(catalogue.classes[0]),
        background: selectionRef(catalogue.backgrounds[0])
      },
      null,
      { items: [] },
      { general: 'present' },
      { currentHp: 9, temporaryHp: 0, hitDiceSpent: 0, deathSaves: { successes: 0, failures: 0 } }
    )

    const result = await assembleCharacter('5', '42')
    expect(result.available && result.blueprint.health?.currentHp).toBe(9)
    expect(result.available && result.blueprint.notes?.general).toBe('present')
    expect(result.available && result.blueprint.inventory).toEqual([])
  })

  it('carries no maximum HP field -- maximum is derived, never stored here', async () => {
    withHealth({ currentHp: 10 })
    const result = await assembleCharacter('5', '42')
    expect(result.available && result.blueprint.health).not.toHaveProperty('maxHp')
    expect(result.available && result.blueprint.health).not.toHaveProperty('maximumHp')
  })
})

// ---------------------------------------------------------------------------
// Spellcasting -- the Spellcasting System's stored half
// ---------------------------------------------------------------------------

describe('assembleCharacter -- spellcasting', () => {
  const FIREBALL = catalogueEntry({ title: 'Fireball', slug: 'fireball', sourceBook: 'XPHB' })

  function withSpellcasting(spellcastingBlockData: any, catalogueSpells: any[] = [FIREBALL]) {
    const catalogue = fullCatalogue({ spells: catalogueSpells } as any)
    getWorldContentCatalogueMock.mockResolvedValue(catalogue)
    mockEntityAndBlock(
      { id: 42, world_id: 5, title: 'Aria' },
      {
        species: selectionRef(catalogue.species[0]),
        class: selectionRef(catalogue.classes[0]),
        background: selectionRef(catalogue.backgrounds[0])
      },
      null,
      null,
      null,
      null,
      spellcastingBlockData
    )
    return catalogue
  }

  it('is an empty spell list and no expended slots when nothing was ever recorded', async () => {
    withSpellcasting(null)
    const result = await assembleCharacter('5', '42')
    expect(result.available && result.blueprint.spells).toEqual([])
    expect(result.available && result.blueprint.expendedSlots).toEqual({})
  })

  it('resolves a spell reference against the catalogue and takes its title from there', async () => {
    withSpellcasting({
      spells: [{ instanceId: 'spell-1', ref: { packageId: FIREBALL.packageId, slug: 'fireball' }, known: true, prepared: true }]
    })

    const result = await assembleCharacter('5', '42')
    const spell = result.available ? result.blueprint.spells[0] : null

    expect(spell).toMatchObject({ status: 'resolved', title: 'Fireball', known: true, prepared: true })
    expect(spell?.entry?.sourceBook).toBe('XPHB')
  })

  // Character Sheet Homebrew Spell Picker -- a Homebrew spell added through
  // the Add Spell dialog is stored as an ordinary {packageId, slug} ref,
  // exactly like a published spell (HOMEBREW_SPELL_PACKAGE_ID is just
  // another value resolveSlot's plain equality match treats the same way).
  // getWorldGameplayCatalogueWithHomebrewSpells is what puts a matching
  // entry into `catalogue.spells` in production; here the fullCatalogue
  // fixture stands in for that merged result directly, since
  // getWorldContentCatalogue itself is mocked in this file.
  it('resolves a Homebrew spell reference exactly like a published one -- authored name intact, "Homebrew" as the source label', async () => {
    const HOMEBREW_SPELL = catalogueEntry({
      packageId: 'eldra.homebrew', // mirrors HOMEBREW_SPELL_PACKAGE_ID (homebrew-spell-catalogue.ts) -- not imported here since this file fully mocks that module
      title: 'Aids 2: The Squeakquel',
      slug: 'aids-2-the-squeakquel',
      sourceBook: 'Homebrew'
    })

    withSpellcasting({
      spells: [{ instanceId: 'spell-1', ref: { packageId: HOMEBREW_SPELL.packageId, slug: 'aids-2-the-squeakquel' }, known: true, prepared: false }]
    }, [FIREBALL, HOMEBREW_SPELL])

    const result = await assembleCharacter('5', '42')
    const spell = result.available ? result.blueprint.spells[0] : null

    expect(spell).toMatchObject({ status: 'resolved', title: 'Aids 2: The Squeakquel', known: true, prepared: false })
    expect(spell?.title.startsWith('Homebrew')).toBe(false)
    expect(spell?.entry?.sourceBook).toBe('Homebrew')
  })

  it('still resolves a published spell correctly when the catalogue also contains a Homebrew entry -- published behavior unchanged', async () => {
    const HOMEBREW_SPELL = catalogueEntry({
      packageId: 'eldra.homebrew', // mirrors HOMEBREW_SPELL_PACKAGE_ID (homebrew-spell-catalogue.ts) -- not imported here since this file fully mocks that module
      title: 'Aids 2: The Squeakquel',
      slug: 'aids-2-the-squeakquel',
      sourceBook: 'Homebrew'
    })

    withSpellcasting({
      spells: [{ instanceId: 'spell-1', ref: { packageId: FIREBALL.packageId, slug: 'fireball' }, known: true, prepared: true }]
    }, [FIREBALL, HOMEBREW_SPELL])

    const result = await assembleCharacter('5', '42')
    const spell = result.available ? result.blueprint.spells[0] : null

    expect(spell).toMatchObject({ status: 'resolved', title: 'Fireball', known: true, prepared: true })
    expect(spell?.entry?.sourceBook).toBe('XPHB')
  })

  // D&D 2024 Character Rules P3.2.1 -- `resolveSpells` spreads the stored entry verbatim
  // (`{...entry, status, title, ...}`); this proves `requirementIds` is not an exception to that,
  // so a future edit to assembly cannot silently start dropping it.
  it('P3.2.1: preserves requirementIds through assembly, verbatim', async () => {
    withSpellcasting({
      spells: [{
        instanceId: 'spell-1',
        ref: { packageId: FIREBALL.packageId, slug: 'fireball' },
        known: true,
        prepared: true,
        requirementIds: ['spell-requirement.wizard-xphb.spellbook', 'spell-requirement.wizard-xphb.spell']
      }]
    })

    const result = await assembleCharacter('5', '42')
    const spell = result.available ? result.blueprint.spells[0] : null

    expect(spell?.requirementIds).toEqual(['spell-requirement.wizard-xphb.spellbook', 'spell-requirement.wizard-xphb.spell'])
  })

  it('reports a spell reference that no longer resolves instead of dropping it', async () => {
    withSpellcasting({
      spells: [{ instanceId: 'spell-1', ref: { packageId: FIREBALL.packageId, slug: 'gone' }, known: true, prepared: false }]
    }, [FIREBALL])

    const result = await assembleCharacter('5', '42')
    const spell = result.available ? result.blueprint.spells[0] : null

    expect(spell?.status).toBe('missing')
    expect(spell?.title).toContain('unavailable')
    expect(spell?.reason).toBeTruthy()
  })

  it('carries a custom (homebrew) spell through with the name the player typed', async () => {
    withSpellcasting({
      spells: [{ instanceId: 'spell-1', name: 'Bramblewood Ward', known: true, prepared: false }]
    })

    const result = await assembleCharacter('5', '42')
    expect(result.available && result.blueprint.spells[0]).toMatchObject({
      status: 'custom',
      title: 'Bramblewood Ward'
    })
  })

  it('copies expended slot counts through verbatim -- they resolve against nothing', async () => {
    withSpellcasting({ spells: [], expendedSlots: { 1: 2, 3: 1 } })
    const result = await assembleCharacter('5', '42')
    expect(result.available && result.blueprint.expendedSlots).toEqual({ 1: 2, 3: 1 })
  })

  it('derives nothing -- no ability, save DC, attack bonus, or slot maximum appears', async () => {
    withSpellcasting({
      spells: [{ instanceId: 'spell-1', ref: { packageId: FIREBALL.packageId, slug: 'fireball' }, known: true, prepared: true }]
    })

    const result = await assembleCharacter('5', '42')
    const spell: any = result.available ? result.blueprint.spells[0] : {}

    for (const derived of ['ability', 'saveDc', 'attackBonus', 'level', 'school']) {
      expect(spell[derived]).toBeUndefined()
    }
  })

  it('re-validates the stored block rather than trusting it', async () => {
    // One malformed row is dropped; the readable one survives.
    withSpellcasting({
      spells: [
        { instanceId: 'spell-1', ref: { packageId: FIREBALL.packageId, slug: 'fireball' }, known: true, prepared: false },
        { instanceId: 'spell-2', known: true }
      ]
    })

    const result = await assembleCharacter('5', '42')
    expect(result.available && result.blueprint.spells).toHaveLength(1)
  })

  // D&D 2024 Character Rules P3.1 -- CAST REGRESSION. P3.1 adds no code to this file at all; this
  // proves it. A spell that is P3.1-VALID (resolvable, with real spellMechanics, matching a real
  // requirement's pool/filter) is still exposed through `assembleCharacter`'s `blueprint.spells`
  // EXACTLY as every test above already proves for an ordinary spell -- Cast's own read path
  // (`resolveSpells`, unexported and untouched) needs no change for P3.1 to exist beside it.
  it('P3.1: a spell that the new validator would also accept remains visible to assembly/Cast, unchanged', async () => {
    const mechanics = resolveDnd5eSpellMechanics({ name: 'Fireball', source: 'XPHB', level: 3, school: 'V', classLists: ['Wizard'] })!
    const WIZARD_FIREBALL = { ...catalogueEntry({ title: 'Fireball', slug: 'fireball', sourceBook: 'XPHB' }), spellMechanics: mechanics }

    withSpellcasting({
      spells: [{ instanceId: 'spell-1', ref: { packageId: WIZARD_FIREBALL.packageId, slug: 'fireball' }, known: true, prepared: true }]
    }, [WIZARD_FIREBALL])

    const result = await assembleCharacter('5', '42')
    const spell = result.available ? result.blueprint.spells[0] : null

    // Assembly's own contract, unchanged: resolved, titled from the catalogue, flags relayed.
    expect(spell).toMatchObject({ status: 'resolved', title: 'Fireball', known: true, prepared: true })

    // And the SAME assembled entry, fed into the P3.1 validator, is independently legal -- the two
    // layers compose with no change to this file.
    const requirement: SpellRequirement = { id: 'req.test', pool: 'spell', filter: { classList: ['Wizard'] }, totalByLevel: [1] }
    const candidate = { identity: spellIdentityOf({ ref: spell!.ref }), known: spell!.known, prepared: spell!.prepared, mechanics: spell!.entry!.spellMechanics ?? null }
    const [validated] = validateSpellRequirements({ requirements: [requirement], characterLevel: 1, spellSlotLevels: [{ level: 3, max: 2, expended: 0 }], candidates: [candidate] })
    expect(validated.satisfied).toBe(true)
  })
})

// READ-VISIBILITY POLICY pass, Round F boundary review -- item 3: trace
// entities.visibility vs. character_sheets.visibility and establish which
// one controls character read access. TRACED (not assumed): every write
// site for `character_sheets.visibility` hardcodes `'world'` exactly once
// at creation (character-sheets.ts's own `createSheetForEntity`); no
// route anywhere reads it afterward for ANY purpose, access-control or
// otherwise (grepped the whole repo). `entities.visibility` is the only
// field any access decision ever reads. `fetchCharacterVisibilityRecord`
// below is built on that trace: it queries `/items/entities/:id` ONLY --
// never `/items/character_sheets` -- so `character_sheets.visibility`
// cannot influence the result even if hand-edited in the Directus admin
// into a value that contradicts its own entity. These tests prove that
// directly, using this file's own strict directusServiceRequestMock
// (throws on any path it does not recognize), rather than merely
// asserting the function's return value.
describe('fetchCharacterVisibilityRecord -- entities.visibility is authoritative, character_sheets.visibility is never consulted', () => {
  it('never queries /items/character_sheets at all -- a contradictory character_sheets row (even if one existed) could not affect the result', async () => {
    directusServiceRequestMock.mockImplementation(async (path: string) => {
      if (path === '/items/entities/42') {
        // World-VISIBLE entity, paired (hypothetically) with a PRIVATE
        // character_sheets row -- the exact "contradictory records"
        // case this review asked to be tested.
        return { data: { id: 42, world_id: 5, visibility: 'world', owner_account_id: null } }
      }
      throw new Error(`Unexpected Directus path in test (character_sheets.visibility must never be queried here): ${path}`)
    })

    const record = await fetchCharacterVisibilityRecord('5', '42')

    expect(record).toEqual({ worldId: '5', visibility: 'world', ownerAccountId: null, entityType: '' })
    // The mock would have thrown (failing this test) had anything here
    // requested /items/character_sheets -- reaching this line proves it
    // did not.
  })

  function principal(accountId: string, worldCaps: Record<string, WorldCapability[]>): Principal {
    return {
      accountId,
      accountLookupKeys: [accountId],
      platformCapabilities: new Set(),
      worldCapabilities: new Map(Object.entries(worldCaps).map(([world, caps]) => [world, new Set(caps)]))
    }
  }

  const WORLD_ID = '5'
  const OWNER_ACCOUNT_ID = 'acct-owner'

  // The contradictory-records matrix the review asked for, against the
  // four roles. Both contradictory shapes resolve IDENTICALLY to the
  // non-contradictory case, because character_sheets.visibility is
  // structurally unreachable from this function -- confirmed above, and
  // demonstrated again here per role.
  it.each([
    ['World-visible entity (private sheet is irrelevant, never read)', 'world' as const, null],
    ['Private, owned entity (world-visible sheet is irrelevant, never read)', 'private' as const, OWNER_ACCOUNT_ID]
  ])('%s -- Owner reads, another Player does not, Observer follows the entity value, GM always reads', async (_label, entityVisibility, ownerAccountId) => {
    directusServiceRequestMock.mockImplementation(async (path: string) => {
      if (path === '/items/entities/42') {
        return { data: { id: 42, world_id: Number(WORLD_ID), visibility: entityVisibility, owner_account_id: ownerAccountId } }
      }
      throw new Error(`Unexpected Directus path in test: ${path}`)
    })

    const record = await fetchCharacterVisibilityRecord(WORLD_ID, '42')
    expect(record).not.toBeNull()

    const owner = principal(OWNER_ACCOUNT_ID, { [WORLD_ID]: ['world.read', 'world.character.edit_own'] })
    const otherPlayer = principal('acct-other', { [WORLD_ID]: ['world.read', 'world.character.edit_own'] })
    const observer = principal('acct-observer', { [WORLD_ID]: ['world.read'] })
    const gm = principal('acct-gm', { [WORLD_ID]: ['world.read', 'world.character.edit_any'] })

    const ownerCanRead = mayReadRecord(owner, record!)
    const otherPlayerCanRead = mayReadRecord(otherPlayer, record!)
    const observerCanRead = mayReadRecord(observer, record!)
    const gmCanRead = mayReadRecord(gm, record!)

    expect(gmCanRead).toBe(true) // Owner/GM read-all, regardless of entityVisibility

    if (entityVisibility === 'world') {
      expect(ownerCanRead).toBe(true)
      expect(otherPlayerCanRead).toBe(true)
      expect(observerCanRead).toBe(true)
    } else {
      // private, owned by OWNER_ACCOUNT_ID
      expect(ownerCanRead).toBe(true)
      expect(otherPlayerCanRead).toBe(false)
      expect(observerCanRead).toBe(false)
    }
  })
})
