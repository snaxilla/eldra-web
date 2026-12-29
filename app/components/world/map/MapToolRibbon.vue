<script setup lang="ts">
// The World Map tool ribbon. Presentational: the page decides which controls a
// viewer gets (lib/eldra/map-tool-panels.ts) and what each one does. Whenever the
// full row does not fit beside the drawer and rail, the controls listed in
// `overflow` move into a labelled "Tools" dropdown (never an unlabelled "⋯"), so
// the ribbon stays one row and the panels below it never collide with it.
import type { MapRibbonControlId } from '~/lib/eldra/map-tool-panels'

export type MapRibbonControl = {
  id: MapRibbonControlId
  label: string
  icon: string
  // Toggle-style controls (a tool or panel that is on).
  pressed?: boolean
  // Controls that open a menu or picker.
  menu?: boolean
  expanded?: boolean
  // Shown but explains instead of acting (e.g. Area Effect before the map has a scale).
  unavailableReason?: string
  // Extra attributes for the button (stable hooks other code relies on).
  attrs?: Record<string, string>
}

const props = defineProps<{
  controls: MapRibbonControl[]
  overflow: MapRibbonControlId[]
  toolsOpen: boolean
}>()

const emit = defineEmits<{
  activate: [payload: { id: MapRibbonControlId, rect: DOMRect }]
  'toggle-tools': []
}>()

const toolsButton = ref<HTMLElement | null>(null)
const toolsMenu = ref<HTMLElement | null>(null)

const ribbon = shallowRef<HTMLElement | null>(null)
const measurer = shallowRef<HTMLElement | null>(null)
// null until measured (SSR and first paint): the md breakpoint decides meanwhile.
const collapsed = ref<boolean | null>(null)

function measure() {
  if (!ribbon.value || !measurer.value) return
  collapsed.value = measurer.value.scrollWidth > ribbon.value.clientWidth + 1
}

let observer: ResizeObserver | null = null
onMounted(() => {
  measure()
  observer = new ResizeObserver(measure)
  if (ribbon.value) observer.observe(ribbon.value)
  if (measurer.value) observer.observe(measurer.value)
})
onBeforeUnmount(() => observer?.disconnect())
watch(() => props.controls.map(control => control.label).join('|'), async () => {
  await nextTick()
  measure()
})
// Room for the full row again: a Tools menu left open has nothing to show.
watch(collapsed, (next) => {
  if (next === false && props.toolsOpen) emit('toggle-tools')
})

// Before measuring, the md breakpoint hides the overflow (a class); once measured,
// v-show does (a `hidden` class would lose to the button's own `inline-flex`).
function hiddenInRow(id: MapRibbonControlId): string {
  return collapsed.value === null && props.overflow.includes(id) ? 'max-md:hidden' : ''
}

function inTools(id: MapRibbonControlId): boolean {
  return collapsed.value === true && props.overflow.includes(id)
}

const toolsWrapperClass = computed(() => {
  if (collapsed.value === null) return 'md:hidden'
  return collapsed.value ? '' : 'hidden'
})

const overflowControls = computed(() => props.controls.filter(control => props.overflow.includes(control.id)))
const overflowActive = computed(() => overflowControls.value.some(control => control.pressed || control.expanded))

// Narrow screens: tighter letter-spacing and no leading icon (the label stays), so
// the core controls and Tools keep to one row down to ~360px.
// `relative z-[31]`: the ribbon's own buttons stay above the Tools dropdown's
// click-away backdrop, so another ribbon button works in one press.
const buttonClass = 'eldra-map-control eldra-map-control-touch relative z-[31] inline-flex min-h-9 items-center gap-2 rounded-none px-3 py-2 text-xs font-semibold uppercase tracking-[0.2em] max-md:gap-1.5 max-md:px-2.5 max-md:tracking-[0.08em] [@media(pointer:coarse)]:min-h-11'

function activate(id: MapRibbonControlId, event: MouseEvent) {
  // A Tools item anchors its panel to the Tools button, which stays on screen.
  const anchor = props.overflow.includes(id) && props.toolsOpen ? toolsButton.value : (event.currentTarget as HTMLElement)
  emit('activate', { id, rect: (anchor ?? (event.currentTarget as HTMLElement)).getBoundingClientRect() })
}

function menuItems(): HTMLElement[] {
  return Array.from(toolsMenu.value?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])
}

watch(() => props.toolsOpen, async (open) => {
  if (!open) return
  await nextTick()
  menuItems()[0]?.focus()
})

