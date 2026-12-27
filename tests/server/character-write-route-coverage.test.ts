import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

// Every route that can change saved character state must announce it. The
// announcement happens through the change scope (defineCharacterWriteHandler),
// which collects the marks the persistence helpers make. A new write route
// that forgets it would silently never sync -- this test makes that a failure.
const root = join(process.cwd(), 'server/api/worlds/[id]/characters/[characterId]')

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name)
    return statSync(full).isDirectory() ? walk(full) : [full]
  })
}

// Write-verb routes that do NOT mutate character state, with the reason.
const EXCLUDED: Record<string, string> = {
  'progression/plan.post.ts': 'read-only preview of a level-up plan; nothing is saved until progression/confirm'
}

describe('character write routes announce their changes', () => {
  const writeRoutes = walk(root)
    .map((f) => relative(root, f))
    .filter((f) => /\.(put|post|patch|delete)\.ts$/.test(f))

  it('finds the write routes (guards against the walk silently matching nothing)', () => {
    expect(writeRoutes.length).toBeGreaterThanOrEqual(15)
  })

  for (const route of writeRoutes) {
    it(`${route} runs inside the change scope or is explicitly excluded`, () => {
      if (EXCLUDED[route]) return
      const source = readFileSync(join(root, route), 'utf8')
      expect(source).toMatch(/export default defineCharacterWriteHandler\(/)
    })
  }

  it('the encounter condition/initiative route announces to each combatant', () => {
    const source = readFileSync(join(process.cwd(), 'server/api/worlds/[id]/encounters/[encounterId]/actions.post.ts'), 'utf8')
    expect(source).toMatch(/defineCharacterWriteHandler/)
    // The announcement lives in the canonical writer the route calls.
    const writer = readFileSync(join(process.cwd(), 'server/utils/encounter-actions.ts'), 'utf8')
    expect(writer).toMatch(/markCharacterChanged\(id, 'conditions'\)/)
  })

  it('every persistence helper for a character block marks the change after writing', () => {
    const helpers: Record<string, string> = {
      'character-health.ts': 'health', 'character-inventory.ts': 'inventory', 'character-spellcasting.ts': 'spellcasting',
      'character-notes.ts': 'notes', 'character-ability-scores.ts': 'abilities', 'character-rules-choices.ts': 'choices',
      'character-progression.ts': 'progression'
    }
    for (const [file, domain] of Object.entries(helpers)) {
      const source = readFileSync(join(process.cwd(), 'server/utils', file), 'utf8')
      expect(source, file).toContain(`markCharacterChanged(characterId, '${domain}')`)
    }
    const atomic = readFileSync(join(process.cwd(), 'server/utils/character-resource-atomic.ts'), 'utf8')
    expect(atomic.match(/markCharacterChanged\(input\.characterId, 'resources'\)/g)?.length).toBe(2)
  })
})
