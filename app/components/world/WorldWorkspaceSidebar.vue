<script setup lang="ts">
import WorldSearchControl from '~/components/world/WorldSearchControl.vue'
import { buildCardThumbnailUrl } from '~/lib/media/thumbnail-url'
import { useAuth } from '~/composables/useAuth'

const props = defineProps<{
  world: any
  collapsed: boolean
  mode: 'play' | 'build'
  // Beta Zero audit, Issue 2: whether the current Principal holds the
  // capability that gates Build mode for this World (computed server-side
  // in server/api/worlds/[id]/index.get.ts via the real can(), passed down
  // from world-workspace.vue -- this component makes no permission decision
  // of its own, it only renders what it is told).
  canBuild: boolean
  // Map-Only Navigation Controls fix: whether the CURRENT route is the
  // actual interactive World Map (app/pages/worlds/[id]/index.vue) -- the
  // one surface that places/edits pins (`mode === 'build'`) and renders
  // them (`showPins`). Passed down from world-workspace.vue's own
  // `isFullBleedMap` (`pageKey.value === 'world-map'`), the SAME route-type
  // abstraction the layout already uses for its full-bleed map styling --
  // not re-derived here from the raw pathname, which previously also
  // matched `/worlds/:id/maps` (the map GALLERY/upload page: no pins, and
  // its own `mode` state is read nowhere, confirmed by tracing maps.vue).
  // Gates BOTH the Play/Build toggle AND `showPins` below -- both are
  // Map-only controls.
  //
  // PRODUCT REGRESSION, corrected. A prior fix for a missing-Edit bug
  // removed `isMapPage` from the Play/Build toggle entirely, reasoning
  // that `mode` had grown beyond map-only pin editing once
  // WorldEntityInteractivePage.vue started gating its own Edit/Delete
  // actions on `mode === 'build'` too. The owner's product decision is
  // that this was backwards: Play/Build belongs EXCLUSIVELY to the World
  // Map (pin placement/editing), and entity editing must never depend on
  // it at all. The correct fix (done in WorldEntityInteractivePage.vue,
  // not here) is to gate entity Edit/Delete on the caller's actual
  // capability instead of on this toggle -- which makes the toggle
  // map-only again, correctly, with no loss of entity-editing reachability
  // anywhere.
  isMapPage: boolean
  // World-Wide Search pass -- true on the two character-sheet surfaces
  // (see world-workspace.vue's own `hideWorldSearch` comment for why).
  // Hides the search control entirely rather than mounting it disabled,
  // so there is no visible-but-inert entry point left on those two
  // routes.
  hideSearch?: boolean
}>()

const emit = defineEmits<{
  (e: 'toggle-collapse'): void
  (e: 'set-mode', mode: 'play' | 'build'): void
}>()

const showPins = useState<boolean>('world-map-show-pins', () => true)

const worldId = computed(() => String(props.world?.id || ''))

// Player world navigation cleanup -- Game Admin, Media Gallery, and
// Importer are hidden from Players by mirroring each destination's OWN
// real access rule, never a new one invented for the sidebar:
//
// - Game Admin (`/worlds/:id/admin`) is gated by the global `admin`
//   route middleware (app/middleware/admin.ts), which checks Eldra
//   PLATFORM admin status (`useAuth().isAdmin`), not any World-scoped
//   role -- a pre-existing gap from before the per-World capability
//   model existed (see git history: `fix(admin): protect world admin
//   with middleware`, Aug 2026, predates World capabilities entirely).
//   Mirroring it here, rather than a World capability that LOOKS more
//   "correct" (e.g. `world.settings.edit`), is deliberate: showing the
//   link to a World Owner/GM who is not separately a platform admin
//   would be a link that 404s/redirects for them when clicked, exactly
//   the "menu item that doesn't match the real page" bug this task
//   exists to avoid. See this task's Final Report for the fuller
//   writeup of this discrepancy.
// - Media Gallery (`/worlds/:id/media`) has no client route middleware
//   at all; every one of its own API calls (server/api/worlds/[id]/
//   media*.ts) is gated server-side on `world.entity.edit` (Owner/GM/
//   Worldbuilder -- confirmed across media.get, upload.post,
//   delete-batch.post, folders*, usage*, [fileId]/*). Re-derived here
//   from `world.capabilities` rather than reusing the `canBuild` prop,
//   even though they resolve to the same capability today -- `canBuild`
//   is documented as Build-mode-specific and the two could legitimately
//   diverge later; this computed is named for what it actually gates.
// - Importer (`/worlds/:id/importer`) has no client route middleware
//   either; its consequential action (every `server/api/import/save/
//   5etools/*.post.ts` route) is gated server-side on
//   `world.content.bind_pack` (Owner/GM only -- absent from
//   WORLDBUILDER_CAPABILITIES). The preview/label-lookup routes it also
//   calls have no auth check of their own at all (a separate,
//   pre-existing gap, out of scope here), but they expose no World data
//   and nothing is saved without this capability.
const { isAdmin } = useAuth()

