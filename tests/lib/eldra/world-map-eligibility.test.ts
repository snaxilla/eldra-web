// Unit tests for app/lib/eldra/world-map-eligibility.ts -- the pure
// capability gate behind Map creation/management (CREATION ENTRY
// POINTS, MAP THUMBNAILS, AND MAP WORDING).

import { describe, expect, it } from 'vitest'
import { canEditWorldMaps, canManageMapPinSettings, canManageMapVisibility } from '../../../app/lib/eldra/world-map-eligibility'

describe('canEditWorldMaps', () => {
  it('true when world.map.edit is present', () => {
    expect(canEditWorldMaps(['world.map.edit'])).toBe(true)
  })

  it('false for an ordinary player', () => {
    expect(canEditWorldMaps(['world.read', 'world.character.create'])).toBe(false)
  })

  it('false for an adjacent but distinct capability', () => {
    expect(canEditWorldMaps(['world.entity.edit'])).toBe(false)
  })

  it('false when capabilities is missing/not an array', () => {
    expect(canEditWorldMaps(undefined)).toBe(false)
    expect(canEditWorldMaps(null)).toBe(false)
  })
})

describe('canManageMapVisibility', () => {
  it('true when world.character.edit_any is present (Owner/GM)', () => {
    expect(canManageMapVisibility(['world.character.edit_any'])).toBe(true)
  })

  it('false for a Worldbuilder -- holds world.map.edit but not world.character.edit_any', () => {
    expect(canManageMapVisibility(['world.map.edit', 'world.scene.edit', 'world.entity.edit'])).toBe(false)
  })

  it('false for an ordinary player', () => {
    expect(canManageMapVisibility(['world.read', 'world.character.create'])).toBe(false)
  })

  it('false when capabilities is missing/not an array', () => {
    expect(canManageMapVisibility(undefined)).toBe(false)
    expect(canManageMapVisibility(null)).toBe(false)
  })
})

describe('canManageMapPinSettings', () => {
  it('true when world.settings.edit is present (Owner/GM)', () => {
    expect(canManageMapPinSettings(['world.settings.edit'])).toBe(true)
  })

  it('false for a Worldbuilder -- holds world.map.edit but not world.settings.edit', () => {
    expect(canManageMapPinSettings(['world.map.edit', 'world.scene.edit', 'world.entity.edit'])).toBe(false)
  })

  it('false for an ordinary player', () => {
    expect(canManageMapPinSettings(['world.read', 'world.character.create'])).toBe(false)
  })

  it('false when capabilities is missing/not an array', () => {
    expect(canManageMapPinSettings(undefined)).toBe(false)
    expect(canManageMapPinSettings(null)).toBe(false)
  })
})
