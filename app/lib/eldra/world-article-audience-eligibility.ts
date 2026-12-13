// Restricted Article Blocks pass. Mirrors world-map-eligibility.ts's
// `canManageMapVisibility` exactly: `world.character.edit_any` is held by
// EXACTLY Owner/GM (never Worldbuilder, who holds the broader
// `world.entity.edit` instead) -- see record-visibility.ts's own header
// for why that capability means "Owner/GM" throughout this codebase.
// Gates the Insert Restricted Block button and the audience-editing
// controls (mode buttons, member checklist, Remove) in
// EldraRichTextEditor.vue -- a Worldbuilder can still see and edit the
// surrounding article (world.entity.edit), and still sees an existing
// Restricted Block's read-only label, but cannot place one or change/
// remove its audience.
export function canManageArticleAudience(capabilities: unknown): boolean {
  return Array.isArray(capabilities) && capabilities.includes('world.character.edit_any')
}
