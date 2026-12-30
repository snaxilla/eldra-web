<script setup lang="ts">
// WorldBackLink -- the phone Back control on World detail pages (articles).
// Goes back through the browser's own history when the router recorded an
// in-app previous page (so the map returns with its camera, an open sheet with
// its scroll position), naming where that leads ("Back to Map"); after a
// direct visit or reload, when there is nothing to go back to, it leads to the
// World Map instead. Phone only: desktop pages keep their existing chrome.
import { backControl } from '~/lib/eldra/world-mobile-nav'

const props = defineProps<{
  worldId: string
}>()

const router = useRouter()

// history.state only exists in the browser; the server and first client
// render agree on the map fallback, then this corrects itself.
const back = ref<unknown>(null)
onMounted(() => {
  back.value = (window.history.state as { back?: unknown } | null)?.back ?? null
})

const control = computed(() => backControl(props.worldId, back.value))

function go() {
  if (control.value.kind === 'history') router.back()
  else void navigateTo(`/worlds/${props.worldId}`)
}
</script>

<template>
  <button
    type="button"
    class="inline-flex min-h-11 items-center gap-2 pr-3 text-xs font-semibold uppercase tracking-[0.18em] text-eldra-text-soft transition hover:text-eldra-text-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-eldra-accent-bright md:hidden"
    data-world-back
    @click="go"
  >
    <UIcon
      :name="control.kind === 'history' ? 'i-lucide-arrow-left' : 'i-lucide-map'"
      class="size-4"
      aria-hidden="true"
    />
    <span>{{ control.label }}</span>
  </button>
</template>
