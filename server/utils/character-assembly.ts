// Character Assembly -- Phase 1.
// Bridges Character Creation V2 (server/api/worlds/[id]/characters/create-v2.post.ts)
// and the future Character Sheet V2. See this task's own OBJECTIVE:
// "Character Creation currently records only Species/Class/Background...
// This phase assembles those choices into one resolved character model."
//
// INPUT/OUTPUT (this task's own GOAL): Character choices (the persisted
// `catalogue_selection` block_instances row create-v2.post.ts already
// writes) + the World Content Catalogue (world-content-catalogue.ts) ->
// one resolved Character Blueprint. This module performs exactly that
// composition and nothing else.
//
// ---------------------------------------------------------------------------
// DESIGN DECISIONS
// ---------------------------------------------------------------------------
// 1. NO RULES, NO GAMEPLAY. This module answers exactly one question per
//    catalogue choice: "does this reference still resolve against the
//    World's CURRENT catalogue, and if so, to what entry?" It never merges,
//    derives, or computes anything beyond that single resolution.
//
//    PHASE 1 additionally excluded ability scores entirely, as that phase's
//    own NON-GOALS required. CHARACTER BUILDER / SHEET PHASE 3 lifts that
//    exclusion in the narrowest possible way: the blueprint now also carries
//    the character's STORED ability scores, passed through verbatim.
//
//    That is not a softening of the rule above, because ability scores are
//    PLAYER DATA, not mechanics -- they resolve against nothing, are read
//    from the character's own record, and nothing here interprets them. No
//    modifier, save, skill, hit point, or initiative is computed from them
//    in this module or in anything it calls; that remains exclusively the
//    Rules Engine's (app/lib/rules/**), which this module still neither
//    imports nor duplicates. What Phase 1 forbade was DERIVING gameplay from
//    scores, and that is still forbidden.
//
// 2. RE-VERIFICATION, NOT TRUST -- the persisted `catalogue_selection`
//    block is a SNAPSHOT taken at character-creation time
//    (create-v2.post.ts's own denormalized ContentCatalogueEntry objects,
//    keyed by (packageId, slug)). This module re-resolves each choice's
//    (packageId, slug) against the CURRENT catalogue rather than replaying
//    the stale snapshot verbatim -- a bound Content Pack may since have
//    been unbound, repinned, or had an entry removed. Mirrors
//    create-v2.post.ts's own "never trust a client-submitted choice at
//    face value" posture, one layer later: here it is "never trust a
//    PERSISTED choice to still be valid," for the same reason.
//
// 3. MISSING CONTENT IS REPORTED, NEVER A CRASH -- a choice that no longer
//    resolves is returned as a `missing` slot with a human-readable
//    reason, never thrown. Same "absence is legal, and must stay visible"
//    posture world-content-runtime.ts's own design decision 1 already
//    established for a broken pack binding, generalized one layer up to a
//    single choice. A slot whose OWN pack failed to load (present in
//    `catalogue.packs` with `ok:false`) reports that specifically, distinct
//    from a merely-renamed/removed entry inside a pack that loaded fine --
//    so a caller can tell "your Content Pack is broken" apart from "this
//    pick isn't offered anymore."
//
// 4. Reads `entities`/`block_instances` directly via directusServiceRequest,
//    the same boundary create-v2.post.ts's own dxFetch (entity-factory.ts)
//    already uses -- no new Directus access pattern introduced. Only the
//    fields this module actually needs are requested (id/world_id/title
//    for the entity; data only for the block), matching
//    entities/[entityId].get.ts's own scoped-fields convention.
//
// 5. No capability check on this read -- matching GET /api/worlds/:id/content,
//    GET /api/worlds/:id/catalogue, and GET /api/worlds/:id/entities/:entityId's
//    own shared precedent: reading a World's configuration/content is not
//    gated the way writing it is.

import { directusServiceRequest } from './directus'
import { isRollPerfVerbose } from './roll-perf-flag'
import { type ContentCatalogueEntry, type WorldGameplayCatalogue } from './world-content-catalogue'
import { legacyAliasKey } from './world-effective-content'
import type { EffectiveLegacyAlias } from './world-effective-content'
import { getWorldGameplayCatalogueWithHomebrewSpellsUnfiltered } from './homebrew-spell-catalogue'
import { ABILITY_SCORES_BLOCK_KEY } from './character-ability-scores'
import { RULES_CHOICES_BLOCK_KEY } from './character-rules-choices'
import { INVENTORY_BLOCK_KEY } from './character-inventory'
import { CURRENCY_BLOCK_KEY } from './character-currency'
import { CHARACTER_NOTES_BLOCK_KEY } from './character-notes'
import { CHARACTER_HEALTH_BLOCK_KEY } from './character-health'
import { CHARACTER_SPELLCASTING_BLOCK_KEY } from './character-spellcasting'
import { CHARACTER_PROGRESSION_BLOCK_KEY } from './character-progression'
import {
  normalizeStoredCharacterHealth,
  type StoredCharacterHealth
} from '../../app/lib/characters/health'
import {
  normalizeStoredSpellcasting,
  unresolvedSpellLabel,
  type AssembledSpellEntry,
  type StoredSpellEntry
} from '../../app/lib/characters/spellcasting'
import {
  normalizeStoredCharacterNotes,
  type StoredCharacterNotes
} from '../../app/lib/characters/character-notes'
import {
  normalizeStoredInventory,
  unresolvedItemLabel,
  type AssembledInventoryItem,
  type StoredInventoryItem
} from '../../app/lib/characters/inventory'
import {
  normalizeStoredCurrency,
  type StoredCharacterCurrency
} from '../../app/lib/characters/currency'
import { normalizeStoredRulesChoices, type StoredRulesChoices } from '../../app/lib/characters/rules-choices'
import { normalizeStoredAbilityScores, type StoredAbilityScores } from '../../app/lib/characters/ability-scores'
import { normalizeStoredProgression, type StoredCharacterProgression } from '../../app/lib/characters/progression'
import { normalizeStoredResources, type StoredCharacterResources } from '../../app/lib/characters/resources'
import { readCharacterResourcesAtomic } from './character-resource-atomic'
import { readCharacterHoldings } from './character-holdings-atomic'
import type { WorldContentPackResolution } from './world-content-runtime'

