<script setup lang="ts">
// Map Pin Configuration pass -- Game Admin -> Map Pins. Manages a World's
// editable Pin Types, Marker Styles, and pin color palette
// (app/lib/eldra/map-pin-styles.ts). Self-contained (own fetch, keyed off
// `worldId`), mirroring AdminWorldPropertiesPanel.vue's own established
// shape for a `world.settings.edit`-gated panel -- the closest existing
// precedent, same capability, same World-scoped settings model.
//
// Mounted from ONE place: Game Admin -> Map Pins (reachable for platform
// admins, gated by middleware/admin.ts; the server routes themselves stay
// gated on the World capability `world.settings.edit`). It used to ALSO be
// mounted from a "Pin Settings" button in the World Map's Build toolbar;
// that entry was removed so the map toolbar carries only authoring tools --
// the configuration did not change, only where it is reached from.
//
// KNOWN LIMITATION (for the Eldra 2.1 permissions work): because Game Admin
// is behind the platform-admin `admin` middleware, a World Owner/GM who is
// NOT a platform admin has no UI path to this panel any more, although the
// server routes would authorize them (`world.settings.edit`). They keep
// "+ Add Type…" inside the pin editor. Deliberately not changed here; fixing
// it is an access-model decision (World-scoped admin reach), not a toolbar one.

// Each list operation (add/rename/reorder/retire) PATCHes the full
// resulting list immediately -- there is no separate "unsaved changes"
// draft state to lose, matching the per-click-immediate-save pattern this
// pass's own pin audience controls already use (MapPinEditor.vue), rather
// than a single page-wide Save/Revert spanning three independent lists at
// once.
import {
  ARTWORK_OFFSET_MAX,
  ARTWORK_OFFSET_MIN,
  ARTWORK_ZOOM_MAX,
  ARTWORK_ZOOM_MIN,
  DEFAULT_ARTWORK_ADJUSTMENT,
  findDuplicateLabel,
  isBlankMapPinOptionLabel,
  isValidHexColor,
  normalizeArtworkAdjustment,
  normalizeHexColor,
  type MapPinArtworkAdjustment,
  type MapPinColorOption,
  type MapPinMarkerStyleOption,
  type MapPinSettings,
  type MapPinSettingsListKey,
  type MapPinSettingsPatch,
  type MapPinTypeOption
} from '~/lib/eldra/map-pin-styles'
import { MAP_PIN_ICON_CATALOG } from '~/lib/eldra/map-pin-icon-catalog'
import { buildMapPinSvgMarkup } from '~/lib/eldra/map-pin-render'
import WorldMediaPicker from '~/components/world/WorldMediaPicker.vue'
import type { MediaFile } from '~/composables/useMediaBrowser'

const props = defineProps<{
  worldId: string | number
}>()

const worldId = computed(() => String(props.worldId || ''))

const settings = ref<MapPinSettings>({ pinTypes: [], markerStyles: [], pinColors: [] })
const pending = ref(false)
const loadError = ref('')
const saving = ref(false)
const saveError = ref('')

function describeError(error: unknown, fallback: string): string {
  const data = (error as { data?: { statusMessage?: string; message?: string } } | null)?.data
  return data?.statusMessage || data?.message || (error as Error)?.message || fallback
}

async function load() {
  pending.value = true
  loadError.value = ''
  try {
    settings.value = await $fetch<MapPinSettings>(`/api/worlds/${worldId.value}/map-pin-settings`)
  } catch (error) {
    loadError.value = describeError(error, 'Failed to load Map Pin Settings.')
    // Deliberately does not reset `settings.value` -- a transient refetch
    // failure must never blank out an already-loaded, working catalog.
  } finally {
    pending.value = false
  }
}

await load()

async function save(patch: MapPinSettingsPatch): Promise<boolean> {
  saving.value = true
  saveError.value = ''
  try {
    settings.value = await $fetch<MapPinSettings>(`/api/worlds/${worldId.value}/map-pin-settings`, {
      method: 'PATCH',
      body: patch
    })
    return true
  } catch (error) {
    saveError.value = describeError(error, 'Failed to save changes.')
    return false
  } finally {
    saving.value = false
  }
}