function hasWorldCapability(capability: string): boolean {
  return Array.isArray(props.world?.capabilities) && props.world.capabilities.includes(capability)
}

const canSeeGameAdmin = computed(() => isAdmin.value)
const canSeeMediaGallery = computed(() => hasWorldCapability('world.entity.edit'))
const canSeeImporter = computed(() => hasWorldCapability('world.content.bind_pack'))

// World-first sidebar header + custom World banner pass. `world.banner_image_url`
// (server/api/worlds/[id]/index.get.ts) is the ORIGINAL asset URL -- never
// rendered directly (per the task's own "no new transform preset, don't
// download the original for a navigation banner" instruction); this reuses
// the SAME `?preset=card` derivative the Media Gallery/picker already use
// (app/lib/media/thumbnail-url.ts), the only existing thumbnail preset.
const bannerImageUrl = computed(() => {
  const raw = String(props.world?.banner_image_url || '').trim()
  return raw ? buildCardThumbnailUrl(raw) : ''
})

const navItems = computed(() => [
  { label: 'World Map', icon: 'i-lucide-map', to: `/worlds/${worldId.value}` },
  { label: 'Overview', icon: 'i-lucide-file-text', to: `/worlds/${worldId.value}/overview` },
  ...(canSeeGameAdmin.value ? [{ label: 'Game Admin', icon: 'i-lucide-crown', to: `/worlds/${worldId.value}/admin` }] : []),
  { label: 'Characters', icon: 'i-lucide-users', to: `/worlds/${worldId.value}/characters` },
  // Campaigns & Parties foundation -- visible to every World member, not
  // capability-gated here: a Player's own read access is "do I belong to
  // at least one Campaign," a membership fact the page itself resolves
  // (GET /api/worlds/:id/campaigns already scopes the list -- see that
  // route's own header), not something this sidebar can know in advance
  // without an extra fetch. Owner/GM reach full management from the same
  // destination.
  { label: 'Campaigns', icon: 'i-lucide-swords', to: `/worlds/${worldId.value}/campaigns` },
  { label: 'Locations', icon: 'i-lucide-map-pin', to: `/worlds/${worldId.value}/locations` },
  { label: 'Spells', icon: 'i-lucide-sparkles', to: `/worlds/${worldId.value}/spells` },
  { label: 'Species', icon: 'i-lucide-dna', to: `/worlds/${worldId.value}/species` },
  { label: 'Items', icon: 'i-lucide-package', to: `/worlds/${worldId.value}/items` },
  { label: 'Enemies', icon: 'i-lucide-skull', to: `/worlds/${worldId.value}/enemies` },
  { label: 'Classes', icon: 'i-lucide-shield', to: `/worlds/${worldId.value}/classes` },
    { label: 'Feats', icon: 'i-lucide-badge-plus', to: `/worlds/${worldId.value}/feats` },
  { label: 'Maps', icon: 'i-lucide-map', to: `/worlds/${worldId.value}/maps` },
  { label: 'Timelines', icon: 'i-lucide-git-commit-horizontal', to: `/worlds/${worldId.value}/timelines` },
  ...(canSeeMediaGallery.value ? [{ label: 'Media Gallery', icon: 'i-lucide-images', to: `/worlds/${worldId.value}/media` }] : []),
  ...(canSeeImporter.value ? [{ label: 'Importer', icon: 'i-lucide-download', to: `/worlds/${worldId.value}/importer` }] : []),
])
</script>