const CATALOGUE_SELECTION_BLOCK_KEY = 'catalogue_selection'

type StoredChoiceRef = {
  packageId?: unknown
  slug?: unknown
}

export type CharacterAssemblySlot =
  | { status: 'resolved'; entry: ContentCatalogueEntry }
  | { status: 'missing'; packageId: string; slug: string; reason: string }

// One carried item, joined to the catalogue. The stored decision (how many,
// equipped, attuned, notes) is echoed verbatim; everything ABOUT the item --
// its title, its source book, its pack -- comes from the catalogue entry it
// resolved to, so repinning a Content Pack updates every character carrying
// it rather than leaving each holding a private copy.
//
// The type itself is declared in app/lib/characters/inventory.ts, because the
// Character Sheet renders it and `app/` must never import from `server/`.
// This module produces it; the panel consumes it. Re-exported so callers
// reading assembly types find it alongside the blueprint.
export type { AssembledInventoryItem }

// Same relationship as AssembledInventoryItem above, one type down: the
// stored spellcasting decision (known/prepared) joined to the catalogue
// entry it resolved to, or an explicit 'missing'/'custom' state. Declared in
// app/lib/characters/spellcasting.ts for the identical "the Sheet renders
// it, app/ must never import from server/" reason.
export type { AssembledSpellEntry }

