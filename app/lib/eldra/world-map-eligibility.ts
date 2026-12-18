// Pure helper behind Map creation/management (CREATION ENTRY POINTS, MAP
// THUMBNAILS, AND MAP WORDING). One capability covers every Map write --
// upload/create, set-parent, and set-default
// (server/api/worlds/[id]/maps/upload.post.ts,
// [mapId]/set-parent.post.ts, [mapId]/set-default.post.ts all require
// world.map.edit, confirmed by reading each route, not assumed).
export function canEditWorldMaps(capabilities: unknown): boolean {
  return Array.isArray(capabilities) && capabilities.includes('world.map.edit')
}

// GM Visibility Controls pass. Deliberately a DIFFERENT (narrower)
// check than canEditWorldMaps above: the server routes that write
// `maps.visibility`/`maps.layer_visibility`
// (visibility.post.ts/layer-visibility.post.ts) require
// `world.character.edit_any` -- held by exactly Owner/GM, never
// Worldbuilder -- not `world.map.edit`, which Worldbuilder also holds.
// See server/utils/map-visibility.ts's own header for why: letting
// Worldbuilder control who else can read a map would let it reveal a
// GM-only map to the whole World, defeating the read policy's own
// deliberate "Worldbuilder is not a visibility bypass" rule. Showing
// this control to a Worldbuilder would only invite a 403 on save, so it
// is hidden instead, the same pattern canEditWorldMaps itself already
// established for world.map.edit.
export function canManageMapVisibility(capabilities: unknown): boolean {
  return Array.isArray(capabilities) && capabilities.includes('world.character.edit_any')
}

// Map Pin Configuration pass. Gates the Map Pin Settings catalog (Pin
// Types, Marker Styles, pin color palette) -- Owner/GM only, mirroring
// `world.settings.edit`'s existing use for the GM theme
// (presentation-settings.patch.ts). Deliberately NOT canEditWorldMaps:
// a Worldbuilder can edit pins (world.map.edit) but must not redefine the
// shared catalog every pin in the World draws from -- same "narrower than
// the general map-edit capability" shape as canManageMapVisibility above.
export function canManageMapPinSettings(capabilities: unknown): boolean {
  return Array.isArray(capabilities) && capabilities.includes('world.settings.edit')
}

// Layer stack authoring (create/rename/reorder/lock/opacity/move/delete
// layers). Mirrors the server gate on every layer-stack route
// (requireMapSceneWriteAccess -> `world.scene.edit`). Pins additionally need
// `world.map.edit` server-side, which the server enforces per request; this
// only decides whether the editing controls are shown at all.
export function canEditMapScene(capabilities: unknown): boolean {
  return Array.isArray(capabilities) && capabilities.includes('world.scene.edit')
}
