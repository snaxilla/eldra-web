// D&D 5e Content Presentation Resolver -- Character Builder / Character
// Sheet Phase 2.
//
// Turns the RAW 5etools JSON a Content Pack stores
// (`ContentPublicationCandidate.data`, which content-pack-5etools-adapter.ts
// sets to the importer's untouched `raw`) into the presentation-ready models
// of ./types.ts.
//
// This module is the ONLY place in the character surfaces that knows a
// 5etools field name exists. Neither app/pages/.../create-v2.vue (Builder)
// nor .../sheet-v2.vue (Sheet) nor ContentPresentationPanel.vue ever sees
// `hd`, `startingProficiencies`, `creatureTypes`, `_versions`, or a
// `{@skill Athletics|XPHB}` tag -- they receive `description`, `facts`, and
// `sections` and render them generically. All translation belongs here.
//
// PURE: no I/O, no Directus, no filesystem, no framework. It reads the bytes
// a bound Content Pack actually published and nothing else -- it must never
// reach back into /opt/eldra/datasets, which does not exist in the runtime
// container and would make presentation depend on the publisher's host.
//
// ---------------------------------------------------------------------------
// MEASURED AGAINST THE REAL XPHB CONTENT PACK
// ---------------------------------------------------------------------------
// Every field read below was verified against the actual XPHB rows the
// published pack contains (10 species, 12 classes, 16 backgrounds). Two
// absences are real, and are REPORTED rather than invented or silently
// dropped:
//
//   1. DESCRIPTIONS. All 10 species / 12 classes / 16 backgrounds carry
//      `hasFluff: true`; the descriptive prose lives in a SEPARATE file
//      family (fluff-races.json, fluff-backgrounds.json,
//      class/fluff-class-*.json). As of
//      server/utils/content-sources/dnd5e/5etools-dataset.ts's
//      `loadDatasetEntriesWithFluff` (Content Presentation Resolver fluff
//      join follow-up), the provider joins that prose onto each row as
//      `.fluff` BEFORE publication, the same way `loadMonsterDatasetEntries`
//      already does for monsters -- so a freshly published pack carries it.
//
//      `readDescription` below reads that `.fluff` join (present or absent)
//      -- this file needed exactly one change to consume it correctly:
//      class fluff's `{type:'section', name:<className>, entries:[...]}`
//      wrapper is excluded from `flattenEntries`' name+entries label-join
//      branch (see that function's own comment), because a class's fluff
//      name duplicates its own card heading rather than labelling a fact.
//      Species and background fluff needed no such change.
//
//      A pack published BEFORE the join existed still has no `.fluff` on its
//      rows -- `readDescription` reports the absence exactly as before, and
//      a republish is what picks up the join, not a resolver or Builder/Sheet
//      change (see the fluff-join task's own POST-DEPLOY note).
//
//   2. CLASS FEATURE TEXT. `classFeatures` holds REFERENCE strings
//      ("Fighting Style|Fighter|XPHB|1"); the prose lives in sibling
//      `classFeature[]` arrays in the same files, which
//      getCollectionKeys('classes') -- ['class'] -- never extracts. Feature
//      NAMES and LEVELS are present and genuinely useful (a player can read
//      the whole progression), so those are surfaced and the missing prose
//      is noted.
//
// LANGUAGES are a different case and NOT a gap: 0 of 10 species and 0 of 16
// backgrounds carry `languageProficiencies`, because the 2024 rules moved
// languages off both onto the character. An absent field is simply not
// rendered and earns no note -- nothing is missing. The field IS read, so a
// 2014-era pack (SRD 5.1, where it is populated) renders it correctly.

import type {
  PresentationEntry,
  PresentationFact,
  PresentationImage,
  PresentationKind,
  PresentationSection
} from './types'
import { DND5E_2024_CURRENCY_DENOMINATION } from '../content-rules/dnd5e-2024'

// ---------------------------------------------------------------------------
// CURRENCY -- CINEMATIC CREATOR REFINEMENT (Milestone B1.1) -- EQUIPMENT
// ---------------------------------------------------------------------------
// The real reported bug: the Builder's own equipment-bundle summaries showed raw amounts next
// to the raw denomination STRING itself ("1500 (currency: currency:xphb.copper)") --
// infrastructure-grade, never intended as player-facing text. `app/lib/characters/currency.ts`'s
// own header names this exact module (the D&D-specific PRESENTATION layer, never the generic,
// denomination-opaque currency store) as where a real conversion belongs. The standard 5e gp/sp/
// cp breakdown (1 gp = 10 sp = 100 cp), applied ONLY to the ONE real denomination this package
// ever grants (DND5E_2024_CURRENCY_DENOMINATION) -- never a generic currency converter, and
// never invented for a denomination this function does not recognize (the caller falls back to
// the existing honest-but-raw text for anything else).
//
// Lives here, not in content-rules/dnd5e-2024.ts, because that file's own corpus-purity test
// (character-actor-bridge.test.ts's own "contains no expressions, no formulas" structural check,
// scanning everything after its first `export const`) would read this function's own division/
// modulo arithmetic as Rules Engine expression syntax leaking into content authoring -- this is
// presentation code, not a facet declaration, and belongs in the module that already owns every
// other D&D 2024 presentation-vocabulary mapping.
export function formatDnd5eCopperAmount(copper: number): string {
  if (!Number.isFinite(copper) || copper <= 0) return '0 cp'
  const gp = Math.floor(copper / 100)
  const sp = Math.floor((copper % 100) / 10)
  const cp = copper % 10
  const parts: string[] = []
  if (gp > 0) parts.push(`${gp} gp`)
  if (sp > 0) parts.push(`${sp} sp`)
  if (cp > 0) parts.push(`${cp} cp`)
  return parts.join(' ') || '0 cp'
}

// The display units the D&D 2024 package presents its ONE stored currency in. The stored
// balance stays a single total of the base denomination (copper, DND5E_2024_CURRENCY_DENOMINATION);
// these are whole-number multiples of it (1 gp = 10 sp = 100 cp), applied only for presentation
// and for turning "200 gp" typed into a grant/trade into that stored total. Listed largest first.
export const DND5E_2024_CURRENCY_UNITS: readonly { unit: string, label: string, factor: number }[] = [
  { unit: 'gp', label: 'Gold', factor: 100 },
  { unit: 'sp', label: 'Silver', factor: 10 },
  { unit: 'cp', label: 'Copper', factor: 1 }
]

