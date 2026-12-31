// World Map context menu -- the one action model behind every menu on the map:
// an empty spot, a map object, and a Party portrait. Pure (no DOM, no Leaflet),
// so what is offered, what a right-click targets, and where the menu sits are
// unit-testable.
//
// Offering an action is a convenience, never authorization: every action runs
// through the endpoint that already checks it, and the page re-derives the list
// from live data right before running anything.

export type MapMenuMode = 'play' | 'build'

export type MapObjectKind = 'pin' | 'label' | 'road' | 'overlay' | 'token' | 'area-template'

export type MapMenuTarget =
  | { kind: 'map', x: number, y: number }
  | { kind: MapObjectKind, id: string, name: string }
  | { kind: 'portrait', id: string, name: string }

export type MapMenuActionId =
  | 'add-combatant'
  | 'locate-player'
  | 'place-character'
  | 'add-pin'
  | 'add-label'
  | 'add-overlay'
  | 'road'
  | 'inspect'
  | 'edit'
  | 'move'
  | 'open-sheet'
  | 'open-statblock'
  | 'open-character-sheet'
  | 'add-to-encounter'
  | 'open-encounter'
  | 'bring-players'
  | 'read-more'
  | 'toggle-visibility'
  | 'toggle-pin-visibility'
  | 'remove-token'
  | 'locate'
  | 'place-portrait'
  | 'send-message'
  | 'grant-rewards'
  | 'measure'
  | 'add-quick-overlay'
  | 'edit-area'
  | 'toggle-area-visibility'
  | 'remove-area'

export type MapMenuAction = {
  id: MapMenuActionId
  label: string
  // Opens a second list (Locate Player…, Place Character…) instead of acting.
  picker?: boolean
  // Names its target in a confirmation step before it runs.
  destructive?: boolean
  confirmMessage?: string
  // Unavailable right now, and why. Shown, not hidden, so the menu is honest.
  disabledReason?: string
}

export type MapMenuFacts = {
  mode: MapMenuMode
  // Owner/GM: may add enemy tokens.
  isManager: boolean
  // Characters this viewer may place right now (Party roster, canPlace).
  placeableCharacters: number
  // More than one Campaign/Party and none chosen yet.
  needsPartyChoice: boolean
  // Roster characters whose token this viewer can see on this map.
  locatableCharacters: number
  // A Road draft is in progress.
  roadDrafting: boolean
  // The Measure tool is already open with a usable scale, so a right-click
  // restarts the ruler from the clicked point.
  measuring?: boolean
  // For a token target.
  token?: { canMove: boolean, canManage: boolean, visibility?: 'world' | 'private', hasSheet: boolean, hasArticle: boolean, hasStatBlock?: boolean, hasCharacterSheet?: boolean, canAddToEncounter?: boolean }
  // Quick Overlays (Area Templates). `available` false = the map has no usable
  // scale yet; `reason` says what to do about it (differs for who can set it).
  quickOverlay?: { available: boolean, reason?: string }
  // For a pin target. `canManage` = the viewer may change who sees it;
  // `revealed` = Players can currently see it (saved visibility 'world').
  pin?: { canManage: boolean, revealed: boolean }
  // For an area-template target.
  areaTemplate?: { canManage: boolean, visibility?: 'world' | 'private' }
  // For a portrait target.
  // `manager` is present only for an Owner/GM: who a private message would
  // reach (null = none) and the portrait's own reason when it cannot.
  portrait?: { canPlace: boolean, placed: boolean, hasCharacterSheet?: boolean, manager?: { recipientName: string | null, messageUnavailable?: string } }
}

const MAP_OBJECT_KINDS: readonly string[] = ['pin', 'label', 'road', 'overlay', 'token', 'area-template']

export function isMapObjectKind(value: unknown): value is MapObjectKind {
  return typeof value === 'string' && MAP_OBJECT_KINDS.includes(value)
}

// ---- creation actions (one definition, two entry points) ---------------------
//
// Right-click on the map and the toolbar's Add… list the SAME creation actions
// from this table, and both run through the page's one `startCreation`. They
// differ only in where the new object starts: a right-click carries the clicked
// map coordinate; the toolbar carries none, so the existing placement tool is
// activated and the viewer chooses the spot.

export type MapCreationActionId = 'add-pin' | 'add-label' | 'add-overlay' | 'road'
// 'point': a right-click (or keyboard menu) at a map coordinate. 'toolbar': the
// ribbon's Add… menu, which carries no coordinate. 'session': the ribbon's
// Session… menu (Owner/GM session actions only). 'area': a Player's Area Effect
// control (the Quick Overlay shapes, picked straight away).
export type MapCreationInvocation = 'point' | 'toolbar' | 'session' | 'area'
export type MapBuildToolId = 'pin' | 'text' | 'image-overlay' | 'road'

