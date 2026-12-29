import { describe, expect, it } from 'vitest'
import {
  panelForControl,
  ribbonControls,
  splitRibbonForNarrow,
  toolPanelTransition,
  type MapRibbonFacts,
  type MapToolPanel
} from '../../../app/lib/eldra/map-tool-panels'

const player: MapRibbonFacts = { mode: 'play', isManager: false, canAuthor: false }
const gm = (mode: 'play' | 'build'): MapRibbonFacts => ({ mode, isManager: true, canAuthor: true })
const worldbuilder = (mode: 'play' | 'build'): MapRibbonFacts => ({ mode, isManager: false, canAuthor: true })

describe('ribbon controls by capability', () => {
  it('a Player gets simple gameplay controls only', () => {
    expect(ribbonControls(player)).toEqual(['measure', 'encounter', 'my-character', 'area-effect'])
  })

  it('a Player never gets Layers, Add… or Session…, even if Build were requested', () => {
    for (const facts of [player, { ...player, mode: 'build' as const }]) {
      const controls = ribbonControls(facts)
      expect(controls).not.toContain('layers')
      expect(controls).not.toContain('add')
      expect(controls).not.toContain('session')
    }
  })

  it('Owner/GM: Layers, Measure, Add…, Encounter, Session… in Play; Select and Move join in Build', () => {
    expect(ribbonControls(gm('play'))).toEqual(['layers', 'measure', 'add', 'encounter', 'session'])
    expect(ribbonControls(gm('build'))).toEqual(['layers', 'measure', 'select', 'move', 'add', 'encounter', 'session'])
  })

  it('a Worldbuilder keeps Build tools but never the GM session tools', () => {
    expect(ribbonControls(worldbuilder('build'))).toEqual(['layers', 'measure', 'select', 'move', 'add', 'encounter', 'my-character'])
    expect(ribbonControls(worldbuilder('play'))).not.toContain('session')
  })

  it('an Owner/GM role without map editing still runs the session', () => {
    expect(ribbonControls({ mode: 'play', isManager: true, canAuthor: false })).toContain('session')
  })
})

describe('narrow screens', () => {
  it('keeps the core controls and moves the rest into Tools, losing none', () => {
    for (const facts of [player, gm('play'), gm('build'), worldbuilder('build')]) {
      const controls = ribbonControls(facts)
      const { core, overflow } = splitRibbonForNarrow(controls, facts)
      expect([...core, ...overflow].sort()).toEqual([...controls].sort())
      expect(core.length).toBeGreaterThan(0)
      expect(core.length).toBeLessThanOrEqual(2)
    }
    expect(splitRibbonForNarrow(ribbonControls(player), player).core).toEqual(['encounter', 'my-character'])
    expect(splitRibbonForNarrow(ribbonControls(gm('build')), gm('build')).core).toEqual(['add', 'encounter'])
  })
})

describe('one tool panel at a time', () => {
  it('opening a panel closes whatever was open', () => {
    expect(toolPanelTransition(['layers'], 'measure')).toEqual({ close: ['layers'], open: 'measure' })
    expect(toolPanelTransition(['measure'], 'add')).toEqual({ close: ['measure'], open: 'add' })
    expect(toolPanelTransition(['add'], 'session')).toEqual({ close: ['add'], open: 'session' })
    expect(toolPanelTransition([], 'layers')).toEqual({ close: [], open: 'layers' })
  })

  it('activating the open panel closes it (toggle)', () => {
    expect(toolPanelTransition(['layers'], 'layers')).toEqual({ close: ['layers'], open: null })
  })

  it('walking Layers → Measure → Add → Session never leaves two open', () => {
    let open: MapToolPanel[] = []
    for (const next of ['layers', 'measure', 'add', 'session', 'my-character', 'tools'] as MapToolPanel[]) {
      const plan = toolPanelTransition(open, next)
      open = open.filter(item => !plan.close.includes(item))
      if (plan.open) open.push(plan.open)
      expect(open).toEqual([next])
    }
  })

  it('repairs an inconsistent state rather than adding to it', () => {
    expect(toolPanelTransition(['layers', 'measure'], 'add')).toEqual({ close: ['layers', 'measure'], open: 'add' })
  })

  it('gameplay controls are not tool panels', () => {
    expect(panelForControl('encounter')).toBeNull()
    expect(panelForControl('select')).toBeNull()
    expect(panelForControl('move')).toBeNull()
    expect(panelForControl('area-effect')).toBeNull()
    expect(panelForControl('layers')).toBe('layers')
    expect(panelForControl('my-character')).toBe('my-character')
  })
})
