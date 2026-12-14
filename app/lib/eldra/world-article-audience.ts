// GM-only articles by default pass. A NEW, independent whole-article
// Audience, stored as `data.audience` on the `article_override` block --
// deliberately NOT `entities.visibility` (see header below for why) and
// deliberately NOT the same thing as a Restricted Block's per-paragraph
// Audience (app/lib/eldra/restricted-block.ts), though both reuse the
// same `Audience` type (app/lib/eldra/audience.ts).
//
// Why a brand-new field rather than reusing `entities.visibility`:
// `entities.visibility` defaults to `'world'` for essentially every
// entity at creation time (server/utils/entity-factory.ts) and is also
// the collapsed value server/utils/record-visibility.ts's
// `classifyVisibility` assigns to legacy-empty rows -- so a stored
// `'world'` there is never reliable evidence that a GM *deliberately*
// revealed an article; it is usually just the untouched default. A new
// field that no prior code path has ever written makes its *absence*
// unambiguous: "never explicitly set," never a guess. See
// server/utils/world-article-visibility.ts for the read-side
// enforcement that consumes this.
import type { Audience } from './audience'

export const WORLD_ARTICLE_AUDIENCE_MODES = ['gm-only', 'world', 'specific-players'] as const
export type WorldArticleAudienceMode = (typeof WORLD_ARTICLE_AUDIENCE_MODES)[number]

export const DEFAULT_WORLD_ARTICLE_AUDIENCE: Audience = { mode: 'gm-only' }

// Catalogue / rules-compendium entity types: these route through the
// separate V2 direct-edit system
// (app/pages/worlds/[id]/entities/[entityType]/[slug]/edit.vue's
// CATEGORY_PAGE_BY_ENTITY_TYPE, server/utils/world-search.ts's and
// server/api/worlds/[id]/search/detail.get.ts's own
// CATALOGUE_ENTITY_TYPES) and have no meaningful "world article" concept
// of their own -- `species`/`class`/`item`/`spell`/`feat` can be
// catalogue-pseudo rows with no backing `entities` row at all (see
// server/utils/catalogue-entity-bridge.ts's header), and `background` is
// a real entity type that still belongs to the same rules-compendium
// editing surface (app/lib/systems/dnd5e.ts). `enemy` is the monster
// catalogue type's own literal entityType (content-pack-monsters-
// adapter.ts).
const CATALOGUE_ENTITY_TYPES = ['species', 'class', 'item', 'spell', 'feat', 'background', 'enemy']

// Character-sheet-bearing entity types -- the exact literal list
// duplicated locally in server/utils/character-sheets.ts's unexported
// `isCharacterType`, server/utils/character-sheet-safe.ts, and
// server/utils/character-deletion.ts's DELETABLE_CHARACTER_ENTITY_TYPES.
const CHARACTER_ENTITY_TYPES = ['character', 'npc', 'npc_sheet', 'pc', 'player_character']

const WORLD_ARTICLE_EXCLUDED_ENTITY_TYPES = new Set([...CATALOGUE_ENTITY_TYPES, ...CHARACTER_ENTITY_TYPES])

// Denylist, not allowlist: `entity_type` is an open, arbitrary string
// space (homebrew types exist per CLAUDE.md's "Game-system pluggability"
// note), so "world article" means "everything that isn't explicitly
// known to be something else" -- locations, factions, NPC-lore-without-
// a-sheet, homebrew types, etc.
export function isWorldArticleEligibleEntityType(entityType: unknown): boolean {
  const type = String(entityType || '').toLowerCase()
  return type.length > 0 && !WORLD_ARTICLE_EXCLUDED_ENTITY_TYPES.has(type)
}

// Fails closed to 'gm-only' on a missing/unrecognized value, same
// precedent as restricted-block.ts's restrictedBlockAudienceFromAttrs
// and app/lib/eldra/map-pin-audience.ts's audienceFromPinRow. A
// non-eligible entity type (see above) never calls this -- the gate is
// skipped entirely for those, not defaulted.
export function worldArticleAudienceFromStored(value: unknown): Audience {
  if (!value || typeof value !== 'object') return DEFAULT_WORLD_ARTICLE_AUDIENCE

  const record = value as Record<string, unknown>
  const mode = record.mode

  if (mode === 'world') return { mode: 'world' }

  if (mode === 'specific-players') {
    const accountIds = Array.isArray(record.accountIds)
      ? record.accountIds.filter((id: unknown): id is string => typeof id === 'string' && id.length > 0)
      : []
    return { mode: 'specific-players', accountIds }
  }

  return DEFAULT_WORLD_ARTICLE_AUDIENCE
}

// Plain-data round trip for storage in `data.audience` -- 'inherit' is
// never valid at the whole-article level (nothing to inherit from), so
// unlike restricted-block.ts's attribute encoding this stores the
// Audience object directly rather than via a separate attrs shape.
export function worldArticleAudienceToStored(audience: Audience): Record<string, unknown> {
  if (audience.mode === 'world') return { mode: 'world' }
  if (audience.mode === 'specific-players') {
    return { mode: 'specific-players', accountIds: [...audience.accountIds] }
  }
  return { mode: 'gm-only' }
}
