import { describe, expect, it } from 'vitest'
import { worldNavItems } from '~/lib/eldra/world-nav'
import {
  backControl,
  isCharacterPath,
  mapReturnDestination,
  mobileNavLocation,
  myCharacterDestination
} from '~/lib/eldra/world-mobile-nav'

const player = worldNavItems('7', { isPlatformAdmin: false, capabilities: ['world.read'] })

describe('worldNavItems', () => {
  it('offers no dead Overview link (no such route exists)', () => {
    expect(player.some(item => item.to.endsWith('/overview') || item.label === 'Overview')).toBe(false)
  })

  it('shows a Player no Game Admin, Media Gallery or Importer', () => {
    const labels = player.map(item => item.label)
    expect(labels).not.toContain('Game Admin')
    expect(labels).not.toContain('Media Gallery')
    expect(labels).not.toContain('Importer')
    expect(labels[0]).toBe('World Map')
  })

  it('adds each gated destination only for its own capability', () => {
    const builder = worldNavItems('7', { isPlatformAdmin: false, capabilities: ['world.entity.edit'] }).map(item => item.label)
    expect(builder).toContain('Media Gallery')
    expect(builder).not.toContain('Importer')
    const owner = worldNavItems('7', { isPlatformAdmin: true, capabilities: ['world.entity.edit', 'world.content.bind_pack'] }).map(item => item.label)
    expect(owner).toEqual(expect.arrayContaining(['Game Admin', 'Media Gallery', 'Importer']))
  })
})

describe('mobileNavLocation', () => {
  it('puts the World Map (with or without a map query) on Map', () => {
    expect(mobileNavLocation('/worlds/7', '7', player).place).toBe('map')
    expect(mobileNavLocation('/worlds/7/?map=harbour', '7', player).place).toBe('map')
  })

  it('puts sheets, the roster and the creator on My Character', () => {
    for (const path of ['/worlds/7/characters', '/worlds/7/characters/create-v2?returnTo=%2F', '/worlds/7/characters/12/sheet-v2', '/worlds/7/entities/12/sheet']) {
      expect(mobileNavLocation(path, '7', player)).toMatchObject({ place: 'character', section: { label: 'Characters' } })
    }
  })

  it('names the section a secondary page belongs to', () => {
    expect(mobileNavLocation('/worlds/7/spells', '7', player)).toMatchObject({ place: 'more', section: { label: 'Spells' } })
    expect(mobileNavLocation('/worlds/7/timelines/3', '7', player)).toMatchObject({ place: 'more', section: { label: 'Timelines' } })
    expect(mobileNavLocation('/worlds/7/campaigns/9?tab=party', '7', player).section?.label).toBe('Campaigns')
  })

  it('does not confuse Maps (the gallery) with the World Map, or a prefix with a section', () => {
    expect(mobileNavLocation('/worlds/7/maps', '7', player)).toMatchObject({ place: 'more', section: { label: 'Maps' } })
    expect(mobileNavLocation('/worlds/7/spellsandmore', '7', player).section).toBeNull()
  })

  it('leaves an article page on More without claiming a section', () => {
    expect(mobileNavLocation('/worlds/7/entities/55', '7', player)).toEqual({ place: 'more', section: null })
  })

  it('treats another World as no section of this one', () => {
    expect(isCharacterPath('/worlds/70/characters', '7')).toBe(false)
    expect(mobileNavLocation('/worlds/70', '7', player).place).toBe('more')
  })
})

describe('myCharacterDestination', () => {
  it('opens the only character straight away, otherwise the roster', () => {
    expect(myCharacterDestination('7', [{ id: '12' }])).toBe('/worlds/7/characters/12/sheet')
    expect(myCharacterDestination('7', [])).toBe('/worlds/7/characters')
    expect(myCharacterDestination('7', [{ id: '12' }, { id: '13' }])).toBe('/worlds/7/characters')
  })
})

describe('mapReturnDestination', () => {
  it('returns to the last map viewed in this World', () => {
    expect(mapReturnDestination('7', '/worlds/7?map=harbour')).toBe('/worlds/7?map=harbour')
  })

  it('never returns to another World or a non-map page', () => {
    expect(mapReturnDestination('7', '/worlds/8?map=harbour')).toBe('/worlds/7')
    expect(mapReturnDestination('7', '/worlds/7/spells')).toBe('/worlds/7')
    expect(mapReturnDestination('7', null)).toBe('/worlds/7')
    expect(mapReturnDestination('7', 'https://elsewhere.example/worlds/7')).toBe('/worlds/7')
  })
})

describe('backControl', () => {
  it('names the map when that is where the viewer came from', () => {
    expect(backControl('7', '/worlds/7?map=harbour')).toEqual({ kind: 'history', label: 'Back to Map' })
  })

  it('names the sheet or roster, and is plain Back otherwise', () => {
    expect(backControl('7', '/worlds/7/characters/12/sheet-v2')).toEqual({ kind: 'history', label: 'Back to Sheet' })
    expect(backControl('7', '/worlds/7/characters')).toEqual({ kind: 'history', label: 'Back to Characters' })
    expect(backControl('7', '/worlds/7/locations')).toEqual({ kind: 'history', label: 'Back' })
  })

  it('leads to the World Map when there is no in-app previous page', () => {
    expect(backControl('7', null)).toEqual({ kind: 'map', label: 'World Map' })
    expect(backControl('7', 'https://elsewhere.example/')).toEqual({ kind: 'map', label: 'World Map' })
  })
})
