// Which enemy actions can honestly offer a roll button.
//
// Imported enemy actions carry NO structured attack/damage fields: an action is
// { name, action_type, text }. The text, however, keeps 5etools's own
// machine-written tags -- `{@hit 9}` (attack bonus) and `{@damage 2d6 + 5}`
// (damage dice). This reads ONLY those two explicit tags, with strict formats.
// It does not read prose ("+9 to hit", "takes 12 damage"), save DCs, recharge,
// Multiattack or area effects. An action with nothing recognised here simply has
// no roll button and stays fully readable.
//
// A roll made from these is a GM roll with a label naming the enemy; it is
// rolled by the server from the stated expression, but the action itself is not
// validated server-side (enemies have no roll actor), and the UI says so.

export type EnemyActionRoll = {
  kind: 'attack' | 'damage'
  // The exact dice expression sent to the roll service, e.g. "1d20+9".
  expression: string
  // What the button says, e.g. "Attack +9" or "Damage 2d6+5".
  label: string
}

const HIT_TAG = /\{@hit\s+([+-]?\d{1,2})\}/
const ATTACK_TAG = /\{@atk\s+[^}]+\}/
const DAMAGE_TAG = /\{@damage\s+([^}]+)\}/g
const STRICT_DICE = /^(\d{1,3})d(\d{1,3})([+-]\d{1,3})?$/

function strictDice(raw: string): string | null {
  const compact = raw.replace(/\s+/g, '')
  const match = STRICT_DICE.exec(compact)
  if (!match) return null
  const count = Number(match[1])
  const faces = Number(match[2])
  if (count < 1 || count > 100 || faces < 2 || faces > 1000) return null
  return compact
}

export function extractEnemyActionRolls(text: unknown): EnemyActionRoll[] {
  if (typeof text !== 'string' || !text) return []
  const rolls: EnemyActionRoll[] = []

  // An attack roll needs BOTH tags: the attack marker and its bonus.
  const hit = HIT_TAG.exec(text)
  if (ATTACK_TAG.test(text) && hit) {
    const bonus = Number(hit[1])
    const signed = bonus >= 0 ? `+${bonus}` : `${bonus}`
    rolls.push({ kind: 'attack', expression: `1d20${signed}`, label: `Attack ${signed}` })
  }

  const seen = new Set<string>()
  for (const match of text.matchAll(DAMAGE_TAG)) {
    const expression = strictDice(match[1] ?? '')
    if (!expression || seen.has(expression)) continue
    seen.add(expression)
    rolls.push({ kind: 'damage', expression, label: `Damage ${expression}` })
  }
  return rolls
}