export type CharacterAssemblyBlueprint = {
  worldId: string
  characterId: string
  characterTitle: string
  // Visual Language Phase 2 (eldra-character-sheet-visual-language.md §1.4,
  // eldra-design-language.md §11 Style Guide "Identity Block"). Relayed
  // verbatim from the entity's own `image` field (the same Directus file
  // relation V1 and the World roster already read via their own
  // `imageUrlFor` helpers) -- resolved to a URL here, once, so every
  // consumer of this blueprint reads a plain string rather than
  // re-deriving the `/api/assets/:id` convention itself. `null` is a
  // first-class, legal state (no portrait set), never a placeholder image.
  characterImageUrl: string | null
  // Header Cleanup 1 (Play-Mode Portrait Management). Relayed verbatim
  // from the entity's own `entity_type`/`summary` fields -- needed only so
  // a Play-Mode portrait change can round-trip through the existing
  // `POST .../characters/:id/update` endpoint (the same one Build Mode's
  // portrait upload and the World roster's Edit Character form already
  // use) without corrupting either field. That endpoint requires both on
  // every request; without reading them here first, a portrait-only
  // request would silently blank the summary and could misclassify a PC
  // as an NPC (see update.post.ts's own capability-selection logic).
  characterType: string
  characterSummary: string | null
  species: CharacterAssemblySlot
  class: CharacterAssemblySlot
  // Character Progression Phase 1C -- resolved from
  // `progression.classes[0]?.subclassRef` against the World's CURRENT
  // Content Catalogue, the identical "re-verify on every read, never trust
  // the snapshot" posture every other catalogue slot already takes (design
  // decision 2). `[0]` is a deliberate, documented single-class
  // simplification: multiclassing is still deferred, so every character
  // has exactly one class entry today, and `subclassRef` is already scoped
  // PER class entry (not character-global) specifically so a future
  // multiclass phase only has to loop here, never redesign the field.
  // `status: 'missing'` (via resolveSlot's own "No Subclass was recorded"
  // reason) is the correct, legal state for every character before this
  // phase, and for any Wizard 1/2 character who has not yet reached the
  // Level 3 subclass choice -- absence here is exactly as legal as an
  // unrecorded background.
  subclass: CharacterAssemblySlot
  background: CharacterAssemblySlot
  // Character Progression Phase 1A -- which class levels this character has
  // (see app/lib/characters/progression.ts's own header for why this is an
  // array, not a bare number, even though every character today has exactly
  // one entry). NEVER null: a character created before this phase has no
  // stored progression block yet, and that absence is synthesized here into
  // exactly one entry -- this character's own already-resolved `class`
  // reference above, at level 1 -- rather than left as a genuinely-empty
  // "no class, no level" state, mirroring `totalCharacterLevel`'s own
  // "absent means level 1" reading (app/lib/characters/progression.ts) one
  // layer up. The FIRST time the Level Manager actually confirms a
  // transition, this synthesized value is what gets persisted for real
  // (server/utils/character-progression-plan.ts's own `confirmProgression`)
  // -- never before that, so a character nobody has ever leveled up stays
  // exactly as unwritten as it always was.
  progression: StoredCharacterProgression
  // Phase 3. `null` when this character has no scores recorded -- true of
  // every character created before Phase 3, and a first-class state the
  // Sheet renders rather than an error. Never derived, never defaulted to
  // a row of 10s: absent means absent.
  abilityScores: StoredAbilityScores | null
  // The player's answers to ChoiceSets their chosen content declared.
  // `null` when none were ever recorded -- true of every character created
  // before proficiency choices existed, and a first-class state (the choice
  // is simply still outstanding) rather than an error.
  //
  // Stored answers are NOT trusted to still fit their question: the bridge
  // re-checks every one against the facets that are current at read time,
  // because repinning a Content Pack can invalidate an answer that nothing
  // edited.
  rulesChoices: StoredRulesChoices | null
  // What this character carries, joined to the World's current catalogue.
  // An empty list when nothing was ever recorded -- carrying nothing is a
  // legal state, not an absent one, which is why this is [] and not null.
  inventory: AssembledInventoryItem[]
  // Free text the player wrote about this character. `null` when nothing was
  // ever recorded -- true of every character created before this feature --
  // mirroring `abilityScores`' own null-means-absent convention. Resolves
  // against nothing: unlike species/class/background/inventory, there is no
  // catalogue reference to re-join on every read.
  notes: StoredCharacterNotes | null
  // Current HP, Temporary HP, Hit Dice spent, and Death Save marks. `null`
  // when nothing was ever recorded -- true of every character created before
  // the Health System, and a first-class state (the Sheet shows "not set
  // yet"), never an error. Maximum HP is never carried here: it is derived
  // by the Rules Engine from Hit Die size (Class-granted), Constitution, and
  // level, and this blueprint's job is inputs only.
  health: StoredCharacterHealth | null
  // What this character has learned/prepared, joined to the World's current
  // spell catalogue -- the Spellcasting System's stored half. An empty list
  // when nothing was ever recorded, mirroring `inventory`'s own "carrying
  // nothing is legal" reading rather than `health`/`notes`' "never recorded"
  // null (a spell list and an inventory are both collections that start
  // empty by default; health and notes are single records that start
  // altogether absent).
  spells: AssembledSpellEntry[]
  // How many of each slot level are currently spent. Copied through
  // verbatim, exactly as `health`'s numbers are -- a slot count resolves
  // against nothing, so there is no catalogue join for it to go through.
  // `{}` (no key present) means every slot of every level is available.
  expendedSlots: Record<string, number>
  // D&D 2024 Character Rules Phase 2A.1 -- every feat this character has
  // acquired, resolved against the World's CURRENT feat catalogue, mirroring
  // `subclass`'s own "re-verify on every read, never trust the snapshot"
  // posture (design decision 2) one category over. Built from this
  // character's PERSISTED `progression.feats` PLUS any TENTATIVE
  // acquisitions a Progression Plan preview supplies (never both confirmed
  // AND tentative for the same `choiceKey` -- see `assembleCharacter`'s own
  // `tentativeFeatAcquisitions` doc comment). `[]` for every character
  // before this phase, the same "carrying nothing is legal" reading
  // `inventory`/`spells` already establish, never `null`.
  feats: CharacterAssemblyFeatSlot[]
  // D&D 2024 Character Rules Phase 2A.2 -- the player's own persisted
  // RESOURCE EXPENDITURE (how many of each acquired Resource are currently
  // spent), relayed verbatim -- mirroring `rulesChoices`'s own "structural
  // read here, registry-aware resolution downstream" split. `null` when
  // nothing was ever recorded, true of every character before this phase.
  // WHICH resources this character has actually ACQUIRED (and therefore
  // which of these keys are even meaningful) is never decided here -- that
  // is character-actor-bridge.ts's `acquiredResourceIds`, built from this
  // same blueprint's own facets/progression one layer later.
  resources: StoredCharacterResources | null
  // D&D 2024 Character Rules P8 -- what this character has, by opaque
  // package-owned denomination id. Relayed verbatim, exactly as `health`'s
  // numbers are: a currency amount resolves against nothing, so there is no
  // catalogue join for it to go through (see currency.ts's own header for
  // why `denominationId` is never interpreted here). `null` when nothing
  // was ever recorded -- true of every character created before this
  // phase, and a first-class state, never zeroed or defaulted.
  currency: StoredCharacterCurrency | null
  packs: WorldContentPackResolution[]
}

// D&D 2024 Character Rules Phase 2A.1 -- one acquired feat, joined to the
// catalogue. `choiceKey` (the progression-choice key that granted it, see
// app/lib/characters/progression.ts's own `StoredAcquiredFeat`) travels
// alongside the resolution slot because the bridge needs a stable, unique
// per-acquisition identity to build SourceInstance ids from -- two
// acquisitions of the SAME repeatable feat (Ability Score Improvement taken
// twice) resolve to the same catalogue entry but must never collide.
export type CharacterAssemblyFeatSlot = CharacterAssemblySlot & { choiceKey: string }

