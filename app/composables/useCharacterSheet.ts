// useCharacterSheet -- Character Sheet Beautification Pass, Phase 2 (see
// .github/docs/architecture/character-sheet-beauty-pass.md §8.3, §11 Phase 2).
// The single Character Sheet data-loading entry point: sheet-v2.vue used to
// run six `useFetch` calls directly in its own script (assembly, derived,
// catalogue, actions, world entities, available encounters), three of them
// (assembly/derived/actions) sequentially -- each `await useFetch(...)`
// blocking the next from starting. This composable issues those three
// concurrently (`Promise.all`) and centralizes the other three alongside
// them, so the page consumes data instead of orchestrating its loading.
//
// Boundary preserved, same as every other Character data path this
// session's tasks have built: this calls `server/api/**` only. No new
// server logic, no Vue-side calculation -- every value either comes back
// verbatim from Character Assembly / the Rules Engine, or is the same
// `findDerivedNumber`/`findDerivedBoolean` category-based read sheet-v2.vue
// already performed inline (see characterDerivedValues.ts's own header for
// why category, never Definition ID, is the selection vocabulary).
//
// Mutations are deliberately NOT here -- see useCharacterMutations.ts. This
// file only loads and holds state; nothing in it POSTs or PUTs.

import { getCurrentInstance, type Ref } from 'vue'
import { createRefreshCoordinator, valuesEqual } from '~/lib/characters/live-sync'
import { newSyncOriginId, useCharacterLiveSync } from './useCharacterLiveSync'
import {
  applyResourceOverride,
  clearResourceOverride as clearResourceOverride_,
  mergeResourceOverrides,
  type ResourceOverrides
} from './characterResourceInteraction'
import {
  DERIVED_SHEET_REGIONS,
  findDerivedBoolean,
  findDerivedNumber,
  selectPresentedValues,
  type DerivedCharacterResponse,
  type DerivedValue,
  type DerivedCharacterView
} from '~/components/characters/characterDerivedValues'
import {
  applyDerivedRefreshFailure,
  applyDerivedRefreshSuccess,
  derivedRefreshBannerError,
  initialDerivedRefreshState,
  isDerivedInitialLoading
} from './characterDerivedRefreshLifecycle'
import type { CharacterAction } from '~/components/characters/CharacterActionsPanel.vue'
import type { RuleCategory } from '~/lib/rules/types'
import type { StoredAbilityScores } from '~/lib/characters/ability-scores'
import type { PresentationEntry } from '~/lib/content-presentation'
import { emptyCharacterNotes, type StoredCharacterNotes } from '~/lib/characters/character-notes'
import { emptyCharacterHealth, type StoredCharacterHealth } from '~/lib/characters/health'
import type { AssembledInventoryItem } from '~/lib/characters/inventory'
import {
  deriveSpellSlotLevels,
  SLOT_TABLE_BY_CASTER_TYPE,
  type AssembledSpellEntry
} from '~/lib/characters/spellcasting'

export type CatalogueEntry = {
  packageId: string
  packageVersion: string
  systemKey: string
  title: string
  slug: string
  externalId: string
  provider: string
  sourceBook?: string
  sourcePage?: string
  // Optional and nullable for the same reasons the catalogue's own field is
  // -- a pack from a system with no resolver, or an entry whose published
  // `data` could not be read. The sheet still renders identity and
  // provenance in that case; it never fails.
  presentation?: PresentationEntry | null
}

export type AssemblySlot =
  | { status: 'resolved'; entry: CatalogueEntry }
  | { status: 'missing'; packageId: string; slug: string; reason: string }

export type AssemblyBlueprint = {
  worldId: string
  characterId: string
  characterTitle: string
  // Visual Language Phase 2 -- see server/utils/character-assembly.ts's own
  // note on this field. Already resolved to a URL (or `null`, a legal "no
  // portrait set" state) by the server; this file relays it verbatim.
  characterImageUrl: string | null
  // Header Cleanup 1 -- see character-assembly.ts's own note. Relayed
  // verbatim so Play-Mode portrait changes can round-trip through the
  // existing character update endpoint without corrupting either field.
  characterType: string
  characterSummary: string | null
  species: AssemblySlot
  class: AssemblySlot
  background: AssemblySlot
  abilityScores: StoredAbilityScores | null
  inventory: AssembledInventoryItem[]
  notes: StoredCharacterNotes | null
  health: StoredCharacterHealth | null
  spells: AssembledSpellEntry[]
  expendedSlots: Record<string, number>
}

