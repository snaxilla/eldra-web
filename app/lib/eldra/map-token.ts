// Map tokens -- shared types and pure rules. A token is a PLACEMENT of a
// source record (a Player Character or an enemy) on one map; it never copies
// the source's statistics and changing it never changes the source.
// See .github/docs/architecture/map-tokens.md.

export type TokenSourceType = 'character' | 'enemy'
export type TokenVisibility = 'world' | 'private'

export const MAX_TOKEN_NAME_LENGTH = 80
export const MIN_TOKEN_SIZE = 4
export const MAX_TOKEN_SIZE = 100000
export const DEFAULT_TOKEN_SIZE = 64
const MAX_COORDINATE = 10_000_000

// What one viewer is told about one token. Source fields are present only
// when that viewer may read the source.
export type MapTokenView = {
  id: string
  layerId: string
  order: number
  sourceType: TokenSourceType
  name: string
  x: number
  y: number
  size: number
  artUrl: string
  canMove: boolean
  canManage: boolean
  // Owner/GM only.
  visibility?: TokenVisibility
  source?: MapTokenSource
}

export type MapTokenSource = {
  ref: string
  title: string
  summary: string
  articleUrl: string
  sheetUrl: string
  detailLines: string[]
  // Character sources only: the viewer may edit this character's sheet (the same
  // owner/manager rule the sheet's own write routes enforce). Unlike `canMove`,
  // it does not depend on Campaign placement or a locked layer.
  canEditSheet?: boolean
}

export type PartyContext = {
  key: string
  campaignId: string
  campaignName: string
  partyId: string | null
  partyName: string | null
}

export type PartyMember = {
  entityId: string
  name: string
  imageUrl: string
  summary: string
  canPlace: boolean
  // Owner/GM only: the Player who currently owns this character, so the map
  // menu can name who a private message goes to. Absent for everyone else,
  // and null when the character has no owner. Chat re-checks eligibility.
  owner?: { accountId: string, displayName: string } | null
}

export function isTokenSourceType(value: unknown): value is TokenSourceType {
  return value === 'character' || value === 'enemy'
}

export function parseTokenCoordinate(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.abs(value) <= MAX_COORDINATE ? value : null
}

export function clampTokenSize(value: unknown, fallback = DEFAULT_TOKEN_SIZE): number {
  const size = Number(value)
  if (!Number.isFinite(size) || size <= 0) return fallback
  return Math.min(MAX_TOKEN_SIZE, Math.max(MIN_TOKEN_SIZE, size))
}

// Token size is in map units, so it grows and shrinks with the map. The
// default is a fixed share of the map's longer side.
export function defaultTokenSizeForExtent(extent: { width: number, height: number } | null | undefined): number {
  const longest = Math.max(Number(extent?.width) || 0, Number(extent?.height) || 0)
  return longest > 0 ? clampTokenSize(Math.round(longest / 40)) : DEFAULT_TOKEN_SIZE
}

export function normalizeTokenName(value: unknown): string {
  if (typeof value !== 'string') return ''
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TOKEN_NAME_LENGTH)
}

// The database key that makes duplicates impossible: one per (map, character),
// and one per numbered copy of an enemy.
export function characterSlotKey(mapId: string, entityId: string): string {
  return `${mapId}:character:${entityId}`
}

export function enemySlotKey(mapId: string, sourceRef: string, copy: number): string {
  return `${mapId}:enemy:${sourceRef}:${copy}`
}

export function enemyCopyName(title: string, copy: number): string {
  const suffix = copy > 1 ? ` ${copy}` : ''
  return `${title.slice(0, MAX_TOKEN_NAME_LENGTH - suffix.length)}${suffix}`
}

// The lowest copy number not already in use.
export function nextEnemyCopy(mapId: string, sourceRef: string, takenSlotKeys: ReadonlySet<string>): number {
  let copy = 1
  while (takenSlotKeys.has(enemySlotKey(mapId, sourceRef, copy))) copy++
  return copy
}

export type TokenReadFacts = {
  // Owner/GM of the World.
  manager: boolean
  // The viewer owns the character this token places.
  ownsSource: boolean
  // The token's layer passes the map -> layer audience gate for this viewer.
  layerReadable: boolean
  tokenVisibility: TokenVisibility
  sourceType: TokenSourceType
  // The viewer may read the source record.
  sourceReadable: boolean
}

// map -> layer -> token, in that order. A Player always sees their own
// character's token. Another character's token also requires that the
// character itself is readable. An enemy token does not: it carries only its
// own name and portrait, never the source.
export function mayReadToken(facts: TokenReadFacts): boolean {
  if (facts.manager) return true
  if (!facts.layerReadable) return false
  if (facts.ownsSource) return true
  if (facts.tokenVisibility !== 'world') return false
  return facts.sourceType === 'enemy' || facts.sourceReadable
}

export function mayReadTokenSource(facts: Pick<TokenReadFacts, 'manager' | 'ownsSource' | 'sourceType' | 'sourceReadable'>): boolean {
  if (facts.manager) return true
  return facts.sourceType === 'character' && (facts.ownsSource || facts.sourceReadable)
}
