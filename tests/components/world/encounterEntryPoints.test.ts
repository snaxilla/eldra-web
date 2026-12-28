// Every way of opening the Encounter on the map must pick its presentation by the
// viewer's management capability (useEncounterTracker.present), so a Player is
// never handed the old floating roster. The behaviour itself is covered in
// tests/composables/useEncounterTracker.test.ts; this guards the WIRING in the map
// page, which has no component harness in this repo.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const page = readFileSync(new URL('../../../app/pages/worlds/[id]/index.vue', import.meta.url), 'utf8')
const strip = readFileSync(new URL('../../../app/components/world/encounter/EncounterTurnStrip.vue', import.meta.url), 'utf8')

describe('map page encounter entry points', () => {
  it('the publication notice, ?encounter= and Map actions all go through openEncounter', () => {
    expect(page).toMatch(/function openSharedEncounter\(\)[\s\S]*?void openEncounter\(shared\.id\)/)
    expect(page).toMatch(/function consumeEncounterQuery\(\)[\s\S]*?void openEncounter\(id\)/)
    expect(page).toMatch(/case 'open-encounter':\s*void openEncounter\(\)/)
  })

  it('the floating roster is opened only for a manager (present() === roster) or the manager-only Add to Encounter', () => {
    const calls = [...page.matchAll(/openEncounterRoster\(\)/g)].length
    // definition + the one call in openEncounter + the manager-only add-to-encounter action
    expect(calls).toBe(3)
    expect(page).toMatch(/if \(presentation === 'roster'\) openEncounterRoster\(\)/)
    expect(page).toMatch(/case 'add-to-encounter': \{\s*if \(target\.kind !== 'token'\) return\s*openEncounterRoster\(\)/)
  })

  it('the strip is rendered only for a non-manager and never as a second stream', () => {
    expect(page).toMatch(/const turnStripVisible = computed\(\(\) => Boolean\(encounterTracker\.stripId\.value\) && !encounterTracker\.canManage\.value/)
    expect(strip).not.toMatch(/EventSource|useWorldMapVisibilityStream|useEncounterTracker\(/)
    expect(strip).toMatch(/t\.attach\(\)/)
  })

  it('the strip host never blocks the map: the wrapper takes no pointer events', () => {
    expect(page).toMatch(/pointer-events-none absolute top-3 z-30[^"]*"\s*:style[\s\S]*?data-testid="turn-strip-host"/)
  })
})
