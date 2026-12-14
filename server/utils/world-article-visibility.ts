// GM-only articles by default pass -- server-side enforcement of the
// NEW whole-article Audience (app/lib/eldra/world-article-audience.ts).
// Independent of, and checked BEFORE, Restricted Article Blocks'
// paragraph-level filtering (article-restricted-blocks.ts): "a Restricted
// Block grant never opens an unreadable article" holds structurally by
// always resolving whole-article access first, everywhere both checks
// apply.
//
// BYPASS CAPABILITY: Owner/GM ONLY -- tightened from an earlier draft
// that also let any `world.entity.edit` holder (i.e. every Worldbuilder)
// bypass the whole-article gate. That was wrong: a Worldbuilder must not
// receive an unrevealed article through Locations, a direct link, Search,
// Quick Mentions, or a pin preview, same as an ordinary Player. A
// Worldbuilder's editing workflow for an article they CAN already read
// (world-revealed, specific-players-included, or once a GM reveals it) is
// unaffected -- this module only gates READS, and the write-side guard in
// entities/[entityId]/blocks/[blockKey].put.ts already gates the AUDIENCE
// CONTROL itself to Owner/GM independently of this function.
import type { Principal } from './authorization'
import { isWorldOwnerOrGM } from './record-visibility'
import { isAudienceMember } from '../../app/lib/eldra/audience'
import { isWorldArticleEligibleEntityType, worldArticleAudienceFromStored } from '../../app/lib/eldra/world-article-audience'

export function mayBypassWorldArticleAudience(principal: Principal | null, worldId: string | number): boolean {
  return isWorldOwnerOrGM(principal, worldId)
}

type ArticleOverrideBlock = { data?: { audience?: unknown } }

function articleOverrideBlock(blocks: unknown): ArticleOverrideBlock | null {
  if (!Array.isArray(blocks)) return null
  return (
    (blocks as Record<string, unknown>[]).find(
      (block) => String(block?.block_key || block?.blockKey || '') === 'article_override'
    ) as ArticleOverrideBlock | undefined
  ) || null
}

// The single read-time predicate. `entityType` gates whether the check
// even applies at all (catalogue/character-sheet types are never
// affected -- see world-article-audience.ts's denylist); `blocks` is
// whatever the caller already has on hand (full blocks for a detail read,
// or a targeted `article_override`-only fetch for a list/search row).
// Pass `null` for `blocks` when the caller could not practically fetch
// them (treated the same as "no explicit audience set" -- i.e. the
// default GM-only -- never the same as "readable").
export function mayReadWorldArticle(
  principal: Principal | null,
  worldId: string | number,
  entityType: unknown,
  blocks: unknown
): boolean {
  if (!isWorldArticleEligibleEntityType(entityType)) return true
  if (mayBypassWorldArticleAudience(principal, worldId)) return true

  const block = articleOverrideBlock(blocks)
  const audience = worldArticleAudienceFromStored(block?.data?.audience)

  if (audience.mode === 'world') return true

  const accountId = principal ? principal.accountId : null
  return isAudienceMember(audience, accountId)
}

export { isWorldArticleEligibleEntityType, worldArticleAudienceFromStored } from '../../app/lib/eldra/world-article-audience'