const CREATION_DEFINITIONS: ReadonlyArray<{ id: MapCreationActionId, tool: MapBuildToolId, label: string, toolbarLabel?: string }> = [
  { id: 'add-pin', tool: 'pin', label: 'Add Pin' },
  { id: 'add-label', tool: 'text', label: 'Add Text / Label' },
  { id: 'add-overlay', tool: 'image-overlay', label: 'Add Image Overlay' },
  { id: 'road', tool: 'road', label: 'Start Road', toolbarLabel: 'Draw Road' }
]

export function isCreationActionId(id: string): id is MapCreationActionId {
  return CREATION_DEFINITIONS.some(definition => definition.id === id)
}

// Available only while authoring (Build). Whether the viewer may author at all
// is what puts them in Build in the first place; the endpoints still decide.
export function mapCreationActions(facts: Pick<MapMenuFacts, 'mode' | 'roadDrafting'>, invocation: MapCreationInvocation): MapMenuAction[] {
  if (facts.mode !== 'build') return []
  return CREATION_DEFINITIONS.map((definition) => {
    let label = definition.label
    if (definition.id === 'road') {
      if (invocation === 'point' && facts.roadDrafting) label = 'Add Road Point Here'
      else if (invocation === 'toolbar') label = definition.toolbarLabel ?? label
    }
    return { id: definition.id, label }
  })
}

export type CreationPlan = { tool: MapBuildToolId, point: { x: number, y: number } | null }

// What running a creation action means: which tool becomes active and whether
// it starts at a given coordinate. No point = the viewer places it.
export function planCreation(id: MapCreationActionId, point: { x: number, y: number } | null): CreationPlan {
  const definition = CREATION_DEFINITIONS.find(item => item.id === id)!
  return { tool: definition.tool, point: point ? { x: point.x, y: point.y } : null }
}

// A tool that waits for the viewer to choose a spot or finish a draft: these
// show the active-tool indicator with a Cancel.
export function isPlacementTool(tool: string | null | undefined): tool is MapBuildToolId {
  return tool === 'pin' || tool === 'text' || tool === 'image-overlay' || tool === 'road'
}

// Measure is a personal, informational ruler: available to everyone who can see
// the map, in Play and Build. Setting the scale lives INSIDE the Measure tool, so
// there is no separate menu entry for it.
function measureActions(facts: MapMenuFacts): MapMenuAction[] {
  return [{ id: 'measure', label: facts.measuring ? 'Measure from here' : 'Measure' }]
}

// "Add Quick Overlay…" opens a Circle / Rectangle picker; shown (disabled, with the
// reason) when the map has no usable scale, so the menu is honest about why.
function quickOverlayAction(facts: MapMenuFacts): MapMenuAction {
  const available = facts.quickOverlay?.available !== false
  return {
    id: 'add-quick-overlay',
    label: 'Add Quick Overlay…',
    picker: true,
    ...(available ? {} : { disabledReason: facts.quickOverlay?.reason || 'Set this map\'s scale first' })
  }
}

// Owner/GM only: an enemy token (Play calls it a combatant). The endpoint
// still decides.
function addTokenAction(facts: MapMenuFacts): MapMenuAction[] {
  if (!facts.isManager) return []
  return [{ id: 'add-combatant', label: facts.mode === 'build' ? 'Add Token…' : 'Add Combatant…' }]
}

function placeCharacterAction(facts: MapMenuFacts): MapMenuAction {
  return {
    id: 'place-character',
    label: 'Place Character…',
    picker: true,
    ...(facts.placeableCharacters > 0
      ? {}
      : { disabledReason: facts.needsPartyChoice ? 'Choose a Party first' : 'No character can be placed' })
  }
}

function emptyMapActions(facts: MapMenuFacts): MapMenuAction[] {
  if (facts.mode === 'build') return [...mapCreationActions(facts, 'point'), ...addTokenAction(facts), quickOverlayAction(facts), ...measureActions(facts)]

  const actions: MapMenuAction[] = [...addTokenAction(facts)]
  actions.push(placeCharacterAction(facts))
  actions.push({
    id: 'locate-player',
    label: 'Locate Player…',
    picker: true,
    ...(facts.locatableCharacters > 0 ? {} : { disabledReason: facts.needsPartyChoice ? 'Choose a Party first' : 'No one is placed on this map' })
  })
  actions.push(quickOverlayAction(facts))
  actions.push(...measureActions(facts))
  // The encounter roster: every viewer may open it; what it shows is decided
  // per viewer by the encounter routes.
  actions.push({ id: 'open-encounter', label: 'Encounter' })
  // GM-directed: asks connected Players to open THIS map. Not an authorization
  // path -- the dialog checks who can open it before anything is sent.
  if (facts.isManager) actions.push({ id: 'bring-players', label: 'Bring Players to Map…' })
  return actions
}

