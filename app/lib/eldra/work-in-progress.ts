// "Is there work a forced navigation would lose?" -- answered by whoever owns the
// work. Pages with a real draft/dirty model (map editors, the article editor, the
// character builder) register a guard for as long as they are mounted; text being
// typed into any focused field is detected generically. Used so a GM-directed
// "Bring Players to Map" asks instead of moving someone who has unsaved work.
type Guard = () => boolean

const guards = new Set<Guard>()

export function registerWorkInProgressGuard(guard: Guard): () => void {
  guards.add(guard)
  return () => { guards.delete(guard) }
}

type FieldLike = { tagName?: string, isContentEditable?: boolean, textContent?: string | null, value?: string, type?: string, readOnly?: boolean } | null | undefined

export function fieldHasUnsavedText(el: FieldLike): boolean {
  if (!el) return false
  if (el.isContentEditable) return (el.textContent || '').trim().length > 0
  if (el.tagName === 'TEXTAREA') return (el.value || '').length > 0
  if (el.tagName === 'INPUT') {
    return ['text', 'search', 'number', 'email', 'url'].includes(String(el.type)) && !el.readOnly && (el.value || '').length > 0
  }
  return false
}

export function hasWorkInProgress(activeElement: FieldLike): boolean {
  for (const guard of guards) {
    try { if (guard()) return true } catch { /* a faulty guard never blocks the check */ }
  }
  return fieldHasUnsavedText(activeElement)
}
