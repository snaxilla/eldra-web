// The Map inspector's read-only Character summary: a pure PROJECTION of the
// canonical Character Assembly and the Rules Engine's derived values.
//
// It computes nothing and stores nothing. Every number is a value the active
// Rules Package already produced (or the character's own saved state), and
// every label is the package's own. A fact the package does not declare is
// simply absent -- never defaulted, never derived here. That includes passive
// scores: the active package declares no passive-sense Value, so none is shown.
//
// Deliberately NOT included (the summary is quick reference, and this is what
// the server sends to every reader of the character): notes, inventory,
// spell lists, relationships, rolls, and anything editable.
import {
  ABILITIES_CATEGORY,
  SAVES_CATEGORY,
  SKILLS_CATEGORY,
  findDerivedNumber,
  formatDerivedValue,
  groupDerivedValues,
  selectPresentedValues,
  type DerivedCharacterView,
  type DerivedValue
} from '../../components/characters/characterDerivedValues'

export type MapSummaryStat = { key: string; label: string; value: string }
export type MapSummaryAbility = { key: string; label: string; score: string; modifier: string }
export type MapSummaryProficiency = { key: string; label: string; value: string; proficient: boolean }
export type MapSummaryResource = { id: string; label: string; remaining: number; max: number }

export type CharacterMapSummary = {
  characterId: string
  name: string
  imageUrl: string | null
  identity: { level: number | null; className: string | null; subclassName: string | null; speciesName: string | null }
  // Saved current state + derived maximum. Any part may be null.
  health: { current: number | null; max: number | null; temp: number | null } | null
  stats: MapSummaryStat[]
  abilities: MapSummaryAbility[]
  saves: MapSummaryProficiency[]
  senses: MapSummaryStat[]
  skills: MapSummaryProficiency[]
  resources: MapSummaryResource[]
  // When the rules half is missing, the summary still carries identity and the
  // saved health; this says why the rest is absent.
  rules: { available: true } | { available: false; reason: string; message: string }
}

type Slot = { status: string; entry?: { title?: string } } | null | undefined

export type MapSummaryBlueprint = {
  characterId: string
  characterTitle: string
  characterImageUrl: string | null
  species: Slot
  class: Slot
  subclass?: Slot
  health: { currentHp: number; temporaryHp: number } | null
}

export type MapSummaryDerived = Pick<DerivedCharacterView, 'byCategory' | 'resources'>

const slotTitle = (slot: Slot): string | null =>
  slot && slot.status === 'resolved' && slot.entry?.title ? String(slot.entry.title) : null

const numberText = (entry: DerivedValue | undefined | null): string | null =>
  entry && typeof entry.value === 'number' ? formatDerivedValue(entry) : null

// The header strip the full sheet uses: package-authored `summary` values
// first, else the same three named reads the sheet header falls back to.
function headlineStats(byCategory: MapSummaryDerived['byCategory']): DerivedValue[] {
  const presented = selectPresentedValues(byCategory, 'summary')
  if (presented.length) return presented
  const find = (category: keyof typeof byCategory, id: string) => (byCategory[category] ?? []).find((entry) => entry.id === id)
  return [
    find('core.defenses', 'value:defenses.armor_class'),
    find('core.proficiency', 'value:speed.walking'),
    find('core.proficiency', 'value:proficiency_bonus')
  ].filter((entry): entry is DerivedValue => Boolean(entry))
}

export function projectCharacterMapSummary(
  blueprint: MapSummaryBlueprint,
  derived: MapSummaryDerived | null,
  rulesUnavailable: { reason: string; message: string } | null = null
): CharacterMapSummary {
  const byCategory = derived?.byCategory ?? {}
  const health = derived
    ? {
        current: findDerivedNumber(byCategory, 'core.health', 'value:hit_points.current'),
        max: findDerivedNumber(byCategory, 'core.health', 'value:hit_points.max'),
        temp: findDerivedNumber(byCategory, 'core.health', 'value:hit_points.temp')
      }
    // Without the rules half the saved record is still honest; the maximum is not.
    : blueprint.health
      ? { current: blueprint.health.currentHp, max: null, temp: blueprint.health.temporaryHp }
      : null

  const stats: MapSummaryStat[] = headlineStats(byCategory)
    .map((entry) => ({ key: entry.id, label: entry.label ?? entry.id, value: numberText(entry) ?? '' }))
    .filter((stat) => stat.value !== '')

  const abilities: MapSummaryAbility[] = groupDerivedValues(byCategory[ABILITIES_CATEGORY] ?? [])
    .map((group) => {
      const score = group.primary && typeof group.primary.value === 'number' ? formatDerivedValue(group.primary) : null
      const modifier = group.numbers.find((entry) => entry !== group.primary)
      return { key: group.key, label: group.label, score: score ?? '', modifier: numberText(modifier) ?? '' }
    })
    .filter((ability) => ability.score !== '' || ability.modifier !== '')

  const proficiencies = (category: typeof SAVES_CATEGORY) => groupDerivedValues(byCategory[category] ?? [])
    .map((group) => ({
      key: group.key,
      label: group.label,
      value: numberText(group.numbers[0]) ?? '',
      proficient: group.flags.some((flag) => flag.value === true)
    }))
    .filter((row) => row.value !== '')

  const senses: MapSummaryStat[] = (byCategory['core.proficiency'] ?? [])
    .filter((entry) => entry.id.startsWith('value:sense.') && typeof entry.value === 'number' && entry.value > 0)
    .map((entry) => ({ key: entry.id, label: entry.label ?? entry.id, value: String(entry.value) }))

  return {
    characterId: blueprint.characterId,
    name: blueprint.characterTitle,
    imageUrl: blueprint.characterImageUrl ?? null,
    identity: {
      level: findDerivedNumber(byCategory, 'progression', 'value:level'),
      className: slotTitle(blueprint.class),
      subclassName: slotTitle(blueprint.subclass),
      speciesName: slotTitle(blueprint.species)
    },
    health,
    stats,
    abilities,
    saves: proficiencies(SAVES_CATEGORY),
    senses,
    // Quick reference lists only the skills the character is trained in.
    skills: proficiencies(SKILLS_CATEGORY).filter((row) => row.proficient),
    resources: (derived?.resources ?? [])
      .filter((resource) => resource.max > 0)
      .map((resource) => ({ id: resource.id, label: resource.label ?? resource.id, remaining: resource.remaining, max: resource.max })),
    rules: derived ? { available: true } : { available: false, reason: rulesUnavailable?.reason ?? 'unavailable', message: rulesUnavailable?.message ?? 'Rules details are not available for this character.' }
  }
}