function areaTemplateActions(facts: MapMenuFacts): MapMenuAction[] {
  const area = facts.areaTemplate
  const actions: MapMenuAction[] = [{ id: 'inspect', label: 'Inspect' }]
  if (area?.canManage) {
    actions.push({ id: 'edit-area', label: 'Edit Dimensions / Appearance…' })
    actions.push({ id: 'toggle-area-visibility', label: area.visibility === 'world' ? 'Hide from Players' : 'Reveal to Players' })
    // Removes this one effect instance; nothing it was drawn for is changed.
    actions.push({ id: 'remove-area', label: 'Remove Overlay…', destructive: true, confirmMessage: 'Only this overlay is removed. No character, token or spell is changed.' })
  }
  return actions
}

function objectActions(target: Extract<MapMenuTarget, { id: string }> & { kind: MapObjectKind }, facts: MapMenuFacts): MapMenuAction[] {
  if (target.kind === 'area-template') return areaTemplateActions(facts)
  if (target.kind === 'token') {
    const actions: MapMenuAction[] = [{ id: 'inspect', label: 'Inspect' }]
    const token = facts.token
    if (token?.hasStatBlock) actions.push({ id: 'open-statblock', label: 'Open Stat Block' })
    if (token?.hasCharacterSheet) actions.push({ id: 'open-character-sheet', label: 'Open Character Sheet' })
    if (token?.canAddToEncounter) actions.push({ id: 'add-to-encounter', label: 'Add to Encounter' })
    // The sheet's own page (navigates away from the map).
    if (token?.hasSheet) actions.push({ id: 'open-sheet', label: 'Open Sheet Page' })
    if (token?.hasArticle) actions.push({ id: 'read-more', label: 'Read More' })
    if (token?.canManage) {
      actions.push({ id: 'toggle-visibility', label: token.visibility === 'world' ? 'Hide from Players' : 'Reveal to Players' })
    }
    if (token?.canMove) {
      actions.push({ id: 'remove-token', label: `Remove ${target.name}…`, destructive: true, confirmMessage: 'The character or enemy it comes from is not changed.' })
    }
    return actions
  }

  // Authored objects: Play lets a viewer look at a pin; Build edits and moves.
  const actions: MapMenuAction[] = facts.mode === 'build'
    ? [{ id: 'edit', label: 'Edit' }, { id: 'move', label: 'Move' }]
    : [{ id: 'inspect', label: 'Inspect' }]
  // Reveal/Hide is about the pin only (Hide never hides what it links to); it is
  // offered in Play for managers and the endpoint still decides.
  if (target.kind === 'pin' && facts.mode === 'play' && facts.pin?.canManage) {
    actions.push({ id: 'toggle-pin-visibility', label: facts.pin.revealed ? 'Hide from Players' : 'Reveal to Players' })
  }
  return actions
}

function portraitActions(facts: MapMenuFacts): MapMenuAction[] {
  const actions: MapMenuAction[] = [
    { id: 'inspect', label: 'Inspect' },
    { id: 'locate', label: 'Locate on Map' }
  ]
  if (facts.portrait?.hasCharacterSheet) actions.splice(1, 0, { id: 'open-character-sheet', label: 'Open Character Sheet' })
  if (facts.portrait?.canPlace) {
    actions.push({ id: 'place-portrait', label: facts.portrait.placed ? 'Reposition on Map' : 'Place on Map' })
  }
  // Manager shortcuts into the existing private chat and the existing grant
  // workflow. Offering them is a convenience; both re-check on the server.
  const manager = facts.portrait?.manager
  if (facts.isManager && manager) {
    actions.push(
      { id: 'send-message', label: 'Send Message…', ...(manager.messageUnavailable ? { disabledReason: manager.messageUnavailable } : {}) },
      { id: 'grant-rewards', label: 'Grant Items or Currency…' }
    )
  }
  return actions
}

export function mapMenuActions(target: MapMenuTarget, facts: MapMenuFacts, invocation: MapCreationInvocation = 'point'): MapMenuAction[] {
  if (invocation !== 'point') return target.kind === 'map' ? ribbonMenuActions(invocation, facts) : []
  if (target.kind === 'map') return emptyMapActions(facts)
  if (target.kind === 'portrait') return portraitActions(facts)
  return objectActions(target, facts)
}

