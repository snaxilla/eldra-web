// Mobile pass contracts that live in templates/styles (no DOM harness in this
// repo): each assertion pins one phone behaviour verified in the browser.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')

describe('character creator on a phone', () => {
  const creator = read('app/pages/worlds/[id]/characters/create-v2.vue')

  it('asks before a half-made character is left, but not after it was created', () => {
    expect(creator).toContain("onBeforeRouteLeave(() => leavingAfterCreate || !draftHasWork() || window.confirm(")
    expect(creator).toContain("window.addEventListener('beforeunload', onBeforeUnload)")
    const create = creator.slice(creator.indexOf('async function createCharacter'))
    expect(create.indexOf('leavingAfterCreate = true')).toBeGreaterThan(-1)
    expect(create.indexOf('leavingAfterCreate = true')).toBeLessThan(create.indexOf('navigateTo('))
  })

  it('opens every stage at its top', () => {
    expect(creator).toContain('ref="stageScroller"')
    expect(creator).toMatch(/watch\(activeStep, \(\) => \{\n\s+if \(stageScroller\.value\) stageScroller\.value\.scrollTop = 0/)
  })

  it('leads every phone stage with the name/summary card', () => {
    expect(creator).toContain(":class=\"compact ? '-order-1 mb-3' : 'mt-5'\"")
  })
})

describe('sheet, chat and rolls on a phone', () => {
  it('keeps the sheet column full width when its row becomes a column', () => {
    const view = read('app/components/characters/CharacterSheetView.vue')
    expect(view).toContain('flex h-full min-w-0 max-md:flex-col-reverse')
    expect(view).toMatch(/@container\/sheet mx-auto[^"]*max-md:w-full/)
  })

  it('never pulls focus to the roll bar on page load', () => {
    const rail = read('app/components/characters/CharacterSheetRollRail.vue')
    expect(rail).toContain('if (isCollapsed && !trayShown) return')
  })

  it('closes the full-screen phone Chat on Escape and returns focus', () => {
    const host = read('app/components/chat/ChatHost.client.vue')
    expect(host).toContain("window.addEventListener('keydown', onPanelKeydown)")
    expect(host).toContain('panelOpener.focus({ preventScroll: true })')
  })
})

describe('phone navigation', () => {
  const nav = read('app/components/world/WorldMobileNav.vue')

  it('steps aside only while the on-screen keyboard is showing', () => {
    expect(nav).toContain("window.visualViewport?.addEventListener('resize', updateEditing)")
    expect(nav).toContain('isTextEntry(document.activeElement) && keyboardShown()')
  })

  it('keeps Sign Out and Switch World reachable from the phone drawer', () => {
    const sidebar = read('app/components/world/WorldWorkspaceSidebar.vue')
    expect(sidebar).toContain('data-sidebar-account')
    expect(sidebar).toContain('@click="logout"')
    expect(sidebar).toContain('aria-label="Switch World"')
    expect(sidebar).toContain('aria-label="Sign Out"')
  })

  it('offers character creation from an empty My Character picker', () => {
    const picker = read('app/components/world/map/MapMyCharacterPicker.vue')
    expect(picker).toContain('data-my-character-create')
    expect(read('app/pages/worlds/[id]/index.vue')).toContain(':create-to="`/worlds/${worldId}/characters/create-v2`"')
  })
})

describe('phone surfaces', () => {
  it('lets the context bottom sheet span the screen over the rail\'s !important width', () => {
    const css = read('app/assets/css/eldra-mobile.css')
    expect(css).toMatch(/html body \[data-world-context-rail\]\.eldra-phone-fullscreen,[\s\S]*?width: 100% !important;\s+max-width: none !important;/)
  })

  it('makes phone inspectors full-screen, scroll-locked and grip-free', () => {
    const drawer = read('app/components/world/WorldEntityContextDrawer.vue')
    expect(drawer).toContain('eldra-phone-fullscreen')
    expect(drawer).toContain('useBodyScrollLock(')
    expect(drawer).not.toContain('data-context-grip')
    expect(drawer).toContain('height: 100dvh')
    const sheet = read('app/components/characters/CharacterSheetBottomSheet.vue')
    expect(sheet).toContain('useBodyScrollLock(')
    expect(sheet).toContain('height: 100dvh')
    expect(read('app/composables/useBodyScrollLock.ts')).toContain('eldra-scroll-locked')
    expect(read('app/assets/css/eldra-mobile.css')).toContain('html.eldra-scroll-locked')
  })

  it('gives the phone Roll Tray an opaque surface and lifts the dice above overlays', () => {
    expect(read('app/assets/css/eldra-mobile.css')).toMatch(/\.eldra-phone-opaque\.eldra-phone-opaque\.eldra-phone-opaque \{\s+background: rgb\(var\(--eldra-panel-rgb\)\) !important;/)
    expect(read('app/components/characters/CharacterSheetRollRail.vue')).toContain('eldra-roll-rail eldra-phone-opaque')
    expect(read('app/components/world/WorldRollTray.vue')).toContain('eldra-phone-opaque')
    expect(read('app/components/world/WorldDicePresentationStage.vue')).toContain('max-md:z-[67]')
  })

  it('makes the whole spell card open details without nesting buttons', () => {
    const panel = read('app/components/characters/CharacterSpellcastingPanel.vue')
    expect(panel).toContain("after:absolute after:inset-0")
    expect(panel).toContain('eldra-info-control')
    expect(read('app/assets/css/eldra-mobile.css')).toMatch(/\.eldra-info-control \{[\s\S]*?min-width: 44px;/)
  })

  it('orders the phone creator: stages, summary card, selector, details', () => {
    const creator = read('app/pages/worlds/[id]/characters/create-v2.vue')
    expect(creator).toContain(":class=\"compact ? '-order-1 mb-3' : 'mt-5'\"")
    expect(creator).toContain(":variant=\"compact ? 'strip' : 'list'\"")
    expect(creator).not.toContain('h-[16vh]')
    expect(read('app/components/characters/builder/CharacterBuilderOptionPicker.vue')).toContain('revealSelectedInStrip')
  })

  it('lets the ribbon Tools menu be wider than its dock group', () => {
    expect(read('app/components/world/map/MapToolRibbon.vue')).toContain('w-56 !max-w-[calc(100vw-1.5rem)]')
  })

  it('keeps long article titles and slugs inside a phone screen', () => {
    const article = read('app/pages/worlds/[id]/entities/[entityId]/index.vue')
    expect(article).toContain('grid grid-cols-1 gap-0 lg:grid-cols-[460px_minmax(0,1fr)]')
    expect(article).toContain('[overflow-wrap:anywhere] max-md:text-4xl')
  })
})

describe('encounters and map touch use (pre-commit gaps)', () => {
  it('keeps the Player turn strip close button on a phone while Preparing', () => {
    const strip = read('app/components/world/encounter/EncounterTurnStrip.vue')
    expect(strip).toMatch(/data-testid="turn-strip-preparing"/)
    expect(strip.match(/rounded-full max-sm:shrink border/g)?.length).toBe(2)
  })

  it('compacts the strip beside the inspector in short touch landscape', () => {
    const css = read('app/assets/css/eldra-mobile.css')
    expect(css).toContain('@media (min-width: 768px) and (max-height: 500px) and (pointer: coarse) {\n  [data-testid="turn-strip"]')
    expect(css).toMatch(/\[data-testid="turn-strip-current-name"\] \{\s+max-width: 6rem;/)
  })

  it('gives desktop window header buttons touch-sized targets', () => {
    expect(read('app/components/world/FloatingWindow.vue').match(/'size-7 pointer-coarse:size-10'/g)?.length).toBe(2)
  })

  it('makes the overlapping-objects chooser touchable and keyboard-closable', () => {
    const chooser = read('app/components/world/map/MapObjectOverlapChooser.vue')
    expect(chooser).toContain('pointer-coarse:min-h-11')
    expect(chooser).toContain('[role="menuitem"]')
    expect(chooser).toContain('ref="menu"')
  })

  it('explains Campaign assignment to Players instead of offering a manager-only action', () => {
    const campaign = read('app/pages/worlds/[id]/campaigns/[campaignId].vue')
    expect(campaign).toContain('data-campaign-assignment-note')
    expect(campaign).toContain('Your GM assigns characters to this Campaign and its Parties.')
  })
})
