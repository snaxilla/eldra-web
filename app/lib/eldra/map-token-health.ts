// Per-placement enemy health -- shared, pure rules. Every enemy token on a map
// is its OWN creature: its health is stored on the token row, never on the
// source definition, and never copied between two tokens of the same source.
// See .github/docs/architecture/map-tokens.md ("Enemy health").
//
// Nothing here is fabricated: a placement whose source has no usable hit-point
// value starts UNINITIALIZED (`maxHp`/`currentHp` null) until the Owner/GM
// supplies one.

export const MAX_TOKEN_HP = 1_000_000
export const HEALTH_REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/
// How many applied request ids are remembered per token for retry detection.
export const HEALTH_REQUEST_MEMORY = 16

export type TokenHealthState = {
  maxHp: number | null
  currentHp: number | null
  tempHp: number
}

export type TokenHealthView = TokenHealthState & {
  initialized: boolean
  // Concurrency counter, bumped by every applied change.
  revision: number
  // What "initialize from source" would use; null when the source has none.
  sourceMaxHp: number | null
}

export type TokenHealthOp =
  | { op: 'damage', amount: number }
  | { op: 'heal', amount: number }
  | { op: 'set-current', value: number }
  | { op: 'set-temp', value: number }
  | { op: 'set-max', value: number }
  | { op: 'init-from-source' }

export type TokenHealthResult =
  | { ok: true, state: TokenHealthState }
  | { ok: false, reason: string }

export function isTokenHealthInitialized(state: TokenHealthState): boolean {
  return state.maxHp !== null && state.currentHp !== null
}

// A hit-point value that may be stored: a whole number from 0 to the cap.
export function parseHpNumber(value: unknown, { min = 0 }: { min?: number } = {}): number | null {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  if (typeof number !== 'number' || !Number.isInteger(number)) return null
  return number >= min && number <= MAX_TOKEN_HP ? number : null
}

// The source's average hit points as a usable maximum, or null. A missing,
// zero, fractional or absurd value is not turned into a number.
export function usableSourceHitPoints(value: unknown): number | null {
  return parseHpNumber(value, { min: 1 })
}

export function normalizeStoredHealth(row: { maxHp?: unknown, currentHp?: unknown, tempHp?: unknown }): TokenHealthState {
  const maxHp = parseHpNumber(row.maxHp, { min: 1 })
  const currentHp = maxHp === null ? null : parseHpNumber(row.currentHp)
  return {
    maxHp: currentHp === null ? null : maxHp,
    currentHp: maxHp === null ? null : currentHp,
    tempHp: parseHpNumber(row.tempHp) ?? 0
  }
}

// Applies one change. Temporary HP absorbs damage first; healing never passes
// the maximum and never touches temporary HP; lowering the maximum pulls
// current HP down to it but never raises it.
export function applyHealthOp(state: TokenHealthState, change: TokenHealthOp, sourceMaxHp: number | null): TokenHealthResult {
  const initialized = isTokenHealthInitialized(state)

  if (change.op === 'init-from-source') {
    if (initialized) return { ok: false, reason: 'This enemy already has its own health.' }
    if (sourceMaxHp === null) return { ok: false, reason: 'This enemy has no usable hit points to start from. Enter a maximum instead.' }
    return { ok: true, state: { maxHp: sourceMaxHp, currentHp: sourceMaxHp, tempHp: 0 } }
  }

  if (change.op === 'set-max') {
    const value = parseHpNumber(change.value, { min: 1 })
    if (value === null) return { ok: false, reason: 'Maximum HP must be a whole number of at least 1.' }
    if (!initialized) return { ok: true, state: { maxHp: value, currentHp: value, tempHp: state.tempHp } }
    return { ok: true, state: { maxHp: value, currentHp: Math.min(state.currentHp!, value), tempHp: state.tempHp } }
  }

  if (!initialized) return { ok: false, reason: 'Set this enemy\'s hit points first.' }
  const maxHp = state.maxHp!
  const currentHp = state.currentHp!

  switch (change.op) {
    case 'damage': {
      const amount = parseHpNumber(change.amount)
      if (amount === null) return { ok: false, reason: 'Damage must be a whole number, zero or more.' }
      const absorbed = Math.min(state.tempHp, amount)
      return { ok: true, state: { maxHp, currentHp: Math.max(0, currentHp - (amount - absorbed)), tempHp: state.tempHp - absorbed } }
    }
    case 'heal': {
      const amount = parseHpNumber(change.amount)
      if (amount === null) return { ok: false, reason: 'Healing must be a whole number, zero or more.' }
      return { ok: true, state: { maxHp, currentHp: Math.min(maxHp, currentHp + amount), tempHp: state.tempHp } }
    }
    case 'set-current': {
      const value = parseHpNumber(change.value)
      if (value === null) return { ok: false, reason: 'Current HP must be a whole number, zero or more.' }
      return { ok: true, state: { maxHp, currentHp: Math.min(maxHp, value), tempHp: state.tempHp } }
    }
    case 'set-temp': {
      const value = parseHpNumber(change.value)
      if (value === null) return { ok: false, reason: 'Temporary HP must be a whole number, zero or more.' }
      return { ok: true, state: { maxHp, currentHp, tempHp: value } }
    }
  }
}

export function parseTokenHealthOp(body: unknown): TokenHealthOp | null {
  if (!body || typeof body !== 'object') return null
  const input = body as Record<string, unknown>
  switch (input.op) {
    case 'init-from-source':
      return { op: 'init-from-source' }
    case 'damage':
    case 'heal': {
      const amount = parseHpNumber(input.amount)
      return amount === null ? null : { op: input.op, amount }
    }
    case 'set-current':
    case 'set-temp':
    case 'set-max': {
      const value = parseHpNumber(input.value)
      return value === null ? null : { op: input.op, value }
    }
    default:
      return null
  }
}

// Remembers an applied request id, newest last, bounded.
export function rememberRequestId(ids: readonly string[], requestId: string): string[] {
  return [...ids.filter(id => id !== requestId), requestId].slice(-HEALTH_REQUEST_MEMORY)
}
