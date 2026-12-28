// Source guards for the Player map toolbar: Layers and Actions are manager tools,
// Measure stays for everyone, and the Player's other entry points exist.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const page = readFileSync('app/pages/worlds/[id]/index.vue', 'utf8')
const renderer = readFileSync('app/components/world/WorldMapLeaflet.client.vue', 'utf8')

describe('Player map toolbar', () => {
  it('shows Layers and Actions only to managers, and Measure to everyone', () => {
    expect(page).toMatch(/const showManagerMapTools = computed\(\(\) => canManageMaps\.value \|\| mapTokens\.rail\.value\.isManager\)/)
    expect(page).toMatch(/v-if="showManagerMapTools"\s+type="button"[^>]*\s+:aria-pressed="showLayerPanel"/)
    expect(page).toMatch(/v-if="mode !== 'build' && showManagerMapTools"/)
    expect(page).toMatch(/v-if="mapImageUrl"\s+type="button"[^>]*\s+:aria-pressed="measure\.open"/)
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
  it('shows a visible Map actions button on the Party rail only when the toolbar Actions button is hidden', () => {
    expect(page).toContain(':map-actions="!showManagerMapTools"')
    expect(page).toMatch(/mapTokens\.rail\.value\.contexts\.length \|\| !showManagerMapTools/)
    const rail = readFileSync('app/components/world/map/MapPartyRail.vue', 'utf8')
    expect(rail).toContain('aria-label="Map actions"')
    expect(rail).toContain('v-if="props.mapActions"')
  })
})