export type CharacterAssemblyResult =
  | { available: true; blueprint: CharacterAssemblyBlueprint }
  | { available: false; reason: 'character-not-found' }
  | { available: false; reason: 'no-catalogue-selection'; message: string }
  // PRODUCTION CACHE-COHERENCY HOTFIX -- the `resources` block's own
  // authoritative read (character-resource-atomic.ts's
  // `readCharacterResourcesAtomic`) is a REQUIRED dependency, unlike every
  // other block here which degrades to null/empty on a bad shape. A read
  // FAILURE (not "nothing persisted yet," which is its own legal `{}`
  // state) must never be papered over with an empty expended map -- that
  // would silently under-report real expenditure in exactly the direction
  // that lets a resource be double-spent, the same failure mode this whole
  // hotfix exists to close. Fails the WHOLE assembly closed rather than
  // risk that.
  | { available: false; reason: 'resource-persistence-unavailable'; message: string }

// Published-Pack Load Reduction Pass -- `assembleCharacter`'s own
// `available: true` branch, PLUS the `WorldGameplayCatalogue` it already
// fetched via `getWorldGameplayCatalogueWithHomebrewSpellsUnfiltered` to build the
// blueprint. `assembleCharacterWithCatalogue` is the only place that
// catalogue is returned -- `assembleCharacter` itself still returns plain
// `CharacterAssemblyResult`, unchanged, because its result is serialized
// verbatim over HTTP by GET /api/worlds/:id/characters/:characterId/assembly
// (see that route); leaking a whole World's resolved catalogue into that
// response would silently bloat/change a public API this task has no
// reason to touch. A caller that ALSO needs `deriveFromAssembledCharacter`
// right after (the one actual duplicate-load site the roll-path capture
// identified) calls `assembleCharacterWithCatalogue` instead and threads
// `catalogue` into that call, so the catalogue already in hand here is
// reused instead of being fetched a second time.
export type CharacterAssemblyWithCatalogueResult = CharacterAssemblyResult & {
  catalogue?: WorldGameplayCatalogue
}

function extractRef(value: unknown): StoredChoiceRef | null {
  if (!value || typeof value !== 'object') return null
  return value as StoredChoiceRef
}

// Same `/api/assets/:id` convention the World roster and Builder already
// use (see e.g. characters/index.vue's own `imageUrlFor`) -- resolved once
// here so `characterImageUrl` is a plain string or `null` for every
// consumer of this blueprint, never a Directus file id/object shape they
// would each have to re-interpret themselves.
function resolveEntityImageUrl(entity: any): string | null {
  const image = entity?.image
  if (!image) return null
  if (typeof image === 'string' || typeof image === 'number') return `/api/assets/${image}`
  if (typeof image === 'object' && image.id) return `/api/assets/${image.id}`
  return null
}

// Resolves one choice against its category's CURRENT catalogue entries --
// see design decisions 2 and 3. `label` is only ever used inside a
// human-readable `reason` string, never as a lookup key.
// `entityType` + `legacyAliases` -- Content Workspaces & Studio Phase 5/6
// (content-workspaces-and-studio.md §15.3, generalized from slug renames
// to shadowing). `legacyAliases` is `undefined` on every call this phase
// does not touch and on the entire flag-off path (world-content-catalogue.ts
// never sets it then) -- so a caller that passes nothing behaves EXACTLY
// as before this parameter existed; this is purely additive.
function resolveSlot(
  ref: StoredChoiceRef | null,
  category: readonly ContentCatalogueEntry[],
  packs: readonly WorldContentPackResolution[],
  label: string,
  entityType: string,
  legacyAliases?: Record<string, EffectiveLegacyAlias>
): CharacterAssemblySlot {
  const packageId = typeof ref?.packageId === 'string' ? ref.packageId : ''
  const slug = typeof ref?.slug === 'string' ? ref.slug : ''

  if (!packageId || !slug) {
    return { status: 'missing', packageId, slug, reason: `No ${label} was recorded for this character` }
  }

  const found = category.find((entry) => entry.packageId === packageId && entry.slug === slug)
  if (found) {
    return { status: 'resolved', entry: found }
  }

  // A reference to a now-SHADOWED legacy address (e.g. the pinned release
  // a workspace entity's baseRefs names) redirects to its effective
  // winner, which IS in `category` under its own (different) identity --
  // never fabricated, never inferred: this alias only exists when the
  // resolver itself already collapsed the two via declared evidence.
  const alias = legacyAliases?.[legacyAliasKey(entityType, packageId, slug)]
  if (alias) {
    const redirected = category.find((entry) => entry.packageId === alias.packageId && entry.slug === alias.slug)
    if (redirected) {
      return { status: 'resolved', entry: redirected }
    }
  }

  const brokenPack = packs.find((pack) => pack.packageId === packageId && !pack.ok)
  if (brokenPack) {
    return {
      status: 'missing',
      packageId,
      slug,
      reason: `The Content Pack '${packageId}' this ${label} choice depends on failed to load`
    }
  }

  return {
    status: 'missing',
    packageId,
    slug,
    reason: `'${slug}' is no longer offered by '${packageId}' in this World's current Content Catalogue`
  }
}

// Joins stored inventory to the catalogue. Reuses resolveSlot's exact
// resolution rule -- match on (packageId, slug), and treat a reference whose
// pack is broken or absent as missing rather than as an error -- so an item
// and a Species behave identically when their content goes away.
function resolveInventory(
  stored: readonly StoredInventoryItem[],
  items: readonly ContentCatalogueEntry[],
  packs: readonly WorldContentPackResolution[],
  legacyAliases?: Record<string, EffectiveLegacyAlias>
): AssembledInventoryItem[] {
  return stored.map((item) => {
    if (!item.ref) {
      return { ...item, status: 'custom', title: item.name || 'Item' }
    }

    const slot = resolveSlot(item.ref, items, packs, 'Item', 'item', legacyAliases)

    if (slot.status === 'resolved') {
      return { ...item, status: 'resolved', title: slot.entry.title, entry: slot.entry }
    }

    return {
      ...item,
      status: 'missing',
      title: unresolvedItemLabel(item.ref),
      reason: slot.reason
    }
  })
}

