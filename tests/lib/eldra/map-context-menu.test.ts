import { describe, expect, it } from 'vitest'
import {
  candidatesForMode,
  centerRectAt,
  clampMenuPosition,
  isCreationActionId,
  isPlacementTool,
  mapCreationActions,
  mapMenuActions,
  planCreation,
  resolveContextTarget,
  resolveLocate,
  type ContextCandidate,
  type MapMenuFacts
} from '../../../app/lib/eldra/map-context-menu'

const facts = (over: Partial<MapMenuFacts> = {}): MapMenuFacts => ({
  mode: 'play',
  isManager: false,
  placeableCharacters: 1,
  needsPartyChoice: false,
  locatableCharacters: 1,
  roadDrafting: false,
  ...over
})
const ids = (actions: Array<{ id: string }>) => actions.map(action => action.id)
const map = { kind: 'map', x: 10, y: 20 } as const

describe('empty map menu', () => {
  it('Owner/GM in Play: add a combatant, place, locate; no Build actions', () => {
    expect(ids(mapMenuActions(map, facts({ isManager: true })))).toEqual(['add-combatant', 'place-character', 'locate-player', 'add-quick-overlay', 'measure', 'open-encounter', 'bring-players'])
  })

  it('a Player never gets enemy placement or Build actions', () => {
    const actions = ids(mapMenuActions(map, facts()))
    expect(actions).toEqual(['place-character', 'locate-player', 'add-quick-overlay', 'measure', 'open-encounter'])
  })

  it('Build mode offers the four authoring actions, the Owner/GM token, Quick Overlay and the personal ruler', () => {
    expect(ids(mapMenuActions(map, facts({ mode: 'build', isManager: true })))).toEqual(['add-pin', 'add-label', 'add-overlay', 'road', 'add-combatant', 'add-quick-overlay', 'measure'])
    // A Worldbuilder authors but never places GM combatant tokens.
    expect(ids(mapMenuActions(map, facts({ mode: 'build', isManager: false })))).toEqual(['add-pin', 'add-label', 'add-overlay', 'road', 'add-quick-overlay', 'measure'])
    expect(mapMenuActions(map, facts({ mode: 'build', isManager: true })).find(a => a.id === 'add-combatant')!.label).toBe('Add Token…')
  })

  it('Measure is offered in Play and Build to every viewer (a personal ruler, not an edit)', () => {
    for (const mode of ['play', 'build'] as const) expect(ids(mapMenuActions(map, facts({ mode })))).toContain('measure')
  })

  it('setting the scale lives inside the Measure tool: there is no separate menu entry', () => {
    for (const mode of ['play', 'build'] as const) {
      expect(mapMenuActions(map, facts({ mode })).map(a => a.label).join('|')).not.toMatch(/scale/i)
    }
  })

  it('names Measure truthfully while a ruler is already being drawn', () => {
    const label = (measuring: boolean) => mapMenuActions(map, facts({ measuring })).find(a => a.id === 'measure')!.label
    expect(label(false)).toBe('Measure')
    expect(label(true)).toBe('Measure from here')
  })

  it('object menus never offer Measure', () => {
    const pin = { kind: 'pin', id: 'p', name: 'Well' } as const
    for (const mode of ['play', 'build'] as const) {
      expect(ids(mapMenuActions(pin, facts({ mode })))).not.toContain('measure')
    }
  })

  it('names the road action truthfully while a draft is in progress', () => {
    const labels = (drafting: boolean) => mapMenuActions(map, facts({ mode: 'build', roadDrafting: drafting })).find(a => a.id === 'road')!.label
    expect(labels(false)).toBe('Start Road')
    expect(labels(true)).toBe('Add Road Point Here')
  })

  it('explains an unavailable picker rather than hiding it', () => {
    const actions = mapMenuActions(map, facts({ placeableCharacters: 0, locatableCharacters: 0, needsPartyChoice: true }))
    expect(actions.map(a => a.disabledReason)).toEqual(['Choose a Party first', 'Choose a Party first', undefined, undefined, undefined])
    const none = mapMenuActions(map, facts({ locatableCharacters: 0 })).find(a => a.id === 'locate-player')!
    expect(none.disabledReason).toBe('No one is placed on this map')
  })
})

