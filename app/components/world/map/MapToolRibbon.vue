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
const dock = shallowRef<HTMLElement | null>(null)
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
// the controls that moved into Tools are simply not rendered in the dock.
function hiddenInRow(id: MapRibbonControlId): string {
  return collapsed.value === null && props.overflow.includes(id) ? 'max-md:!hidden' : ''
}

const toolsWrapperClass = computed(() => {
  if (collapsed.value === null) return 'md:!hidden'
  return collapsed.value ? '' : '!hidden'
})

const overflowControls = computed(() => props.controls.filter(control => props.overflow.includes(control.id)))
const overflowActive = computed(() => overflowControls.value.some(control => control.pressed || control.expanded))

// The dock groups related tools: view (Layers, Measure), edit (Select, Move),
// create (Add, Area Effect) and play (Encounter, My Character, Session). A group
// is a run of neighbours, separated from the next by a hairline.
const GROUP_OF: Record<MapRibbonControlId, string> = {
  'layers': 'View',
  'measure': 'View',
  'select': 'Edit',
  'move': 'Edit',
  'add': 'Create',
  'area-effect': 'Create',
  'encounter': 'Play',
  'my-character': 'Play',
  'session': 'Play'
}

function grouped(list: MapRibbonControl[]): { label: string, controls: MapRibbonControl[] }[] {
  const groups: { label: string, controls: MapRibbonControl[] }[] = []
  for (const control of list) {
    const label = GROUP_OF[control.id] ?? 'Tools'
    const last = groups[groups.length - 1]
    if (last && last.label === label) last.controls.push(control)
    else groups.push({ label, controls: [control] })
  }
  return groups
}

const allGroups = computed(() => grouped(props.controls))
const dockGroups = computed(() => grouped(collapsed.value === true ? props.controls.filter(control => !props.overflow.includes(control.id)) : props.controls))

const buttonClass = 'eldra-map-dock-btn eldra-map-dock-btn-touch'

// Every transient tool surface (menus, pickers, panels) opens at the dock's left
// edge directly beneath it, wherever the pressed control sits.
function activate(id: MapRibbonControlId, event: MouseEvent) {
  const anchor = dock.value ?? (event.currentTarget as HTMLElement)
  emit('activate', { id, rect: anchor.getBoundingClientRect() })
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
    class="pointer-events-none relative flex w-full items-start [&>*]:pointer-events-auto"
    role="toolbar"
    aria-label="Map tools"
    data-map-ribbon
  >
    <!-- Invisible copy of the full dock, measured against the space available. -->
    <div
      ref="measurer"
      class="eldra-map-dock !pointer-events-none invisible absolute left-0 top-0 w-max"
      aria-hidden="true"
      inert
    >
      <div
        v-for="group in allGroups"
        :key="group.label"
        class="eldra-map-dock-group"
      >
        <span
          v-for="control in group.controls"
          :key="control.id"
          :class="buttonClass"
        >
          <UIcon
            :name="control.icon"
            class="eldra-map-control-icon h-4 w-4"
          />
          <span>{{ control.label }}</span>
        </span>
      </div>
    </div>

    <div
      ref="dock"
      class="eldra-map-dock relative z-[31]"
      data-map-dock
    >
      <div
        v-for="group in dockGroups"
        :key="group.label"
        class="eldra-map-dock-group"
        role="group"
        :aria-label="group.label"
      >
        <button
          v-for="control in group.controls"
          :key="control.id"
          type="button"
          :class="[buttonClass, hiddenInRow(control.id)]"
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
            class="eldra-map-control-icon h-4 w-4"
          />
          <span>{{ control.label }}</span>
        </button>
      </div>

      <div
        v-if="overflowControls.length"
        class="eldra-map-dock-group relative"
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
            class="eldra-map-control-icon h-4 w-4"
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
        class="eldra-map-dock absolute right-0 top-full z-40 mt-1 w-56 !max-w-[calc(100vw-1.5rem)] !flex-col gap-0.5 p-1"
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
  </div>
</template>