// Joins stored spells to the catalogue. Reuses resolveSlot's exact
// resolution rule -- match on (packageId, slug), treat a reference whose
// pack is broken or absent as missing -- exactly as resolveInventory does
// one type up, for the identical reason: a spell and an item behave
// identically when their content goes away.
function resolveSpells(
  stored: readonly StoredSpellEntry[],
  spells: readonly ContentCatalogueEntry[],
  packs: readonly WorldContentPackResolution[],
  legacyAliases?: Record<string, EffectiveLegacyAlias>
): AssembledSpellEntry[] {
  return stored.map((entry) => {
    if (!entry.ref) {
      return { ...entry, status: 'custom', title: entry.name || 'Spell' }
    }

    const slot = resolveSlot(entry.ref, spells, packs, 'Spell', 'spell', legacyAliases)

    if (slot.status === 'resolved') {
      return { ...entry, status: 'resolved', title: slot.entry.title, entry: slot.entry }
    }

    return {
      ...entry,
      status: 'missing',
      title: unresolvedSpellLabel(entry.ref),
      reason: slot.reason
    }
  })
}

// D&D 2024 Character Rules Phase 2A.1 -- the feat counterpart of
// resolveInventory/resolveSpells above: joins acquired-feat references to
// the catalogue's `feats` category, reusing resolveSlot's exact resolution
// rule (match on (packageId, slug), a broken/absent pack reports why). The
// caller supplies the COMBINED list (persisted + tentative) already merged
// -- this function performs no merging of its own, matching the "translate,
// never decide" posture every sibling resolver in this module already
// keeps.
function resolveFeats(
  acquired: readonly { featRef: { packageId: string; slug: string }; choiceKey: string }[],
  feats: readonly ContentCatalogueEntry[],
  packs: readonly WorldContentPackResolution[],
  legacyAliases?: Record<string, EffectiveLegacyAlias>
): CharacterAssemblyFeatSlot[] {
  return acquired.map(({ featRef, choiceKey }) => ({
    ...resolveSlot(featRef, feats, packs, 'Feat', 'feat', legacyAliases),
    choiceKey
  }))
}

// READ-VISIBILITY POLICY pass. A standalone, deliberately separate
// pre-check -- NOT folded into assembleCharacterWithCatalogue itself,
// because that function has eight call sites (character-actions.ts,
// character-derived.ts, character-progression-plan.ts,
// character-recovery.ts, character-resource-actions.ts, choices.put.ts,
// this module's own helpers, and the assembly route), most of them WRITE
// actions already gated by their own, different capability checks
// (world.character.edit_own/edit_any for the acting character) upstream.
// Threading a `principal` parameter through all eight to add a READ gate
// would risk interacting with authorization models this task does not
// trace or own. Used by exactly one caller today: the assembly route,
// which is the one place "check read permission before assembling
// private character data" was actually asked for.
//
// Mirrors assembleCharacterWithCatalogue's own opening entity fetch
// (same collection, same id) but requests the two additional fields the
// read-visibility policy needs and does none of the heavy resolution
// work below it -- so a denied character never triggers the catalogue
// read, block reads, or any other part of this module's real work.
export async function fetchCharacterVisibilityRecord(
  worldId: string | number,
  characterId: string | number
): Promise<{ worldId: string; visibility: unknown; ownerAccountId: string | null; entityType: string } | null> {
  let entity: any = null
  try {
    const entityRes: any = await directusServiceRequest(`/items/entities/${characterId}`, {
      method: 'GET',
      query: { fields: 'id,world_id,visibility,owner_account_id,entity_type' }
    })
    entity = entityRes?.data || null
  } catch {
    entity = null
  }

  if (!entity || String(entity.world_id) !== String(worldId)) {
    return null
  }

  return {
    worldId: String(entity.world_id),
    visibility: entity.visibility,
    ownerAccountId: entity.owner_account_id ? String(entity.owner_account_id) : null,
    entityType: String(entity.entity_type || '')
  }
}

