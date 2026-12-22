// One live connection per World per browser tab, shared by every Roll
// composable instance that wants it (a map page's tray, an embedded floating
// Character Sheet, ...). Reference-counted: the connection opens for the first
// subscriber and closes with the last. Pure of any browser global -- the caller
// supplies how to open it -- so the sharing rule is testable on its own.

export type SharedStreamSource = {
  addEventListener: (type: string, listener: (event: MessageEvent) => void) => void
  removeEventListener: (type: string, listener: (event: MessageEvent) => void) => void
  close: () => void
}

type Entry = { source: SharedStreamSource, subscribers: number }

export function createSharedStreamRegistry<S extends SharedStreamSource>(open: (worldId: string) => S) {
  const entries = new Map<string, Entry>()

  return {
    // Returns an unsubscribe function; calling it more than once is harmless.
    subscribe(worldId: string, eventType: string, listener: (event: MessageEvent) => void): () => void {
      let entry = entries.get(worldId)
      if (!entry) {
        entry = { source: open(worldId), subscribers: 0 }
        entries.set(worldId, entry)
      }
      entry.subscribers += 1
      entry.source.addEventListener(eventType, listener)
      const held = entry
      let done = false
      return () => {
        if (done) return
        done = true
        held.source.removeEventListener(eventType, listener)
        held.subscribers -= 1
        if (held.subscribers <= 0) {
          held.source.close()
          if (entries.get(worldId) === held) entries.delete(worldId)
        }
      }
    },
    openCount(): number {
      return entries.size
    }
  }
}
