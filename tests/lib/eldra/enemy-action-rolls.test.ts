import { describe, expect, it } from 'vitest'
import { extractEnemyActionRolls } from '../../../app/lib/eldra/enemy-action-rolls'

const tentacle = '{@atk mw} {@hit 9} to hit, reach 10 ft., one target. {@h}12 ({@damage 2d6 + 5}) bludgeoning damage. If the target is a creature, it must succeed on a {@dc 14} Constitution saving throw. It takes 6 ({@damage 1d12}) acid damage every 10 minutes.'

describe('extractEnemyActionRolls', () => {
  it('reads an attack bonus and every explicit damage expression from the tags', () => {
    expect(extractEnemyActionRolls(tentacle)).toEqual([
      { kind: 'attack', expression: '1d20+9', label: 'Attack +9' },
      { kind: 'damage', expression: '2d6+5', label: 'Damage 2d6+5' },
      { kind: 'damage', expression: '1d12', label: 'Damage 1d12' }
    ])
  })
  it('handles a negative attack bonus', () => {
    expect(extractEnemyActionRolls('{@atk rw} {@hit -1} to hit')[0]).toMatchObject({ expression: '1d20-1' })
  })
  it('offers nothing for Multiattack, saves, or plain prose', () => {
    expect(extractEnemyActionRolls('The aboleth makes three tentacle attacks.')).toEqual([])
    expect(extractEnemyActionRolls('Each creature must succeed on a {@dc 16} Wisdom saving throw or take 12 damage.')).toEqual([])
    expect(extractEnemyActionRolls('+9 to hit, 2d6+5 damage')).toEqual([])
  })
  it('needs both tags for an attack', () => {
    expect(extractEnemyActionRolls('{@hit 9} to hit')).toEqual([])
    expect(extractEnemyActionRolls('{@atk mw} one target.')).toEqual([])
  })
  it('refuses damage that is not a single plain dice expression', () => {
    expect(extractEnemyActionRolls('{@damage 1d8 + 1d6}')).toEqual([])
    expect(extractEnemyActionRolls('{@damage 2d6 * 2}')).toEqual([])
    expect(extractEnemyActionRolls('{@damage 0d6}')).toEqual([])
    expect(extractEnemyActionRolls('{@damage 1d1}')).toEqual([])
    expect(extractEnemyActionRolls('{@damage 5}')).toEqual([])
  })
  it('does not repeat an identical expression, and tolerates non-text', () => {
    expect(extractEnemyActionRolls('{@damage 1d6} then {@damage 1d6}')).toHaveLength(1)
    expect(extractEnemyActionRolls(undefined)).toEqual([])
    expect(extractEnemyActionRolls(12)).toEqual([])
  })
})