// Server-derived permission hints -- assembly.get.ts's own `permissions`
// field (character-authorization.ts's isCharacterManager/canControlCharacter),
// the same values sheet.post.ts's `permissions` already exposes to the V1
// Character Sheet page. Present on every non-thrown response regardless of
// `available` (assembly.get.ts computes it after the only early-throw path).
export type AssemblyPermissions = {
  isOwner: boolean
  canManage: boolean
  canEdit: boolean
}

export type AssemblyResponse =
  | { available: true; blueprint: AssemblyBlueprint; permissions: AssemblyPermissions }
  | { available: false; reason: string; message?: string; permissions: AssemblyPermissions }

export type CatalogueOption = {
  packageId: string
  packageVersion: string
  title: string
  slug: string
  sourceBook?: string
}

type ActionsResponse =
  | { available: true; actions: CharacterAction[] }
  | { available: false; reason: string; message?: string }

export type EncounterConditionView = {
  id: string
  conditionId: string
  label: string
  duration: number | null
  source?: string
}

export type EncounterCombatantView = {
  characterId: string
  characterTitle: string
  initiative: number
  isCurrentTurn: boolean
  conditions: EncounterConditionView[]
}

export type EncounterConditionOption = { id: string; label: string }

export type EncounterView = {
  id: string
  title: string
  status: 'active' | 'ended'
  round: number
  turnOrder: EncounterCombatantView[]
  currentCombatant: EncounterCombatantView | null
  availableConditions: EncounterConditionOption[]
}

const SECTION_LABELS: Record<'species' | 'class' | 'background', string> = {
  species: 'Species',
  class: 'Class',
  background: 'Background'
}

