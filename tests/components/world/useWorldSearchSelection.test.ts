// Pure-logic unit test for app/composables/useWorldSearchSelection.ts's
// `isSearchSelectionStillCurrent` -- the stale-selection-token comparison
// (world-wide-search-trace-and-plan.md §5.6). The rest of that file calls
// `$fetch`/`useState` (Nuxt auto-imports with no harness in this repo --
// see useWorldSearchSelection.ts's own header), so only this extracted,
// dependency-free decision is unit-tested directly, matching
// app/lib/eldra/world-show-background.ts's own shouldRestoreOnEscape
// precedent.
import { describe, expect, it } from 'vitest'
import { isSearchSelectionStillCurrent } from '../../../app/composables/useWorldSearchSelection'

describe('isSearchSelectionStillCurrent', () => {
  it('is current when the resolved token matches the latest issued token', () => {
    expect(isSearchSelectionStillCurrent(3, 3)).toBe(true)
  })

  it('is stale when a later selection (or a clear) incremented the token since this resolution started', () => {
    expect(isSearchSelectionStillCurrent(2, 3)).toBe(false)
  })
})
