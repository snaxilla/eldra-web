// Pure helper shared by WorldEntityContextDrawer.vue's `isRealEntityId`
// and WorldEntityRelationshipsPanel.vue's `entityId` gates -- extracted so
// the one predicate both rely on (search-acceptance-fix review, item 2:
// "verify relationship isolation") gets real unit coverage instead of
// being proven only by code-reading. This repo has no DOM/browser test
// harness (see worldEntityRelationshipsEligibility.ts for the established
// sibling pattern), so pure logic pulled out of a .vue file is how it gets
// tested at all.
//
// A real World Entity id is always a plain Directus row id -- an integer,
// serialized as a digits-only string once any `entity:` prefix has been
// stripped by the caller. A catalogue search result's id is a pseudo-id
// like "catalogue:phb:longsword" (see catalogue-entity-bridge.ts's own
// `catalogueTemplateId()`) -- not a row in any collection, so it has no
// relationships. This is the single source of truth both the panel's own
// request-gating and the drawer's render-gating rely on: a false result
// here is what stops a relationship fetch from ever being issued for a
// catalogue selection, and is also what unmounts the panel component
// entirely when switching to one.
export function isRealWorldEntityId(rawId: unknown): boolean {
  return /^\d+$/.test(String(rawId ?? ''))
}
