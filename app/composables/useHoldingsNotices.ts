// A private "you received something" notice, shown as a toast. The server sends
// a content-free pointer over the Account's existing World connection (the chat
// stream: no extra EventSource, no polling); this reads the notice through its
// own authorized route (which re-checks current ownership) and shows it. It
// never navigates, focuses or opens anything by itself: "Open" is the Player's
// choice. Each notice id is shown once per session, so a retried grant that
// is announced again does not produce a second toast.
type Notice = { id: number, message: string, openUrl: string }

const shown = new Set<number>()

export function useHoldingsNotices() {
  const toast = useToast()
  const nuxtApp = useNuxtApp()

  async function handle(worldId: string, raw: unknown) {
    let id = 0
    try {
      id = Number((JSON.parse(String(raw)) as { id?: unknown }).id)
    } catch {
      return
    }
    if (!Number.isInteger(id) || id < 1 || shown.has(id)) return
    shown.add(id)
    try {
      const notice = await ($fetch as unknown as (url: string) => Promise<Notice>)(`/api/worlds/${worldId}/notices/${id}`)
      toast.add({
        id: `holdings-notice-${notice.id}`,
        icon: 'i-lucide-gift',
        title: 'Reward received',
        // Plain text: the toast renders this as text, never markup.
        description: notice.message,
        duration: 12_000,
        actions: [{ label: 'Open', onClick: () => { void nuxtApp.runWithContext(() => navigateTo(notice.openUrl)) } }]
      })
    } catch {
      // Not (or no longer) addressed to this viewer, or unreachable: nothing to show.
      shown.delete(id)
    }
  }

  return { handle, forget: () => shown.clear() }
}