// Re-exported so a caller never needs to import BOTH modules to tell whether this formatter
// recognizes a given denomination id.
export { DND5E_2024_CURRENCY_DENOMINATION }

// ---------------------------------------------------------------------------
// 5etools text normalization
// ---------------------------------------------------------------------------
// Published text is dense with markup: {@sense Darkvision|XPHB},
// {@item Book|XPHB|Book (prayers)}, {@filter Light|items|property=light}.
//
// A tag's display text is its FIRST pipe-segment, EXCEPT for the reference
// tags below, where a THIRD segment (present only when the author wanted
// different wording) overrides it -- `{@item Arrow|XPHB|20 Arrows}` must
// read "20 Arrows", while `{@feat Magic Initiate|XPHB}` reads "Magic
// Initiate" and must not read "XPHB".
//
// `@filter` is deliberately NOT in this set even though it looks like one:
// its trailing segments are a filter specification, not wording, so
// `{@filter Light|items|type=martial weapon|property=light}` reads "Light".
// Treating it as an override tag renders "property=light" to the player --
// which is exactly what happens on the Monk's and Rogue's weapon
// proficiencies, the only two rows in XPHB that use it.
//
// This repeats a cleaner that already exists in ~7 other files
// (app/lib/importers/5etools-feats.ts, server/api/worlds/[id]/entities/[entityId].get.ts
// and siblings) in two mutually inconsistent forms. It is deliberately NOT
// consolidated here: those are working, deployed code paths in other
// subsystems, and unifying them is a cross-cutting refactor this task has no
// mandate for (CLAUDE.md: do not clean up unrelated duplication
// opportunistically). Recorded as pre-existing debt.
const DISPLAY_OVERRIDE_TAGS = new Set([
  'item', 'spell', 'creature', 'class', 'race', 'skill', 'sense', 'condition',
  'variantrule', 'feat', 'action', 'book', 'classfeature', 'subclassfeature',
  'hazard', 'reward', 'deity', 'language', 'optfeature', 'background'
])

export function cleanText(value: unknown): string {
  let text = String(value ?? '')

  // Resolve {@tag ...} repeatedly so nested tags collapse fully.
  for (let pass = 0; pass < 4 && text.includes('{@'); pass++) {
    text = text.replace(/\{@(\w+)\s+([^{}]*?)\}/g, (_match, tag: string, body: string) => {
      const parts = body.split('|')
      const head = (parts[0] ?? '').trim()

      if (DISPLAY_OVERRIDE_TAGS.has(String(tag).toLowerCase()) && parts.length > 2) {
        const tail = (parts[parts.length - 1] ?? '').trim()
        return tail || head
      }

      return head
    })
  }

  return text
    .replace(/\{@[^}]*\}/g, '')
    .replace(/\{\{[^}]*\}\}/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

// 5etools `entries` are a recursive mix of strings, {type:'entries'},
// {type:'list'}, and {type:'item'}. Flattened to plain paragraphs -- this
// layer renders prose, not a nested document tree, and a player reading a
// species trait does not need the document structure preserved.
//
// Exported (Character Actions System addition) so app/lib/content-actions/
// can reuse this exact, already-tested flattening logic for weapon/spell/
// species-trait description text rather than re-implementing it -- the
// "reuse existing primitives" this module's own header already establishes
// for `cleanText`.
export function flattenEntries(value: unknown, out: string[] = []): string[] {
  if (value === null || value === undefined) return out

  if (typeof value === 'string' || typeof value === 'number') {
    const text = cleanText(value)
    if (text) out.push(text)
    return out
  }

  if (Array.isArray(value)) {
    for (const item of value) flattenEntries(item, out)
    return out
  }

  if (typeof value !== 'object') return out

  const node = value as Record<string, unknown>

  // {type:'item', name:'Skill Proficiencies:', entry:'...'} -- the shape 2024
  // backgrounds use for their printed summary list. The name is a label for
  // the body, so the two are joined rather than emitted as two paragraphs.
  //
  // {type:'section', name:'Fighter', entries:[...]} is a DIFFERENT thing
  // wearing the same {name, entries} shape, and must NOT take this branch --
  // measured against every XPHB and PHB class fluff row (fluff-class-*.json's
  // `classFluff`), the wrapper's `name` is always the class's own name, not a
  // label for its body. Joining it here would both prefix every class
  // description with a redundant "Fighter: " (the name is already the card's
  // own heading) and collapse every paragraph into one string, losing the
  // paragraph breaks a description needs. `type: 'section'` is 5etools' own
  // marker for exactly this "whole-document top-level wrapper" case, so it is
  // excluded here and falls through to a plain flatten of `entries` instead.
  // Species and background fluff rows never carry a name at this level
  // (verified: 0 of 10 XPHB raceFluff, 0 of 16 XPHB backgroundFluff), so this
  // exclusion changes nothing for them -- it exists for classes.
  if (node.name && (node.entry || node.entries) && node.type !== 'section') {
    const label = cleanText(node.name).replace(/:\s*$/, '')
    const body = flattenEntries(node.entry ?? node.entries, []).join(' ')
    if (label && body) out.push(`${label}: ${body}`)
    else if (body) out.push(body)
    return out
  }

  // CHARACTER CREATOR V3 content-flow repair -- `{type:'table', colLabels, rows}` was silently
  // dropped entirely: it has none of `entries`/`entry`/`items`, so it fell straight through to the
  // no-op below. Measured against the real XPHB Elf's own "Elven Lineage" trait: the three
  // paragraphs of prose this already rendered ("Choose a lineage from the Elven Lineages table...")
  // never actually included that table, so a player saw every rule EXCEPT the one piece of real,
  // already-published content that tells Drow, High Elf, and Wood Elf apart -- the per-lineage
  // Level 1/3/5 benefits. This reads only what the table already contains: the row's own first
  // cell as a name, each remaining column paired with its own printed header (the same label:body
  // join the rest of this function already uses), never a computed or invented value. A cell may
  // itself be a nested 5etools node (a tag string is the common case; a richer shape degrades to
  // whatever flattenEntries already produces for it, never an error).
  if (node.type === 'table' && Array.isArray(node.rows)) {
    const colLabels = (Array.isArray(node.colLabels) ? node.colLabels : []).map((label) => cleanText(label))
    for (const row of node.rows as unknown[]) {
      if (!Array.isArray(row) || !row.length) continue
      const rowName = flattenEntries(row[0], []).join(' ')
      const cells = row.slice(1).map((cell, index) => {
        const cellText = flattenEntries(cell, []).join(' ')
        const header = colLabels[index + 1]
        return header && cellText ? `${header}: ${cellText}` : cellText
      }).filter(Boolean)
      const line = [rowName, ...cells].filter(Boolean).join(' — ')
      if (line) out.push(line)
    }
    return out
  }

  flattenEntries(node.entries ?? node.entry ?? node.items, out)
  return out
}

