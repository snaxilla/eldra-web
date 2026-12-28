import { registerWorkInProgressGuard } from '~/lib/eldra/work-in-progress'

// Declares, for the lifetime of the calling page/component, whether it currently
// holds work that an automatic navigation would lose. See lib/eldra/work-in-progress.ts.
export function useWorkInProgressGuard(isDirty: () => boolean) {
  let unregister: (() => void) | null = null
  onMounted(() => { unregister = registerWorkInProgressGuard(isDirty) })
  onBeforeUnmount(() => { unregister?.(); unregister = null })
}
