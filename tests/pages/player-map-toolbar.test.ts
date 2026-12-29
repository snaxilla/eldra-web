// Source guards for the map tool ribbon: which controls a role gets is decided by
// lib/eldra/map-tool-panels.ts from World capabilities (tested there); the page
// must feed it capabilities -- not the Party roster read -- and must not bring
// back the general floating "Map actions" launcher.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const page = readFileSync('app/pages/worlds/[id]/index.vue', 'utf8')
const renderer = readFileSync('app/components/world/WorldMapLeaflet.client.vue', 'utf8')

describe('Player map toolbar', () => {
  it('derives the ribbon from World capabilities, so a failed roster read never demotes a GM', () => {
    expect(page).toMatch(/const isWorldManager = computed\(\(\) => canManageVisibility\.value \|\| mapTokens\.rail\.value\.isManager\)/)
    expect(page).toMatch(/ribbonControls\(ribbonFacts\.value\)/)
    expect(page).toMatch(/isManager: isWorldManager\.value, canAuthor: canManageMaps\.value/)
    expect(page).toContain('<MapToolRibbon')
    // Measure keeps its stable hook for everyone.
    expect(page).toContain("'data-map-measure-button': ''")
  })

  it('gives the map keyboard and touch ways to the empty-map menu', () => {
    expect(renderer).toContain("source: 'keyboard'")
    expect(renderer).toContain('LONG_PRESS_MS')
    expect(page).toContain("chooseSpot: payload.source === 'keyboard'")
  })
})

describe('pin Reveal/Hide from the menu', () => {
  it('decides Reveal vs Hide from the facts the menu was opened with, not after it closes', () => {
    const fn = page.slice(page.indexOf('function runMenuAction'))
    expect(fn.indexOf('const factsAtOpen = menuFacts.value')).toBeGreaterThan(-1)
    expect(fn.indexOf('const factsAtOpen')).toBeLessThan(fn.indexOf('closeContextMenu()'))
    expect(fn).toContain('factsAtOpen.pin?.revealed')
    expect(fn).not.toMatch(/menuFacts\.value\.pin\?\.revealed/)
  })
})

describe('discoverable Player map actions', () => {
  it('has no general floating Map actions launcher; the rail keeps only its portrait controls', () => {
    const rail = readFileSync('app/components/world/map/MapPartyRail.vue', 'utf8')
    expect(rail).not.toContain('aria-label="Map actions"')
    expect(rail).not.toContain('mapActions')
    expect(page).not.toContain(':map-actions=')
    // Each portrait still has its own Actions button (Inspect, Locate, Place, Open Sheet).
    expect(rail).toContain(':aria-label="`Actions for ${member.name}`"')
  })

  it('shows the rail while it loads or after a failed read, not only when it has contexts', () => {
    expect(page).toMatch(/mapTokens\.rail\.value\.contexts\.length \|\| mapTokens\.railStatus\.value !== 'ready'/)
    expect(page).toContain(':status="mapTokens.railStatus.value"')
  })
})

describe('map tool ribbon layout and focus', () => {
  const ribbon = readFileSync('app/components/world/map/MapToolRibbon.vue', 'utf8')
  const contextMenu = readFileSync('app/components/world/map/MapContextMenu.vue', 'utf8')
  const picker = readFileSync('app/components/world/map/MapMyCharacterPicker.vue', 'utf8')

  it('collapses into a labelled Tools menu by measured width, so the ribbon stays one row', () => {
    expect(ribbon).toContain('new ResizeObserver(measure)')
    expect(ribbon).toMatch(/collapsed\.value = measurer\.value\.scrollWidth > ribbon\.value\.clientWidth/)
    expect(ribbon).toContain("controls.filter(control => !props.overflow.includes(control.id))")
    expect(ribbon).toContain('class="eldra-map-dock')
    expect(ribbon).toContain('data-ribbon-tools')
    expect(ribbon).toContain('<span>Tools</span>')
    expect(ribbon.slice(ribbon.indexOf('<template>'))).not.toContain('⋯')
    // The ribbon stops short of the right-hand drawer instead of running under it.
    expect(page).toContain(':style="{ right: `calc(${rightPanelWidth}px + 1rem)` }"')
  })

  it('closes the Tools menu before acting on any ribbon control', () => {
    const fn = page.slice(page.indexOf('function onRibbonActivate'))
    expect(fn.indexOf("closeToolPanel('tools')")).toBeGreaterThan(-1)
    expect(fn.indexOf("closeToolPanel('tools')")).toBeLessThan(fn.indexOf('switch (id)'))
  })

  it('keeps Escape working in menus whose items are all disabled or that are empty', () => {
    for (const source of [contextMenu, picker]) {
      expect(source).toContain('tabindex="-1"')
      expect(source).toContain('root.value?.focus({ preventScroll: true })')
    }
  })
})

describe('Party rail first-read defects', () => {
  const rail = readFileSync('app/components/world/map/MapPartyRail.vue', 'utf8')

  it('keeps the rail present for a manager with no Party, with an explicit empty state', () => {
    expect(page).toMatch(/railStatus\.value !== 'ready' \|\| isWorldManager\)/)
    expect(rail).toContain('data-rail-status="empty"')
  })

  it('opens every ribbon surface at the dock, not at the pressed button', () => {
    const ribbon = readFileSync('app/components/world/map/MapToolRibbon.vue', 'utf8')
    expect(ribbon).toContain('const anchor = dock.value ??')
  })
})