// ---------------------------------------------------------------------------
// SPELL MECHANICS TEXT -- relocated here, not duplicated
// ---------------------------------------------------------------------------
// Originally local to app/lib/spell-mechanics/dnd5e.ts, moved HERE (and
// re-exported to that module, which already imports `cleanText`/
// `flattenEntries` from this same file) because this file cannot import
// FROM spell-mechanics/dnd5e.ts without creating a circular import --
// that module already depends on this one. `resolveSpell` below (CINEMATIC
// CREATOR REFINEMENT, Milestone B1.1 -- SPELL DISCOVERY) is the first
// presentation-layer caller; `app/lib/spell-mechanics/dnd5e.ts`'s own
// `resolveDnd5eSpellMechanics` is the original and remains the other.
// Pure text formatting only -- no rule, no mechanic, exactly like every
// other vocabulary map in this file.

export const SPELL_SCHOOL_LABELS: Record<string, string> = {
  A: 'Abjuration', C: 'Conjuration', D: 'Divination', E: 'Enchantment',
  V: 'Evocation', I: 'Illusion', N: 'Necromancy', T: 'Transmutation'
}

const CASTING_TIME_UNIT_LABELS: Record<string, string> = {
  action: 'Action', bonus: 'Bonus Action', reaction: 'Reaction',
  minute: 'Minute', hour: 'Hour'
}

export function describeSpellRange(range: unknown): string | undefined {
  if (!range || typeof range !== 'object') return undefined
  const node = range as Record<string, unknown>
  if (node.type !== 'point') return 'Special'

  const distance = node.distance as Record<string, unknown> | undefined
  if (!distance) return undefined

  if (distance.type === 'self') return 'Self'
  if (distance.type === 'touch') return 'Touch'
  if (distance.type === 'feet' && typeof distance.amount === 'number') return `${distance.amount} ft.`
  return undefined
}

export function describeSpellCastingTime(time: unknown): string | undefined {
  const first = Array.isArray(time) ? (time[0] as Record<string, unknown> | undefined) : undefined
  if (!first) return undefined

  const unitLabel = CASTING_TIME_UNIT_LABELS[String(first.unit)] ?? cleanText(first.unit)
  const number = typeof first.number === 'number' ? first.number : 1
  const label = number > 1 ? `${number} ${unitLabel}s` : unitLabel
  const condition = typeof first.condition === 'string' ? cleanText(first.condition) : ''

  return condition ? `${label} (${condition})` : label
}

export function describeSpellComponents(components: unknown): string | undefined {
  if (!components || typeof components !== 'object') return undefined
  const node = components as Record<string, unknown>
  const parts: string[] = []
  if (node.v) parts.push('V')
  if (node.s) parts.push('S')
  if (node.m) {
    const material = typeof node.m === 'string' ? node.m : (node.m as Record<string, unknown>)?.text
    parts.push(typeof material === 'string' && material ? `M (${cleanText(material)})` : 'M')
  }
  return parts.length ? parts.join(', ') : undefined
}

// 5etools' own duration shapes are a small closed set
// ('instant'|'timed'|'permanent'|'special'|...); this restates only the
// SHAPE, never the game-specific meaning of what a duration DOES.
export function describeSpellDuration(duration: unknown): string | undefined {
  const first = Array.isArray(duration) ? (duration[0] as Record<string, unknown> | undefined) : undefined
  if (!first) return undefined

  if (first.type === 'instant') return 'Instantaneous'
  if (first.type === 'permanent') return 'Until dispelled'
  if (first.type === 'special') return 'Special'

  if (first.type === 'timed') {
    const timed = first.duration as Record<string, unknown> | undefined
    const amount = typeof timed?.amount === 'number' ? timed.amount : undefined
    const unit = typeof timed?.type === 'string' ? timed.type : ''
    if (amount === undefined || !unit) return undefined
    const unitLabel = amount > 1 ? `${unit}s` : unit
    return `${amount} ${unitLabel}`
  }

  return undefined
}

// Concentration lives on the DURATION entry, never top-level and never
// under `meta`.
export function isSpellConcentration(duration: unknown): boolean {
  if (!Array.isArray(duration)) return false
  return duration.some((entry) => entry && typeof entry === 'object' && (entry as Record<string, unknown>).concentration === true)
}

function isSpellRitual(raw: Record<string, unknown>): boolean {
  return raw.meta != null && typeof raw.meta === 'object' && (raw.meta as Record<string, unknown>).ritual === true
}

// ---------------------------------------------------------------------------
// Spell
// ---------------------------------------------------------------------------
// CINEMATIC CREATOR REFINEMENT (Milestone B1.1) -- SPELL DISCOVERY. Previously MISSING entirely:
// `PresentationKind` had no 'spell' member, so `resolveDnd5ePresentation('spell', data)` (the
// server already calls it with exactly that kind -- PRESENTATION_KIND_BY_CATEGORY,
// world-content-catalogue.ts) silently fell through to `resolveBackground`, producing a
// nonsense/empty presentation for every spell in every World's catalogue. This is the real
// resolver: level/school/casting time/range/duration/components as `facts` (the same reader a
// player needs before picking a spell, never invented -- every field is `undefined`, not
// fabricated, when the real data does not have it), the book's own effect text as `description`,
// and higher-level scaling text (when published) as a `sections` entry.
function resolveSpell(raw: Record<string, unknown>): PresentationEntry {
  const level = typeof raw.level === 'number' ? raw.level : 0
  const school = SPELL_SCHOOL_LABELS[String(raw.school)]
  const ritual = isSpellRitual(raw)
  const concentration = isSpellConcentration(raw.duration)

  const levelLabel = level === 0 ? 'Cantrip' : `Level ${level}`
  const schoolLabel = [school, ritual ? '(ritual)' : ''].filter(Boolean).join(' ')

  const description = flattenEntries(raw.entries)
  const higherLevel = flattenEntries((raw.entriesHigherLevel as unknown[] | undefined) ?? [])

  const sections: PresentationSection[] = []
  if (higherLevel.length) sections.push({ title: 'At Higher Levels', paragraphs: higherLevel })

  const notes: string[] = []
  if (!description.length) notes.push(NO_DESCRIPTION_NOTE)

  return {
    kind: 'spell',
    name: cleanText(raw.name),
    sourceBook: raw.source ? String(raw.source) : undefined,
    sourcePage: raw.page != null ? String(raw.page) : undefined,
    description,
    facts: compactFacts([
      fact('Level', levelLabel),
      fact('School', schoolLabel || school),
      fact('Casting Time', describeSpellCastingTime(raw.time)),
      fact('Range', describeSpellRange(raw.range)),
      fact('Duration', concentration && describeSpellDuration(raw.duration) ? `Concentration, ${describeSpellDuration(raw.duration)}` : describeSpellDuration(raw.duration)),
      fact('Components', describeSpellComponents(raw.components))
    ]),
    sections,
    notes
  }
}

