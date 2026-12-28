// Client rules for a GM-directed map activation (see server/utils/map-activation.ts).
//
// An activation is a one-shot hint. `ageMs` is how old it already was when the
// server handed it over and `ttlMs` its lifetime; the client adds the time it has
// held it, so only elapsed durations are compared and clock skew between the
// server and the browser can never keep an expired command alive.
export type ActivationTiming = { ttlMs: number, ageMs: number }

export function activationIsFresh(activation: ActivationTiming, heldMs = 0): boolean {
  if (!Number.isFinite(activation.ttlMs) || !Number.isFinite(activation.ageMs)) return false
  return activation.ageMs + Math.max(0, heldMs) < activation.ttlMs
}