<template>
  <!-- Background/border/text come from .eldra-sidebar-ornate (theme
       tokens, themes/surfaces.css); the full-bleed World Map adds
       .eldra-glass-surface from the layout. -->
  <aside class="eldra-sidebar-ornate relative isolate flex h-full min-h-0 flex-col border-r">
    <span
      class="eldra-ornament-frame"
      :class="collapsed ? 'eldra-ornament-frame--compact' : ''"
      aria-hidden="true"
    />

    <!-- COLLAPSED -->
    <template v-if="collapsed">
      <div class="flex items-center justify-center p-3">
        <button
          class="inline-flex h-10 w-10 items-center justify-center rounded-none border border-eldra-accent/24 text-eldra-text-dim transition hover:border-eldra-accent/48 hover:bg-eldra-accent/10 hover:text-eldra-text-strong"
          aria-label="Expand navigation"
          @click="emit('toggle-collapse')"
        >
          <UIcon name="i-lucide-panel-left-open" class="h-5 w-5" />
        </button>
      </div>

      <div class="flex items-center justify-center px-2 pb-3">
        <div class="text-center">
          <div class="eldra-display text-sm text-eldra-text-strong">Eldra</div>
        </div>
      </div>

      <div v-if="!hideSearch" class="flex items-center justify-center px-2 pb-3">
        <WorldSearchControl :world-id="worldId" :collapsed="true" />
      </div>

      <div v-if="isMapPage" class="flex flex-col items-center gap-2 px-2 pb-4">
        <button
          class="inline-flex h-10 w-10 items-center justify-center rounded-none border text-sm transition"
          :class="mode === 'play'
            ? 'border-eldra-accent/58 bg-eldra-accent/16 text-eldra-accent-text'
            : 'border-eldra-accent/22 text-eldra-text-dim hover:bg-eldra-accent/10 hover:text-eldra-text-strong'"
          @click="emit('set-mode', 'play')"
          title="Play"
          aria-label="Play mode"
          :aria-pressed="mode === 'play'"
        >
          <UIcon name="i-lucide-play" class="h-4 w-4" />
        </button>

        <button
          v-if="canBuild"
          class="inline-flex h-10 w-10 items-center justify-center rounded-none border text-sm transition"
          :class="mode === 'build'
            ? 'border-eldra-accent/58 bg-eldra-accent/16 text-eldra-accent-text'
            : 'border-eldra-accent/22 text-eldra-text-dim hover:bg-eldra-accent/10 hover:text-eldra-text-strong'"
          @click="emit('set-mode', 'build')"
          title="Build"
          aria-label="Build mode"
          :aria-pressed="mode === 'build'"
        >
          <UIcon name="i-lucide-hammer" class="h-4 w-4" />
        </button>
      </div>

      <!-- Icon rail: scrolls on short viewports; labels are exposed as
           tooltips (hover + keyboard focus) and accessible names. -->
      <nav aria-label="World navigation" class="eldra-nav-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-1">
        <div class="space-y-2">
          <UTooltip
            v-for="item in navItems"
            :key="item.label"
            :text="item.label"
            :content="{ side: 'right' }"
          >
            <NuxtLink
              :to="item.to"
              class="eldra-sidebar-nav-item flex h-10 items-center justify-center rounded-none border border-transparent text-eldra-text-dim transition hover:border-eldra-accent/24 hover:bg-eldra-accent/8 hover:text-eldra-text-strong focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-eldra-accent-bright"
              active-class="border-eldra-accent/42 bg-eldra-accent/14 text-eldra-text-strong"
              :aria-label="item.label"
            >
              <UIcon :name="item.icon" class="h-5 w-5" />
            </NuxtLink>
          </UTooltip>
        </div>
      </nav>

      <div class="border-t border-eldra-accent/22 p-2">
        <button
          v-if="isMapPage"
          type="button"
          class="mb-2 flex h-10 w-full items-center justify-center rounded-none border text-sm transition"
          :class="showPins
            ? 'border-eldra-accent/42 bg-eldra-accent/14 text-eldra-accent-text'
            : 'border-eldra-accent/22 text-eldra-text-dim hover:bg-eldra-accent/10 hover:text-eldra-text-strong'"
          @click="showPins = !showPins"
          :title="showPins ? 'Pins Visible' : 'Pins Hidden'"
          :aria-label="showPins ? 'Hide map pins' : 'Show map pins'"
          :aria-pressed="showPins"
        >
          <UIcon :name="showPins ? 'i-lucide-eye' : 'i-lucide-eye-off'" class="h-4 w-4" />
        </button>

        <div class="mb-2">
          <EldraAccessibilityMenu compact fill />
        </div>

        <div class="mb-2">
          <AppInstallMenu compact fill />
        </div>

        <!-- Exactly one Switch World action, now wrapped the same way every
             nav item above it is (`<UTooltip>`, not a native `title`) --
             the one real inconsistency found while tracing a reported
             "shown twice" (no second rendered control exists anywhere in
             this file, the layout, or git history; see this task's own
             final report for the investigation). -->
        <UTooltip text="Switch World" :content="{ side: 'right' }">
          <NuxtLink
            to="/"
            class="eldra-sidebar-switch flex h-10 items-center justify-center rounded-none border border-eldra-accent/24 bg-eldra-panel/72 text-eldra-text-soft transition hover:bg-eldra-accent/10 hover:text-eldra-text-strong"
            aria-label="Switch World"
          >
            <UIcon name="i-lucide-arrow-left-right" class="h-4 w-4" />
          </NuxtLink>
        </UTooltip>
      </div>
    </template>

    <!-- EXPANDED -->
    <template v-else>
      <div class="eldra-sidebar-brand relative overflow-hidden p-4">
        <!-- Optional World Banner -- World Properties -> World Banner.
             `:key="worldId"` forces the <img> node itself to be recreated
             (not merely have its `src` swapped) on a World switch, the
             SAME technique WorldMediaPicker.vue's own selected-file
             preview already uses for the identical "don't show the
             previous image for a brief instant while the new one loads"
             problem -- otherwise the OLD bitmap could stay painted here
             for a frame while this World's own banner downloads. -->
        <div v-if="bannerImageUrl" class="absolute inset-0" aria-hidden="true">
          <img :key="worldId" :src="bannerImageUrl" alt="" class="h-full w-full object-cover">
          <div class="absolute inset-0 bg-gradient-to-b from-black/50 via-black/40 to-black/72" />
        </div>

        <div class="relative flex items-start justify-between gap-3">
          <div class="min-w-0 flex-1">
            <div
              class="eldra-display line-clamp-2 break-words text-xl leading-tight"
              :class="bannerImageUrl ? 'text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.65)]' : 'text-eldra-text-strong'"
              :title="world?.name"
            >
              {{ world?.name || 'Untitled World' }}
            </div>

            <div
              class="mt-1.5 text-[10px] uppercase tracking-[0.28em]"
              :class="bannerImageUrl ? 'text-white/70' : 'text-eldra-text-faint'"
            >
              Eldra &middot; World Platform
            </div>
          </div>

          <button
            class="shrink-0 rounded-none border p-2 transition"
            :class="bannerImageUrl
              ? 'border-white/30 text-white/80 hover:bg-white/10 hover:text-white'
              : 'border-eldra-accent/24 text-eldra-text-dim hover:bg-eldra-accent/10 hover:text-eldra-text-strong'"
            aria-label="Collapse navigation"
            @click="emit('toggle-collapse')"
          >
            <UIcon name="i-lucide-panel-left-close" class="h-4 w-4" />
          </button>
        </div>
      </div>

      <div v-if="!hideSearch" class="px-4 pb-4">
        <WorldSearchControl :world-id="worldId" :collapsed="false" />
      </div>

      <div v-if="isMapPage" class="px-4 pb-4">
        <div class="flex gap-2">
          <button
            class="eldra-sidebar-mode flex-1 rounded-none border px-3 py-2 text-sm transition"
            :class="mode === 'play'
              ? 'border-eldra-accent/58 bg-eldra-accent/16 text-eldra-accent-text'
              : 'border-eldra-accent/22 text-eldra-text-dim hover:bg-eldra-accent/10 hover:text-eldra-text-strong'"
            @click="emit('set-mode', 'play')"
          >
            Play
          </button>

          <button
            v-if="canBuild"
            class="eldra-sidebar-mode flex-1 rounded-none border px-3 py-2 text-sm transition"
            :class="mode === 'build'
              ? 'border-eldra-accent/58 bg-eldra-accent/16 text-eldra-accent-text'
              : 'border-eldra-accent/22 text-eldra-text-dim hover:bg-eldra-accent/10 hover:text-eldra-text-strong'"
            @click="emit('set-mode', 'build')"
          >
            Build
          </button>
        </div>
      </div>

      <nav class="eldra-nav-scroll min-h-0 flex-1 overflow-y-auto px-2">
        <div class="space-y-1">
          <NuxtLink
            v-for="item in navItems"
            :key="item.label"
            :to="item.to"
            class="eldra-sidebar-nav-item flex items-center gap-3 rounded-none border border-transparent px-3 py-2 pl-6 text-sm text-eldra-text-soft transition hover:border-eldra-accent/24 hover:bg-eldra-accent/10 hover:text-eldra-text-strong"
            active-class="border-eldra-accent/42 bg-eldra-accent/14 text-eldra-text-strong"
          >
            <UIcon :name="item.icon" class="h-4 w-4" />
            <span>{{ item.label }}</span>
          </NuxtLink>
        </div>
      </nav>

      <div class="border-t border-eldra-accent/22 p-4 space-y-4">
        <div
            v-if="isMapPage"
            class="rounded-none border border-eldra-accent/22 bg-eldra-panel/72 p-3"
          >
          <div class="mb-2 text-[11px] uppercase tracking-[0.3em] text-eldra-text-faint">
            Map Pins
          </div>

          <button
            type="button"
            class="flex w-full items-center justify-between rounded-none border px-3 py-2 text-sm transition"
            :class="showPins
              ? 'border-eldra-accent/42 bg-eldra-accent/14 text-eldra-accent-text'
              : 'border-eldra-accent/22 text-eldra-text-dim hover:bg-eldra-accent/10 hover:text-eldra-text-strong'"
            @click="showPins = !showPins"
          >
            <span>{{ showPins ? 'Pins Visible' : 'Pins Hidden' }}</span>
            <UIcon :name="showPins ? 'i-lucide-eye' : 'i-lucide-eye-off'" class="h-4 w-4" />
          </button>

          <div class="mt-2 text-xs text-eldra-text-faint">
            Hide map markers without deleting them.
          </div>
        </div>

        <EldraAccessibilityMenu />
        <AppInstallMenu />

        <NuxtLink
          to="/"
          class="eldra-sidebar-switch flex items-center justify-center gap-2 rounded-none border border-eldra-accent/24 bg-eldra-panel/72 px-3 py-2 text-sm text-eldra-text-soft transition hover:bg-eldra-accent/10 hover:text-eldra-text-strong"
        >
          <UIcon name="i-lucide-arrow-left-right" class="h-4 w-4" />
          <span>Switch World</span>
        </NuxtLink>
      </div>
    </template>
  </aside>