describe('object menus', () => {
  const token = { kind: 'token', id: 't1', name: 'Goblin 2' } as const
  const tokenFacts = (t: NonNullable<MapMenuFacts['token']>) => facts({ token: t })

  it('a redacted enemy token offers no sheet, article, hide or remove to a viewer without control', () => {
    expect(ids(mapMenuActions(token, tokenFacts({ canMove: false, canManage: false, hasSheet: false, hasArticle: false })))).toEqual(['inspect'])
  })

  it('offers Open Stat Block only when the viewer may see the stat block', () => {
    expect(ids(mapMenuActions(token, tokenFacts({ canMove: true, canManage: true, hasSheet: false, hasArticle: false, hasStatBlock: true })))).toContain('open-statblock')
    expect(ids(mapMenuActions(token, tokenFacts({ canMove: true, canManage: true, hasSheet: false, hasArticle: false })))).not.toContain('open-statblock')
    expect(ids(mapMenuActions(token, tokenFacts({ canMove: false, canManage: false, hasSheet: false, hasArticle: false })))).not.toContain('open-statblock')
  })

  it('offers the floating Character Sheet separately from the sheet page', () => {
    const labels = (facts: Parameters<typeof tokenFacts>[0]) => mapMenuActions(token, tokenFacts(facts)).filter(a => a.id === 'open-character-sheet' || a.id === 'open-sheet').map(a => `${a.id}:${a.label}`)
    expect(labels({ canMove: true, canManage: false, hasSheet: true, hasArticle: false, hasCharacterSheet: true })).toEqual(['open-character-sheet:Open Character Sheet', 'open-sheet:Open Sheet Page'])
    expect(labels({ canMove: true, canManage: false, hasSheet: true, hasArticle: false })).toEqual(['open-sheet:Open Sheet Page'])
  })

  it('a controller can remove, and the destructive action names its target', () => {
    const remove = mapMenuActions(token, tokenFacts({ canMove: true, canManage: false, hasSheet: true, hasArticle: true })).find(a => a.id === 'remove-token')!
    expect(remove).toMatchObject({ destructive: true, label: 'Remove Goblin 2…' })
  })

  it('only a manager can hide or reveal, and the label follows the current state', () => {
    const label = (visibility: 'world' | 'private') => mapMenuActions(token, tokenFacts({ canMove: true, canManage: true, visibility, hasSheet: false, hasArticle: false })).find(a => a.id === 'toggle-visibility')!.label
    expect(label('world')).toBe('Hide from Players')
    expect(label('private')).toBe('Reveal to Players')
  })

  it('a pin is inspected in Play and edited or moved in Build', () => {
    const pin = { kind: 'pin', id: 'p', name: 'Well' } as const
    expect(ids(mapMenuActions(pin, facts()))).toEqual(['inspect'])
    expect(ids(mapMenuActions(pin, facts({ mode: 'build' })))).toEqual(['edit', 'move'])
  })

  it('a portrait offers Locate to everyone and placement only to someone who may place', () => {
    const portrait = { kind: 'portrait', id: 'c', name: 'Yani' } as const
    expect(ids(mapMenuActions(portrait, facts({ portrait: { canPlace: false, placed: true } })))).toEqual(['inspect', 'locate'])
    const placed = mapMenuActions(portrait, facts({ portrait: { canPlace: true, placed: true } }))
    expect(placed.map(a => a.label)).toContain('Reposition on Map')
  })
})

