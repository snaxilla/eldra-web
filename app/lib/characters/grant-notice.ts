// The private sentence a Player sees when a GM grants their character something.
// Pure and text-only: names and labels are stored data, so they are normalised
// here (control characters stripped, whitespace collapsed, length capped) and
// the result is rendered as text, never as markup.

const MAX_PART = 80

export function safeNoticeText(value: unknown, fallback = ''): string {
  const cleaned = String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_PART)
  return cleaned || fallback
}

export type GrantNoticeInput = {
  grantor: string
  character: string
  kind: 'item' | 'currency'
  quantity: number
  // Currency: the unit the grantor chose ("200 gp"); or the ruleset's own rendering of the base total.
  unit?: string
  unitAmount?: number
  baseText?: string
  itemLabel?: string
}

export function formatGrantNotice(input: GrantNoticeInput): string {
  const grantor = safeNoticeText(input.grantor, 'The GM')
  const character = safeNoticeText(input.character, 'your character')
  const what = input.kind === 'currency'
    ? (input.unit && input.unitAmount ? `${input.unitAmount} ${safeNoticeText(input.unit)}` : safeNoticeText(input.baseText, `${input.quantity}`))
    : `${input.quantity} × ${safeNoticeText(input.itemLabel, 'an item')}`
  return `${grantor} granted ${character} ${what}.`
}