</template>

<style scoped>
/* Navigation Scrollbar pass. The REAL scroll containers are these two
   `<nav>` elements (collapsed icon rail, expanded link list) -- not the
   `<aside>` they sit inside, which never scrolls itself. A gold theme
   rule written against the wrong element (e.g. the root `.eldra-sidebar-
   ornate` aside) would silently never apply, since `::-webkit-scrollbar`
   and `scrollbar-color` only affect the element that actually overflows.
   Same class, same rule, for both the desktop column and the mobile
   drawer -- both render this identical component. */
.eldra-nav-scroll {
  scrollbar-width: thin;
}

/* Left out entirely under forced-colors (Windows High Contrast): the
   browser's own accessible scrollbar rendering must win there, not a
   gold tint nobody asked it to override. */
@media (forced-colors: none) {
  .eldra-nav-scroll {
    scrollbar-color: rgb(var(--eldra-accent-rgb) / 0.55) rgb(var(--eldra-panel-rgb) / 0.22);
  }

  .eldra-nav-scroll::-webkit-scrollbar {
    width: 10px;
  }

  .eldra-nav-scroll::-webkit-scrollbar-track {
    background: rgb(var(--eldra-panel-rgb) / 0.22);
  }

  .eldra-nav-scroll::-webkit-scrollbar-thumb {
    background-color: rgb(var(--eldra-accent-rgb) / 0.55);
    background-clip: content-box;
    border: 2px solid transparent;
  }

  .eldra-nav-scroll::-webkit-scrollbar-thumb:hover {
    background-color: rgb(var(--eldra-accent-rgb) / 0.8);
  }
}
</style>
