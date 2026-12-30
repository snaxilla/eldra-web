<script setup lang="ts">
// Renders every open floating window over the World Map. Lives on the map page,
// so leaving the page closes them. Windows are closed outright on logout or
// when the signed-in account changes, so nothing protected outlives the session.
import FloatingWindow from '~/components/world/FloatingWindow.vue'
import EnemyTokenPanel from '~/components/world/enemy/EnemyTokenPanel.vue'
import CharacterSheetView from '~/components/characters/CharacterSheetView.vue'
import EncounterRoster from '~/components/world/encounter/EncounterRoster.vue'
import type { EncounterTracker } from '~/composables/useEncounterTracker'
import type { useWorldRolls } from '~/composables/useWorldRolls'
import type { WindowRect } from '~/lib/eldra/floating-window'

const props = defineProps<{
  worldId: string
  rolls: ReturnType<typeof useWorldRolls>
  tracker?: EncounterTracker
  mapId?: string
  selectedTokenId?: string
}>()

const emit = defineEmits<{
  'select-token': [tokenId: string]
  'locate-token': [tokenId: string]
  'open-sheet': [characterId: string, name: string]
  'open-statblock': [tokenId: string, name: string]
}>()

const auth = useAuth()
const registry = useFloatingWindows({
  accountId: computed(() => auth.state.value.accountId ?? null),
  worldId: toRef(props, 'worldId')
})

defineExpose({ open: registry.open, close: registry.close, closeAll: registry.closeAll, windows: registry.windows, recheckAccess: () => recheckAccess() })

watch(() => auth.state.value.accountId, (next, previous) => {
  if (next !== previous) registry.closeAll()
})

// Access can end while a window is open and idle (signed out or switched
// account in another tab, membership removed, character control revoked). A
// window's own requests would only notice on its next action, so while any
// window is open the host re-checks: on a slow timer and whenever the tab
// regains focus. One /auth/me read, plus one cheap read per open
// window (the sheet's assembly, or the enemy token's GM-only health); a 401/403/404 closes that window and its content with it.
// An open Player turn strip is verified the same way (a denial clears it; an outage does not).
const ACCESS_RECHECK_MS = 15000
let recheckTimer: ReturnType<typeof setInterval> | null = null
let rechecking = false

async function recheckAccess() {
  // The Player's turn strip is not a window but holds protected encounter content,
  // so it rides the same sweep (see EncounterTracker.verifyAccess).
  const stripOpen = Boolean(props.tracker?.stripId.value)
  if (rechecking || (registry.windows.value.length === 0 && !stripOpen)) return
  rechecking = true
  try {
    try {
      await auth.fetchMe()
    } catch {
      // A failed check is not proof of lost access; the next one retries.
      return
    }
    if (!auth.state.value.authenticated) {
      registry.closeAll()
      props.tracker?.reset()
      return
    }
    if (stripOpen) await props.tracker?.verifyAccess()
    // (An account change closes everything through the accountId watcher above.)
    for (const entry of [...registry.windows.value]) {
      const probe = entry.kind === 'character-sheet' && entry.subject.characterId
        ? `/api/worlds/${props.worldId}/characters/${entry.subject.characterId}/assembly`
        : entry.kind === 'enemy-statblock' && entry.subject.mapId && entry.subject.tokenId
          ? `/api/worlds/${props.worldId}/maps/${entry.subject.mapId}/tokens/${entry.subject.tokenId}/health`
          : entry.kind === 'encounter-roster'
            ? `/api/worlds/${props.worldId}/encounters`
            : null
      if (!probe) continue
      try {
        await $fetch(probe, { credentials: 'include', headers: { 'cache-control': 'no-cache' } })
      } catch (error) {
        const status = (error as { statusCode?: number, status?: number })?.statusCode ?? (error as { status?: number })?.status
        if (status === 401 || status === 403 || status === 404) registry.close(entry.id)
      }
    }
  } finally {
    rechecking = false
  }
}

function onVisible() {
  if (document.visibilityState === 'visible') void recheckAccess()
}

onMounted(() => {
  window.addEventListener('resize', registry.reclamp)
  window.addEventListener('focus', recheckAccess)
  document.addEventListener('visibilitychange', onVisible)
  recheckTimer = setInterval(recheckAccess, ACCESS_RECHECK_MS)
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', registry.reclamp)
  window.removeEventListener('focus', recheckAccess)
  document.removeEventListener('visibilitychange', onVisible)
  if (recheckTimer) clearInterval(recheckTimer)
  registry.closeAll()
})