export async function useCharacterSheet(worldId: Ref<string>, characterId: Ref<string>) {
  // Captured before the first `await` below: after it, Vue no longer knows
  // which component this composable belongs to (see useCharacterLiveSync).
  const ownerInstance = getCurrentInstance()

  // -------------------------------------------------------------------
  // Assembly + Derived + Actions -- the three blocking fetches. Issued
  // without an intermediate `await` so all three requests fire together;
  // `Promise.all` then blocks (preserving the same SSR-complete-on-render
  // behavior sheet-v2.vue always had) until every one settles.
  // -------------------------------------------------------------------

  const assemblyTask = useFetch<AssemblyResponse>(
    () => `/api/worlds/${worldId.value}/characters/${characterId.value}/assembly`
  )
  const derivedTask = useFetch<DerivedCharacterResponse>(
    () => `/api/worlds/${worldId.value}/characters/${characterId.value}/derived`
  )
  const actionsTask = useFetch<ActionsResponse>(
    () => `/api/worlds/${worldId.value}/characters/${characterId.value}/actions`
  )

  // Item/spell options for the add forms, the Combat Resolution target
  // list, and the Encounter selector -- all `lazy` (see each one's use
  // site below for why), but still created here, before the
  // `Promise.all` below's internal `await`, alongside assemblyTask/
  // derivedTask/actionsTask. `useFetch` must be invoked while the
  // component's Nuxt instance is still active; once this function
  // crosses its own internal `await`, that instance is no longer
  // guaranteed available (Vue's `withAsyncContext` only protects the
  // outer `await useCharacterSheet(...)` in sheet-v2.vue, not awaits
  // inside this composable itself), so every `useFetch` call has to
  // happen up here, before that boundary.
  // Inventory bug-fix pass -- `pending` is now threaded through
  // (inventoryOptionsLoading, below) alongside `data`. Before this, the
  // Add Item form had no way to tell "the catalogue is still loading" (a
  // real, multi-second window for a World with a large bound pack --
  // this one's own `.output` build returns ~1.8MB of JSON for a World
  // bound to the 2024 Player's Handbook + Monster Manual, measured
  // directly) apart from "nothing is bound to this World at all": both
  // rendered the identical "No item content is bound to this World"
  // placeholder and a disabled search box, so searching during that
  // window looked exactly like a permanently broken search rather than
  // one that would succeed moments later.
  const { data: catalogue, pending: catalogueLoading } = useFetch<{ items?: CatalogueOption[]; spells?: CatalogueOption[] }>(
    () => `/api/worlds/${worldId.value}/catalogue`,
    { lazy: true }
  )
  const { data: worldEntities } = useFetch<{ data?: Array<{ id: string | number; title?: string }> }>(
    () => `/api/worlds/${worldId.value}/entities?summary=1&type=character,npc,npc_sheet,pc,player_character`,
    { lazy: true }
  )
  const { data: availableEncounters } = useFetch<Array<{ id: string | number; title: string }>>(
    () => `/api/worlds/${worldId.value}/entities?type=encounter&summary=1`,
    { default: () => [], lazy: true }
  )

  // Header Cleanup 1 (Play-Mode Portrait Management). The one existing
  // client-side capability-gating pattern in this codebase
  // (world-workspace.vue's own `canBuild`, reading `world.capabilities`
  // from this exact endpoint) -- reused verbatim rather than inventing a
  // new permission model. `world.character.edit_any` is the SAME
  // capability every write route this Sheet already calls enforces
  // server-side (health.put/recovery.post/update.post/etc.); this is only
  // a client-side hint to avoid showing an edit control a write would
  // reject, never the actual authority.
  const { data: worldCapabilitiesResponse } = useFetch<{ capabilities?: string[] }>(
    () => `/api/worlds/${worldId.value}`,
    { lazy: true }
  )
  const canEditCharacter = computed(() =>
    Array.isArray(worldCapabilitiesResponse.value?.capabilities) &&
    worldCapabilitiesResponse.value!.capabilities!.includes('world.character.edit_any')
  )

  const [
    { data: assembly, pending, error, refresh: refreshAssembly },
    { data: derivedResponse, pending: derivedPending, error: derivedError, refresh: refreshDerived },
    { data: actionsResponse, pending: actionsPending, refresh: refreshActions }
  ] = await Promise.all([assemblyTask, derivedTask, actionsTask])

  // -------------------------------------------------------------------
  // Assembly-derived state
  // -------------------------------------------------------------------

  const blueprint = computed(() => (assembly.value?.available ? assembly.value.blueprint : null))

  const notAvailableMessage = computed(() => {
    if (!assembly.value || assembly.value.available) return ''
    return assembly.value.message || 'This character has nothing for Character Sheet V2 to assemble yet.'
  })

  const errorMessage = computed(() => {
    if (!error.value) return ''
    const statusCode = (error.value as any)?.statusCode
    if (statusCode === 404) {
      return 'This character could not be found in this World.'
    }
    return 'Could not load this character. Try again shortly.'
  })

  const sections = computed(() => {
    if (!blueprint.value) return []
    const current = blueprint.value
    return (['species', 'class', 'background'] as const).map((key) => ({
      key,
      label: SECTION_LABELS[key],
      slot: current[key]
    }))
  })

  // The at-a-glance identity line. Reads a resolved slot's title, or says
  // the choice is missing -- it never falls back to a blank, because "this
  // character's Species no longer resolves" is information, not an empty
  // cell.
  const identityRows = computed(() =>
    sections.value.map((section) => ({
      key: section.key,
      label: section.label,
      value: section.slot.status === 'resolved' ? section.slot.entry.title : 'Missing',
      missing: section.slot.status !== 'resolved'
    }))
  )

  const identity = computed(() => ({
    characterTitle: blueprint.value?.characterTitle || '',
    characterImageUrl: blueprint.value?.characterImageUrl || null,
    characterType: blueprint.value?.characterType || 'pc',
    characterSummary: blueprint.value?.characterSummary ?? null,
    sections: sections.value,
    identityRows: identityRows.value
  }))

  // -------------------------------------------------------------------
  // Derived values -- fetched, never computed. See this file's header.
  //
  // REAL BROWSER DEFECT HOTFIX (D&D 2024 Character Rules Phase 2A.2) --
  // `derived` used to read directly off Nuxt's own raw `derivedResponse`,
  // which Nuxt resets to `undefined` on a genuine fetch error (confirmed
  // by direct read of node_modules/nuxt/dist/app/composables/asyncData.js,
  // not assumed) and which the server legitimately reports `available:
  // false` for on its own. Either case, on ANY refresh (not just the
  // first load -- e.g. every Resource-orb click, which calls
  // `sheet.refreshDerived()`), made `derived` go null for an instant,
  // which cascaded into every region that reads it (Abilities, Skills'
  // category rows, Health, Spellcasting summaries, ...) rendering as if
  // nothing had ever loaded. `derivedRefresh` (characterDerivedRefreshLifecycle.ts)
  // tracks the last-known-GOOD derived character SEPARATELY, replaced only
  // by a new success, never cleared by a pending refresh or a failure --
  // see that module's own header for the full reasoning, mirroring
  // characterProgressionRequestLifecycle.ts's own accepted fix one layer
  // over.
  // -------------------------------------------------------------------

  // `immediate: true` -- this watcher is also what resolves the TRUE
  // initial-load outcome (success or failure), since `derivedResponse`/
  // `derivedError` are already settled by the time this composable runs
  // (awaited via `Promise.all` above) and a non-immediate `watch` would
  // never fire for a value that never subsequently changes. Seeding
  // `derivedRefresh` with a bare `null`/no-error state and letting this
  // one callback handle BOTH the initial resolution and every later
  // refresh is simpler than computing the initial message twice.
  const derivedRefresh = ref(initialDerivedRefreshState<DerivedCharacterView>(null))

  watch([derivedResponse, derivedError], ([response, fetchError]) => {
    if (response?.available) {
      derivedRefresh.value = applyDerivedRefreshSuccess(derivedRefresh.value, response.derived)
      return
    }
    const message = fetchError
      ? ((fetchError as any)?.statusCode === 404
          ? 'This character could not be found in this World.'
          : 'Could not re-evaluate this character. Showing the last known state.')
      : (response?.message || 'Derived values are unavailable for this character.')
    derivedRefresh.value = applyDerivedRefreshFailure(derivedRefresh.value, message)
  }, { immediate: true })

  const derived = computed(() => derivedRefresh.value.current)

  // INITIAL LOAD vs. REFRESH -- true ONLY before any successful load has
  // ever completed; false during an ordinary refresh of an
  // already-rendered character, regardless of Nuxt's own raw `pending`
  // flag (which flips true on every refresh indiscriminately). This is
  // what every hard "show a loading placeholder instead of content" gate
  // below now uses INSTEAD of the raw `derivedPending` -- see
  // characterDerivedRefreshLifecycle.ts's own doc comment on
  // `isDerivedInitialLoading`.
  const derivedInitialLoading = computed(() => isDerivedInitialLoading(derivedRefresh.value, derivedPending.value))

  // The error worth showing as a VISIBLE banner alongside STILL-RENDERED
  // stale data (folded into `vitalsSaving`/`vitalsError`-style indicators
  // by the page) -- empty whenever there is nothing stale to protect
  // (the true initial-load failure, which `derivedUnavailable` below
  // already handles on its own).
  const derivedRefreshError = computed(() => derivedRefreshBannerError(derivedRefresh.value))

  // Why derived values are unavailable, when they are -- the TRUE
  // "nothing has ever loaded" case only (`derived.value === null`).
  // "No rules activated" and "the activated rules are broken" are
  // different problems with different fixes, so they are never collapsed
  // into one message.
  const derivedUnavailable = computed(() => (derived.value === null ? derivedRefresh.value.error : ''))

  // Which regions to render is a category-level decision, declared once in
  // characterDerivedValues.ts -- see the header for why category rather
  // than Definition ID is what keeps this page game-agnostic.
  const derivedRegions = computed(() =>
    DERIVED_SHEET_REGIONS
      .map((region) => ({ ...region, entries: derived.value?.byCategory?.[region.category] ?? [] }))
      .filter((region) => region.entries.length > 0)
  )

  // Read-only Health summaries -- never Current HP or Death Saves, which
  // the player edits directly (see useCharacterMutations.ts's `recovery`
  // domain and CharacterRecoveryPanel.vue's own note on why).
  const maxHp = computed(() => findDerivedNumber(derived.value?.byCategory ?? {}, 'core.health', 'value:hit_points.max'))
  const hitDiceMax = computed(() => findDerivedNumber(derived.value?.byCategory ?? {}, 'core.health', 'value:hit_points.hit_dice_max'))
  const hitDiceAvailable = computed(() => findDerivedNumber(derived.value?.byCategory ?? {}, 'core.health', 'value:hit_points.hit_dice_available'))
  const hitDieSize = computed(() => findDerivedNumber(derived.value?.byCategory ?? {}, 'core.health', 'value:hit_points.hit_die_size'))

  // Armor Class -- Phase 3 (Vitals Bar) addition. Previously only rendered
  // generically via `derivedRegions` (category 'core.defenses'); the
  // Vitals Bar needs it as a NAMED T0 value, the same
  // `findDerivedNumber(category, key)` shape every other named read here
  // already uses. `value:defenses.armor_class` is
  // packages/eldra-dnd5e-2024/definitions.json's own id for it.
  const armorClass = computed(() => findDerivedNumber(derived.value?.byCategory ?? {}, 'core.defenses', 'value:defenses.armor_class'))

  // Proficiency Bonus -- Corrective Phase 2R (folio command center). Same
  // shape as Armor Class immediately above; `value:proficiency_bonus` is
  // packages/eldra-dnd5e-2024/definitions.json's own id for the
  // `core.proficiency` category's one Value.
  const proficiencyBonus = computed(() => findDerivedNumber(derived.value?.byCategory ?? {}, 'core.proficiency', 'value:proficiency_bonus'))

  // Walking Speed -- Phase 4B-0 header wiring. Same read-only
  // `findDerivedNumber(category, key)` shape as Armor Class above;
  // `value:speed.walking` is packages/eldra-dnd5e-2024/definitions.json's
  // own id (declared under `core.proficiency`). Null when a package does
  // not declare it -- the vitals bar already renders '—' for that.
  // (Initiative has no package Value yet, so the header keeps its '—'.)
  const speed = computed(() => findDerivedNumber(derived.value?.byCategory ?? {}, 'core.proficiency', 'value:speed.walking'))

  // Header summary strip -- Phase 4B (F1). Package-authored first: every
  // Value whose Definition declares `presentation.sheet: 'summary'`, in the
  // package's own order. TEMPORARY FALLBACK: a package that declares no
  // summary presentation (today's D&D 2024 package, whose published
  // definitions are integrity-hashed and so are not edited in place) gets
  // the same named reads the header has always used -- Armor Class, Speed,
  // Proficiency Bonus -- so nothing disappears. Remove the fallback once
  // the package ships `presentation` on those Values.
  const summaryValues = computed<DerivedValue[]>(() => {
    const byCategory = derived.value?.byCategory ?? {}
    const presented = selectPresentedValues(byCategory, 'summary')
    if (presented.length) return presented
    const fallback: Array<[RuleCategory, string, NonNullable<DerivedValue['presentation']>]> = [
      ['core.defenses', 'value:defenses.armor_class', { emphasis: 'primary', format: 'number' }],
      ['core.proficiency', 'value:speed.walking', { format: 'number' }],
      ['core.proficiency', 'value:proficiency_bonus', { format: 'signed' }]
    ]
    return fallback.flatMap(([category, id, presentation]) => {
      const entry = (byCategory[category] ?? []).find((candidate) => candidate.id === id)
      return entry ? [{ ...entry, presentation: { ...presentation, sheet: 'summary' as const, ...entry.presentation } }] : []
    })
  })

  // Read-only Spellcasting summaries.
  const spellcastingIsCaster = computed(() => findDerivedBoolean(derived.value?.byCategory ?? {}, 'spellcasting', 'value:spellcasting.is_caster'))
  const spellcastingAbilityMod = computed(() => findDerivedNumber(derived.value?.byCategory ?? {}, 'spellcasting', 'value:spellcasting.ability_mod'))
  const spellcastingSaveDc = computed(() => findDerivedNumber(derived.value?.byCategory ?? {}, 'spellcasting', 'value:spellcasting.save_dc'))
  const spellcastingAttackBonus = computed(() => findDerivedNumber(derived.value?.byCategory ?? {}, 'spellcasting', 'value:spellcasting.attack_bonus'))
  const characterLevel = computed(() => findDerivedNumber(derived.value?.byCategory ?? {}, 'progression', 'value:level') ?? 1)

  // D&D 2024 Character Rules Phase 2A.2 -- GENERIC CHARACTER RESOURCES.
  // `derived.value?.resources` is already fully Rules-Engine-derived and
  // already scoped to ACQUIRED resources only (server/utils/character-
  // derived.ts).
  //
  // RESOURCE INTERACTION PERFORMANCE (real browser defect: a resource-orb
  // click visibly waited on a full `refreshDerived()` round trip before
  // the orb changed at all). `resourceExpendedOverrides` is the smallest
  // generic optimistic layer this needs -- see
  // characterResourceInteraction.ts's own header for the full reasoning
  // (why overrides cannot reuse `expendResource`/`restoreResource`'s own
  // delete-at-zero storage convention, why only `expended`/`remaining`
  // are ever overridden and never `max`). This composable owns only the
  // Vue-reactive STATE; the merge itself is the pure, directly-unit-tested
  // `mergeResourceOverrides`.
  const resourceExpendedOverrides = ref<ResourceOverrides>({})

  function setResourceOverride(resourceId: string, expended: number) {
    resourceExpendedOverrides.value = applyResourceOverride(resourceExpendedOverrides.value, resourceId, expended)
  }

  function clearResourceOverride(resourceId: string) {
    resourceExpendedOverrides.value = clearResourceOverride_(resourceExpendedOverrides.value, resourceId)
  }

  // A fresh, successful `derived` snapshot is always the newest truth --
  // any override still pending against it is either already reflected (the
  // common case: the write that set it has already landed server-side) or
  // genuinely stale (e.g. superseded by a Rest's own generic-resource
  // recovery). Either way, dropping overrides here is always safe: a
  // resource mutation still actually in flight simply re-sets its own
  // override, with the real post-write number, the moment its response
  // arrives -- self-healing, never a lost update, because this never
  // touches the PERSISTED record, only this display-only overlay.
  watch(derived, () => {
    resourceExpendedOverrides.value = {}
  })

  const characterResources = computed(() => mergeResourceOverrides(derived.value?.resources ?? [], resourceExpendedOverrides.value))

  // -------------------------------------------------------------------
  // Inventory / Notes / Health / Spellcasting -- local working copies,
  // seeded from Assembly. Held separately so a save that fails leaves the
  // player looking at what they asked for, with an error, rather than
  // silently snapping back. Mutated by useCharacterMutations.ts, which
  // receives this composable's return value and writes back into these
  // same refs.
  // -------------------------------------------------------------------

  const inventoryItems = ref<AssembledInventoryItem[]>([])
  const noteDraft = ref<StoredCharacterNotes>(emptyCharacterNotes())
  const healthDraft = ref<StoredCharacterHealth>(emptyCharacterHealth())
  const spellItems = ref<AssembledSpellEntry[]>([])
  const spellcastingExpendedSlots = ref<Record<string, number>>({})
  // Header Cleanup 1 -- same "decoupled draft ref" shape as healthDraft
  // above, so a Play-Mode portrait change updates immediately without
  // waiting on a full assembly refetch, and rolls back on failure the same
  // way every other mutation here already does.
  const characterImageUrlDraft = ref<string | null>(null)

  // Each slice is only REPLACED when its saved value actually changed. A live
  // refresh that brings back identical data leaves every ref (and therefore
  // every panel watcher and in-progress input) untouched; a real change to
  // one slice does not disturb the others.
  function assignIfChanged<T>(target: Ref<T>, next: T) {
    if (!valuesEqual(target.value, next)) target.value = next
  }

  watch(
    blueprint,
    (value) => {
      assignIfChanged(inventoryItems, [...(value?.inventory ?? [])])
      assignIfChanged(noteDraft, value?.notes ? { ...value.notes } : emptyCharacterNotes())
      assignIfChanged(healthDraft, value?.health ? { ...value.health } : emptyCharacterHealth())
      assignIfChanged(spellItems, [...(value?.spells ?? [])])
      assignIfChanged(spellcastingExpendedSlots, { ...(value?.expendedSlots ?? {}) })
      assignIfChanged(characterImageUrlDraft, value?.characterImageUrl ?? null)
    },
    { immediate: true }
  )

  const inventoryOptions = computed(() => catalogue.value?.items ?? [])
  const spellOptions = computed(() => catalogue.value?.spells ?? [])

  // Which of the three Spell Slot progression Tables applies -- the ONE
  // piece of interpretation this page performs itself; see sheet-v2.vue's
  // original SPELLCASTING header note (preserved there) for why. The
  // actual max/available ARITHMETIC now lives in
  // app/lib/characters/spellcasting.ts's `deriveSpellSlotLevels` --
  // Character Sheet Body Phase 1B.2 extracted it there so
  // server/utils/character-cast.ts's authoritative Cast command can derive
  // the IDENTICAL numbers this display already trusts, rather than a
  // second, independently-drifting copy of this loop.
  const slotLevels = computed(() => {
    const byCategory = derived.value?.byCategory ?? {}
    // A2 WORKSTREAM 4 -- `third` added; see server/utils/character-spell-acquisition.ts's own
    // identical note.
    const casterType = (['full', 'half', 'pact', 'third'] as const).find((type) =>
      findDerivedBoolean(byCategory, 'spellcasting', `value:spellcasting.caster_type.${type}`)
    ) ?? null

    const tableRows = casterType
      ? derived.value?.tables?.find((entry) => entry.id === SLOT_TABLE_BY_CASTER_TYPE[casterType])?.rows
      : undefined

    return deriveSpellSlotLevels({
      casterType,
      tableRows,
      characterLevel: characterLevel.value,
      expendedSlots: spellcastingExpendedSlots.value
    })
  })

  // -------------------------------------------------------------------
  // Actions -- fetched, never computed. Read-only: see
  // CharacterActionsPanel.vue's own header.
  // -------------------------------------------------------------------

  const actions = computed(() => (actionsResponse.value?.available ? actionsResponse.value.actions : []))

  const actionsUnavailableMessage = computed(() => {
    const response = actionsResponse.value
    if (!response || response.available) return ''
    return response.message || ''
  })

  // Combat Resolution's target list reuses GET .../entities, the same
  // World-character roster the Characters list page already fetches
  // (`lazy`, declared above, for the same reason `catalogue` is).
  const combatTargetOptions = computed(() =>
    (worldEntities.value?.data ?? [])
      .filter((entity) => String(entity.id) !== characterId.value)
      .map((entity) => ({ id: String(entity.id), title: entity.title || `Character ${entity.id}` }))
  )

  // -------------------------------------------------------------------
  // Encounter + Conditions -- see server/utils/encounter-view.ts /
  // encounter-actions.ts. Grouped as `reactive()` objects (rather than a
  // flat pile of refs) so CharacterEncounterPanel.vue / Character-
  // ConditionsPanel.vue each receive one clean, focused prop instead of
  // a dozen individually-named ones.
  // -------------------------------------------------------------------

  const selectedEncounterId = ref('')
  const encounterView = ref<EncounterView | null>(null)
  const encounterPending = ref(false)
  const encounterError = ref('')

  const isInSelectedEncounter = computed(() =>
    encounterView.value?.turnOrder.some((c) => c.characterId === characterId.value) ?? false
  )

  async function loadEncounterView() {
    if (!selectedEncounterId.value) {
      encounterView.value = null
      return
    }

    encounterPending.value = true
    encounterError.value = ''

    try {
      const result = await $fetch<{ available: true; encounter: EncounterView } | { available: false }>(
        `/api/worlds/${worldId.value}/encounters/${selectedEncounterId.value}`
      )
      encounterView.value = result.available ? result.encounter : null
    } catch (fetchError: any) {
      encounterError.value = fetchError?.data?.statusMessage || fetchError?.statusMessage || 'Could not load this encounter'
    } finally {
      encounterPending.value = false
    }
  }

  watch(selectedEncounterId, loadEncounterView)

  const myCombatant = computed(() =>
    encounterView.value?.turnOrder.find((c) => c.characterId === characterId.value) ?? null
  )

  const encounter = reactive({
    available: availableEncounters,
    selectedId: selectedEncounterId,
    view: encounterView,
    pending: encounterPending,
    error: encounterError,
    isInSelected: isInSelectedEncounter,
    refresh: loadEncounterView
  })

  const conditions = reactive({
    myCombatant,
    mine: computed(() => myCombatant.value?.conditions ?? []),
    available: computed(() => encounterView.value?.availableConditions ?? [])
  })

  // -------------------------------------------------------------------

  // -----------------------------------------------------------------------
  // Live sync -- see app/composables/useCharacterLiveSync.ts and
  // app/lib/characters/live-sync.ts. A saved change made elsewhere (another
  // view, another tab, another account) arrives as a hint; this view re-reads
  // the three authoritative sources and applies them TOGETHER in one tick so
  // a half-updated sheet (e.g. HP restored but resources not) is never
  // painted. Reads that overlapped one of this view's own writes are
  // discarded and re-run (the coordinator), so an old response can never put
  // an old value back.
  // -----------------------------------------------------------------------
  const accessLost = ref(false)
  const syncOriginId = import.meta.client ? newSyncOriginId() : ''
  let dataReadAt = Date.now() - (import.meta.client ? 30_000 : 0)

  async function fetchSnapshot() {
    const base = `/api/worlds/${worldId.value}/characters/${characterId.value}`
    const [nextAssembly, nextDerived, nextActions] = await Promise.all([
      $fetch<AssemblyResponse>(`${base}/assembly`, { cache: 'no-store' }),
      $fetch<DerivedCharacterResponse>(`${base}/derived`, { cache: 'no-store' }),
      $fetch<ActionsResponse>(`${base}/actions`, { cache: 'no-store' })
    ])
    return { nextAssembly, nextDerived, nextActions }
  }

  function applySnapshot(snapshot: Awaited<ReturnType<typeof fetchSnapshot>>) {
    accessLost.value = false
    assembly.value = snapshot.nextAssembly
    derivedResponse.value = snapshot.nextDerived
    actionsResponse.value = snapshot.nextActions
    dataReadAt = Date.now()
  }

  // Access was removed (ownership/membership/visibility changed, character
  // deleted): drop everything this view was showing for the character.
  function clearInaccessibleData() {
    accessLost.value = true
    const message = 'You no longer have access to this character.'
    assembly.value = {
      available: false,
      reason: 'access-lost',
      message,
      permissions: { isOwner: false, canManage: false, canEdit: false }
    }
    derivedResponse.value = { available: false, reason: 'access-lost', message }
    actionsResponse.value = { available: false, reason: 'access-lost', message }
    derivedRefresh.value = applyDerivedRefreshFailure(initialDerivedRefreshState<DerivedCharacterView>(null), message)
    resourceExpendedOverrides.value = {}
    encounterView.value = null
  }

  function isAccessError(error: unknown): boolean {
    const code = (error as { statusCode?: number, status?: number })?.statusCode ?? (error as { status?: number })?.status
    return code === 401 || code === 403 || code === 404
  }

  const syncCoordinator = createRefreshCoordinator({
    fetchState: fetchSnapshot,
    apply: applySnapshot,
    onError: (error) => { if (isAccessError(error)) clearInaccessibleData() }
  })

  // After a Recovery action that also changes derived values (rests, hit
  // dice): read derived first, then replace health and derived together.
  async function applyRecoveryResult(health: StoredCharacterHealth) {
    let nextDerived: DerivedCharacterResponse | null = null
    try {
      nextDerived = await $fetch<DerivedCharacterResponse>(
        `/api/worlds/${worldId.value}/characters/${characterId.value}/derived`,
        { cache: 'no-store' }
      )
    } catch {
      // Keep the last known derived state; the health result is still valid.
    }
    healthDraft.value = health
    if (nextDerived) derivedResponse.value = nextDerived
  }

  const sync = {
    originId: syncOriginId,
    // Headers every character write from this view must carry so its own echo
    // can be recognised (and skipped) when the event comes back.
    headers: (): Record<string, string> => (syncOriginId ? { 'x-eldra-sync-origin': syncOriginId } : {}),
    beginLocalWrite: () => syncCoordinator.beginLocalWrite(),
    // Authoritative re-read now (used after a write answered 409 or merged
    // someone else's change into ours).
    refresh: () => syncCoordinator.requestRefreshNow()
  }

  useCharacterLiveSync(worldId, characterId, {
    originId: syncOriginId,
    coordinator: syncCoordinator,
    dataReadAt: () => dataReadAt,
    instance: ownerInstance,
    onAccessLost: clearInaccessibleData,
    onConditionsChanged: () => { if (selectedEncounterId.value) void loadEncounterView() }
  })


  async function refresh() {
    await Promise.all([refreshAssembly(), refreshDerived(), refreshActions()])
  }

  return {
    assembly,
    blueprint,
    notAvailableMessage,
    errorMessage,
    pending,
    error,
    identity,
    derived,
    derivedPending,
    derivedInitialLoading,
    derivedRefreshError,
    derivedUnavailable,
    derivedRegions,
    // Exposed on its own (Character Sheet Header Cleanup 2.1), alongside
    // the existing combined `refresh` -- see useCharacterMutations.ts's
    // `recovery.apply`, which refreshes ONLY this after a Recovery action
    // that can change `value:hit_points.hit_dice_available` (a value this
    // composable computes from `derived`, not from `healthDraft`), without
    // also re-fetching `assembly`/`actions`, which never change from a
    // Recovery action.
    refreshDerived,
    maxHp,
    hitDiceMax,
    hitDiceAvailable,
    hitDieSize,
    armorClass,
    proficiencyBonus,
    speed,
    summaryValues,
    characterLevel,
    spellcastingIsCaster,
    spellcastingAbilityMod,
    spellcastingSaveDc,
    spellcastingAttackBonus,
    inventoryItems,
    inventoryOptions,
    // Inventory bug-fix pass -- same `pending` ref for both forms, since
    // both options lists come off the identical lazy catalogue fetch.
    catalogueOptionsLoading: catalogueLoading,
    noteDraft,
    healthDraft,
    characterImageUrlDraft,
    canEditCharacter,
    spellItems,
    spellOptions,
    spellcastingExpendedSlots,
    slotLevels,
    characterResources,
    setResourceOverride,
    clearResourceOverride,
    actions,
    actionsPending,
    actionsUnavailableMessage,
    combatTargetOptions,
    encounter,
    conditions,
    refresh,
    applyRecoveryResult,
    sync,
    accessLost
  }
}

export type CharacterSheet = Awaited<ReturnType<typeof useCharacterSheet>>
