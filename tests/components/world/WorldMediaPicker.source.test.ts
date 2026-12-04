// MEDIA PICKER REGRESSION -- Items/Spells "Change Image" opens blank.
//
// There is no Vue SFC transform configured for Vitest in this repo (no
// @vitejs/plugin-vue in vitest.config.ts) and no DOM environment
// (@vue/test-utils/jsdom/happy-dom are not installed anywhere in
// node_modules, confirmed) -- so WorldMediaPicker.vue cannot be mounted
// and exercised directly here. tests/composables/useMediaBrowser.test.ts's
// own "constructing with an already-non-empty worldId never auto-loads"
// test proves the underlying COMPOSABLE contract that makes the fix below
// necessary, but it would keep passing even if the fix itself were
// reverted from WorldMediaPicker.vue, since it never touches that file.
//
// This test closes that gap the only way available without adding a new
// mount-testing dependency: it asserts the fix's own source is present.
// It is intentionally narrow and will need updating if this code is
// refactored for an unrelated reason -- that is an acceptable cost for a
// regression guard with no mount harness to assert on behavior directly.
// See the full root-cause/verification writeup (SSR + jsdom CSR mounts of
// the real component tree, run ad hoc, not committed) for the behavioral
// proof this source guard stands in for.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = readFileSync(
  new URL('../../../app/components/world/WorldMediaPicker.vue', import.meta.url),
  'utf-8'
)

describe('WorldMediaPicker.vue -- auto-open-on-mount fix (source guard)', () => {
  it('explicitly loads folders/files right after construction when mounted already open', () => {
    // StudioEntityEditor's `autoOpenImagePicker` can mount this component
    // with `open` already `true`, so `activeWorldId` never "changes" from
    // '' to the real id -- useMediaBrowser's own (non-immediate)
    // `watch(worldId, ...)` never fires in that case. Without this
    // explicit call, the picker permanently shows no folders, no files,
    // and no error (nothing was ever fetched).
    const browserConstruction = source.indexOf('useMediaBrowser(activeWorldId)')
    expect(browserConstruction).toBeGreaterThan(-1)

    const afterConstruction = source.slice(browserConstruction, browserConstruction + 1500)
    expect(afterConstruction).toMatch(/if\s*\(\s*activeWorldId\.value\s*\)\s*\{[^}]*browser\.loadFolders\(\)[^}]*browser\.refresh\(\)/s)
  })

  it('attaches the Escape-capture listener immediately, so an auto-opened picker can still be dismissed with Escape', () => {
    // `() => props.open` also appears earlier, in activeWorldId's own
    // computed -- anchor on the keydown watcher specifically via the
    // function it registers, which is unique in the file.
    const watchCall = source.indexOf('function onCaptureKeydown')
    expect(watchCall).toBeGreaterThan(-1)

    const watchBlock = source.slice(watchCall, watchCall + 1000)
    expect(watchBlock).toMatch(/addEventListener\('keydown', onCaptureKeydown, \{ capture: true \}\)/)
    expect(watchBlock).toMatch(/\{\s*immediate:\s*true\s*\}/)
  })

  it('still guards window access for SSR (no `window`/`document` at the point this component is set up on the server)', () => {
    const watchCall = source.indexOf('function onCaptureKeydown')
    const watchBlock = source.slice(watchCall, watchCall + 1000)
    expect(watchBlock).toMatch(/typeof window === 'undefined'/)
  })

  it('still removes the Escape-capture listener on unmount', () => {
    expect(source).toMatch(/onBeforeUnmount\(\(\) => \{[^}]*removeEventListener\('keydown', onCaptureKeydown, \{ capture: true \}\)/s)
  })
})
