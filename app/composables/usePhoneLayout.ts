// usePhoneLayout -- true below the `md` breakpoint (768px), the width at which
// the World workspace switches to its phone layout (bottom navigation, docked
// sheets, bottom-sheet inspector). Client-only: false during SSR and the first
// client render, so markup always hydrates as the wide layout and corrects
// itself once mounted -- the same rule world-workspace.vue's breakpoint watcher
// already follows.
export const PHONE_LAYOUT_QUERY = '(max-width: 767px)'

export function usePhoneLayout() {
  const isPhone = ref(false)
  let query: MediaQueryList | null = null

  function update() {
    isPhone.value = Boolean(query?.matches)
  }

  onMounted(() => {
    query = window.matchMedia(PHONE_LAYOUT_QUERY)
    update()
    query.addEventListener('change', update)
  })

  onBeforeUnmount(() => query?.removeEventListener('change', update))

  return isPhone
}

// A phone held sideways: wide enough for the desktop layout, but too short
// for its expanded side rails. Touch-only, so a short desktop window is not
// affected. Used to START rails collapsed there; each stays toggleable.
export const SHORT_TOUCH_LANDSCAPE_QUERY = '(min-width: 768px) and (max-height: 500px) and (pointer: coarse)'

export function isShortTouchLandscape(): boolean {
  return import.meta.client && window.matchMedia(SHORT_TOUCH_LANDSCAPE_QUERY).matches
}