function reorder<T>(list: readonly T[], index: number, direction: -1 | 1): T[] | null {
  const target = index + direction
  if (target < 0 || target >= list.length) return null
  const next = [...list]
  const moved = next[index] as T
  next[index] = next[target] as T
  next[target] = moved
  return next
}

function duplicateLabelMessage(listKey: MapPinSettingsListKey): string {
  return listKey === 'pinTypes'
    ? 'A Type with this name already exists.'
    : listKey === 'markerStyles'
      ? 'A Marker Style with this name already exists.'
      : 'A Color with this name already exists.'
}

// --- Pin Types ---
const newTypeLabel = ref('')

async function addType() {
  const label = newTypeLabel.value.trim()
  if (isBlankMapPinOptionLabel(label)) { saveError.value = 'Name cannot be blank.'; return }
  if (findDuplicateLabel(label, settings.value.pinTypes.map((o) => o.label))) {
    saveError.value = duplicateLabelMessage('pinTypes')
    return
  }
  if (await save({ pinTypes: [...settings.value.pinTypes, { label }] })) newTypeLabel.value = ''
}

function renameType(option: MapPinTypeOption, label: string) {
  const trimmed = label.trim()
  if (trimmed === option.label) return
  if (isBlankMapPinOptionLabel(trimmed)) { saveError.value = 'Name cannot be blank.'; return }
  if (findDuplicateLabel(trimmed, settings.value.pinTypes.filter((o) => o.id !== option.id).map((o) => o.label))) {
    saveError.value = duplicateLabelMessage('pinTypes')
    return
  }
  void save({ pinTypes: settings.value.pinTypes.map((o) => (o.id === option.id ? { ...o, label: trimmed } : o)) })
}

function toggleRetireType(option: MapPinTypeOption) {
  void save({ pinTypes: settings.value.pinTypes.map((o) => (o.id === option.id ? { ...o, retired: !o.retired } : o)) })
}

function moveType(index: number, direction: -1 | 1) {
  const next = reorder(settings.value.pinTypes, index, direction)
  if (next) void save({ pinTypes: next })
}

// --- Marker Styles ---
const newMarkerStyleLabel = ref('')
const newMarkerStyleIcon = ref('marker')
const iconPickerQuery = ref('')
const openIconPickerForId = ref<string | null>(null)

const filteredIconCatalog = computed(() => {
  const q = iconPickerQuery.value.trim().toLowerCase()
  if (!q) return MAP_PIN_ICON_CATALOG
  return MAP_PIN_ICON_CATALOG.filter((entry) => entry.label.toLowerCase().includes(q) || entry.key.toLowerCase().includes(q))
})

function iconSwatch(icon: string): string {
  return buildMapPinSvgMarkup('#3b82f6', icon)
}

// Custom Marker Artwork pass -- the Marker Style ROW's own swatch (its
// CURRENT resolved appearance, artwork included), distinct from
// iconSwatch above (a plain catalog-icon preview, used only by the
// "Change Icon" browsing grid, which never shows artwork since it is
// choosing the FALLBACK icon, not the style's current rendering).
function styleSwatch(option: MapPinMarkerStyleOption): string {
  return buildMapPinSvgMarkup('#3b82f6', option.icon, { artworkFileId: option.artworkFileId, artworkAdjustment: option.artworkAdjustment })
}

// Custom Pin Artwork Sizing pass -- the shared-default controls below
// always edit/display a FULLY resolved adjustment (never a partial
// object), so every control has a defined value to show even before a
// GM has ever touched one.
function effectiveAdjustment(option: MapPinMarkerStyleOption): MapPinArtworkAdjustment {
  return option.artworkAdjustment ? normalizeArtworkAdjustment(option.artworkAdjustment) : DEFAULT_ARTWORK_ADJUSTMENT
}

function patchArtworkAdjustment(option: MapPinMarkerStyleOption, patch: Partial<MapPinArtworkAdjustment>) {
  const next = normalizeArtworkAdjustment({ ...effectiveAdjustment(option), ...patch })
  void save({
    markerStyles: settings.value.markerStyles.map((o) => (o.id === option.id ? { ...o, artworkAdjustment: next } : o))
  })
}

