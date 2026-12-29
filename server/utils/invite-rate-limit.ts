// Small in-memory fixed-window limiter for the public invite-link
// registration route. No reusable limiter existed (login has none; the
// password-reset limit is a per-account DB count, not per client), so this is
// deliberately tiny.
//
// HONEST SCOPE: state lives in THIS process. With several app instances the
// effective per-client limit is (limit x instances), and a restart resets it.
// It is a speed bump against scripted abuse from one client, not the real
// bound: the real bound is the per-link provisioning allowance, enforced
// atomically in Postgres (claimInviteLinkRegistrationAtomic), which holds
// across instances and restarts.
const windows = new Map<string, { count: number; resetAt: number }>()

export const INVITE_REGISTRATION_WINDOW_MS = 15 * 60 * 1000
export const INVITE_REGISTRATION_MAX_PER_CLIENT = 10

// Counts this attempt (successful or not). Returns seconds to wait when over.
export function takeInviteRegistrationAttempt(clientKey: string, now = Date.now()): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
  if (windows.size > 5000) {
    for (const [key, value] of windows) if (value.resetAt <= now) windows.delete(key)
  }
  const current = windows.get(clientKey)
  if (!current || current.resetAt <= now) {
    windows.set(clientKey, { count: 1, resetAt: now + INVITE_REGISTRATION_WINDOW_MS })
    return { allowed: true }
  }
  if (current.count >= INVITE_REGISTRATION_MAX_PER_CLIENT) {
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((current.resetAt - now) / 1000)) }
  }
  current.count += 1
  return { allowed: true }
}

export function resetInviteRegistrationLimiterForTesting(): void {
  windows.clear()
}
