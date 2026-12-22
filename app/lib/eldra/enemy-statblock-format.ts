/* eslint-disable @typescript-eslint/no-explicit-any -- moved verbatim from the Enemies page; its records are loosely typed Directus rows. */
// Enemy stat-block presentation helpers -- the one place that turns a raw
// enemy record (statblock / actions / monsterProfile, as served by the Enemies
// catalogue and by the map's encounter-private stat block route) into display
// text. Moved verbatim out of pages/worlds/[id]/enemies.vue so the Enemies page
// and the map's floating stat block render identically.

export function initialsFor(name: string) {
  const words = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)

  if (!words.length) return '?'
  return words.map(w => w[0]?.toUpperCase() || '').join('')
}

export function enemyReadableText(value: any): string {
  if (value === null || value === undefined) return ''

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }

  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed || trimmed === '[object Object]') return ''

    if (
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    ) {
      try {
        return enemyReadableText(JSON.parse(trimmed))
      } catch { /* not JSON: use the text as is */ }
    }

    return trimmed
  }

  if (Array.isArray(value)) {
    return value
      .map(enemyReadableText)
      .map((item) => item.trim())
      .filter((item) => item && item !== '[object Object]')
      .filter((item, index, list) => list.indexOf(item) === index)
      .join(' / ')
  }

  if (typeof value === 'object') {
    const type = enemyReadableText(value.type || value.creature_type || value.creatureType || '')
    const tags = Array.isArray(value.tags)
      ? value.tags.map(enemyReadableText).filter(Boolean)
      : []

    if (type && tags.length) return `${type} (${tags.join(', ')})`
    if (type) return type

    for (const key of [
      'label',
      'name',
      'title',
      'value',
      'cr',
      'challenge_rating',
      'challengeRating',
      'alignment',
      'size'
    ]) {
      const found = enemyReadableText(value[key])
      if (found) return found
    }

    return Object.values(value)
      .map(enemyReadableText)
      .map((item) => item.trim())
      .filter((item) => item && item !== '[object Object]')
      .slice(0, 3)
      .join(' / ')
  }

  return ''
}

export function formatSize(value: any) {
  const clean = enemyReadableText(value)
  return clean || '-'
}

export function formatAlignment(value: any) {
  const clean = enemyReadableText(value)
  return clean || '-'
}

export function formatLanguages(value: any) {
  const clean = enemyReadableText(value)
  return clean || '-'
}

export function formatCreatureType(value: any) {
  const clean = enemyReadableText(value)
  return clean || '-'
}

export function scoreMod(score: number | null | undefined) {
  if (typeof score !== 'number') return ''
  const mod = Math.floor((score - 10) / 2)
  return `${mod >= 0 ? '+' : ''}${mod}`
}

export function actionTypeLabel(value: string) {
  if (value === 'trait') return 'Trait'
  if (value === 'bonus') return 'Bonus Action'
  if (value === 'reaction') return 'Reaction'
  if (value === 'legendary') return 'Legendary'
  if (value === 'mythic') return 'Mythic'
  if (value === 'lair') return 'Lair'
  return 'Action'
}

export function looksLikeDescriptiveParagraph(value: string) {
  const text = String(value || '').trim()
  if (!text) return false
  if (text.length < 40) return false
  if (!/[a-z]/i.test(text)) return false
  if (text.includes('|')) return false
  return true
}

export function findFirstDescriptiveText(value: any): string {
  if (value == null) return ''

  if (typeof value === 'string') {
    const text = value.trim()
    return looksLikeDescriptiveParagraph(text) ? text : ''
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findFirstDescriptiveText(item)
      if (found) return found
    }
    return ''
  }

  if (typeof value === 'object') {
    if (typeof value.entry === 'string') {
      const text = value.entry.trim()
      if (looksLikeDescriptiveParagraph(text)) return text
    }

    if (Array.isArray(value.entries)) {
      const found = findFirstDescriptiveText(value.entries)
      if (found) return found
    }

    if (Array.isArray(value.items)) {
      const found = findFirstDescriptiveText(value.items)
      if (found) return found
    }
  }

  return ''
}

export function getEnemySummary(enemy: any) {
  const fluffSummary = findFirstDescriptiveText(enemy?.monsterProfile?.fluff_json?.entries)
  if (fluffSummary) return fluffSummary

  const storedSummary = String(enemy?.summary || '').trim()
  if (looksLikeDescriptiveParagraph(storedSummary)) return storedSummary

  return storedSummary
}

export function enemyTitleCase(value: any) {
  return enemyReadableText(value)
    .replace(/_/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
}

export function parseJsonish(value: any) {
  if (typeof value !== 'string') return value

  const trimmed = value.trim()
  if (!trimmed) return value

  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      return JSON.parse(trimmed)
    } catch {
      return value
    }
  }

  return value
}

export function enemyChallengeValue(enemy: any) {
  const raw = parseJsonish(enemy?.statblock?.challenge_rating)

  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return String(raw.cr ?? raw.challenge_rating ?? raw.challengeRating ?? raw.value ?? '').trim()
  }

  return String(raw ?? '').replace(/^CR\s*/i, '').trim()
}

export function enemyChallengeLabel(enemy: any) {
  return enemyChallengeValue(enemy) || '—'
}

export function enemyCreatureTypeLabel(enemy: any) {
  const formatted = formatCreatureType(enemy?.statblock?.creature_type)
  const label = enemyTitleCase(formatted === '-' ? '' : formatted)

  if (!label || label === '[Object Object]') return 'Unknown Type'

  return label
}

export function enemySummaryText(enemy: any): string {
  if (enemy?.monsterProfile?.fluff_markdown) return enemy.monsterProfile.fluff_markdown
  return getEnemySummary(enemy)
}