function resetArtworkAdjustment(option: MapPinMarkerStyleOption) {
  void save({
    markerStyles: settings.value.markerStyles.map((o) => (o.id === option.id ? { ...o, artworkAdjustment: undefined } : o))
  })
}

// Raster formats this pipeline's own transform path reliably handles end
// to end (Directus's live on-the-fly transform, and this app's own sharp
// fallback for oversized sources -- both confirmed elsewhere in this
// pass). SVG is deliberately excluded here -- not an injection risk by
// itself (it is only ever referenced by URL inside an `<image href>`,
// never inlined), but Directus's live transform does not meaningfully
// resize a vector source, so a chosen SVG would not actually get a
// correctly-sized bounded derivative the way every other format does.
// .ico is excluded for the same practical reason: sharp/libvips has no
// reliable built-in ICO decoder, so the sharp fallback path cannot be
// trusted to decode one. Both are explained to the GM in the UI rather
// than silently rejected with no reason.
const SUPPORTED_ARTWORK_MIME_TYPES = new Set(['image/png', 'image/webp', 'image/jpeg', 'image/gif'])

const artworkPickerForId = ref<string | null>(null)
const artworkError = ref('')

function openArtworkPicker(option: MapPinMarkerStyleOption) {
  artworkError.value = ''
  artworkPickerForId.value = option.id
}

function setMarkerStyleArtwork(optionId: string, artworkFileId: string | null) {
  void save({
    markerStyles: settings.value.markerStyles.map((o) => (o.id === optionId
      // Custom Pin Artwork Sizing pass -- explicitly drops any existing
      // artworkAdjustment rather than letting the `{ ...o }` spread carry
      // it forward unchanged: the adjustment is tied to THIS specific
      // artwork, and the server-side "did artworkFileId actually change"
      // detection in applyMapPinSettingsPatch only sees "omitted" (which
      // this produces -- JSON.stringify drops an `undefined` value
      // entirely) as license to clear it, never a spread-forwarded value
      // of the old adjustment, which it must treat as an explicit
      // caller-supplied value and keep as-is.
      ? { ...o, artworkFileId, artworkAdjustment: undefined }
      : o))
  })
}

function selectArtwork(file: MediaFile) {
  const optionId = artworkPickerForId.value
  artworkPickerForId.value = null
  if (!optionId) return

  if (!SUPPORTED_ARTWORK_MIME_TYPES.has(String(file.type || '').toLowerCase())) {
    artworkError.value = `"${file.title || file.filename}" is a ${file.type || 'file'} -- supported formats are PNG, WebP, JPEG, and GIF.`
    return
  }

  setMarkerStyleArtwork(optionId, file.id)
}

function clearMarkerStyleArtwork(option: MapPinMarkerStyleOption) {
  setMarkerStyleArtwork(option.id, null)
}

async function addMarkerStyle() {
  const label = newMarkerStyleLabel.value.trim()
  if (isBlankMapPinOptionLabel(label)) { saveError.value = 'Name cannot be blank.'; return }
  if (findDuplicateLabel(label, settings.value.markerStyles.map((o) => o.label))) {
    saveError.value = duplicateLabelMessage('markerStyles')
    return
  }
  const ok = await save({ markerStyles: [...settings.value.markerStyles, { label, icon: newMarkerStyleIcon.value }] })
  if (ok) {
    newMarkerStyleLabel.value = ''
    newMarkerStyleIcon.value = 'marker'
  }
}

function renameMarkerStyle(option: MapPinMarkerStyleOption, label: string) {
  const trimmed = label.trim()
  if (trimmed === option.label) return
  if (isBlankMapPinOptionLabel(trimmed)) { saveError.value = 'Name cannot be blank.'; return }
  if (findDuplicateLabel(trimmed, settings.value.markerStyles.filter((o) => o.id !== option.id).map((o) => o.label))) {
    saveError.value = duplicateLabelMessage('markerStyles')
    return
  }
  void save({ markerStyles: settings.value.markerStyles.map((o) => (o.id === option.id ? { ...o, label: trimmed } : o)) })
}

function setMarkerStyleIcon(option: MapPinMarkerStyleOption, icon: string) {
  openIconPickerForId.value = null
  if (icon === option.icon) return
  void save({ markerStyles: settings.value.markerStyles.map((o) => (o.id === option.id ? { ...o, icon } : o)) })
}