// ---------------------------------------------------------------------------
// Vocabulary -- 5etools codes to the words a player reads
// ---------------------------------------------------------------------------
// Every map below is a RENAMING, never a derivation: 'M' is displayed as
// 'Medium' and 'cha' as 'Charisma'. No entry encodes a rule.

const SIZE_LABELS: Record<string, string> = {
  T: 'Tiny', S: 'Small', M: 'Medium', L: 'Large', H: 'Huge', G: 'Gargantuan'
}

const ABILITY_LABELS: Record<string, string> = {
  str: 'Strength', dex: 'Dexterity', con: 'Constitution',
  int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma'
}

// 5etools feat categories, as printed in the 2024 book.
const FEAT_CATEGORY_LABELS: Record<string, string> = {
  O: 'Origin', G: 'General', FS: 'Fighting Style', EB: 'Epic Boon'
}

function titleCase(value: string): string {
  return String(value || '')
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

function abilityLabel(code: string): string {
  return ABILITY_LABELS[String(code).toLowerCase()] ?? titleCase(code)
}

// 5etools' own class `primaryAbility` shape: [{str:true},{dex:true}] ->
// "Strength or Dexterity" (a choice between); [{str:true, dex:true}] ->
// "Strength and Dexterity" (both required). This RESTATES the printed
// grouping; it picks nothing. Exported (Species/Class Context Content pass)
// so app/lib/importers/5etools-classes.ts's own class_core.primary_ability
// block field is built from this SAME logic instead of a second,
// independent reimplementation -- that duplicate's own generic object
// fallback (JSON.stringify) is what previously made this exact field the
// one real, reproduced case of a Class description showing raw JSON.
export function describeClassPrimaryAbility(primaryAbility: unknown): string {
  return asArray(primaryAbility)
    .map((group) => {
      // A bare ability code ("str"), rather than the usual {str:true} grouping
      // object -- not a real published XPHB shape (every measured class uses
      // the object form), but handled directly rather than let it reach
      // Object.keys() on a string primitive (which enumerates character
      // indices, not ability codes).
      if (typeof group === 'string') return abilityLabel(group)

      return Object.keys((group as Record<string, unknown>) || {})
        .filter((key) => (group as Record<string, unknown>)[key])
        .map(abilityLabel)
        .join(' and ')
    })
    .filter(Boolean)
    .join(' or ')
}

// Exported for app/lib/content-actions/ -- see flattenEntries' own note.
export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

// 5etools writes a granted-or-chosen proficiency set as one of four shapes,
// all of which appear in the real XPHB rows:
//   {insight: true, religion: true}                    -- granted outright
//   {choose: {from: [...], count: 2}}                  -- pick N of a list
//   {any: 1}                                           -- pick N of anything
//   {anyFromCategory: {category: ['O'], count: 1}}     -- pick N of a category
// All four become one readable phrase. Nothing is resolved, applied, or
// counted against a character -- this states the offer, exactly as printed.
function describeProficiencyGroup(group: unknown): string {
  if (!group || typeof group !== 'object' || Array.isArray(group)) return ''

  const node = group as Record<string, unknown>
  const parts: string[] = []
  const granted: string[] = []

  for (const [key, raw] of Object.entries(node)) {
    if (raw === false || raw === undefined || raw === null) continue

    if (key === 'choose') {
      const choose = raw as Record<string, unknown>
      const from = asArray(choose.from).map((option) => cleanText(String(option)) || titleCase(String(option)))
      const count = typeof choose.count === 'number' ? choose.count : 1
      if (from.length) {
        parts.push(`Choose ${count} of ${from.map(titleCase).join(', ')}`)
      }
      continue
    }

    if (key === 'anyFromCategory') {
      const spec = raw as Record<string, unknown>
      const count = typeof spec.count === 'number' ? spec.count : 1
      const categories = asArray(spec.category)
        .map((code) => FEAT_CATEGORY_LABELS[String(code)] ?? titleCase(String(code)))
        .filter(Boolean)
      parts.push(categories.length ? `Choose ${count} ${categories.join(' or ')}` : `Choose ${count}`)
      continue
    }

    if (/^any/i.test(key)) {
      const count = typeof raw === 'number' ? raw : 1
      const noun = titleCase(key.replace(/^any/i, '')).trim()
      parts.push(noun ? `Choose any ${count} ${noun}` : `Choose any ${count}`)
      continue
    }

    // A named key is a proficiency granted outright. `key` may itself carry
    // a source suffix ("magic initiate; cleric|xphb").
    granted.push(titleCase(cleanText(String(key).split('|')[0] ?? key)))
  }

  if (granted.length) parts.unshift(granted.join(', '))
  return parts.filter(Boolean).join('; ')
}

// Exported for app/lib/content-actions/ -- Background actions read a
// character's granted Origin Feat through this exact helper, see
// flattenEntries' own note on why reuse rather than a second copy.
export function describeProficiencyGroups(value: unknown): string {
  return asArray(value)
    .map(describeProficiencyGroup)
    .filter(Boolean)
    .join('; ')
}

// A mixed array of bare codes ("simple") and prose entries carrying markup
// or a {full/proficiency} wrapper -- both appear in XPHB class rows.
function describeCodeOrProseList(value: unknown): string {
  return asArray(value)
    .map((entry) => {
      if (typeof entry === 'string') {
        // A bare code has no spaces or markup; prose does.
        return /[\s{]/.test(entry) ? cleanText(entry) : titleCase(entry)
      }
      if (entry && typeof entry === 'object') {
        const node = entry as Record<string, unknown>
        return cleanText(node.full ?? node.proficiency ?? '')
      }
      return ''
    })
    .filter(Boolean)
    .join(', ')
}

// Character Creator V3 -- Feature Option presentation. A "feature option"
// is a single named choice inside a larger species trait or class feature
// (a Draconic Ancestry color, a Warlock invocation) -- see
// app/lib/importers/5etools-feature-options.ts for how these candidates are
// built. Deliberately generic: this resolver reads only `entries` (the
// option's own description, exactly like resolveSpell reads a spell's) and
// an optional `facts` array the importer may attach for small structured
// facts (e.g. "Damage Type: Acid") -- it has no Dragonborn- or
// Warlock-specific branch, so a future option of either kind needs no
// change here.
function resolveOption(raw: Record<string, unknown>): PresentationEntry {
  const description = flattenEntries(raw.entries)

  const rawFacts = Array.isArray(raw.facts) ? raw.facts as Array<{ label?: unknown, value?: unknown }> : []
  // CHARACTER CREATOR V3 -- COMPLETE OPTION-DESCRIPTION COVERAGE. cleanText on both sides, not
  // String(): a fact value a species importer pulls straight from a 5etools table cell (e.g. a
  // future column holding a `{@spell ...}` tag) must never leak raw markup just because it took
  // the `facts` path instead of `entries`.
  const facts = compactFacts(rawFacts.map((item) => fact(cleanText(item?.label), cleanText(item?.value))))

  const notes: string[] = []
  if (!description.length) notes.push(NO_DESCRIPTION_NOTE)

  return {
    kind: 'option',
    name: cleanText(raw.name),
    sourceBook: raw.source ? String(raw.source) : undefined,
    sourcePage: raw.page != null ? String(raw.page) : undefined,
    description,
    facts,
    sections: [],
    notes
  }
}

// ---------------------------------------------------------------------------
// Item -- Character Sheet Inventory pass
// ---------------------------------------------------------------------------
// Mirrors resolveSpell above exactly: a bound pack's `entries` field IS the
// item's own effect text (Potion of Healing's "You regain 2d4 + 2 Hit
// Points..." lives directly in `raw.entries`, the same place a spell's
// effect text does -- confirmed against the real XDMG dataset entry, not
// assumed) -- never a separate fluff-file join the way Species/Background
// split lore from mechanics. `flattenEntries`/`cleanText` are the SAME
// normalization every other kind here already uses, so an item never gets
// a second, divergent text cleaner (this resolver does not reimplement
// app/lib/importers/5etools-items.ts's own `textify`, which additionally
// never strips `{@tag}` markup the way `cleanText` does).
//
// `facts` is deliberately small: Rarity/Value/Weight are plain restatements
// with no coded vocabulary to get wrong. A general item `type` code
// (`P`, `RG`, `WD`, `$A`, ...) is NOT mapped to a label here -- 5etools'
// own type-code table is large and only partially verified this pass, and
// a wrong/missing mapping would be exactly the kind of invented fact this
// module's own header forbids. Weapon/armor specifics (damage, AC,
// properties, mastery) are deliberately NOT restated here either -- they
// already have their own, better-typed resolvers
// (app/lib/item-mechanics, this item's rulesFacet.collectionFields) that
// read the SAME raw record with a correctly-typed result; this resolver's
// only job is the generic description/rarity/value/weight every item kind
// shares, consistent with "no surface consumes them yet" never being an
// excuse to under-model a shared shape.
//
// Character Sheet item images pass -- `image` now IS resolved, via the
// SAME `readImage` helper Species/Background/Class already use, reading
// the SAME `.fluff.images[0].href` shape. Previously item entries never
// carried a `.fluff` join at all: `server/utils/content-sources/dnd5e/
// 5etools-dataset.ts`'s `FLUFF_JOIN_DATASET_KEYS` only listed
// species/classes/backgrounds, even though the real dataset's own
// `fluff-items.json` (948 rows) has real image references for ordinary
// items -- verified directly against Shortsword, Leather Armor (XPHB),
// and Potion of Healing (XDMG), each with a populated `images` array in
// the identical shape `readImage` already parses. That file is fixed
// alongside this one: `items` is now a FluffJoinDatasetKey, so a NEWLY
// PUBLISHED pack's item rows carry `.fluff` the same way
// species/class/background rows always have. A pack published BEFORE
// that fix (every pack bound to a World today) has no `.fluff` on its
// item rows and therefore resolves no image here -- `readImage` already
// returns `null` for that case, the same "absence is legal" behavior
// Species/Background have always had for a pre-join pack.
function resolveItem(raw: Record<string, unknown>): PresentationEntry {
  const description = flattenEntries(raw.entries)

  const rarity = typeof raw.rarity === 'string' ? raw.rarity.trim().toLowerCase() : ''
  const rarityLabel = rarity && rarity !== 'none' ? titleCase(rarity) : ''

  const value = typeof raw.value === 'number' && raw.value > 0 ? formatDnd5eCopperAmount(raw.value) : ''
  const weight = typeof raw.weight === 'number' && raw.weight > 0 ? `${raw.weight} lb.` : ''

  const notes: string[] = []
  if (!description.length) notes.push(NO_DESCRIPTION_NOTE)

  return {
    kind: 'item',
    name: cleanText(raw.name),
    sourceBook: raw.source ? String(raw.source) : undefined,
    sourcePage: raw.page != null ? String(raw.page) : undefined,
    description,
    facts: compactFacts([
      fact('Rarity', rarityLabel),
      fact('Value', value),
      fact('Weight', weight)
    ]),
    sections: [],
    notes,
    image: readImage(raw)
  }
}

function fact(label: string, value: string | null | undefined): PresentationFact | null {
  const text = String(value ?? '').trim()
  return text ? { label, value: text } : null
}

function compactFacts(candidates: Array<PresentationFact | null>): PresentationFact[] {
  return candidates.filter((entry): entry is PresentationFact => entry !== null)
}

const NO_DESCRIPTION_NOTE =
  'This Content Pack does not publish descriptive text for this entry. Only what the pack actually contains is shown.'

// The `fluff` join a pack MAY carry -- see this file's MEASURED AGAINST note
// 1. Today no species/class/background pack publishes one, so this returns
// [] and the caller adds NO_DESCRIPTION_NOTE. It is read here rather than
// left for later so that a future publisher-side fluff join needs no change
// on this side at all: the same `.fluff` property the monster dataset loader
// already attaches is understood the day it appears.
function readDescription(raw: Record<string, unknown>): string[] {
  const fluff = raw.fluff as Record<string, unknown> | undefined
  const direct = flattenEntries(fluff?.entries)
  if (direct.length) return direct

  // Some packs may inline description text without a fluff wrapper.
  return flattenEntries(raw.description ?? raw.fluffEntries)
}

// CONTENT PRESENTATION REPAIR (B1) -- artwork. Same `.fluff` join
// readDescription already reads, this time its `images` array -- 5etools'
// own fluff shape (measured against the real XPHB Dwarf/raceFluff row):
// `images: [{type:'image', href:{type:'internal', path:'races/XPHB/
// Dwarf.webp'}, credit:'...', width, height}]`. Mirrors the 5etools monster
// importer's own `getRemoteMonsterImageUrl` (app/lib/importers/
// 5etools-monsters.ts) path-for-path -- same `/api/5etools-img/` route,
// same internal-vs-url branch -- so this resolver needs no new serving
// mechanism, only this one reader. Builds a URL string only; never touches
// the filesystem (this module must stay pure -- see file header).
function readImage(raw: Record<string, unknown>): PresentationImage | null {
  const fluff = raw.fluff as Record<string, unknown> | undefined
  const images = asArray(fluff?.images)
  const first = images[0] as Record<string, unknown> | undefined
  const href = first?.href as Record<string, unknown> | undefined
  if (!href) return null

  let url = ''
  if (typeof href.url === 'string' && href.url.trim()) {
    url = href.url.trim()
  } else if (href.type === 'internal' && typeof href.path === 'string' && href.path.trim()) {
    url = `/api/5etools-img/${href.path.trim().replace(/^\/+/, '')}`
  }
  if (!url) return null

  const width = typeof first?.width === 'number' ? first.width : undefined
  const height = typeof first?.height === 'number' ? first.height : undefined
  const credit = typeof first?.credit === 'string' && first.credit.trim() ? first.credit.trim() : undefined

  return { url, ...(credit ? { credit } : {}), ...(width ? { width } : {}), ...(height ? { height } : {}) }
}

// Named prose blocks ({type:'entries', name, entries}) become sections.
// Anonymous or empty blocks are skipped rather than rendered headless.
//
// Exported for app/lib/content-actions/ -- a Species' traits (Breath Weapon,
// Darkvision, ...) are exactly these named blocks, and Actions surfaces the
// SAME extraction the Species content card already renders rather than a
// second reading of `entries`. See flattenEntries' own note.
export function sectionsFromEntries(value: unknown): PresentationSection[] {
  const sections: PresentationSection[] = []

  for (const entry of asArray(value)) {
    const node = entry as Record<string, unknown>
    const title = cleanText(node?.name)
    const paragraphs = flattenEntries(node?.entries ?? node?.entry)
    if (title && paragraphs.length) sections.push({ title, paragraphs })
  }

  return sections
}

// ---------------------------------------------------------------------------
// Species
// ---------------------------------------------------------------------------

// 5etools records a species' sub-options ("lineages", "legacies",
// "ancestries" -- the book uses a different word per species) in `_versions`,
// in two forms that both occur in XPHB:
//   {name: 'Elf; Drow Lineage'}                                   -- literal
//   {_abstract: {name: 'Dragonborn ({{color}})'},
//    _implementations: [{_variables: {color: 'Black'}}, ...]}     -- templated
// Both are reduced to the distinguishing part of the name, with the parent
// species' own name stripped off the front. This LISTS what a player may
// choose between; it selects nothing and applies nothing.
function readVariantNames(raw: Record<string, unknown>): string[] {
  const speciesName = cleanText(raw.name)
  const names: string[] = []

  for (const version of asArray(raw._versions)) {
    const node = version as Record<string, unknown>

    if (typeof node?.name === 'string') {
      names.push(node.name)
      continue
    }

    const abstract = node?._abstract as Record<string, unknown> | undefined
    const template = typeof abstract?.name === 'string' ? abstract.name : ''
    if (!template) continue

    for (const implementation of asArray(node._implementations)) {
      const variables = (implementation as Record<string, unknown>)?._variables as Record<string, unknown> | undefined
      if (!variables) continue
      const resolved = template.replace(/\{\{(\w+)\}\}/g, (match, key: string) =>
        variables[key] !== undefined ? String(variables[key]) : match
      )
      if (!resolved.includes('{{')) names.push(resolved)
    }
  }

  return names
    .map((name) => {
      const trimmed = name.replace(/^\s*/, '')
      const withoutParent = speciesName && trimmed.startsWith(speciesName)
        ? trimmed.slice(speciesName.length).replace(/^[;\s]+/, '')
        : trimmed
      return cleanText(withoutParent).replace(/^\((.*)\)$/, '$1').trim()
    })
    .filter(Boolean)
}

function resolveSpecies(raw: Record<string, unknown>): PresentationEntry {
  const sizeLabel = asArray(raw.size)
    .map((code) => SIZE_LABELS[String(code)] ?? String(code))
    .join(' or ')

  // `sizeEntry` carries the book's own fuller wording ("Medium (about 4-5
  // feet tall)") when present; the code list is the fallback.
  const sizeDetail = flattenEntries((raw.sizeEntry as Record<string, unknown>)?.entries).join(' ')

  // `speed` is a plain number on every measured XPHB species, but 5etools
  // also allows {walk, fly, swim, climb, burrow}. Both are RESTATED; neither
  // is turned into movement mechanics.
  let speedLabel = ''
  if (typeof raw.speed === 'number') {
    speedLabel = `${raw.speed} ft.`
  } else if (raw.speed && typeof raw.speed === 'object') {
    speedLabel = Object.entries(raw.speed as Record<string, unknown>)
      .filter(([, value]) => typeof value === 'number' || value === true)
      .map(([mode, value]) => `${titleCase(mode)}${typeof value === 'number' ? ` ${value} ft.` : ''}`)
      .join(', ')
  }

  const senses: string[] = []
  if (typeof raw.darkvision === 'number') senses.push(`Darkvision ${raw.darkvision} ft.`)
  if (typeof raw.blindsight === 'number') senses.push(`Blindsight ${raw.blindsight} ft.`)
  if (typeof raw.truesight === 'number') senses.push(`Truesight ${raw.truesight} ft.`)
  if (typeof raw.tremorsense === 'number') senses.push(`Tremorsense ${raw.tremorsense} ft.`)

  const resistances = asArray(raw.resist)
    .map((entry) => (typeof entry === 'string' ? titleCase(entry) : cleanText((entry as Record<string, unknown>)?.resist)))
    .filter(Boolean)

  const description = readDescription(raw)

  // A species' `entries` ARE its traits -- each a named block with its own
  // prose. This is the richest thing a published species carries.
  const sections = sectionsFromEntries(raw.entries)

  const notes: string[] = []
  if (!description.length) notes.push(NO_DESCRIPTION_NOTE)

  return {
    kind: 'species',
    name: cleanText(raw.name),
    sourceBook: raw.source ? String(raw.source) : undefined,
    sourcePage: raw.page != null ? String(raw.page) : undefined,
    description,
    facts: compactFacts([
      fact('Creature Type', asArray(raw.creatureTypes).map((type) => titleCase(String(type))).join(', ')),
      fact('Size', sizeDetail || sizeLabel),
      fact('Speed', speedLabel),
      fact('Senses', senses.join(', ')),
      fact('Resistances', resistances.join(', ')),
      fact('Variants', readVariantNames(raw).join(', ')),
      fact('Skill Proficiencies', describeProficiencyGroups(raw.skillProficiencies)),
      fact('Tool Proficiencies', describeProficiencyGroups(raw.toolProficiencies)),
      fact('Languages', describeProficiencyGroups(raw.languageProficiencies)),
      fact('Feat', describeProficiencyGroups(raw.feats)),
      fact('Traits', asArray(raw.traitTags).map((tag) => cleanText(String(tag))).join(', '))
    ]),
    sections,
    notes,
    image: readImage(raw)
  }
}

// ---------------------------------------------------------------------------
// Class
// ---------------------------------------------------------------------------

// "Fighting Style|Fighter|XPHB|1" -> { name: 'Fighting Style', level: 1 }
// The 4th segment is the level; entries also appear wrapped as
// {classFeature: '...', gainSubclassFeature: true}.
function parseClassFeatureRef(value: unknown): { name: string; level: number } | null {
  const ref = typeof value === 'string'
    ? value
    : typeof (value as Record<string, unknown>)?.classFeature === 'string'
      ? String((value as Record<string, unknown>).classFeature)
      : ''

  if (!ref) return null

  const parts = ref.split('|')
  const name = (parts[0] ?? '').trim()
  if (!name) return null

  const level = Number(parts[3] ?? parts[parts.length - 1])
  return { name, level: Number.isFinite(level) ? level : 0 }
}

function resolveClass(raw: Record<string, unknown>): PresentationEntry {
  const hd = raw.hd as Record<string, unknown> | undefined
  const hitDie = hd && typeof hd.faces === 'number'
    ? `${typeof hd.number === 'number' && hd.number > 1 ? hd.number : 1}d${hd.faces}`
    : ''

  const primaryAbility = describeClassPrimaryAbility(raw.primaryAbility)

  const savingThrows = asArray(raw.proficiency).map((code) => abilityLabel(String(code))).join(', ')

  const starting = (raw.startingProficiencies ?? {}) as Record<string, unknown>

  const armor = describeCodeOrProseList(starting.armor)
  const weapons = describeCodeOrProseList(starting.weapons)
  // Verified against XPHB: `tools` holds the book's own prose ("Choose three
  // Musical Instruments") and `toolProficiencies` the coded form
  // ({anyMusicalInstrument: 3}). Bard, Druid, Monk, and Rogue carry both.
  // Prose wins, because it is already written for a reader.
  const tools = describeCodeOrProseList(starting.tools) || describeProficiencyGroups(starting.toolProficiencies)
  const skills = describeProficiencyGroups(starting.skills)

  // Feat slots the class grants at fixed levels (Fighting Style, Epic Boon).
  const featProgression = asArray(raw.featProgression)
    .map((slot) => {
      const node = slot as Record<string, unknown>
      const name = cleanText(node?.name)
      const levels = Object.keys((node?.progression as Record<string, unknown>) || {})
        .map(Number)
        .filter((level) => Number.isFinite(level))
        .sort((a, b) => a - b)
      if (!name) return ''
      return levels.length ? `${name} (level ${levels.join(', ')})` : name
    })
    .filter(Boolean)
    .join('; ')

  // Feature NAMES and LEVELS only -- the prose is not in the pack. See this
  // file's MEASURED AGAINST note 2.
  const featuresByLevel = new Map<number, string[]>()
  for (const ref of asArray(raw.classFeatures)) {
    const parsed = parseClassFeatureRef(ref)
    if (!parsed) continue
    const bucket = featuresByLevel.get(parsed.level) ?? []
    if (!bucket.includes(parsed.name)) bucket.push(parsed.name)
    featuresByLevel.set(parsed.level, bucket)
  }

  const sections: PresentationSection[] = []

  if (featuresByLevel.size) {
    sections.push({
      title: 'Class Features',
      paragraphs: [...featuresByLevel.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([level, names]) => `Level ${level}: ${names.join(', ')}`)
    })
  }

  // The book's own printed equipment paragraph ("Choose A, B, or C: ...") -- reference prose
  // ONLY. CINEMATIC CREATOR REFINEMENT (Milestone B1.1) -- EQUIPMENT: previously this was the
  // FIRST section (open by default) with nothing distinguishing it from an actual, resolved
  // choice, while the REAL interactive pick happens later, on the Builder's own Equipment stage --
  // reported as "equipment choices presented as noninteractive prose." The title itself now says
  // where the real choice is made; the section stays collapsed by default like every other
  // (ContentPresentationPanel's own `collapseFirstSection`).
  const startingEquipment = flattenEntries((raw.startingEquipment as Record<string, unknown>)?.entries)
  if (startingEquipment.length) {
    sections.push({ title: 'Starting Equipment (finalize on the Equipment stage)', paragraphs: startingEquipment })
  }

  const multiclassing = (raw.multiclassing as Record<string, unknown>)?.proficienciesGained as Record<string, unknown> | undefined
  if (multiclassing) {
    const gained = compactFacts([
      fact('Armor', describeCodeOrProseList(multiclassing.armor)),
      fact('Weapons', describeCodeOrProseList(multiclassing.weapons)),
      fact('Tools', describeCodeOrProseList(multiclassing.tools) || describeProficiencyGroups(multiclassing.toolProficiencies)),
      fact('Skills', describeProficiencyGroups(multiclassing.skills))
    ])
    if (gained.length) {
      sections.push({
        title: 'Multiclassing Proficiencies',
        paragraphs: gained.map((entry) => `${entry.label}: ${entry.value}`)
      })
    }
  }

  const description = readDescription(raw)

  const notes: string[] = []
  if (!description.length) notes.push(NO_DESCRIPTION_NOTE)
  if (featuresByLevel.size) {
    notes.push('This Content Pack publishes class feature names and the level each is gained, but not their rules text.')
  }

  return {
    kind: 'class',
    name: cleanText(raw.name),
    sourceBook: raw.source ? String(raw.source) : undefined,
    sourcePage: raw.page != null ? String(raw.page) : undefined,
    description,
    facts: compactFacts([
      fact('Hit Die', hitDie),
      fact('Primary Ability', primaryAbility),
      fact('Saving Throw Proficiencies', savingThrows),
      fact('Armor Training', armor),
      fact('Weapon Proficiencies', weapons),
      fact('Tool Proficiencies', tools),
      fact('Skill Choices', skills),
      fact('Spellcasting Ability', raw.spellcastingAbility ? abilityLabel(String(raw.spellcastingAbility)) : ''),
      fact('Feats Granted', featProgression),
      fact('Subclass', cleanText(raw.subclassTitle))
    ]),
    sections,
    notes,
    image: readImage(raw)
  }
}

// ---------------------------------------------------------------------------
// Background
// ---------------------------------------------------------------------------

// 2024 backgrounds print a summary list whose items are exactly the fields a
// player needs -- {name: 'Equipment:', entry: '...'}. The structured
// `startingEquipment` beside it is item-code data ({item: 'robe|xphb'},
// {value: 800}) whose faithful rendering would mean interpreting currency
// and item references. The printed line is both richer and already written
// for a reader, so it is preferred wherever it exists.
// Exported for app/lib/content-actions/ -- see describeProficiencyGroups'
// own note; a Background's granted Origin Feat is read through this same
// printed-summary-list reader.
export function readPrintedItem(raw: Record<string, unknown>, label: string): string {
  for (const entry of asArray(raw.entries)) {
    for (const item of asArray((entry as Record<string, unknown>)?.items)) {
      const node = item as Record<string, unknown>
      const name = cleanText(node?.name).replace(/:\s*$/, '')
      if (name.toLowerCase() === label.toLowerCase()) {
        return flattenEntries(node?.entry ?? node?.entries).join(' ')
      }
    }
  }
  return ''
}

function resolveBackground(raw: Record<string, unknown>): PresentationEntry {
  const skills = describeProficiencyGroups(raw.skillProficiencies)
  const tools = describeProficiencyGroups(raw.toolProficiencies)
  const languages = describeProficiencyGroups(raw.languageProficiencies)

  // 2024 backgrounds grant an Origin Feat: [{'magic initiate; cleric|xphb': true}].
  // The printed line ("Magic Initiate (Cleric)") is preferred over the key.
  const originFeat = readPrintedItem(raw, 'Feat') || describeProficiencyGroups(raw.feats)

  // Ability options are DISPLAYED because the book prints them. No score is
  // computed, chosen, or applied -- ability scores are a later phase.
  const abilityOptions = readPrintedItem(raw, 'Ability Scores') || [...new Set(
    asArray(raw.ability).flatMap((group) => {
      const choose = (group as Record<string, unknown>)?.choose as Record<string, unknown> | undefined
      const from = (choose?.weighted as Record<string, unknown>)?.from ?? choose?.from
      return asArray(from).map((code) => abilityLabel(String(code)))
    })
  )].join(', ')

  const equipment = readPrintedItem(raw, 'Equipment')

  const description = readDescription(raw)

  const sections: PresentationSection[] = []
  // CINEMATIC CREATOR REFINEMENT (Milestone B1.1) -- EQUIPMENT: same reasoning as the Class's own
  // "Starting Equipment" section above -- reference prose, the real choice happens on the
  // Builder's own Equipment stage.
  if (equipment) sections.push({ title: 'Equipment (finalize on the Equipment stage)', paragraphs: [equipment] })

  // Any named prose blocks beyond the printed summary list (2014-era
  // backgrounds carry feature/personality-trait blocks here).
  for (const section of sectionsFromEntries(raw.entries)) {
    sections.push(section)
  }

  const notes: string[] = []
  if (!description.length) notes.push(NO_DESCRIPTION_NOTE)

  return {
    kind: 'background',
    name: cleanText(raw.name),
    sourceBook: raw.source ? String(raw.source) : undefined,
    sourcePage: raw.page != null ? String(raw.page) : undefined,
    description,
    facts: compactFacts([
      fact('Ability Scores', abilityOptions),
      fact('Origin Feat', originFeat),
      fact('Skill Proficiencies', skills || readPrintedItem(raw, 'Skill Proficiencies')),
      fact('Tool Proficiencies', tools || readPrintedItem(raw, 'Tool Proficiency')),
      fact('Languages', languages)
    ]),
    sections,
    notes,
    image: readImage(raw)
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

// Pure: raw pack data in, presentation model out. Returns null only when the
// data is unusable (absent, or not a JSON object), which consumers render as
// "no details published" rather than as an error -- an unreadable entry must
// never break a Builder that is otherwise working.
export function resolveDnd5ePresentation(kind: PresentationKind, data: unknown): PresentationEntry | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null

  const raw = data as Record<string, unknown>

  if (kind === 'species') return resolveSpecies(raw)
  if (kind === 'class') return resolveClass(raw)
  if (kind === 'spell') return resolveSpell(raw)
  if (kind === 'option') return resolveOption(raw)
  if (kind === 'item') return resolveItem(raw)
  return resolveBackground(raw)
}