describe('portrait manager shortcuts', () => {
  const portrait = { kind: 'portrait', id: 'c', name: 'Yani' } as const
  const manager = { canPlace: true, placed: false, manager: { recipientName: 'Pip' } }

  it('an Owner/GM is offered Send Message and Grant on a Party portrait', () => {
    const actions = mapMenuActions(portrait, facts({ isManager: true, portrait: manager }))
    expect(actions.filter(a => ['send-message', 'grant-rewards'].includes(a.id)).map(a => [a.id, a.label, a.disabledReason])).toEqual([
      ['send-message', 'Send Message…', undefined],
      ['grant-rewards', 'Grant Items or Currency…', undefined]
    ])
  })

  it('a character with no owner shows Send Message unavailable, with the reason', () => {
    const actions = mapMenuActions(portrait, facts({ isManager: true, portrait: { ...manager, manager: { recipientName: null, messageUnavailable: 'No Player owns this character yet.' } } }))
    expect(actions.find(a => a.id === 'send-message')?.disabledReason).toBe('No Player owns this character yet.')
    expect(actions.find(a => a.id === 'grant-rewards')?.disabledReason).toBeUndefined()
  })

  it('Players never see either shortcut, even if manager facts leaked in', () => {
    expect(ids(mapMenuActions(portrait, facts({ isManager: false, portrait: manager })))).toEqual(['inspect', 'locate', 'place-portrait'])
  })

  it('enemy tokens never get these shortcuts', () => {
    const token = { kind: 'token', id: 't', name: 'Goblin' } as const
    const actions = ids(mapMenuActions(token, facts({ isManager: true, token: { canMove: true, canManage: true, hasSheet: false, hasArticle: false } })))
    expect(actions).not.toContain('send-message')
    expect(actions).not.toContain('grant-rewards')
  })
})

describe('what a right-click targets', () => {
  const candidate = (kind: ContextCandidate['kind'], objectId: string, stackRank: number, distancePx = 0): ContextCandidate => ({ kind, objectId, label: objectId, distancePx, stackRank })

  it('nothing under the pointer is the map', () => {
    expect(resolveContextTarget([], 'play')).toEqual({ decision: 'map' })
  })

  it('exactly one object is that object, even if another is selected elsewhere', () => {
    expect(resolveContextTarget([candidate('token', 't', 1)], 'play')).toMatchObject({ decision: 'object', candidate: { objectId: 't' } })
  })

  it('stacked objects are never guessed: the viewer chooses, topmost first', () => {
    const decision = resolveContextTarget([candidate('pin', 'low', 1), candidate('token', 'high', 5)], 'play')
    expect(decision.decision).toBe('choose')
    expect((decision as { candidates: ContextCandidate[] }).candidates.map(c => c.objectId)).toEqual(['high', 'low'])
  })

  it('Play only answers for pins and tokens; Build adds the authored types', () => {
    const all = [candidate('label', 'l', 1), candidate('road', 'r', 1), candidate('overlay', 'o', 1)]
    expect(resolveContextTarget(all, 'play')).toEqual({ decision: 'map' })
    expect(candidatesForMode(all, 'build')).toHaveLength(3)
  })
})

describe('positioning and coordinates', () => {
  const viewport = { viewportWidth: 1000, viewportHeight: 700 }

  it('keeps a menu inside the viewport at every edge', () => {
    const size = { width: 240, height: 180 }
    for (const [x, y] of [[0, 0], [990, 10], [10, 690], [995, 695], [500, 350]]) {
      const { left, top } = clampMenuPosition({ x, y, ...size, ...viewport })
      expect(left).toBeGreaterThanOrEqual(8)
      expect(top).toBeGreaterThanOrEqual(8)
      expect(left + size.width).toBeLessThanOrEqual(viewport.viewportWidth - 8)
      expect(top + size.height).toBeLessThanOrEqual(viewport.viewportHeight - 8)
    }
  })

  it('opens beside the pointer when there is room, and flips when there is not', () => {
    expect(clampMenuPosition({ x: 100, y: 100, width: 240, height: 180, ...viewport })).toEqual({ left: 100, top: 100 })
    expect(clampMenuPosition({ x: 900, y: 600, width: 240, height: 180, ...viewport })).toEqual({ left: 660, top: 420 })
  })

  it('survives a viewport smaller than the menu', () => {
    const { left, top } = clampMenuPosition({ x: 50, y: 50, width: 240, height: 180, viewportWidth: 200, viewportHeight: 150 })
    expect(left).toBe(8)
    expect(top).toBe(8)
  })

  it('centres a new overlay on the clicked point and keeps it on the map', () => {
    const extent = { width: 2000, height: 1400 }
    expect(centerRectAt({ x: 1000, y: 700 }, { width: 400, height: 200 }, extent)).toEqual({ x: 800, y: 600, width: 400, height: 200 })
    expect(centerRectAt({ x: 10, y: 1390 }, { width: 400, height: 200 }, extent)).toEqual({ x: 0, y: 1200, width: 400, height: 200 })
    expect(centerRectAt({ x: 1999, y: 5 }, { width: 400, height: 200 }, extent)).toEqual({ x: 1600, y: 0, width: 400, height: 200 })
  })
})

