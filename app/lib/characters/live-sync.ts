// Character live sync -- the pure ordering rules.
//
// Two small, framework-free pieces, kept pure so the properties the feature
// promises can be tested without a browser:
//
//   createRefreshCoordinator -- turns "something may have changed" signals
//     into authoritative reads while guaranteeing that
//       * a burst of signals becomes one (trailing) read, bounded by maxWait;
//       * a response that was overtaken (a newer read started) is dropped;
//       * a read that overlapped one of THIS view's own writes is never
//         applied -- it may pre-date the write, and applying it would put
//         the old value back on screen; it is simply re-run afterwards;
//       * a signal that arrives while a read is in flight triggers one more
//         read after it (the in-flight response may already be stale);
//       * nothing is applied after dispose().
//
//   reconcileDraftField -- decides what an in-progress local edit should do
//     when the saved value underneath it changes.

export type Timers = {
  setTimeout: (fn: () => void, ms: number) => unknown
  clearTimeout: (handle: unknown) => void
  now: () => number
}

const realTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now()
}

export type RefreshCoordinator = {
  // A saved change elsewhere (or a possible missed one) -- read again.
  requestRefresh: () => void
  // Read as soon as possible (reconnect/online/visible): skips the debounce
  // but still honours local-write and in-flight ordering.
  requestRefreshNow: () => void
  // Bracket one of this view's own writes. Returns an idempotent `end`.
  beginLocalWrite: () => () => void
  dispose: () => void
  // Introspection for tests/diagnostics.
  readonly state: { pendingLocalWrites: number; inFlight: boolean; scheduled: boolean; disposed: boolean }
}

export function createRefreshCoordinator<T>(options: {
  fetchState: () => Promise<T>
  apply: (state: T) => void
  onError?: (error: unknown) => void
  debounceMs?: number
  maxWaitMs?: number
  timers?: Timers
}): RefreshCoordinator {
  const debounceMs = options.debounceMs ?? 80
  const maxWaitMs = options.maxWaitMs ?? 400
  const timers = options.timers ?? realTimers

  let disposed = false
  let pendingLocalWrites = 0
  let writeEpoch = 0
  let requestGen = 0
  let runSeq = 0
  let inFlight = false
  let timer: unknown = null
  let firstRequestAt = 0
  // A request arrived while a local write was pending: run when it ends.
  let blockedByWrite = false

  function clearTimer() {
    if (timer !== null) timers.clearTimeout(timer)
    timer = null
    firstRequestAt = 0
  }

  function schedule(delay: number) {
    if (disposed) return
    const now = timers.now()
    if (firstRequestAt === 0) firstRequestAt = now
    const remainingMax = Math.max(0, firstRequestAt + maxWaitMs - now)
    if (timer !== null) timers.clearTimeout(timer)
    timer = timers.setTimeout(() => {
      timer = null
      firstRequestAt = 0
      void run()
    }, Math.min(delay, remainingMax))
  }

  async function run() {
    if (disposed) return
    if (pendingLocalWrites > 0) {
      blockedByWrite = true
      return
    }
    if (inFlight) {
      // The running read will notice the newer generation and read again.
      return
    }

    const mySeq = ++runSeq
    const genAtStart = requestGen
    const epochAtStart = writeEpoch
    inFlight = true

    let result: T
    try {
      result = await options.fetchState()
    } catch (error) {
      inFlight = false
      if (!disposed) {
        options.onError?.(error)
        // A signal arrived mid-flight: still owed a read.
        if (genAtStart !== requestGen) schedule(debounceMs)
      }
      return
    }
    inFlight = false

    if (disposed) return
    if (mySeq !== runSeq) return // overtaken (cannot happen while serialized, kept as a guard)

    if (pendingLocalWrites > 0 || writeEpoch !== epochAtStart) {
      // This read overlapped a local write; it may pre-date it. Never apply.
      // Re-read once the write(s) finish (immediately if they already have).
      if (pendingLocalWrites > 0) blockedByWrite = true
      else schedule(0)
      return
    }

    options.apply(result)

    if (genAtStart !== requestGen) schedule(debounceMs)
  }

  return {
    requestRefresh() {
      if (disposed) return
      requestGen++
      schedule(debounceMs)
    },
    requestRefreshNow() {
      if (disposed) return
      requestGen++
      clearTimer()
      void run()
    },
    beginLocalWrite() {
      pendingLocalWrites++
      writeEpoch++
      let ended = false
      return () => {
        if (ended) return
        ended = true
        pendingLocalWrites = Math.max(0, pendingLocalWrites - 1)
        writeEpoch++
        if (pendingLocalWrites === 0 && blockedByWrite && !disposed) {
          blockedByWrite = false
          schedule(debounceMs)
        }
      }
    },
    dispose() {
      disposed = true
      clearTimer()
    },
    get state() {
      return { pendingLocalWrites, inFlight, scheduled: timer !== null, disposed }
    }
  }
}

export type DraftReconciliation<T> = {
  draft: T
  // Set when the user has an unsaved edit AND the saved value changed to
  // something different underneath it. `remote` is the new saved value.
  conflict: { remote: T } | null
}

// previousServer: the saved value the draft was last in sync with.
// nextServer:     the saved value now.
// draft:          what the user currently has in the field.
export function reconcileDraftField<T>(
  draft: T,
  previousServer: T,
  nextServer: T,
  equals: (a: T, b: T) => boolean = (a, b) => a === b
): DraftReconciliation<T> {
  if (equals(nextServer, previousServer)) return { draft, conflict: null } // nothing changed remotely
  if (equals(draft, previousServer)) return { draft: nextServer, conflict: null } // clean: follow the server
  if (equals(draft, nextServer)) return { draft, conflict: null } // converged on the same value
  return { draft, conflict: { remote: nextServer } } // dirty and diverged: never overwrite silently
}

// Structural equality for plain JSON-shaped saved state (what the read routes
// return). Used to keep a slice's object identity when a refresh brought back
// the same data, so watchers (and in-progress inputs) are only disturbed by a
// REAL change.
export function valuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => valuesEqual(item, b[index]))
  }
  const ak = Object.keys(a as object)
  const bk = Object.keys(b as object)
  if (ak.length !== bk.length) return false
  return ak.every((key) => key in (b as object) && valuesEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
}
