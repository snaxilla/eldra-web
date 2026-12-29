import { describe, expect, it } from 'vitest'
import { projectCharacterMapSummary } from '../../../app/lib/characters/map-summary'

const resolved = (title: string) => ({ status: 'resolved', entry: { title } })
const blueprint = {
  characterId: '7',
  characterTitle: 'Yani',
  characterImageUrl: '/api/assets/x',
  species: resolved('Elf'),
  class: resolved('Fighter'),
  subclass: { status: 'missing' },
  health: { currentHp: 4, temporaryHp: 2 }
}
const v = (id: string, value: unknown, extra: Record<string, unknown> = {}) => ({ id, label: id, category: 'x', value, ...extra })

const derived = {
  byCategory: {
    'core.health': [
      v('value:hit_points.current', 17, { label: 'Hit Points' }),
      v('value:hit_points.max', 30), v('value:hit_points.temp', 3)
    ],
    'core.defenses': [v('value:defenses.armor_class', 16, { label: 'Armor Class' })],
    'core.proficiency': [
      v('value:speed.walking', 30, { label: 'Walking Speed' }),
      v('value:proficiency_bonus', 2, { label: 'Proficiency Bonus', presentation: { format: 'signed' } }),
      v('value:sense.darkvision', 60, { label: 'Darkvision Range' }),
      v('value:sense.blindsight', 0, { label: 'Blindsight Range' })
    ],
    progression: [v('value:level', 5)],
    'core.abilities': [
      v('value:ability.str', 16, { label: 'Strength', tags: ['ability'] }),
      v('value:ability.str.mod', 3, { label: 'Strength Modifier', tags: ['ability-modifier'] })
    ],
    'core.saves': [
      v('value:save.str.bonus', 5, { label: 'Strength Save', tags: ['save'] }),
      v('value:save.str.proficient', true, { label: 'Strength Save Proficiency' }),
      v('value:save.dex.bonus', 1, { label: 'Dexterity Save', tags: ['save'] }),
      v('value:save.dex.proficient', false, { label: 'Dexterity Save Proficiency' })
    ],
    'core.skills': [
      v('value:skill.stealth.bonus', 4, { label: 'Stealth', tags: ['skill'] }),
      v('value:skill.stealth.proficient', true),
      v('value:skill.arcana.bonus', 0, { label: 'Arcana', tags: ['skill'] }),
      v('value:skill.arcana.proficient', false)
    ]
  },
  resources: [
    { id: 'r1', label: 'Second Wind', max: 1, expended: 0, remaining: 1, recovery: [], presentation: { style: 'pool' } },
    { id: 'r2', label: 'Unused', max: 0, expended: 0, remaining: 0, recovery: [], presentation: { style: 'pool' } }
  ]
} as never

describe('projectCharacterMapSummary', () => {
  const summary = projectCharacterMapSummary(blueprint as never, derived)

  it('identity comes from the assembly and the derived level, nothing invented', () => {
    expect(summary.identity).toEqual({ level: 5, className: 'Fighter', subclassName: null, speciesName: 'Elf' })
    expect(summary.name).toBe('Yani')
    expect(summary.imageUrl).toBe('/api/assets/x')
  })

  it('health is the engine values (saved current/temp + derived max), not the raw blueprint', () => {
    expect(summary.health).toEqual({ current: 17, max: 30, temp: 3 })
  })

  it('headline stats use the engine value formatting', () => {
    expect(summary.stats.map((s) => [s.label, s.value])).toEqual([
      ['Armor Class', '16'], ['Walking Speed', '30'], ['Proficiency Bonus', '+2']
    ])
  })

  it('abilities, saves (with proficiency) and only TRAINED skills', () => {
    expect(summary.abilities).toEqual([{ key: 'value:ability.str', label: 'Strength', score: '16', modifier: '+3' }])
    expect(summary.saves.map((s) => [s.value, s.proficient])).toEqual([['+5', true], ['+1', false]])
    expect(summary.skills.map((s) => s.label)).toEqual(['Stealth'])
  })

  it('senses omit zero ranges; resources omit zero-max pools', () => {
    expect(summary.senses).toEqual([{ key: 'value:sense.darkvision', label: 'Darkvision Range', value: '60' }])
    expect(summary.resources).toEqual([{ id: 'r1', label: 'Second Wind', remaining: 1, max: 1 }])
  })

  it('omits what the package does not declare and invents no passive score', () => {
    const bare = projectCharacterMapSummary(blueprint as never, { byCategory: {}, resources: [] } as never)
    expect(bare.stats).toEqual([])
    expect(bare.abilities).toEqual([])
    expect(bare.senses).toEqual([])
    expect(bare.identity.level).toBeNull()
    expect(JSON.stringify(summary)).not.toMatch(/passive/i)
  })

  it('without the rules half it keeps identity and the SAVED health, with no maximum', () => {
    const noRules = projectCharacterMapSummary(blueprint as never, null, { reason: 'rules-unconfigured', message: 'No rules package.' })
    expect(noRules.health).toEqual({ current: 4, max: null, temp: 2 })
    expect(noRules.rules).toEqual({ available: false, reason: 'rules-unconfigured', message: 'No rules package.' })
    expect(noRules.abilities).toEqual([])
  })

  it('carries nothing a quick reference must not leak', () => {
    const keys = Object.keys(summary)
    for (const forbidden of ['notes', 'inventory', 'spells', 'relationships', 'currency']) expect(keys).not.toContain(forbidden)
  })
})
