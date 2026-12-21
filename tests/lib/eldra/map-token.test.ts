import { describe, expect, it } from 'vitest'
import {
  characterSlotKey,
  clampTokenSize,
  defaultTokenSizeForExtent,
  enemyCopyName,
  enemySlotKey,
  mayReadToken,
  mayReadTokenSource,
  nextEnemyCopy,
  normalizeTokenName,
  parseTokenCoordinate,
  type TokenReadFacts
} from '../../../app/lib/eldra/map-token'
import { withTokenLayer, buildDefaultStack } from '../../../app/lib/eldra/map-layer-stack'

const player: TokenReadFacts = { manager: false, ownsSource: false, layerReadable: true, tokenVisibility: 'world', sourceType: 'character', sourceReadable: true }

describe('token visibility', () => {
  it('requires the layer, then the token, then the character', () => {
    expect(mayReadToken(player)).toBe(true)
    expect(mayReadToken({ ...player, layerReadable: false })).toBe(false)
    expect(mayReadToken({ ...player, tokenVisibility: 'private' })).toBe(false)
    expect(mayReadToken({ ...player, sourceReadable: false })).toBe(false)
  })

  it('always shows Players their own character, but not past a hidden layer', () => {
    const own = { ...player, ownsSource: true, tokenVisibility: 'private' as const, sourceReadable: false }
    expect(mayReadToken(own)).toBe(true)
    expect(mayReadToken({ ...own, layerReadable: false })).toBe(false)
  })

  it('shows a revealed enemy without its source', () => {
    const enemy = { ...player, sourceType: 'enemy' as const, sourceReadable: true }
    expect(mayReadToken({ ...enemy, sourceReadable: false })).toBe(true)
    expect(mayReadTokenSource(enemy)).toBe(false)
    expect(mayReadTokenSource({ ...enemy, manager: true })).toBe(true)
  })
})

describe('token identity', () => {
  it('has one slot per character per map and one per numbered enemy copy', () => {
    expect(characterSlotKey('m', '7')).toBe(characterSlotKey('m', '7'))
    expect(characterSlotKey('m', '7')).not.toBe(characterSlotKey('n', '7'))
    const taken = new Set([enemySlotKey('m', 'e', 1), enemySlotKey('m', 'e', 3)])
    expect(nextEnemyCopy('m', 'e', taken)).toBe(2)
    expect([enemyCopyName('Goblin', 1), enemyCopyName('Goblin', 2)]).toEqual(['Goblin', 'Goblin 2'])
  })

  it('rejects unusable input', () => {
    expect(parseTokenCoordinate(-12.5)).toBe(-12.5)
    for (const value of ['1', Number.NaN, Number.POSITIVE_INFINITY, 1e9, null]) expect(parseTokenCoordinate(value)).toBeNull()
    expect(clampTokenSize(-3)).toBe(64)
    expect(clampTokenSize(1)).toBe(4)
    expect(defaultTokenSizeForExtent({ width: 8000, height: 4000 })).toBe(200)
    expect(normalizeTokenName('  a\n\tb  ')).toBe('a b')
  })
})

describe('token layer on an existing stack', () => {
  it('is added on top of a stack saved without one, and only once', () => {
    const saved = buildDefaultStack().filter(layer => layer.contentType !== 'tokens')
    const upgraded = withTokenLayer(saved)
    expect(upgraded.at(-1)?.layerId).toBe('tokens')
    expect(withTokenLayer(upgraded)).toBe(upgraded)
  })
})
