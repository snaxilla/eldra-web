// Restricted Article Blocks pass. Storage format for a GM-authored
// "secret paragraph" embedded directly inside an article's existing rich
// -text HTML (the `article_override` block's `data.markdown` string --
// despite the field's name, EldraRichTextEditor.vue stores Tiptap-
// generated HTML there, not Markdown; see that component's own header).
//
// A Restricted Block is a single wrapper element:
//   <div data-eldra-restricted-block="true"
//        data-eldra-audience-mode="gm-only|specific-players"
//        data-eldra-audience-account-ids="id1,id2">
//     <p>...</p>
//   </div>
//
// This is the ONLY `<div>` element EldraRichTextEditor.vue's Tiptap
// schema can ever produce (every other node renders as `<p>`/`<h1-3>`/
// `<ul>`/`<ol>`/`<li>`/`<blockquote>`/`<hr>`/`<img>`), and the node's own
// `content: 'paragraph+'` means a Restricted Block can never contain
// another one -- so a non-nesting-aware, lazy regex match of
// `<div ...>...</div>` is exactly correct for this HTML, not an
// approximation that happens to work today. If the editor's schema ever
// grows a second block-level element that renders as `<div>`, or allows
// nesting a Restricted Block inside itself, this assumption must be
// re-verified.
//
// Account ids are comma-joined (never JSON-encoded) specifically so the
// attribute value never needs quote-escaping -- Eldra Account ids are
// UUIDs and can never contain a comma.
import type { Audience } from './audience'

export const RESTRICTED_BLOCK_ATTR = 'data-eldra-restricted-block'
export const RESTRICTED_BLOCK_MODE_ATTR = 'data-eldra-audience-mode'
export const RESTRICTED_BLOCK_ACCOUNT_IDS_ATTR = 'data-eldra-audience-account-ids'

// Presentation-only marker emitted in place of a *kept* Restricted Block
// for a reader who IS in its audience. Carries no audience metadata at
// all (no mode, no account ids, no count) -- just enough for the client
// renderer to draw a "Private knowledge" callout. A reader outside the
// audience never sees this marker either: their copy is the block's
// `isAllowed` branch returning `''` (see filterRestrictedBlocksFromHtml
// below), omitted entirely with no trace.
export const PRIVATE_KNOWLEDGE_ATTR = 'data-eldra-private-knowledge'
export const PRIVATE_KNOWLEDGE_LABEL = 'Private knowledge'

// Only the two modes the Restricted Block UI ever offers -- 'inherit'
// and 'world' would be meaningless on a block whose entire purpose is to
// hide content from the ordinary (already-unrestricted) article flow.
export type RestrictedBlockAudienceMode = 'gm-only' | 'specific-players'

function parseAccountIdsCsv(value: unknown): string[] {
  return String(value ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
}

// Fails closed to 'gm-only' on a missing/unrecognized mode -- the same
// precedent app/lib/eldra/map-pin-audience.ts's `audienceFromPinRow`
// established for an unrecognized stored visibility value.
export function restrictedBlockAudienceFromAttrs(mode: unknown, accountIdsCsv: unknown): Audience {
  if (mode === 'specific-players') {
    return { mode: 'specific-players', accountIds: parseAccountIdsCsv(accountIdsCsv) }
  }
  return { mode: 'gm-only' }
}

export function restrictedBlockAttrsFromAudience(audience: Audience): {
  mode: RestrictedBlockAudienceMode
  accountIdsCsv: string
} {
  if (audience.mode === 'specific-players') {
    return { mode: 'specific-players', accountIdsCsv: audience.accountIds.join(',') }
  }
  return { mode: 'gm-only', accountIdsCsv: '' }
}

function extractAttr(attrs: string, name: string): string | null {
  const match = attrs.match(new RegExp(`${name}="([^"]*)"`, 'i'))
  return match?.[1] ?? null
}

// No trailing `\b` after the `"true"` literal -- the character before it
// (`"`) and the character after it (a space, or `>`) are both non-word,
// so `\b` can never match there (confirmed by a failing test before this
// fix: the whole pattern silently matched nothing at all). The leading
// `\b` before `data-eldra-restricted-block` is sufficient on its own to
// avoid matching a longer identifier this attribute name happens to be a
// suffix of.
const RESTRICTED_BLOCK_RE = /<div\b([^>]*\bdata-eldra-restricted-block="true"[^>]*)>([\s\S]*?)<\/div>/gi

// The single read-time enforcement point. ONLY ever safe to call on a
// non-editor, player-facing read (see server/utils/article-restricted-
// blocks.ts for why an editor read must bypass this entirely rather than
// call it with an always-true predicate): every surviving block -- even
// one `isAllowed` keeps -- has its own audience metadata attributes
// stripped from the output, so a reader who IS in the audience still
// never receives the account-id roster of who ELSE is (task requirement:
// "Don't send ... audience lists, or block metadata").
export function filterRestrictedBlocksFromHtml(
  html: string,
  isAllowed: (audience: Audience) => boolean
): string {
  if (!html || typeof html !== 'string' || !html.includes(RESTRICTED_BLOCK_ATTR)) return html

  return html.replace(RESTRICTED_BLOCK_RE, (match, attrs: string, inner: string) => {
    const audience = restrictedBlockAudienceFromAttrs(
      extractAttr(attrs, RESTRICTED_BLOCK_MODE_ATTR),
      extractAttr(attrs, RESTRICTED_BLOCK_ACCOUNT_IDS_ATTR)
    )

    if (!isAllowed(audience)) return ''

    return (
      `<div ${PRIVATE_KNOWLEDGE_ATTR}="true">` +
      `<span class="eldra-private-knowledge-label">${PRIVATE_KNOWLEDGE_LABEL}</span>` +
      inner +
      `</div>`
    )
  })
}