function onRect(id: string, rect: WindowRect) {
  registry.setRect(id, rect)
}

// ---- Phone layout (mobile pass) -------------------------------------------------
// Desktop window geometry does not survive a phone: a 440px sheet window on a
// 390px screen is a panel you cannot move out of the way. Below `md` the SAME
// windows (same registry, same identities, same content) are laid out instead:
// the frontmost open one fills the screen above the phone navigation, and every
// other one is folded into a bar stacked just above the navigation -- tap a bar
// to bring that window forward. Nothing about the registry's own state changes
// (a window behind the front one is shown as a bar, not minimized), so going
// back to a wide screen restores every window exactly where it was.
const isPhone = usePhoneLayout()
const PHONE_BAR_HEIGHT = 44

const frontId = computed(() => [...registry.windows.value].reverse().find(entry => !entry.minimized)?.id ?? null)

function shownMinimized(entry: { id: string, minimized: boolean }): boolean {
  return entry.minimized || (isPhone.value && entry.id !== frontId.value)
}

const phoneBars = computed(() => (isPhone.value ? registry.windows.value.filter(shownMinimized).map(entry => entry.id) : []))

function dockStyle(id: string): Record<string, string> | undefined {
  if (!isPhone.value) return undefined
  const nav = 'var(--eldra-mobile-nav-h, 0px)'
  const bar = phoneBars.value.indexOf(id)
  if (bar >= 0) {
    return { left: '0px', right: '0px', top: 'auto', bottom: `calc(${nav} + ${bar * PHONE_BAR_HEIGHT}px)`, width: 'auto', height: `${PHONE_BAR_HEIGHT}px` }
  }
  return { left: '0px', right: '0px', top: 'env(safe-area-inset-top)', bottom: `calc(${nav} + ${phoneBars.value.length * PHONE_BAR_HEIGHT}px)`, width: 'auto', height: 'auto' }
}

function onMinimize(id: string, minimized: boolean) {
  registry.setMinimized(id, minimized)
  // On a phone, opening a bar also brings that window to the front.
  if (!minimized && isPhone.value) registry.raise(id)
}
</script>

<template>
  <ClientOnly>
    <FloatingWindow
      v-for="(entry, order) in registry.windows.value"
      :key="entry.id"
      :title="entry.title"
      :rect="entry.rect"
      :minimized="shownMinimized(entry)"
      :order="order"
      :glass="entry.kind === 'character-sheet'"
      :docked="isPhone"
      :dock-style="dockStyle(entry.id)"
      @update:rect="onRect(entry.id, $event)"
      @gesture-end="registry.persist(entry.id)"
      @minimize="onMinimize(entry.id, $event)"
      @focus="registry.raise(entry.id)"
      @close="registry.close(entry.id)"
    >
      <EnemyTokenPanel
        v-if="entry.kind === 'enemy-statblock'"
        :world-id="worldId"
        :map-id="entry.subject.mapId ?? ''"
        :token-id="entry.subject.tokenId ?? ''"
        :token-name="entry.title"
        :rolls="rolls"
        @unavailable="registry.close(entry.id)"
      />
      <EncounterRoster
        v-if="entry.kind === 'encounter-roster' && tracker"
        :tracker="tracker"
        :map-id="mapId ?? ''"
        :selected-token-id="selectedTokenId"
        @select-token="emit('select-token', $event)"
        @locate-token="emit('locate-token', $event)"
        @open-sheet="(id, name) => emit('open-sheet', id, name)"
        @open-statblock="(id, name) => emit('open-statblock', id, name)"
      />
      <!-- The canonical V2 sheet, in its embedded form: same data, same
           write routes and authorization as the page, laid out for this
           window's own width. -->
      <Suspense v-else-if="entry.kind === 'character-sheet'">
        <CharacterSheetView
          :world-id="worldId"
          :character-id="entry.subject.characterId ?? ''"
          embedded
        />
        <template #fallback>
          <p class="p-4 text-sm text-eldra-text-muted">
            Loading character sheet…
          </p>
        </template>
      </Suspense>
    </FloatingWindow>
  </ClientOnly>
</template>