describe('Locate', () => {
  const tokens = [
    { id: 't-yani', layerId: 'tokens', sourceType: 'character', source: { ref: 'yani' } },
    { id: 't-wraith', layerId: 'tokens', sourceType: 'enemy', source: { ref: 'yani' } },
    { id: 't-sam', layerId: 'mine', sourceType: 'character', source: { ref: 'sam' } }
  ]
  const never = () => false

  it('finds the character token the viewer can see, and only a character token', () => {
    expect(resolveLocate(tokens, 'yani', never)).toEqual({ result: 'focus', tokenId: 't-yani', restoreLayerId: null })
  })

  it('has one neutral answer for absent and hidden alike', () => {
    expect(resolveLocate(tokens, 'nobody', never)).toEqual({ result: 'unavailable' })
    expect(resolveLocate([], 'yani', never)).toEqual({ result: 'unavailable' })
  })

  it('reports a layer the viewer hid for themselves so it can be shown again', () => {
    expect(resolveLocate(tokens, 'sam', layerId => layerId === 'mine')).toEqual({ result: 'focus', tokenId: 't-sam', restoreLayerId: 'mine' })
  })
})

describe('Quick Overlay availability', () => {
  it('is offered in Play from the right-click menu and the Play Actions menu (empty map), for Players and GMs', () => {
    for (const isManager of [false, true]) {
      expect(ids(mapMenuActions(map, facts({ isManager }), 'point'))).toContain('add-quick-overlay')
      expect(ids(mapMenuActions({ ...map }, facts({ isManager }), 'point'))).toContain('add-quick-overlay')
    }
  })
  it('is in the ribbon Add… list in both modes, and is the whole Area Effect list', () => {
    expect(ids(mapMenuActions(map, facts(), 'toolbar'))).toContain('add-quick-overlay')
    expect(ids(mapMenuActions(map, facts({ mode: 'build' }), 'toolbar'))).toContain('add-quick-overlay')
    expect(ids(mapMenuActions(map, facts(), 'area'))).toEqual(['add-quick-overlay'])
  })
  it('explains itself instead of acting before the map has a scale', () => {
    const [action] = mapMenuActions(map, facts({ quickOverlay: { available: false, reason: 'The GM hasn\'t set this map\'s scale.' } }), 'area')
    expect(action!.disabledReason).toBe('The GM hasn\'t set this map\'s scale.')
  })
})