function onToolsKeydown(event: KeyboardEvent) {
  const list = menuItems()
  const index = list.indexOf(document.activeElement as HTMLElement)
  if (event.key === 'Escape') {
    // Closing this menu is all Escape does here: never a draft, never a window.
    event.preventDefault()
    event.stopPropagation()
    emit('toggle-tools')
    toolsButton.value?.focus()
  } else if (event.key === 'ArrowDown') {
    event.preventDefault()
    list[(index + 1) % list.length]?.focus()
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    list[(index - 1 + list.length) % list.length]?.focus()
  } else if (event.key === 'Tab') {
    emit('toggle-tools')
  }
}
</script>

<template>
  <div
    ref="ribbon"
    class="pointer-events-none relative flex w-full flex-wrap items-center gap-2 max-md:gap-1.5 [&>*]:pointer-events-auto"
    role="toolbar"
    aria-label="Map tools"
    data-map-ribbon
  >
    <!-- Invisible copy of the full row, measured against the space available. -->
    <div
      ref="measurer"
      class="!pointer-events-none invisible absolute left-0 top-0 flex w-max gap-2 whitespace-nowrap max-md:gap-1.5"
      aria-hidden="true"
      inert
    >
      <span
        v-for="control in props.controls"
        :key="control.id"
        :class="buttonClass"
      >
        <UIcon
          :name="control.icon"
          class="eldra-map-control-icon h-4 w-4 max-md:hidden"
        />
        <span>{{ control.label }}</span>
      </span>
    </div>
    <button
      v-for="control in props.controls"
      v-show="!inTools(control.id)"
      :key="control.id"
      type="button"
      :class="[buttonClass, hiddenInRow(control.id), control.unavailableReason ? 'opacity-70' : '']"
      :aria-pressed="control.menu ? undefined : (control.pressed ?? undefined)"
      :aria-haspopup="control.menu ? 'menu' : undefined"
      :aria-expanded="control.menu ? Boolean(control.expanded) : undefined"
      :aria-disabled="control.unavailableReason ? 'true' : undefined"
      :aria-description="control.unavailableReason || undefined"
      :title="control.unavailableReason || control.label"
      :data-ribbon-control="control.id"
      v-bind="control.attrs"
      @click="activate(control.id, $event)"
    >
      <UIcon
        :name="control.icon"
        class="eldra-map-control-icon h-4 w-4 max-md:hidden"
      />
      <span>{{ control.label }}</span>
    </button>

    <div
      v-if="overflowControls.length"
      class="relative"
      :class="toolsWrapperClass"
    >
      <button
        ref="toolsButton"
        type="button"
        :class="buttonClass"
        aria-haspopup="menu"
        :aria-expanded="props.toolsOpen"
        :aria-pressed="overflowActive && !props.toolsOpen ? true : undefined"
        data-ribbon-tools
        @click="emit('toggle-tools')"
      >
        <UIcon
          name="i-lucide-wrench"
          class="eldra-map-control-icon h-4 w-4 max-md:hidden"
        />
        <span>Tools</span>
        <UIcon
          name="i-lucide-chevron-down"
          class="h-3 w-3"
        />
      </button>
      <div
        v-if="props.toolsOpen"
        class="fixed inset-0 z-30"
        data-ribbon-tools-backdrop
        @pointerdown.self.prevent="emit('toggle-tools')"
        @contextmenu.prevent.self="emit('toggle-tools')"
      />
      <div
        v-if="props.toolsOpen"
        ref="toolsMenu"
        class="eldra-ornate-panel eldra-glass-surface absolute right-0 top-full z-40 mt-1 flex w-56 max-w-[calc(100vw-1.5rem)] flex-col gap-1 rounded-none border p-2"
        role="menu"
        aria-label="Tools"
        data-ribbon-tools-menu
        @keydown="onToolsKeydown"
      >
        <button
          v-for="control in overflowControls"
          :key="control.id"
          type="button"
          role="menuitem"
          class="flex min-h-11 w-full items-center gap-2 rounded-none px-2 text-left text-xs text-eldra-text-soft hover:bg-eldra-accent/14 hover:text-eldra-text-strong focus-visible:bg-eldra-accent/14 focus-visible:text-eldra-text-strong focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-eldra-accent-bright"
          :aria-disabled="control.unavailableReason ? 'true' : undefined"
          :data-ribbon-tools-item="control.id"
          @click="activate(control.id, $event)"
        >
          <UIcon
            :name="control.icon"
            class="h-4 w-4 shrink-0"
          />
          <span class="min-w-0 flex-1 truncate">{{ control.label }}</span>
          <span
            v-if="control.unavailableReason"
            class="shrink-0 text-[10px] text-eldra-text-faint"
          >Needs scale</span>
          <span
            v-else-if="control.pressed"
            class="shrink-0 text-[10px] text-eldra-accent"
          >On</span>
        </button>
      </div>
    </div>
  </div>
</template>
