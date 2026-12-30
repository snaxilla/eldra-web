<script setup lang="ts">
// FloatingWindow -- a movable, resizable, minimizable panel laid over a page
// without blocking it (no backdrop; only the window itself takes pointer
// events). The registry (useFloatingWindows) owns position and state; this
// owns the gestures. Keyboard: focus the title bar, then Arrow keys move and
// Shift+Arrow resize. The geometry rules are pure (lib/eldra/floating-window).
import { MINIMIZED_WINDOW_HEIGHT, nudgeWindowRect, type NudgeKey, type WindowRect } from '~/lib/eldra/floating-window'

const props = defineProps<{
  title: string
  rect: WindowRect
  minimized: boolean
  // Position in the stack, 0 = bottom.
  order: number
  // Themed translucent glass (the character sheet, whose own surfaces are glass
  // over the map) instead of the opaque ink slab.
  glass?: boolean
  // Phone layout (mobile pass): the host lays the window out as a full-width
  // panel above the phone navigation, or as a bar when folded away. `dockStyle`
  // is that placement; dragging, resizing and arrow-key nudging do not apply.
  docked?: boolean
  dockStyle?: Record<string, string>
}>()

const emit = defineEmits<{
  'update:rect': [rect: WindowRect]
  'gesture-end': []
  'minimize': [minimized: boolean]
  'close': []
  'focus': []
}>()

function viewport() {
  return { width: window.innerWidth, height: window.innerHeight }
}

const style = computed(() => props.docked && props.dockStyle ? { ...props.dockStyle, zIndex: 70 + props.order } : {
  left: `${props.rect.x}px`,
  top: `${props.rect.y}px`,
  width: `${props.rect.width}px`,
  height: props.minimized ? `${MINIMIZED_WINDOW_HEIGHT}px` : `${props.rect.height}px`,
  zIndex: 70 + props.order
})

function startGesture(event: PointerEvent, mode: 'move' | 'resize') {
  if (props.docked || event.button !== 0) return
  if (mode === 'move' && (event.target as HTMLElement).closest('button')) return
  emit('focus')
  event.preventDefault()
  const target = event.currentTarget as HTMLElement
  target.setPointerCapture?.(event.pointerId)
  const start = { ...props.rect }
  const origin = { x: event.clientX, y: event.clientY }

  function onMove(move: PointerEvent) {
    const dx = move.clientX - origin.x
    const dy = move.clientY - origin.y
    emit('update:rect', mode === 'move'
      ? { ...start, x: start.x + dx, y: start.y + dy }
      : { ...start, width: start.width + dx, height: start.height + dy })
  }
  function onEnd() {
    target.removeEventListener('pointermove', onMove)
    target.removeEventListener('pointerup', onEnd)
    target.removeEventListener('pointercancel', onEnd)
    emit('gesture-end')
  }
  target.addEventListener('pointermove', onMove)
  target.addEventListener('pointerup', onEnd)
  target.addEventListener('pointercancel', onEnd)
}

function onHeaderKeydown(event: KeyboardEvent) {
  if (props.docked || (event.target as HTMLElement).closest('button')) return
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
  event.preventDefault()
  emit('update:rect', nudgeWindowRect(props.rect, event.key as NudgeKey, event.shiftKey && !props.minimized, viewport()))
  emit('gesture-end')
}

function onWindowKeydown(event: KeyboardEvent) {
  // Escape never closes a window that is working beside the map; it only folds
  // it away when focus is inside it.
  if (event.key === 'Escape' && !event.defaultPrevented && !props.minimized) {
    if (document.querySelector('[data-reka-popper-content-wrapper], [role="dialog"][data-state="open"]')) return
    // An inspector open inside the window takes the key first (its own handler
    // closes it); the window only folds on the next Escape.
    if ((event.currentTarget as HTMLElement | null)?.querySelector('.eldra-bottom-sheet.is-open')) return
    emit('minimize', true)
  }
}

// A docked window folded into a bar opens again from a tap anywhere on its bar.
function onHeaderClick(event: MouseEvent) {
  if (!props.docked || !props.minimized || (event.target as HTMLElement).closest('button')) return
  emit('minimize', false)
}
</script>

<template>
  <section
    class="eldra-floating-window fixed flex flex-col overflow-hidden border border-eldra-accent/32 shadow-[0_16px_48px_rgba(0,0,0,0.55)]"
    :class="props.glass ? 'eldra-glass-surface eldra-floating-window-glass' : 'bg-eldra-ink'"
    :style="style"
    role="dialog"
    aria-modal="false"
    :aria-label="title"
    data-floating-window
    @pointerdown.capture="emit('focus')"
    @keydown="onWindowKeydown"
  >
    <header
      class="flex shrink-0 select-none items-center gap-2 border-b border-eldra-accent/20 px-3 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-eldra-accent"
      :class="[props.glass ? 'eldra-floating-window-title' : 'bg-eldra-panel', props.docked ? 'h-11 cursor-pointer' : 'h-10 cursor-move touch-none']"
      :tabindex="props.docked ? undefined : 0"
      :aria-keyshortcuts="props.docked ? undefined : 'ArrowLeft ArrowRight ArrowUp ArrowDown Shift+ArrowLeft Shift+ArrowRight Shift+ArrowUp Shift+ArrowDown'"
      :title="props.docked ? undefined : 'Drag to move. With this bar focused, arrow keys move and Shift+arrow keys resize.'"
      data-floating-window-header
      @pointerdown="startGesture($event, 'move')"
      @keydown="onHeaderKeydown"
      @click="onHeaderClick"
    >
      <h2 class="min-w-0 flex-1 truncate text-sm font-semibold text-eldra-text-strong">
        {{ title }}
      </h2>
      <button
        type="button"
        class="grid place-items-center text-eldra-text-muted hover:bg-white/[0.08] hover:text-eldra-text-strong"
        :class="props.docked ? 'size-11 -mr-1' : 'size-7 pointer-coarse:size-10'"
        :aria-label="minimized ? `Restore ${title}` : `Minimize ${title}`"
        :aria-expanded="!minimized"
        data-floating-window-minimize
        @click="emit('minimize', !minimized)"
      >
        <UIcon
          :name="minimized ? 'i-lucide-maximize-2' : 'i-lucide-minus'"
          class="size-4"
        />
      </button>
      <button
        type="button"
        class="grid place-items-center text-eldra-text-muted hover:bg-white/[0.08] hover:text-eldra-text-strong"
        :class="props.docked ? 'size-11 -mr-2' : 'size-7 pointer-coarse:size-10'"
        :aria-label="`Close ${title}`"
        data-floating-window-close
        @click="emit('close')"
      >
        <UIcon
          name="i-lucide-x"
          class="size-4"
        />
      </button>
    </header>

    <!-- v-show, not v-if: a minimized window keeps what the GM was doing. -->
    <div
      v-show="!minimized"
      class="relative min-h-0 flex-1 overflow-y-auto"
      data-floating-window-body
    >
      <slot />
    </div>

    <div
      v-show="!minimized && !props.docked"
      class="absolute bottom-0 right-0 size-4 cursor-nwse-resize touch-none border-b-2 border-r-2 border-eldra-accent/55"
      aria-hidden="true"
      data-floating-window-resize
      @pointerdown="startGesture($event, 'resize')"
    />
  </section>
</template>