// The ribbon's Add… and Session… menus: the SAME action definitions as the
// right-click menu, minus anything tied to a clicked point (Locate, Measure from
// here). Add… never carries a coordinate, so every placement asks the viewer to
// pick the spot.
function ribbonMenuActions(invocation: Exclude<MapCreationInvocation, 'point'>, facts: MapMenuFacts): MapMenuAction[] {
  if (invocation === 'session') return facts.isManager ? [{ id: 'bring-players', label: 'Bring Players to Map…' }] : []
  if (invocation === 'area') return [quickOverlayAction(facts)]
  if (facts.mode === 'build') return [...mapCreationActions(facts, 'toolbar'), ...addTokenAction(facts), quickOverlayAction(facts)]
  return [...addTokenAction(facts), placeCharacterAction(facts), quickOverlayAction(facts)]
}

export function mapMenuTitle(target: MapMenuTarget): string {
  if (target.kind === 'map') return 'Map'
  return target.name || (target.kind === 'portrait' ? 'Character' : 'Object')
}

// ---- what a right-click targets ---------------------------------------------

export type ContextCandidate = {
  kind: MapObjectKind
  objectId: string
  label: string
  distancePx: number
  stackRank?: number
}

// Objects that answer a click in each mode. Play is limited to what Play
// already lets a viewer interact with; Build adds the authored object types.
export function candidatesForMode(candidates: ContextCandidate[], mode: MapMenuMode): ContextCandidate[] {
  return mode === 'build'
    ? candidates
    : candidates.filter(candidate => candidate.kind === 'pin' || candidate.kind === 'token' || candidate.kind === 'area-template')
}

export type ContextTargetDecision =
  | { decision: 'map' }
  | { decision: 'object', candidate: ContextCandidate }
  | { decision: 'choose', candidates: ContextCandidate[] }

// Nothing under the pointer is the map itself; exactly one object is that
// object; several are never guessed at -- the viewer picks, topmost first.
// The current selection is deliberately NOT preferred: a right-click on one
// object must not act on another that merely happens to be selected.
export function resolveContextTarget(candidates: ContextCandidate[], mode: MapMenuMode): ContextTargetDecision {
  const eligible = candidatesForMode(candidates, mode)
  if (eligible.length === 0) return { decision: 'map' }
  if (eligible.length === 1) return { decision: 'object', candidate: eligible[0]! }
  const sorted = [...eligible].sort((a, b) => {
    const rankA = a.stackRank ?? -1
    const rankB = b.stackRank ?? -1
    return rankA !== rankB ? rankB - rankA : a.distancePx - b.distancePx
  })
  return { decision: 'choose', candidates: sorted }
}

// ---- placement on screen ----------------------------------------------------

// Keeps a menu of the given size fully inside the viewport, as near the
// requested point as it can. Opens to the left/up of the point when there is no
// room to the right/below.
export function clampMenuPosition(input: {
  x: number
  y: number
  width: number
  height: number
  viewportWidth: number
  viewportHeight: number
  margin?: number
}): { left: number, top: number } {
  const margin = input.margin ?? 8
  const maxLeft = input.viewportWidth - input.width - margin
  const maxTop = input.viewportHeight - input.height - margin
  let left = input.x
  let top = input.y
  if (left > maxLeft) left = input.x - input.width
  if (top > maxTop) top = input.y - input.height
  return {
    left: Math.max(margin, Math.min(left, Math.max(margin, maxLeft))),
    top: Math.max(margin, Math.min(top, Math.max(margin, maxTop)))
  }
}

// An overlay added from the menu is centred on the clicked point and kept
// inside the map.
export function centerRectAt(
  point: { x: number, y: number },
  rect: { width: number, height: number },
  extent: { width: number, height: number }
): { x: number, y: number, width: number, height: number } {
  const x = Math.max(0, Math.min(point.x - rect.width / 2, Math.max(0, extent.width - rect.width)))
  const y = Math.max(0, Math.min(point.y - rect.height / 2, Math.max(0, extent.height - rect.height)))
  return { x, y, width: rect.width, height: rect.height }
}

export const LOCATE_UNAVAILABLE_MESSAGE = 'Not placed on this map'

// ---- Locate ------------------------------------------------------------------

export type LocatableToken = { id: string, layerId: string, sourceType: string, source?: { ref: string } }

export type LocateResult =
  | { result: 'unavailable' }
  | { result: 'focus', tokenId: string, restoreLayerId: string | null }

// Which token Locate brings into view. `tokens` is only what the server already
// lets this viewer see, so nothing hidden can be found here; "no token" and "a
// hidden token" are the same answer. A layer the viewer hid for themselves is
// reported so the page can show it again -- it is their own display choice, and
// no shared setting is involved.
export function resolveLocate(tokens: LocatableToken[], entityId: string, isHiddenByMe: (layerId: string) => boolean): LocateResult {
  const token = tokens.find(item => item.sourceType === 'character' && item.source?.ref === entityId)
  if (!token) return { result: 'unavailable' }
  return { result: 'focus', tokenId: token.id, restoreLayerId: isHiddenByMe(token.layerId) ? token.layerId : null }
}