describe('creation actions shared by right-click and toolbar Add…', () => {
  const build = (over: Partial<MapMenuFacts> = {}) => facts({ mode: 'build', ...over })

  it('lists exactly the same actions, in the same order, for both entry points', () => {
    const menu = mapMenuActions(map, build(), 'point')
    const toolbar = mapMenuActions(map, build(), 'toolbar')
    expect(ids(toolbar)).toEqual(ids(menu).filter(id => id !== 'measure'))
    expect(ids(toolbar)).toEqual(['add-pin', 'add-label', 'add-overlay', 'road', 'add-quick-overlay'])
  })

  it('offers no authoring actions outside Build, from either entry point', () => {
    expect(mapCreationActions(facts(), 'toolbar')).toEqual([])
    expect(ids(mapMenuActions(map, facts({ isManager: true }), 'toolbar'))).not.toContain('add-pin')
  })

  it('Play Add… reuses the existing gameplay creation actions; combatants stay Owner/GM only', () => {
    expect(ids(mapMenuActions(map, facts({ isManager: true }), 'toolbar'))).toEqual(['add-combatant', 'place-character', 'add-quick-overlay'])
    expect(ids(mapMenuActions(map, facts({ isManager: false }), 'toolbar'))).toEqual(['place-character', 'add-quick-overlay'])
    // The same definition as the right-click menu, including why it is unavailable.
    const ribbon = mapMenuActions(map, facts({ placeableCharacters: 0, needsPartyChoice: true }), 'toolbar').find(a => a.id === 'place-character')
    const point = mapMenuActions(map, facts({ placeableCharacters: 0, needsPartyChoice: true }), 'point').find(a => a.id === 'place-character')
    expect(ribbon).toEqual(point)
  })

  it('Add… never offers point-only actions (Locate, Measure from here)', () => {
    for (const mode of ['play', 'build'] as const) {
      const all = ids(mapMenuActions(map, facts({ mode, isManager: true }), 'toolbar'))
      expect(all).not.toContain('locate-player')
      expect(all).not.toContain('measure')
    }
  })

  it('Build Add… lists the authoring actions, then the Owner/GM token, then Quick Overlay', () => {
    expect(ids(mapMenuActions(map, build({ isManager: true }), 'toolbar'))).toEqual(['add-pin', 'add-label', 'add-overlay', 'road', 'add-combatant', 'add-quick-overlay'])
  })

  it('Session… is Bring Players for the Owner/GM, and nothing for anyone else', () => {
    expect(ids(mapMenuActions(map, facts({ isManager: true }), 'session'))).toEqual(['bring-players'])
    expect(mapMenuActions(map, facts({ isManager: false }), 'session')).toEqual([])
    expect(mapMenuActions(map, build({ isManager: false }), 'session')).toEqual([])
  })

  it('only the contextual road label differs between the entry points', () => {
    const label = (invocation: 'point' | 'toolbar', roadDrafting: boolean) =>
      mapCreationActions({ mode: 'build', roadDrafting }, invocation).find(a => a.id === 'road')!.label
    expect(label('point', true)).toBe('Add Road Point Here')
    expect(label('toolbar', true)).toBe('Draw Road')
    expect(label('toolbar', false)).toBe('Draw Road')
  })

  it('a toolbar list is never offered for an object or portrait target', () => {
    expect(mapMenuActions({ kind: 'pin', id: '1', name: 'P' }, build(), 'toolbar')).toEqual([])
  })

  it('a right-click plan carries the clicked point; the toolbar plan carries none', () => {
    expect(planCreation('add-pin', { x: 5, y: 6 })).toEqual({ tool: 'pin', point: { x: 5, y: 6 } })
    expect(planCreation('add-pin', null)).toEqual({ tool: 'pin', point: null })
    expect(planCreation('add-label', null).tool).toBe('text')
    expect(planCreation('add-overlay', { x: 1, y: 2 }).tool).toBe('image-overlay')
    expect(planCreation('road', null).tool).toBe('road')
  })

  it('every offered creation action has a plan, and only they are creation ids', () => {
    for (const action of mapCreationActions({ mode: 'build', roadDrafting: false }, 'toolbar')) {
      expect(isCreationActionId(action.id)).toBe(true)
    }
    expect(isCreationActionId('add-combatant')).toBe(false)
    expect(isCreationActionId('move')).toBe(false)
  })

  it('placement tools are the four creation tools; Select and Move are not', () => {
    for (const tool of ['pin', 'text', 'image-overlay', 'road']) expect(isPlacementTool(tool)).toBe(true)
    for (const tool of ['select', 'move', '', null, undefined]) expect(isPlacementTool(tool)).toBe(false)
  })
})

describe('pin Reveal / Hide from the Play menu', () => {
  const pin = { kind: 'pin', id: 'p1', name: 'Idiot Cliff' } as const

  it('offers Reveal to Players for a hidden pin and Hide from Players for a revealed one, to managers in Play', () => {
    expect(mapMenuActions(pin, facts({ pin: { canManage: true, revealed: false } })).find(a => a.id === 'toggle-pin-visibility')?.label).toBe('Reveal to Players')
    expect(mapMenuActions(pin, facts({ pin: { canManage: true, revealed: true } })).find(a => a.id === 'toggle-pin-visibility')?.label).toBe('Hide from Players')
  })

  it('offers it to nobody else, and not in Build', () => {
    expect(ids(mapMenuActions(pin, facts({ pin: { canManage: false, revealed: false } })))).toEqual(['inspect'])
    expect(ids(mapMenuActions(pin, facts()))).toEqual(['inspect'])
    expect(ids(mapMenuActions(pin, facts({ mode: 'build', pin: { canManage: true, revealed: false } })))).toEqual(['edit', 'move'])
  })
})
