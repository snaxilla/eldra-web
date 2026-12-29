// World Map tool ribbon -- which controls a viewer gets, and the rule that only
// ONE transient tool panel or menu is open at a time. Pure (no DOM, no Vue), so
// role/capability decisions and panel coordination are unit-testable.
//
// "Tool panels" are transient map tools: Layers, Measure, the Add… menu (and the
// token picker it opens), the Session… menu, the My Character picker and the
// narrow-screen Tools dropdown. Opening one closes the previous one; activating
// the open one closes it. Independent gameplay windows (Chat, character sheets,
// enemy stat blocks, the manager's encounter roster, the Player turn strip) are
// NOT tool panels: nothing here opens or closes them.
//
// Offering a control is a convenience, never authorization: every action still
// runs through the endpoint that checks it.

export type MapToolPanel = 'layers' | 'measure' | 'add' | 'session' | 'my-character' | 'tools'

export type MapRibbonControlId =
  | 'layers'
  | 'measure'
  | 'select'
  | 'move'
  | 'add'
  | 'area-effect'
  | 'encounter'
  | 'my-character'
  | 'session'

export type MapRibbonFacts = {
  mode: 'play' | 'build'
  // Owner/GM (`world.character.edit_any`): combatants, Bring Players, the roster.
  isManager: boolean
  // May author the map (`world.map.edit`): Layers and Build.
  canAuthor: boolean
}

// The controls, in ribbon order, for this viewer. A Player gets simple gameplay
// controls; anyone who may author or run the session gets the tool ribbon. A
// Worldbuilder keeps Build tools but never the GM's combatant/session tools.
export function ribbonControls(facts: MapRibbonFacts): MapRibbonControlId[] {
  const build = facts.mode === 'build'
  const tooling = facts.isManager || facts.canAuthor
  if (!tooling) return ['measure', 'encounter', 'my-character', 'area-effect']
  const controls: MapRibbonControlId[] = ['layers', 'measure']
  if (build) controls.push('select', 'move')
  controls.push('add', 'encounter')
  if (!facts.isManager) controls.push('my-character')
  if (facts.isManager) controls.push('session')
  return controls
}

// On a narrow screen only these stay on the ribbon; the rest move into a
// clearly labelled "Tools" dropdown (never an unlabelled "⋯").
const NARROW_CORE: Record<'player' | 'tooling', MapRibbonControlId[]> = {
  player: ['encounter', 'my-character'],
  tooling: ['add', 'encounter']
}

export function splitRibbonForNarrow(controls: MapRibbonControlId[], facts: MapRibbonFacts): { core: MapRibbonControlId[], overflow: MapRibbonControlId[] } {
  const core = NARROW_CORE[facts.isManager || facts.canAuthor ? 'tooling' : 'player']
  return {
    core: controls.filter(id => core.includes(id)),
    overflow: controls.filter(id => !core.includes(id))
  }
}

// The panel a ribbon control opens, if it is one. Select/Move/Encounter/Area
// Effect act directly instead (Area Effect starts a pick-a-point flow; Encounter
// opens a gameplay window or the strip).
export function panelForControl(id: MapRibbonControlId): MapToolPanel | null {
  switch (id) {
    case 'layers': return 'layers'
    case 'measure': return 'measure'
    case 'add': return 'add'
    case 'session': return 'session'
    case 'my-character': return 'my-character'
    default: return null
  }
}

// The one coordination rule. `open` lists whichever tool panels are open right
// now (normally zero or one). Requesting the open one closes it; requesting
// another closes everything open and opens the new one.
export function toolPanelTransition(open: readonly MapToolPanel[], requested: MapToolPanel): { close: MapToolPanel[], open: MapToolPanel | null } {
  if (open.includes(requested)) return { close: [...open], open: null }
  return { close: [...open], open: requested }
}
