// While a full-screen phone overlay is open the page behind it must not scroll
// (touch scrolling or overscroll chaining). Reference-counted, so two overlays
// open at once (an inspector over a sheet) release the lock only when the last
// one closes. It only toggles a class on <html>; the page's own scroll position
// is never touched, so closing returns to exactly where it was.
// The rule lives in eldra-mobile.css and applies below `md` only.
let locks = 0

export function useBodyScrollLock(active: Ref<boolean> | ComputedRef<boolean>) {
  let held = false

  function sync(wanted: boolean) {
    if (!import.meta.client) return
    if (wanted && !held) {
      held = true
      locks += 1
      document.documentElement.classList.add('eldra-scroll-locked')
    } else if (!wanted && held) {
      held = false
      locks = Math.max(0, locks - 1)
      if (locks === 0) document.documentElement.classList.remove('eldra-scroll-locked')
    }
  }

  watch(active, sync, { immediate: true })
  onBeforeUnmount(() => sync(false))
}