function toggleRetireMarkerStyle(option: MapPinMarkerStyleOption) {
  void save({ markerStyles: settings.value.markerStyles.map((o) => (o.id === option.id ? { ...o, retired: !o.retired } : o)) })
}

function moveMarkerStyle(index: number, direction: -1 | 1) {
  const next = reorder(settings.value.markerStyles, index, direction)
  if (next) void save({ markerStyles: next })
}

// --- Colors ---
const newColorLabel = ref('')
const newColorHex = ref('#3b82f6')

async function addColor() {
  const label = newColorLabel.value.trim()
  if (isBlankMapPinOptionLabel(label)) { saveError.value = 'Name cannot be blank.'; return }
  if (findDuplicateLabel(label, settings.value.pinColors.map((o) => o.label))) {
    saveError.value = duplicateLabelMessage('pinColors')
    return
  }
  if (!isValidHexColor(newColorHex.value)) { saveError.value = 'Invalid color -- expected #rrggbb.'; return }
  const ok = await save({ pinColors: [...settings.value.pinColors, { label, hex: normalizeHexColor(newColorHex.value) }] })
  if (ok) {
    newColorLabel.value = ''
    newColorHex.value = '#3b82f6'
  }
}

function renameColor(option: MapPinColorOption, label: string) {
  const trimmed = label.trim()
  if (trimmed === option.label) return
  if (isBlankMapPinOptionLabel(trimmed)) { saveError.value = 'Name cannot be blank.'; return }
  if (findDuplicateLabel(trimmed, settings.value.pinColors.filter((o) => o.id !== option.id).map((o) => o.label))) {
    saveError.value = duplicateLabelMessage('pinColors')
    return
  }
  void save({ pinColors: settings.value.pinColors.map((o) => (o.id === option.id ? { ...o, label: trimmed } : o)) })
}

function setColorHex(option: MapPinColorOption, hex: string) {
  if (!isValidHexColor(hex)) { saveError.value = 'Invalid color -- expected #rrggbb.'; return }
  void save({ pinColors: settings.value.pinColors.map((o) => (o.id === option.id ? { ...o, hex: normalizeHexColor(hex) } : o)) })
}

function toggleRetireColor(option: MapPinColorOption) {
  void save({ pinColors: settings.value.pinColors.map((o) => (o.id === option.id ? { ...o, retired: !o.retired } : o)) })
}

function moveColor(index: number, direction: -1 | 1) {
  const next = reorder(settings.value.pinColors, index, direction)
  if (next) void save({ pinColors: next })
}

</script>

