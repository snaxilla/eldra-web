<script setup lang="ts">
// CharacterSheetBottomSheet -- the bottom-sheet presentation of the sheet's
// contextual inspector (Phase 4C). Extracted unchanged from
// CharacterSheetCompanionLayout.vue so the compact desktop presentation can
// present the SAME inspector content the same way, instead of laying the
// 380px workspace rail over the gameplay columns.
//
// Presentation only: a scrim, a sheet fixed to the bottom of the viewport
// (laid over the page, so the page's own scroll position is never
// touched), and a grip that closes the sheet when swiped down. What goes
// inside is the host's slot -- WorldEntityContextDrawer in its `inline`
// placement. Escape and focus handling stay with CharacterSheetShell.
// Inside a floating sheet window the scrim and sheet lay over the WINDOW, not
// the browser viewport (provided by CharacterSheetView when `embedded`).
const contained = inject<boolean>('eldra-character-sheet-contained', false)

const emit = defineEmits<{
  close: []
}>()

// Below `md` the inspector is a FULL-SCREEN overlay (see the style block): no
// scrim, no peek height, and the page behind is scroll-locked while it is open.
const isPhone = usePhoneLayout()
const props = withDefaults(defineProps<{ open: boolean, label?: string }>(), { label: 'Details' })
useBodyScrollLock(computed(() => props.open && isPhone.value))

const dragOffset = ref(0)
let dragStartY: number | null = null

function onGripStart(event: TouchEvent) {
  dragStartY = event.touches[0]?.clientY ?? null
}

function onGripMove(event: TouchEvent) {
  if (dragStartY === null) return
  dragOffset.value = Math.max(0, (event.touches[0]?.clientY ?? dragStartY) - dragStartY)
}

function onGripEnd() {
  if (dragOffset.value > 80) emit('close')
  dragOffset.value = 0
  dragStartY = null
}
</script>

<template>
  <div
    v-if="open"
    class="eldra-bottom-sheet__scrim"
    :class="contained ? 'is-contained' : ''"
    aria-hidden="true"
    @click="emit('close')"
  />
  <aside
    class="eldra-bottom-sheet"
    :class="[open ? 'is-open' : '', contained ? 'is-contained' : '']"
    :aria-label="label"
    :style="dragOffset ? { translate: `0 ${dragOffset}px` } : undefined"
    data-sheet-region="inspector"
    data-sheet-inspector-host
  >
    <div
      class="eldra-bottom-sheet__grip"
      aria-hidden="true"
      @touchstart.passive="onGripStart"
      @touchmove.passive="onGripMove"
      @touchend="onGripEnd"
      @touchcancel="onGripEnd"
    >
      <span />
    </div>
    <slot />
  </aside>
</template>

<style scoped>
.eldra-bottom-sheet__scrim {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: rgb(0 0 0 / 0.5);
}

.eldra-bottom-sheet {
  display: none;
  position: fixed;
  /* Ends above the World workspace's phone navigation when it is showing
     (--eldra-mobile-nav-h, eldra-mobile.css; 0 otherwise), which already
     covers the safe area -- only without it does the sheet pad for it. */
  inset: auto 0 var(--eldra-mobile-nav-h, 0px);
  z-index: 61;
  height: min(85dvh, 44rem);
  max-height: calc(100dvh - var(--eldra-mobile-nav-h, 0px) - env(safe-area-inset-top));
  padding-bottom: max(0px, calc(env(safe-area-inset-bottom) - var(--eldra-mobile-nav-h, 0px)));
}

.eldra-bottom-sheet__scrim.is-contained,
.eldra-bottom-sheet.is-contained {
  position: absolute;
}

.eldra-bottom-sheet.is-contained {
  bottom: 0;
  height: min(85%, 44rem);
  max-height: none;
  padding-bottom: 0;
}

/* A contained sheet sizes to its container, never the viewport: the wide
   viewport rule below would otherwise centre a 44rem sheet on a ~440px window
   and clip both sides. Higher specificity than that rule, so order is moot. */
.eldra-bottom-sheet.is-contained {
  left: 0;
  right: 0;
  width: auto;
  transform: none;
}

.eldra-bottom-sheet.is-open {
  display: flex;
  flex-direction: column;
}

.eldra-bottom-sheet > :deep(:last-child) {
  flex: 1;
  min-height: 0;
}

.eldra-bottom-sheet__grip {
  display: flex;
  justify-content: center;
  padding: 0.5rem 0 0.25rem;
  margin-bottom: -0.25rem;
  position: relative;
  z-index: 1;
  touch-action: none;
  background: rgb(var(--eldra-panel-rgb) / max(var(--eldra-panel-alpha), 0.94));
  border-top: 1px solid var(--eldra-border);
}

.eldra-bottom-sheet__grip span {
  display: block;
  width: 2.5rem;
  height: 0.25rem;
  border-radius: 999px;
  background: rgb(var(--eldra-accent-rgb) / 0.45);
}

/* On a wide desktop container the sheet is centred at a readable width
   rather than stretched edge to edge. */
@media (min-width: 900px) {
  .eldra-bottom-sheet {
    left: 50%;
    right: auto;
    width: min(44rem, calc(100vw - 2rem));
    transform: translateX(-50%);
    height: min(70dvh, 40rem);
  }
}

/* Phone: a full-screen overlay (the grip and scrim of the old peek sheet are
   gone). Above the phone navigation (z 65) so the last content and the footer
   actions are never covered by it; safe areas keep them off the notch and the
   home indicator. Contained sheets (inside a floating window) are included:
   on a phone the inspector is the whole screen, not a window-sized strip. */
@media (max-width: 767px) {
  .eldra-bottom-sheet__scrim {
    display: none;
  }

  .eldra-bottom-sheet,
  .eldra-bottom-sheet.is-contained {
    position: fixed;
    inset: 0;
    z-index: 66;
    width: 100%;
    height: 100vh;
    height: 100dvh;
    max-height: none;
    transform: none;
    translate: none;
    padding:
      env(safe-area-inset-top)
      env(safe-area-inset-right)
      env(safe-area-inset-bottom)
      env(safe-area-inset-left);
  }

  .eldra-bottom-sheet__grip {
    display: none;
  }
}
</style>
