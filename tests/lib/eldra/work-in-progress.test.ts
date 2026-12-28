import { afterEach, describe, expect, it } from 'vitest'
import { fieldHasUnsavedText, hasWorkInProgress, registerWorkInProgressGuard } from '../../../app/lib/eldra/work-in-progress'

describe('work in progress', () => {
  const cleanup: Array<() => void> = []
  afterEach(() => { while (cleanup.length) cleanup.pop()!() })

  it('a registered guard (a dirty article, an open editor) blocks an automatic move until it is released', () => {
    expect(hasWorkInProgress(null)).toBe(false)
    let dirty = true
    cleanup.push(registerWorkInProgressGuard(() => dirty))
    expect(hasWorkInProgress(null)).toBe(true)
    dirty = false
    expect(hasWorkInProgress(null)).toBe(false)
  })

  it('unregistering a guard (leaving the page) removes it, and a throwing guard never blocks', () => {
    const off = registerWorkInProgressGuard(() => true)
    off()
    expect(hasWorkInProgress(null)).toBe(false)
    cleanup.push(registerWorkInProgressGuard(() => { throw new Error('x') }))
    expect(hasWorkInProgress(null)).toBe(false)
  })

  it('typed text in a focused field counts; empty, read-only and non-text fields do not', () => {
    expect(fieldHasUnsavedText({ tagName: 'TEXTAREA', value: 'draft' })).toBe(true)
    expect(fieldHasUnsavedText({ tagName: 'TEXTAREA', value: '' })).toBe(false)
    expect(fieldHasUnsavedText({ tagName: 'INPUT', type: 'text', value: 'x' })).toBe(true)
    expect(fieldHasUnsavedText({ tagName: 'INPUT', type: 'text', value: 'x', readOnly: true })).toBe(false)
    expect(fieldHasUnsavedText({ tagName: 'INPUT', type: 'checkbox', value: 'on' })).toBe(false)
    expect(fieldHasUnsavedText({ tagName: 'DIV', isContentEditable: true, textContent: '  hi ' })).toBe(true)
    expect(fieldHasUnsavedText({ tagName: 'DIV', isContentEditable: true, textContent: '   ' })).toBe(false)
    expect(hasWorkInProgress({ tagName: 'TEXTAREA', value: 'draft' })).toBe(true)
  })
})