<template>
  <section data-map-pin-settings-panel class="eldra-ornate-panel eldra-frame-corners min-w-0 p-5 shadow-xl">
    <div class="text-xs uppercase tracking-[0.35em] text-eldra-text-faint">
      Map Pins
    </div>

    <h2 class="mt-3 text-2xl font-semibold text-white">
      Pin Types, Marker Styles &amp; Colors
    </h2>

    <p class="mt-2 max-w-2xl text-sm leading-6 text-eldra-text-soft">
      Editable starting options for this World's map pins. Renaming or retiring an option never breaks a pin that
      already uses it -- retired options keep rendering on existing pins but stop appearing for new ones.
    </p>

    <div v-if="pending" class="mt-5 text-sm text-eldra-text-faint">
      Loading...
    </div>

    <div v-else-if="loadError" class="mt-5 rounded-none border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
      {{ loadError }}
    </div>

    <template v-else>
      <p v-if="saveError" class="mt-4 rounded-none border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
        {{ saveError }}
      </p>

      <!-- Pin Types -->
      <div class="mt-6 border-t border-eldra-accent/18 pt-5">
        <h3 class="text-sm font-semibold uppercase tracking-[0.2em] text-eldra-text-faint">Pin Types</h3>

        <ul class="mt-3 space-y-1.5">
          <li
            v-for="(option, index) in settings.pinTypes"
            :key="option.id"
            class="flex items-center gap-2 border border-eldra-accent/18 bg-eldra-panel/50 px-2 py-1.5"
            :class="{ 'opacity-50': option.retired }"
          >
            <div class="flex flex-col">
              <button type="button" class="eldra-map-control-icon h-4 w-4 disabled:opacity-30" :disabled="index === 0 || saving" @click="moveType(index, -1)">▲</button>
              <button type="button" class="eldra-map-control-icon h-4 w-4 disabled:opacity-30" :disabled="index === settings.pinTypes.length - 1 || saving" @click="moveType(index, 1)">▼</button>
            </div>
            <input
              type="text"
              :value="option.label"
              :disabled="saving"
              class="eldra-input flex-1 rounded-none px-2 py-1 text-sm"
              @change="renameType(option, ($event.target as HTMLInputElement).value)"
            >
            <span v-if="option.retired" class="text-[11px] uppercase tracking-wide text-eldra-text-faint">Retired</span>
            <button type="button" class="eldra-button rounded-none px-2 py-1 text-xs" :disabled="saving" @click="toggleRetireType(option)">
              {{ option.retired ? 'Restore' : 'Retire' }}
            </button>
          </li>
        </ul>

        <div class="mt-3 flex gap-2">
          <input
            v-model="newTypeLabel"
            type="text"
            placeholder="New Type name"
            class="eldra-input flex-1 rounded-none px-3 py-2 text-sm"
            :disabled="saving"
            @keydown.enter.prevent="addType"
          >
          <button type="button" class="eldra-button rounded-none px-3 py-2 text-xs font-medium" :disabled="saving || !newTypeLabel.trim()" @click="addType">
            Add Type
          </button>
        </div>
      </div>

      <!-- Marker Styles -->
      <div class="mt-6 border-t border-eldra-accent/18 pt-5">
        <h3 class="text-sm font-semibold uppercase tracking-[0.2em] text-eldra-text-faint">Marker Styles</h3>

        <ul class="mt-3 space-y-1.5">
          <li
            v-for="(option, index) in settings.markerStyles"
            :key="option.id"
            class="border border-eldra-accent/18 bg-eldra-panel/50 px-2 py-1.5"
            :class="{ 'opacity-50': option.retired }"
          >
            <div class="flex items-center gap-2">
              <div class="flex flex-col">
                <button type="button" class="eldra-map-control-icon h-4 w-4 disabled:opacity-30" :disabled="index === 0 || saving" @click="moveMarkerStyle(index, -1)">▲</button>
                <button type="button" class="eldra-map-control-icon h-4 w-4 disabled:opacity-30" :disabled="index === settings.markerStyles.length - 1 || saving" @click="moveMarkerStyle(index, 1)">▼</button>
              </div>
              <!-- eslint-disable-next-line vue/no-v-html -- developer-authored catalog SVG, plus (Custom Marker Artwork pass) at most one `<image href>` built from this style's own validated fileId via buildMapPinArtworkUrl (URL-encoded, never raw user text) -->
              <span class="h-7 w-6 shrink-0" v-html="styleSwatch(option)" />
              <input
                type="text"
                :value="option.label"
                :disabled="saving"
                class="eldra-input flex-1 rounded-none px-2 py-1 text-sm"
                @change="renameMarkerStyle(option, ($event.target as HTMLInputElement).value)"
              >
              <span v-if="option.retired" class="text-[11px] uppercase tracking-wide text-eldra-text-faint">Retired</span>
              <button
                type="button"
                class="eldra-button rounded-none px-2 py-1 text-xs"
                :disabled="saving"
                @click="openIconPickerForId = openIconPickerForId === option.id ? null : option.id"
              >
                Change Icon
              </button>
              <button
                type="button"
                class="eldra-button rounded-none px-2 py-1 text-xs"
                :disabled="saving"
                @click="openArtworkPicker(option)"
              >
                Choose from Media Gallery
              </button>
              <button
                v-if="option.artworkFileId"
                type="button"
                class="eldra-button rounded-none px-2 py-1 text-xs"
                :disabled="saving"
                @click="clearMarkerStyleArtwork(option)"
              >
                Use Built-in Icon
              </button>
              <button type="button" class="eldra-button rounded-none px-2 py-1 text-xs" :disabled="saving" @click="toggleRetireMarkerStyle(option)">
                {{ option.retired ? 'Restore' : 'Retire' }}
              </button>
            </div>

            <p v-if="option.artworkFileId" class="mt-1.5 text-[11px] text-eldra-text-faint">
              Using custom artwork from the Media Gallery. The built-in icon above stays as a fallback if the artwork can't be loaded.
            </p>

            <!-- Custom Pin Artwork Sizing pass -- shared default controls, only meaningful once this Marker Style has custom artwork. Every pin using this style (with no override of its own) inherits a change here live. -->
            <div v-if="option.artworkFileId" class="mt-2 flex flex-wrap items-start gap-4 border border-eldra-accent/14 bg-eldra-well/30 p-2.5">
              <!-- eslint-disable-next-line vue/no-v-html -- same developer-authored-catalog + validated-fileId markup as styleSwatch's other use above -->
              <span class="h-14 w-12 shrink-0" v-html="styleSwatch(option)" />

              <div class="min-w-[220px] flex-1 space-y-2">
                <div class="flex items-center gap-2 text-[11px] text-eldra-text-faint">
                  <span class="w-16 shrink-0">Area</span>
                  <div class="flex gap-1.5">
                    <button
                      type="button"
                      class="rounded-none border px-2 py-1 text-[11px] font-medium transition"
                      :class="effectiveAdjustment(option).area === 'box'
                        ? 'border-eldra-accent/45 bg-eldra-accent/16 text-eldra-text-strong'
                        : 'border-eldra-accent/18 bg-eldra-panel/50 text-eldra-text-faint hover:bg-eldra-accent/8'"
                      :disabled="saving"
                      @click="patchArtworkAdjustment(option, { area: 'box' })"
                    >
                      Icon Box
                    </button>
                    <button
                      type="button"
                      class="rounded-none border px-2 py-1 text-[11px] font-medium transition"
                      :class="effectiveAdjustment(option).area === 'full'
                        ? 'border-eldra-accent/45 bg-eldra-accent/16 text-eldra-text-strong'
                        : 'border-eldra-accent/18 bg-eldra-panel/50 text-eldra-text-faint hover:bg-eldra-accent/8'"
                      :disabled="saving"
                      @click="patchArtworkAdjustment(option, { area: 'full' })"
                    >
                      Full Interior
                    </button>
                  </div>
                </div>

                <div class="flex items-center gap-2 text-[11px] text-eldra-text-faint">
                  <span class="w-16 shrink-0">Frame</span>
                  <div class="flex gap-1.5">
                    <button
                      type="button"
                      class="rounded-none border px-2 py-1 text-[11px] font-medium transition"
                      :class="effectiveAdjustment(option).frame === 'fit'
                        ? 'border-eldra-accent/45 bg-eldra-accent/16 text-eldra-text-strong'
                        : 'border-eldra-accent/18 bg-eldra-panel/50 text-eldra-text-faint hover:bg-eldra-accent/8'"
                      :disabled="saving"
                      @click="patchArtworkAdjustment(option, { frame: 'fit' })"
                    >
                      Fit
                    </button>
                    <button
                      type="button"
                      class="rounded-none border px-2 py-1 text-[11px] font-medium transition"
                      :class="effectiveAdjustment(option).frame === 'fill'
                        ? 'border-eldra-accent/45 bg-eldra-accent/16 text-eldra-text-strong'
                        : 'border-eldra-accent/18 bg-eldra-panel/50 text-eldra-text-faint hover:bg-eldra-accent/8'"
                      :disabled="saving"
                      @click="patchArtworkAdjustment(option, { frame: 'fill' })"
                    >
                      Fill
                    </button>
                  </div>
                </div>

                <label class="flex items-center gap-2 text-[11px] text-eldra-text-faint">
                  <span class="w-16 shrink-0">Zoom</span>
                  <input
                    type="range"
                    :min="ARTWORK_ZOOM_MIN"
                    :max="ARTWORK_ZOOM_MAX"
                    :value="effectiveAdjustment(option).zoom"
                    :disabled="saving"
                    class="flex-1"
                    @change="patchArtworkAdjustment(option, { zoom: Number(($event.target as HTMLInputElement).value) })"
                  >
                  <input
                    type="number"
                    :min="ARTWORK_ZOOM_MIN"
                    :max="ARTWORK_ZOOM_MAX"
                    :value="effectiveAdjustment(option).zoom"
                    :disabled="saving"
                    class="eldra-input w-16 rounded-none px-1.5 py-0.5 text-xs"
                    @change="patchArtworkAdjustment(option, { zoom: Number(($event.target as HTMLInputElement).value) })"
                  >
                  <span>%</span>
                </label>

                <label class="flex items-center gap-2 text-[11px] text-eldra-text-faint">
                  <span class="w-16 shrink-0">Horizontal</span>
                  <input
                    type="range"
                    :min="ARTWORK_OFFSET_MIN"
                    :max="ARTWORK_OFFSET_MAX"
                    :value="effectiveAdjustment(option).offsetX"
                    :disabled="saving"
                    class="flex-1"
                    @change="patchArtworkAdjustment(option, { offsetX: Number(($event.target as HTMLInputElement).value) })"
                  >
                  <input
                    type="number"
                    :min="ARTWORK_OFFSET_MIN"
                    :max="ARTWORK_OFFSET_MAX"
                    :value="effectiveAdjustment(option).offsetX"
                    :disabled="saving"
                    class="eldra-input w-16 rounded-none px-1.5 py-0.5 text-xs"
                    @change="patchArtworkAdjustment(option, { offsetX: Number(($event.target as HTMLInputElement).value) })"
                  >
                </label>

                <label class="flex items-center gap-2 text-[11px] text-eldra-text-faint">
                  <span class="w-16 shrink-0">Vertical</span>
                  <input
                    type="range"
                    :min="ARTWORK_OFFSET_MIN"
                    :max="ARTWORK_OFFSET_MAX"
                    :value="effectiveAdjustment(option).offsetY"
                    :disabled="saving"
                    class="flex-1"
                    @change="patchArtworkAdjustment(option, { offsetY: Number(($event.target as HTMLInputElement).value) })"
                  >
                  <input
                    type="number"
                    :min="ARTWORK_OFFSET_MIN"
                    :max="ARTWORK_OFFSET_MAX"
                    :value="effectiveAdjustment(option).offsetY"
                    :disabled="saving"
                    class="eldra-input w-16 rounded-none px-1.5 py-0.5 text-xs"
                    @change="patchArtworkAdjustment(option, { offsetY: Number(($event.target as HTMLInputElement).value) })"
                  >
                </label>

                <div class="flex items-center justify-between gap-3">
                  <label class="flex items-center gap-1.5 text-[11px] text-eldra-text-faint">
                    <input
                      type="checkbox"
                      :checked="effectiveAdjustment(option).trim"
                      :disabled="saving"
                      @change="patchArtworkAdjustment(option, { trim: ($event.target as HTMLInputElement).checked })"
                    >
                    Trim transparent padding
                  </label>
                  <button type="button" class="eldra-button rounded-none px-2 py-1 text-[11px]" :disabled="saving" @click="resetArtworkAdjustment(option)">
                    Reset
                  </button>
                </div>
              </div>
            </div>

            <p v-if="artworkPickerForId === option.id && artworkError" class="mt-1.5 text-[11px] text-red-300">
              {{ artworkError }}
            </p>

            <div v-if="openIconPickerForId === option.id" class="mt-2 border border-eldra-accent/18 bg-eldra-well/40 p-2">
              <input
                v-model="iconPickerQuery"
                type="text"
                placeholder="Search icons…"
                class="eldra-input w-full rounded-none px-2 py-1 text-xs"
              >
              <div class="mt-2 grid grid-cols-6 gap-1.5 sm:grid-cols-8">
                <button
                  v-for="entry in filteredIconCatalog"
                  :key="entry.key"
                  type="button"
                  :title="entry.label"
                  class="flex items-center justify-center border p-1 transition"
                  :class="option.icon === entry.key ? 'border-eldra-accent/60 bg-eldra-accent/18' : 'border-eldra-accent/18 bg-eldra-panel/60 hover:bg-eldra-accent/10'"
                  @click="setMarkerStyleIcon(option, entry.key)"
                >
                  <!-- eslint-disable-next-line vue/no-v-html -- developer-authored catalog SVG only, never user input -->
                  <span class="h-6 w-5" v-html="iconSwatch(entry.key)" />
                </button>
              </div>
            </div>
          </li>
        </ul>

        <div class="mt-3 flex flex-wrap items-center gap-2">
          <input
            v-model="newMarkerStyleLabel"
            type="text"
            placeholder="New Marker Style name"
            class="eldra-input flex-1 rounded-none px-3 py-2 text-sm"
            :disabled="saving"
            @keydown.enter.prevent="addMarkerStyle"
          >
          <select v-model="newMarkerStyleIcon" class="eldra-input rounded-none px-2 py-2 text-xs" :disabled="saving">
            <option v-for="entry in MAP_PIN_ICON_CATALOG" :key="entry.key" :value="entry.key">{{ entry.label }}</option>
          </select>
          <button type="button" class="eldra-button rounded-none px-3 py-2 text-xs font-medium" :disabled="saving || !newMarkerStyleLabel.trim()" @click="addMarkerStyle">
            Add Marker Style
          </button>
        </div>
      </div>

      <!-- Colors -->
      <div class="mt-6 border-t border-eldra-accent/18 pt-5">
        <h3 class="text-sm font-semibold uppercase tracking-[0.2em] text-eldra-text-faint">Pin Colors</h3>

        <ul class="mt-3 space-y-1.5">
          <li
            v-for="(option, index) in settings.pinColors"
            :key="option.id"
            class="flex items-center gap-2 border border-eldra-accent/18 bg-eldra-panel/50 px-2 py-1.5"
            :class="{ 'opacity-50': option.retired }"
          >
            <div class="flex flex-col">
              <button type="button" class="eldra-map-control-icon h-4 w-4 disabled:opacity-30" :disabled="index === 0 || saving" @click="moveColor(index, -1)">▲</button>
              <button type="button" class="eldra-map-control-icon h-4 w-4 disabled:opacity-30" :disabled="index === settings.pinColors.length - 1 || saving" @click="moveColor(index, 1)">▼</button>
            </div>
            <input
              type="color"
              :value="option.hex"
              :disabled="saving"
              class="h-7 w-7 shrink-0 cursor-pointer border-0 bg-transparent p-0"
              @change="setColorHex(option, ($event.target as HTMLInputElement).value)"
            >
            <input
              type="text"
              :value="option.label"
              :disabled="saving"
              class="eldra-input flex-1 rounded-none px-2 py-1 text-sm"
              @change="renameColor(option, ($event.target as HTMLInputElement).value)"
            >
            <input
              type="text"
              :value="option.hex"
              :disabled="saving"
              class="eldra-input w-24 rounded-none px-2 py-1 text-xs"
              placeholder="#rrggbb"
              @change="setColorHex(option, ($event.target as HTMLInputElement).value)"
            >
            <span v-if="option.retired" class="text-[11px] uppercase tracking-wide text-eldra-text-faint">Retired</span>
            <button type="button" class="eldra-button rounded-none px-2 py-1 text-xs" :disabled="saving" @click="toggleRetireColor(option)">
              {{ option.retired ? 'Restore' : 'Retire' }}
            </button>
          </li>
        </ul>

        <div class="mt-3 flex gap-2">
          <input
            v-model="newColorHex"
            type="color"
            class="h-9 w-9 shrink-0 cursor-pointer border-0 bg-transparent p-0"
            :disabled="saving"
          >
          <input
            v-model="newColorLabel"
            type="text"
            placeholder="New color name"
            class="eldra-input flex-1 rounded-none px-3 py-2 text-sm"
            :disabled="saving"
            @keydown.enter.prevent="addColor"
          >
          <button type="button" class="eldra-button rounded-none px-3 py-2 text-xs font-medium" :disabled="saving || !newColorLabel.trim()" @click="addColor">
            Add Color
          </button>
        </div>
      </div>
    </template>

    <WorldMediaPicker
      :open="artworkPickerForId !== null"
      :world-id="worldId"
      title="Choose Marker Artwork"
      select-label="Use Image"
      @update:open="(value) => { if (!value) artworkPickerForId = null }"
      @select="selectArtwork"
    />
  </section>
</template>
