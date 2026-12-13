// Restricted Article Blocks pass -- server-side enforcement. Reuses the
// generic Audience rule and the pin-reveal pass's own Owner/GM precedent
// (see server/utils/map-visibility.ts's `isPinReadable`) rather than
// inventing a parallel policy.
//
// ONE GATE for every read, deliberately: only Owner/GM (`isWorldOwnerOrGM`)
// ever bypass the audience filter. A Worldbuilder holds the broader
// `world.entity.edit` (so they can edit an ordinary article) but NOT
// `world.character.edit_any`, and gets exactly the same filtered view -- a
// Restricted Block's content is removed unless they are personally in its
// audience, and any surviving block has its `data-eldra-*` roster metadata
// stripped -- as a Player would, on every surface, including
// entities/[entityId].get.ts (which also seeds the Page Builder's edit
// draft). This was previously two gates (a looser one on that one route,
// to protect a resave from silently erasing a secret the editor couldn't
// see) -- that resave-safety is now handled on the WRITE side instead: see
// entities/[entityId]/blocks/[blockKey].put.ts, which refuses to save
// `article_override` for a non-Owner/GM principal whenever the currently
// stored article already contains a Restricted Block, rather than handing
// that principal the real content to protect their own save.
import type { Principal } from './authorization'
import { isWorldOwnerOrGM } from './record-visibility'
import { isAudienceMember } from '../../app/lib/eldra/audience'
import { RESTRICTED_BLOCK_ATTR, filterRestrictedBlocksFromHtml } from '../../app/lib/eldra/restricted-block'

export function filterRestrictedBlocksForPrincipal(
  markdown: string,
  principal: Principal | null,
  worldId: string | number
): string {
  if (!markdown || typeof markdown !== 'string' || !markdown.includes(RESTRICTED_BLOCK_ATTR)) return markdown
  if (isWorldOwnerOrGM(principal, worldId)) return markdown

  const accountId = principal ? principal.accountId : null
  return filterRestrictedBlocksFromHtml(markdown, (audience) => isAudienceMember(audience, accountId))
}

function blockKeyOf(block: any): string {
  return String(block?.block_key || block?.blockKey || '')
}

// Scoped to the one block key that can ever hold GM-authored rich-text
// HTML today (`article_override`'s `data.markdown` -- see
// EldraRichTextEditor.vue / restricted-block.ts's own header). Every
// other block's `data` is typed, structured values, never rich-text HTML
// a Restricted Block could appear inside.
export function filterArticleOverrideBlocks(
  blocks: any[],
  principal: Principal | null,
  worldId: string | number
): any[] {
  if (!Array.isArray(blocks) || !blocks.length) return blocks

  return blocks.map((block) => {
    if (blockKeyOf(block) !== 'article_override') return block

    const markdown = block?.data?.markdown
    if (typeof markdown !== 'string' || !markdown) return block

    const filtered = filterRestrictedBlocksForPrincipal(markdown, principal, worldId)
    if (filtered === markdown) return block

    return { ...block, data: { ...block.data, markdown: filtered } }
  })
}

// Write-side half of the single-gate guarantee above. A non-Owner/GM
// principal (Worldbuilder included) is only ever shown a FILTERED view of
// an `article_override` that contains a Restricted Block -- so letting
// that principal save over it would silently erase whatever their view
// omitted. Checked against the markdown as stored BEFORE this write (never
// the incoming body), so the decision never depends on what the caller
// claims the new content looks like.
export function articleContainsRestrictedBlock(markdown: unknown): boolean {
  return typeof markdown === 'string' && markdown.includes(RESTRICTED_BLOCK_ATTR)
}
