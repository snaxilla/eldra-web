// Client-safe restatement of server/utils/character-ownership.ts's own
// `OWNABLE_CHARACTER_ENTITY_TYPES` -- not imported across the boundary
// (character-ownership.ts pulls in server-only Directus I/O via
// entity-factory.ts's `dxFetch`), mirroring this codebase's established
// "restated, not shared" convention for a small domain fact that crosses
// the server/client line (see e.g. create-v2.post.ts's own header on why
// character-recovery.ts's `findNumber` is duplicated rather than imported).
// Keep this list in sync by hand if the server's own list ever changes.
export const OWNABLE_CHARACTER_ENTITY_TYPES = ['pc', 'player_character'] as const

export type OwnableCharacterEntityType = (typeof OWNABLE_CHARACTER_ENTITY_TYPES)[number]

export function isOwnableCharacterEntityType(value: unknown): value is OwnableCharacterEntityType {
  return OWNABLE_CHARACTER_ENTITY_TYPES.includes(String(value ?? '').toLowerCase() as OwnableCharacterEntityType)
}