// The canonical entry point for this module's real work. Composes one
// entity read, one block_instances read, and
// getWorldGameplayCatalogueWithHomebrewSpellsUnfiltered (itself getWorldContentCatalogue
// plus this World's Homebrew spells, additively merged -- see
// homebrew-spell-catalogue.ts) -- no other I/O. Returns the catalogue it
// fetched alongside the blueprint -- see CharacterAssemblyWithCatalogueResult's
// own header for why. `assembleCharacter` (below) is the thin public wrapper
// every pre-existing caller keeps using unchanged.
export async function assembleCharacterWithCatalogue(
  worldId: string | number,
  characterId: string | number,
  // Character Progression Phase 1C -- HYPOTHETICAL ASSEMBLY. `undefined`
  // (every caller before this phase, and every ordinary read) uses this
  // character's own PERSISTED `progression.classes[0]?.subclassRef`,
  // unchanged. Supplied only by server/utils/character-progression-plan.ts's
  // own Level 4/5 preview evaluation, to simulate "what would the character
  // look like if this TENTATIVE subclass, not yet confirmed, were selected"
  // -- so a later step's automatic consequences/choices can honestly
  // reflect a subclass the player is only PREVIEWING. `null` explicitly
  // means "no subclass, even if one happens to be persisted" (not used
  // today, reserved so a caller could preview level 1-2 with a not-yet-made
  // choice honestly absent). This NEVER mutates the persisted blueprint --
  // it only changes what THIS ONE call resolves `subclass` to.
  tentativeSubclassRef?: { packageId: string; slug: string } | null,
  // D&D 2024 Character Rules Phase 2A.1 -- the feat counterpart of
  // `tentativeSubclassRef`, generalized from "one slot" to "a list" because
  // a single preview can cross several ASI-tier levels at once (Fighter:
  // up to six). `undefined` (every caller before this phase) resolves
  // `feats` from `progression.feats` alone, unchanged. Each entry's
  // `choiceKey` MUST be one this character's real content actually declares
  // at Confirm time -- this module does not validate that (it is "PURE ON
  // PURPOSE" by the same discipline character-actor-bridge.ts's own header
  // states); server/utils/character-progression-plan.ts owns that check.
  // A tentative entry never overrides a PERSISTED one sharing the same
  // `choiceKey` in practice (a confirmed acquisition is never re-submitted
  // as tentative for a level already behind the character), but if it ever
  // did, the tentative one wins -- the same "preview reflects what you are
  // ABOUT to do" precedent `tentativeSubclassRef` already sets.
  tentativeFeatAcquisitions?: readonly { choiceKey: string; ref: { packageId: string; slug: string } }[]
): Promise<CharacterAssemblyWithCatalogueResult> {
  // A non-existent entity id is reported by Directus as a 403 (its item-
  // level permission check runs before existence is known), not a 200 with
  // an empty `data` -- so a thrown request, not just an empty result, means
  // "not found" here. Caught broadly (network errors included) for the
  // same reason: this module's whole contract is "never throws," and a
  // failed lookup is exactly as much "not found" as an empty one.
  const verbose = isRollPerfVerbose()
  const tAssembleStart = verbose ? performance.now() : 0

  let entity: any = null
  try {
    const entityRes: any = await directusServiceRequest(`/items/entities/${characterId}`, {
      method: 'GET',
      query: { fields: 'id,world_id,title,image,entity_type,summary' }
    })
    entity = entityRes?.data || null
  } catch {
    entity = null
  }
  const tAfterEntity = verbose ? performance.now() : 0

  if (!entity || String(entity.world_id) !== String(worldId)) {
    return { available: false, reason: 'character-not-found' }
  }

  // All seven remaining blocks in ONE query rather than seven round trips --
  // they differ only by block_key, and `_in` costs nothing over `_eq`.
  // `block_key` is added to `fields` because the rows now have to be told
  // apart.
  //
  // PRODUCTION CACHE-COHERENCY HOTFIX -- `resources` is deliberately NO
  // LONGER in this `_in` list. It used to be read here, through Directus's
  // REST API, like every other block -- but Directus's own response cache
  // (CACHE_ENABLED=true in production) is invalidated only as a side effect
  // of writes made through Directus's OWN API, and `resources` is the one
  // block whose writes (character-resource-atomic.ts) go straight to
  // Postgres instead, specifically to be atomic. That combination let a
  // `GET` here return a cached, pre-expenditure response for as long as
  // nothing else happened to flush Directus's cache -- proven against a
  // real production reproduction (Borc, World 4/entity 1655): a durable,
  // confirmed expenditure did not survive a hard page refresh. `resources`
  // now reads through the SAME atomic, Directus-independent path its own
  // writes already use (`readCharacterResourcesAtomic`, fetched below
  // alongside this query, never serially after it). Every OTHER block here
  // is unaffected -- none of them are written outside Directus's own API, so
  // none of them share this risk.
  const blocksPromise: Promise<any> = directusServiceRequest('/items/block_instances', {
    method: 'GET',
    query: {
      filter: {
        _and: [
          { entity_id: { _eq: Number(characterId) } },
          {
            block_key: {
              _in: [
                CATALOGUE_SELECTION_BLOCK_KEY,
                ABILITY_SCORES_BLOCK_KEY,
                RULES_CHOICES_BLOCK_KEY,
                INVENTORY_BLOCK_KEY,
                CURRENCY_BLOCK_KEY,
                CHARACTER_NOTES_BLOCK_KEY,
                CHARACTER_HEALTH_BLOCK_KEY,
                CHARACTER_SPELLCASTING_BLOCK_KEY,
                CHARACTER_PROGRESSION_BLOCK_KEY
              ]
            }
          }
        ]
      },
      limit: 9,
      fields: 'block_key,data'
    }
  })
  const resourcesReadPromise = readCharacterResourcesAtomic({ worldId, characterId })
  // Inventory and currency are written straight to Postgres by grants and
  // trades (character-holdings-atomic.ts), so they are read from Postgres too;
  // a cached Directus response must never show the pre-reward state. If that
  // read is unavailable the Directus copy below is used (same data, possibly
  // cache-stale), never an error.
  const holdingsReadPromise = readCharacterHoldings(characterId).catch(() => null)

  const [blockRes, resourcesRead, holdings] = await Promise.all([blocksPromise, resourcesReadPromise, holdingsReadPromise])
  const tAfterBlocksAndResources = verbose ? performance.now() : 0

  const blocks: any[] = Array.isArray(blockRes?.data) ? blockRes.data : []
  const findBlock = (key: string) => blocks.find((row) => row?.block_key === key) ?? null

  const block = findBlock(CATALOGUE_SELECTION_BLOCK_KEY)
  const selection = block?.data && typeof block.data === 'object' ? block.data : null

  // Re-validated on read, not trusted: a record hand-edited in the Directus
  // admin into an unreadable shape degrades to "no scores yet" rather than
  // rendering a broken row. Same posture design decision 3 takes for a
  // choice that no longer resolves.
  const abilityScores = normalizeStoredAbilityScores(findBlock(ABILITY_SCORES_BLOCK_KEY)?.data ?? null)
  const rulesChoices = normalizeStoredRulesChoices(findBlock(RULES_CHOICES_BLOCK_KEY)?.data ?? null)
  const storedInventory = holdings
    ? holdings.inventory
    : normalizeStoredInventory(findBlock(INVENTORY_BLOCK_KEY)?.data ?? null)
  const currency = holdings
    ? holdings.currency
    : normalizeStoredCurrency(findBlock(CURRENCY_BLOCK_KEY)?.data ?? null)
  const notes = normalizeStoredCharacterNotes(findBlock(CHARACTER_NOTES_BLOCK_KEY)?.data ?? null)
  const health = normalizeStoredCharacterHealth(findBlock(CHARACTER_HEALTH_BLOCK_KEY)?.data ?? null)
  const spellcasting = normalizeStoredSpellcasting(findBlock(CHARACTER_SPELLCASTING_BLOCK_KEY)?.data ?? null)
  const storedProgression = normalizeStoredProgression(findBlock(CHARACTER_PROGRESSION_BLOCK_KEY)?.data ?? null)

  // `not-found` here (despite the entity check already having passed, just
  // above) degrades to "no resources block yet" rather than failing the
  // whole assembly -- ownership was already authoritatively confirmed
  // against this SAME Postgres database a moment ago; a `not-found` from
  // this second, independent query could only mean the row was deleted in
  // the narrow window between the two reads, which leaves the character
  // failing elsewhere anyway. `persistence-unconfigured`/`persistence-
  // failure` are different: a genuine read failure, never silently
  // under-reported as "nothing spent."
  if (!resourcesRead.ok && resourcesRead.reason !== 'not-found') {
    return {
      available: false,
      reason: 'resource-persistence-unavailable',
      message: resourcesRead.message
    }
  }
  const resources = normalizeStoredResources(resourcesRead.ok ? { expended: resourcesRead.expended } : null)

  if (!selection) {
    return {
      available: false,
      reason: 'no-catalogue-selection',
      message: 'This character has no recorded Species/Class/Background choices to assemble -- it may have been created outside the catalogue-driven Character Creation flow.'
    }
  }

  // Character Sheet Homebrew Spell Picker: `catalogue.spells` here must be
  // the SAME merged (published + Homebrew) list GET /api/worlds/:id/catalogue
  // hands the Add Spell dialog's options -- otherwise a Homebrew spell
  // would appear in search but resolve as 'missing' right after it's
  // added, since resolveSpells below matches purely against this array.
  // See homebrew-spell-catalogue.ts's own header.
  //
  // READ-VISIBILITY POLICY pass (Round F boundary review) -- deliberately
  // the UNFILTERED variant, no principal available or threaded this deep
  // (see this function's own header for why). This is SAFE here, but
  // narrowly: `catalogue` itself is discarded by `assembleCharacter`'s
  // thin public wrapper and never serialized as a list to any HTTP
  // response; the one field with a visibility concept, `.spells`, is only
  // ever matched ONE-TO-ONE against THIS character's own already-
  // persisted spell refs by `resolveSpells` below (never enumerated) --
  // see that function's own definition.
  // CONFIRMED RESIDUAL EXPOSURE (documented, not fixed, per this review's
  // own scope): if this character's persisted spell/feat/item/species/
  // class/subclass/background ref happens to match a Homebrew spell
  // entity that is CURRENTLY private and not owned by/visible to this
  // caller (e.g. legitimately selected while world-visible, then later
  // marked private by its author or a GM), that spell's own title/
  // metadata still resolves and appears in THIS character's own sheet --
  // visible only to whoever can already view this one character (its
  // owner or Owner/GM, per `fetchCharacterVisibilityRecord`'s own gate).
  // This is not a list/search exposure (no other private record is
  // enumerable through it) and is scoped to Homebrew SPELLS specifically
  // -- every other catalogue category here comes from Platform Content
  // Packs (ownership-and-permissions.md §7.5), which carry no visibility/
  // ownership concept at all.
  const catalogue = await getWorldGameplayCatalogueWithHomebrewSpellsUnfiltered(worldId)
  if (verbose) {
    const tAfterCatalogue = performance.now()
    console.log(
      `[roll-perf:assembly] entity=${(tAfterEntity - tAssembleStart).toFixed(1)}ms`,
      `blocksAndResources=${(tAfterBlocksAndResources - tAfterEntity).toFixed(1)}ms`,
      `catalogue=${(tAfterCatalogue - tAfterBlocksAndResources).toFixed(1)}ms`,
      `total=${(tAfterCatalogue - tAssembleStart).toFixed(1)}ms`
    )
  }
  const classRef = extractRef(selection.class)
  const classPackageId = typeof classRef?.packageId === 'string' ? classRef.packageId : ''
  const classSlug = typeof classRef?.slug === 'string' ? classRef.slug : ''

  // Character Progression Phase 1A -- see this blueprint's own `progression`
  // field doc comment for why an absent stored record synthesizes exactly
  // one entry (this character's own recorded class, at level 1) rather than
  // staying genuinely empty. Synthesized from the RAW recorded (packageId,
  // slug) -- the same ref `class` above resolves against the catalogue --
  // deliberately independent of whether that class still resolves: a class
  // whose Content Pack has since gone missing is still a real fact about
  // this character (`class.status === 'missing'` already reports that
  // separately), not a reason to also erase its level. An empty pair means
  // no class was ever recorded at all, in which case there is nothing
  // honest to synthesize a level-bearing entry FOR, and `classes: []`
  // (totalCharacterLevel's own "no entries -> level 1" default) is the
  // correct, unforced result.
  const progression = storedProgression ?? (
    classPackageId && classSlug
      ? { classes: [{ classRef: { packageId: classPackageId, slug: classSlug }, level: 1 }], feats: [], items: [] }
      : { classes: [], feats: [], items: [] }
  )

  // Character Progression Phase 1C -- see the blueprint's own `subclass`
  // field doc comment for the `[0]` single-class simplification.
  // `tentativeSubclassRef` (when explicitly supplied, including `null`)
  // overrides the persisted `subclassRef` for THIS resolution only.
  const subclassRef = tentativeSubclassRef !== undefined
    ? tentativeSubclassRef
    : (progression.classes[0]?.subclassRef ?? null)

  // D&D 2024 Character Rules Phase 2A.1 -- CONFIRMED acquisitions first,
  // then tentative ones keyed on top (a `Map` keyed by `choiceKey` is the
  // simplest correct way to let a tentative entry win a same-key collision
  // -- see `tentativeFeatAcquisitions`'s own doc comment for why that is
  // expected to be rare-to-never in practice, not a case this needs to
  // optimize for).
  const acquiredFeatsByKey = new Map<string, { featRef: { packageId: string; slug: string }; choiceKey: string }>()
  for (const acquired of progression.feats) {
    acquiredFeatsByKey.set(acquired.choiceKey, { featRef: acquired.featRef, choiceKey: acquired.choiceKey })
  }
  for (const tentative of tentativeFeatAcquisitions ?? []) {
    acquiredFeatsByKey.set(tentative.choiceKey, { featRef: tentative.ref, choiceKey: tentative.choiceKey })
  }

  const blueprint: CharacterAssemblyBlueprint = {
    worldId: String(worldId),
    characterId: String(characterId),
    characterTitle: String(entity.title || ''),
    characterImageUrl: resolveEntityImageUrl(entity),
    characterType: String(entity.entity_type || 'pc'),
    characterSummary: entity.summary != null ? String(entity.summary) : null,
    species: resolveSlot(extractRef(selection.species), catalogue.species, catalogue.packs, 'Species', 'species', catalogue.legacyAliases),
    class: resolveSlot(classRef, catalogue.classes, catalogue.packs, 'Class', 'class', catalogue.legacyAliases),
    subclass: resolveSlot(subclassRef, catalogue.subclasses, catalogue.packs, 'Subclass', 'subclass', catalogue.legacyAliases),
    background: resolveSlot(extractRef(selection.background), catalogue.backgrounds, catalogue.packs, 'Background', 'background', catalogue.legacyAliases),
    abilityScores,
    rulesChoices,
    inventory: resolveInventory(storedInventory?.items ?? [], catalogue.items, catalogue.packs, catalogue.legacyAliases),
    notes,
    health,
    spells: resolveSpells(spellcasting?.spells ?? [], catalogue.spells, catalogue.packs, catalogue.legacyAliases),
    expendedSlots: spellcasting?.expendedSlots ?? {},
    progression,
    feats: resolveFeats([...acquiredFeatsByKey.values()], catalogue.feats, catalogue.packs, catalogue.legacyAliases),
    resources,
    currency,
    packs: catalogue.packs
  }

  return { available: true, blueprint, catalogue }
}

// Thin public wrapper -- every pre-existing caller of `assembleCharacter`
// (including GET /api/worlds/:id/characters/:characterId/assembly, which
// serializes this return value verbatim over HTTP) keeps getting exactly
// `CharacterAssemblyResult`, byte-for-byte unchanged: `catalogue` is
// destructured off and discarded here, never reaching any caller that
// didn't explicitly ask for it via `assembleCharacterWithCatalogue` above.
export async function assembleCharacter(
  worldId: string | number,
  characterId: string | number,
  tentativeSubclassRef?: { packageId: string; slug: string } | null,
  tentativeFeatAcquisitions?: readonly { choiceKey: string; ref: { packageId: string; slug: string } }[]
): Promise<CharacterAssemblyResult> {
  const result = await assembleCharacterWithCatalogue(
    worldId, characterId, tentativeSubclassRef, tentativeFeatAcquisitions
  )
  if (!result.available) return result
  const { catalogue: _catalogue, ...rest } = result
  return rest
}
