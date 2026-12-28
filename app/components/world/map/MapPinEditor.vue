<script setup lang="ts">
import MapPinEditorHeader from '~/components/world/map/MapPinEditorHeader.vue'
import AudienceMemberPicker from '~/components/AudienceMemberPicker.vue'
import type { Audience, AudienceMember } from '~/lib/eldra/audience'
import {
  ARTWORK_OFFSET_MAX,
  ARTWORK_OFFSET_MIN,
  ARTWORK_ZOOM_MAX,
  ARTWORK_ZOOM_MIN,
  DEFAULT_MAP_PIN_SETTINGS,
  activeMapPinOptions,
  findDuplicateLabel,
  findMapPinOption,
  isBlankMapPinOptionLabel,
  normalizeArtworkAdjustment,
  resolveMapPinMarkerArtworkAdjustment,
  resolveMapPinTypeLabel,
  type MapPinArtworkAdjustment,
  type MapPinMarkerStyleOption,
  type MapPinSettings
} from '~/lib/eldra/map-pin-styles'
import { buildMapPinSvgMarkup } from '~/lib/eldra/map-pin-render'

const props = defineProps<{
  open: boolean
  editingPin: any | null
  worldId: string | number
  savingPin: boolean
  saveError: string
  creatingEntity: boolean
  createEntityError: string
  createEntitySuccess: string
  entityOptions: any[]
  mapOptions: any[]
  // Player World Map pass -- mirrors MapImageOverlayEditor.vue/
  // MapRoadEditor.vue's own identically-named prop exactly: Owner/GM only
  // (see canManageMapVisibility's own header), hidden from a Worldbuilder
  // who could otherwise edit this pin's other fields, since showing it to
  // them would only invite a 403 on click.
  canManageVisibility?: boolean
  // Selective pin reveals pass -- replaces the old binary `visibility`
  // prop with the pin's own full Audience (see app/lib/eldra/audience.ts).
  // This is the pin's OWN setting, never the resolved "who can actually
  // see it right now" policy -- 'inherit' is a real, distinct, selectable
  // state here, shown as its own button, not silently folded into
  // 'world' the way the old two-button toggle did.
  audience?: Audience
  // "Reveal linked map and article with this pin."
  revealLinkedContent?: boolean
  // Direct targets a pending Reveal would affect (null = no confirmation open).
  pendingReveal?: { kind: 'map' | 'article', id: string, title: string, state: string, message?: string }[] | null
  revealBusy?: boolean
  revealResult?: { ok: boolean, lines: string[] } | null
  // Eligible members of this world for the "Specific Players" picker --
  // the same roster GET /api/worlds/:id/members already returns (see
  // AdminMembersPanel.vue). Owner/GM only, fetched by the parent page.
  worldMembers?: AudienceMember[]
  // Audience Picker UX pass -- distinguishes "still loading" / "failed to
  // load" from a genuine empty roster, passed straight through to
  // AudienceMemberPicker. Never affects `audience`/`specificPlayerAccountIds`
  // itself -- a roster load failure only ever empties `worldMembers`.
  worldMembersPending?: boolean
  worldMembersError?: string
  // Map Pin Configuration pass -- the World's editable Pin Types, Marker
  // Styles, and pin color palette (fetched by the parent page, same
  // loading/error-separation pattern as worldMembers above). Absent/still
  // loading falls back to DEFAULT_MAP_PIN_SETTINGS below so the editor
  // never blocks on this fetch or silently empties a pin's own stored
  // values while it's in flight.
  mapPinSettings?: MapPinSettings
  mapPinSettingsPending?: boolean
  mapPinSettingsError?: string
  // Owner/GM only (world.settings.edit -- see
  // canManageMapPinSettings's own header) -- gates the "Add Type…"
  // affordance. A Worldbuilder can still edit a pin's Type from the
  // existing options, just not add a new one.
  canManagePinSettings?: boolean
  // True while the parent is persisting a newly-added Type; keeps the
  // inline form open (not the whole editor) and its Save button disabled.
  addingPinType?: boolean
  addPinTypeError?: string
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'save'): void
  (e: 'create-article'): void
  (e: 'upload-image', event: Event): void
  // Universal Move tool -- activates the shared Build-toolbar Move tool
  // (see index.vue's setActiveBuildTool) rather than this component's own
  // old click-one-place-then-click-another relocation flow. The editor
  // stays open and follows the drag; there is no separate confirm/cancel
  // step here any more (Escape/release own that, in the map renderer).
  (e: 'start-move'): void
  (e: 'set-audience', value: Audience): void
  (e: 'reveal', action: 'linked-on' | 'linked-off' | 'confirm' | 'cancel'): void
  // Both carry a single string payload, so @typescript-eslint/
  // unified-signatures requires one merged overload -- 'add-pin-type's
  // payload is the trimmed, validated-client-side LABEL (id generation is
  // server-side, see map-pin-styles.ts's reconcileList: "it is not this
  // function's job to let a client invent its own identity for a stable
  // option"); 'select-added-pin-type's payload is the resulting option ID,
  // fired once the just-added Type round-trips back through
  // mapPinSettings with a real server-assigned id, for the parent to
  // apply to its own editingPin ref (the prop's actual owner).
  (e: 'add-pin-type' | 'select-added-pin-type', value: string): void
  // Custom Pin Artwork Sizing pass -- mirrors 'select-added-pin-type'
  // above exactly: this component never mutates the `editingPin` prop
  // itself (it is owned by the parent page, see index.vue's own
  // editingPin ref), it only emits the new value for the parent's own
  // listener to apply. `null` means "no override, inherit the style's
  // default" -- the same value Reset to Style Default and the
  // style-switch-clears-override watcher both emit.
  (e: 'set-artwork-adjustment', value: MapPinArtworkAdjustment | null): void
}>()

// No separate Save step, mirroring the old visibility toggle's own
// immediate-on-click pattern exactly. Clicking "Specific Players" while
// not already in that mode starts from an EMPTY roster (functionally
// identical to GM Only until a member is checked below) rather than
// guessing who the GM meant -- the checklist is how they're actually
// added.
// Read by the template -- kept as a plain `string[]` computed rather
// than narrowing `props.audience.mode === 'specific-players'` inline in
// the template, which Vue's template type-checker does not reliably
// narrow across a v-if/v-for boundary the way script-side code does.
const specificPlayerAccountIds = computed<string[]>(() =>
  props.audience?.mode === 'specific-players' ? [...props.audience.accountIds] : []
)

// Map Pin Configuration pass -- the World's own editable catalog replaces
// the old hardcoded PIN_TYPE_OPTIONS/PIN_COLORS/ICON_OPTIONS consts.
// Falling back to DEFAULT_MAP_PIN_SETTINGS (rather than an empty list)
// while mapPinSettings hasn't loaded yet means the editor always has a
// usable, non-empty option set -- "Loading or settings-fetch failure must
// not erase stored pin values or save fallback defaults over them" (task
// SCOPE) is about not WRITING a fallback over real settings, not about
// leaving the picker list empty while loading.
const settings = computed<MapPinSettings>(() => props.mapPinSettings ?? DEFAULT_MAP_PIN_SETTINGS)

// Each list is "every active option, PLUS the pin's own current value if
// it isn't one of those" -- covers a retired option (still rendered, just
// not offered to NEW pins) and a legacy/custom value with no catalog
// entry at all (task SCOPE: "Existing custom/unknown values must remain
// visible and survive unrelated edits").
const pinTypeOptions = computed(() => {
  const active = activeMapPinOptions(settings.value.pinTypes)
  const currentId = typeof props.editingPin?.pinType === 'string' ? props.editingPin.pinType : ''
  if (!currentId || active.some((option) => option.id === currentId)) return active
  const existing = findMapPinOption(settings.value.pinTypes, currentId)
  return [...active, existing ?? { id: currentId, label: resolveMapPinTypeLabel(settings.value.pinTypes, currentId) }]
})

const markerStyleOptions = computed(() => {
  const active = activeMapPinOptions(settings.value.markerStyles)
  const currentId = typeof props.editingPin?.icon === 'string' ? props.editingPin.icon : ''
  if (!currentId || active.some((option) => option.id === currentId)) return active
  const existing = findMapPinOption(settings.value.markerStyles, currentId)
  // A legacy pin's `icon` column always WAS the glyph key directly (no
  // separate style id pre-pass) -- treat the raw value as both id and
  // icon key, same fallback resolveMapPinMarkerIconKey documents.
  return [...active, existing ?? { id: currentId, label: currentId, icon: currentId }]
})

const colorOptions = computed(() => {
  const active = activeMapPinOptions(settings.value.pinColors)
  const currentId = typeof props.editingPin?.color === 'string' ? props.editingPin.color : ''
  if (!currentId || active.some((option) => option.id === currentId)) return active
  const existing = findMapPinOption(settings.value.pinColors, currentId)
  return [...active, existing ?? { id: currentId, label: currentId, hex: currentId }]
})

// Custom Marker Artwork pass -- `editingPin.icon` stores the Marker
// STYLE's id, never the glyph key directly (see markerStyleOptions'
// own comment on this exact field just above) -- resolving the matching
// style here, once, is what lets the preview correctly draw a custom
// style's artwork (or its OWN fallback icon, which is not always the
// same as the raw stored id -- a true custom style has id !== icon).
// This also fixes a latent gap the live preview had before this pass:
// it previously passed the raw style id straight through as if it were
// already a glyph key, which only ever rendered correctly for a DEFAULT
// style (where id === icon by construction -- see map-pin-styles.ts's
// own DEFAULT_MARKER_STYLE_OPTIONS comment).
const currentMarkerStyle = computed(() => findMapPinOption(settings.value.markerStyles, props.editingPin?.icon))

// Custom Pin Artwork Sizing pass -- the EFFECTIVE adjustment for the
// pin's current draft: its own override (editingPin.artworkAdjustment)
// if set, else the Marker Style's own shared default -- same precedence
// resolveMapPinMarkerArtworkAdjustment already defines for the map
// renderer, reused here so the editor's preview never diverges from what
// actually renders.
const effectivePreviewAdjustment = computed<MapPinArtworkAdjustment>(() =>
  resolveMapPinMarkerArtworkAdjustment(settings.value.markerStyles, props.editingPin?.icon, props.editingPin?.artworkAdjustment ?? null)
)

// Live combined preview -- same rendering path as the map itself
// (WorldMapLeaflet.client.vue's makePinHtml also calls buildMapPinSvgMarkup).
const livePreviewMarkup = computed(() => buildMapPinSvgMarkup(
  props.editingPin?.color,
  currentMarkerStyle.value?.icon ?? props.editingPin?.icon,
  { artworkFileId: currentMarkerStyle.value?.artworkFileId, artworkAdjustment: effectivePreviewAdjustment.value }
))

function markerSwatchMarkup(option: MapPinMarkerStyleOption): string {
  return buildMapPinSvgMarkup(props.editingPin?.color, option.icon, { artworkFileId: option.artworkFileId, artworkAdjustment: option.artworkAdjustment })
}

// Custom Pin Artwork Sizing pass -- "switching styles must not silently
// apply an old style's adjustments to unrelated artwork" (task SCOPE).
// Watches `editingPin.icon` keyed on `_draftKey` (a random marker the
// parent page assigns fresh every time a draft is (re)opened -- see
// index.vue's openNewPinEditor/editPin) so this only fires for a style
// change made WITHIN the same open draft, never for the one-time jump
// from "no draft" to "a freshly loaded pin/new pin's own initial icon" --
// that initial assignment is not a "switch," it's the draft being born,
// and must never clear an override that was just loaded from the server.
let lastDraftKey: string | null = null
let lastIcon: string | null = null
watch(
  () => [props.editingPin?._draftKey, props.editingPin?.icon] as const,
  ([draftKey, icon]) => {
    if (!draftKey) { lastDraftKey = null; lastIcon = null; return }
    if (draftKey !== lastDraftKey) {
      // A different draft was just loaded (or this is the first tick for
      // a new one) -- record its starting icon, change nothing.
      lastDraftKey = draftKey
      lastIcon = icon ?? null
      return
    }
    if (icon !== lastIcon && props.editingPin) {
      emit('set-artwork-adjustment', null)
      lastIcon = icon ?? null
    }
  },
  { immediate: true }
)

// Per-pin override controls -- "Default to Use Style Settings," toggled
// by whether editingPin.artworkAdjustment is set at all (null/absent =
// inherit; a real object = this pin's own override, independent of the
// style). Only meaningful once the current style actually has artwork to
// adjust -- mirrors AdminMapPinSettingsPanel.vue's own
// `v-if="option.artworkFileId"` gate on its shared-default controls.
const hasArtworkOverride = computed(() => !!props.editingPin?.artworkAdjustment)

function startArtworkOverride() {
  if (!props.editingPin) return
  // Starts from the style's CURRENT resolved default, not a blank
  // baseline -- "enabling the override" should not visibly change the
  // pin's rendering the instant it's turned on; only moving a control
  // afterward should.
  emit('set-artwork-adjustment', { ...resolveMapPinMarkerArtworkAdjustment(settings.value.markerStyles, props.editingPin.icon, null) })
}

function resetArtworkOverride() {
  if (!props.editingPin) return
  // "Reset to Style Default removes the override rather than copying
  // today's style values" (task SCOPE) -- null, not a copy.
  emit('set-artwork-adjustment', null)
}

function patchArtworkOverride(patch: Partial<MapPinArtworkAdjustment>) {
  if (!props.editingPin?.artworkAdjustment) return
  emit('set-artwork-adjustment', normalizeArtworkAdjustment({ ...props.editingPin.artworkAdjustment, ...patch }))
}

// "Add Type…" inline form. Opening/canceling never touches editingPin --
// the pin draft is untouched until a new Type is actually created and
// selected below.
const addingTypeFormOpen = ref(false)
const newTypeLabel = ref('')
const addTypeLocalError = ref('')
let pendingNewTypeLabel: string | null = null

function openAddTypeForm() {
  addingTypeFormOpen.value = true
  newTypeLabel.value = ''
  addTypeLocalError.value = ''
}

function cancelAddType() {
  addingTypeFormOpen.value = false
  newTypeLabel.value = ''
  addTypeLocalError.value = ''
  pendingNewTypeLabel = null
}

function submitAddType() {
  const label = newTypeLabel.value.trim()
  if (isBlankMapPinOptionLabel(label)) {
    addTypeLocalError.value = 'Name cannot be blank.'
    return
  }
  if (findDuplicateLabel(label, settings.value.pinTypes.map((option) => option.label))) {
    addTypeLocalError.value = 'A Type with this name already exists.'
    return
  }

  addTypeLocalError.value = ''
  pendingNewTypeLabel = label
  emit('add-pin-type', label)
}

// Once the parent's mapPinSettings prop reflects the newly-created Type
// (round-tripped through the server, which is what actually assigns its
// id), tell the PARENT to select it on the pin and close the form --
// "Adding a Type ... selects it immediately" (task SCOPE). Emits rather
// than mutating `editingPin.pinType` directly here: `editingPin` is a
// prop, and the parent (which owns the underlying ref) is the only
// legitimate place to assign to it -- the pre-existing direct-mutation
// sites elsewhere in this file (`editingPin.color = opt.id` etc.) are
// their own already-tracked debt, not a license to add another one.
watch(
  () => props.mapPinSettings?.pinTypes,
  (list) => {
    if (!pendingNewTypeLabel || !list) return
    const key = pendingNewTypeLabel.trim().toLowerCase()
    const created = list.find((option) => option.label.trim().toLowerCase() === key)
    if (created) {
      emit('select-added-pin-type', created.id)
      pendingNewTypeLabel = null
      addingTypeFormOpen.value = false
      newTypeLabel.value = ''
    }
  }
)
</script>

<template>
  <Transition enter-from-class="translate-x-full opacity-0" enter-active-class="transition duration-200" leave-to-class="translate-x-full opacity-0" leave-active-class="transition duration-200">
    <div
      v-if="open && editingPin"
      class="eldra-ornate-panel eldra-glass-surface isolate fixed right-0 top-0 z-40 h-full w-[420px] border-l"
    >
      <span class="eldra-ornament-frame" aria-hidden="true" />
      <div class="flex h-full flex-col">
        <MapPinEditorHeader
          :editing-pin="editingPin"
          @close="emit('close')"
        />

        <div class="flex-1 overflow-y-auto px-5 py-5">
          <div class="space-y-5">
            <div v-if="saveError" class="rounded-none border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
              {{ saveError }}
            </div>

            <div v-if="createEntityError" class="rounded-none border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
              {{ createEntityError }}
            </div>

            <div v-if="createEntitySuccess" class="rounded-none border border-emerald-500/20 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
              {{ createEntitySuccess }}
            </div>

            <div v-if="mapPinSettingsError" class="rounded-none border border-amber-500/20 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
              Couldn't load this World's custom pin Types/styles/colors ({{ mapPinSettingsError }}) -- showing the built-in defaults instead. This pin's own saved values are unaffected.
            </div>

            <div>
              <label class="mb-1.5 block text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Title</label>
              <input
                v-model="editingPin.title"
                type="text"
                placeholder="e.g. Stonehold"
                class="eldra-input w-full rounded-none px-4 py-2.5 text-sm placeholder-[#756a57]"
              >
            </div>

              <div>
                <div class="mb-1.5 flex items-center justify-between gap-3">
                  <label class="block text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Type</label>
                  <button
                    v-if="canManagePinSettings && !addingTypeFormOpen"
                    type="button"
                    class="text-xs font-medium text-eldra-accent-text hover:underline"
                    @click="openAddTypeForm"
                  >
                    + Add Type…
                  </button>
                </div>
                <select
                  v-model="editingPin.pinType"
                  class="eldra-input w-full rounded-none px-4 py-2.5 text-sm text-eldra-accent-text"
                >
                  <option
                    v-for="opt in pinTypeOptions"
                    :key="opt.id"
                    :value="opt.id"
                    class="bg-[#090909] text-eldra-accent-text"
                  >
                    {{ opt.label }}
                  </option>
                </select>

                <div
                  v-if="addingTypeFormOpen"
                  class="mt-2 space-y-2 border border-eldra-accent/22 bg-eldra-panel/50 p-3"
                >
                  <label class="block text-xs uppercase tracking-[0.2em] text-eldra-text-faint">New Type Name</label>
                  <input
                    v-model="newTypeLabel"
                    type="text"
                    placeholder="e.g. Shrine"
                    class="eldra-input w-full rounded-none px-3 py-2 text-sm placeholder-[#756a57]"
                    :disabled="addingPinType"
                    @keydown.enter.prevent="submitAddType"
                  >
                  <p v-if="addTypeLocalError || addPinTypeError" class="text-xs text-red-300">
                    {{ addTypeLocalError || addPinTypeError }}
                  </p>
                  <p class="text-xs text-eldra-text-faint">
                    This adds a new Type for this World -- it does not save this pin.
                  </p>
                  <div class="flex gap-2">
                    <button
                      type="button"
                      class="eldra-button flex-1 rounded-none py-1.5 text-xs"
                      :disabled="addingPinType"
                      @click="cancelAddType"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      class="eldra-button flex-1 rounded-none py-1.5 text-xs font-medium disabled:opacity-50"
                      :disabled="addingPinType || !newTypeLabel.trim()"
                      @click="submitAddType"
                    >
                      {{ addingPinType ? 'Adding…' : 'Add Type' }}
                    </button>
                  </div>
                </div>
              </div>
            <div>
              <label class="mb-1.5 block text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Color</label>
              <div class="flex flex-wrap gap-2">
                <button
                  v-for="opt in colorOptions"
                  :key="opt.id"
                  type="button"
                  :title="opt.label"
                  class="h-7 w-7 rounded-full border-2 transition"
                  :style="{ background: opt.hex, borderColor: editingPin.color === opt.id ? 'white' : 'transparent' }"
                  @click="editingPin.color = opt.id"
                />
              </div>
            </div>

            <div>
              <label class="mb-1.5 block text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Marker Style</label>
              <div class="grid grid-cols-2 gap-2">
                <button
                  v-for="opt in markerStyleOptions"
                  :key="opt.id"
                  type="button"
                  class="flex items-center gap-2 rounded-none border px-3 py-2 text-left transition"
                  :class="editingPin.icon === opt.id
                    ? 'border-eldra-accent/48 bg-eldra-accent/14 text-eldra-text-strong'
                    : 'border-eldra-accent/22 bg-eldra-panel/72 text-eldra-text-soft hover:bg-eldra-accent/10'"
                  @click="editingPin.icon = opt.id"
                >
                  <!-- eslint-disable-next-line vue/no-v-html -- developer-authored catalog SVG only, never user input (see map-pin-icon-catalog.ts's own header) -->
                  <span class="h-6 w-5 shrink-0" v-html="markerSwatchMarkup(opt)" />
                  <span class="text-xs">{{ opt.label }}</span>
                </button>
              </div>
            </div>

            <div class="flex items-center gap-3 border-t border-eldra-accent/18 pt-3">
              <!-- eslint-disable-next-line vue/no-v-html -- developer-authored catalog SVG only, never user input -->
              <div class="h-12 w-9 shrink-0" v-html="livePreviewMarkup" />
              <p class="text-xs text-eldra-text-faint">Live preview of this pin's color and marker style, as it will appear on the map.</p>
            </div>

            <!-- Custom Pin Artwork Sizing pass -- per-pin override, only meaningful once the current Marker Style has custom artwork to adjust. -->
            <div v-if="currentMarkerStyle?.artworkFileId" class="border-t border-eldra-accent/18 pt-3">
              <div class="mb-1.5 flex items-center justify-between gap-3">
                <label class="block text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Artwork Sizing</label>
                <button
                  v-if="hasArtworkOverride"
                  type="button"
                  class="text-xs font-medium text-eldra-accent-text hover:underline"
                  @click="resetArtworkOverride"
                >
                  Reset to Style Default
                </button>
              </div>

              <div class="flex flex-wrap gap-2">
                <button
                  type="button"
                  class="rounded-none border px-3 py-1.5 text-xs font-medium transition"
                  :class="!hasArtworkOverride
                    ? 'border-eldra-accent/45 bg-eldra-accent/16 text-eldra-text-strong'
                    : 'border-eldra-accent/18 bg-eldra-panel/50 text-eldra-text-faint hover:bg-eldra-accent/8'"
                  @click="resetArtworkOverride"
                >
                  Use Style Settings
                </button>
                <button
                  type="button"
                  class="rounded-none border px-3 py-1.5 text-xs font-medium transition"
                  :class="hasArtworkOverride
                    ? 'border-eldra-accent/45 bg-eldra-accent/16 text-eldra-text-strong'
                    : 'border-eldra-accent/18 bg-eldra-panel/50 text-eldra-text-faint hover:bg-eldra-accent/8'"
                  @click="startArtworkOverride"
                >
                  Customize for This Pin
                </button>
              </div>

              <div v-if="hasArtworkOverride && editingPin.artworkAdjustment" class="mt-3 space-y-2 border border-eldra-accent/14 bg-eldra-well/30 p-2.5">
                <div class="flex items-center gap-2 text-[11px] text-eldra-text-faint">
                  <span class="w-16 shrink-0">Area</span>
                  <div class="flex gap-1.5">
                    <button
                      type="button"
                      class="rounded-none border px-2 py-1 text-[11px] font-medium transition"
                      :class="editingPin.artworkAdjustment.area === 'box'
                        ? 'border-eldra-accent/45 bg-eldra-accent/16 text-eldra-text-strong'
                        : 'border-eldra-accent/18 bg-eldra-panel/50 text-eldra-text-faint hover:bg-eldra-accent/8'"
                      @click="patchArtworkOverride({ area: 'box' })"
                    >
                      Icon Box
                    </button>
                    <button
                      type="button"
                      class="rounded-none border px-2 py-1 text-[11px] font-medium transition"
                      :class="editingPin.artworkAdjustment.area === 'full'
                        ? 'border-eldra-accent/45 bg-eldra-accent/16 text-eldra-text-strong'
                        : 'border-eldra-accent/18 bg-eldra-panel/50 text-eldra-text-faint hover:bg-eldra-accent/8'"
                      @click="patchArtworkOverride({ area: 'full' })"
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
                      :class="editingPin.artworkAdjustment.frame === 'fit'
                        ? 'border-eldra-accent/45 bg-eldra-accent/16 text-eldra-text-strong'
                        : 'border-eldra-accent/18 bg-eldra-panel/50 text-eldra-text-faint hover:bg-eldra-accent/8'"
                      @click="patchArtworkOverride({ frame: 'fit' })"
                    >
                      Fit
                    </button>
                    <button
                      type="button"
                      class="rounded-none border px-2 py-1 text-[11px] font-medium transition"
                      :class="editingPin.artworkAdjustment.frame === 'fill'
                        ? 'border-eldra-accent/45 bg-eldra-accent/16 text-eldra-text-strong'
                        : 'border-eldra-accent/18 bg-eldra-panel/50 text-eldra-text-faint hover:bg-eldra-accent/8'"
                      @click="patchArtworkOverride({ frame: 'fill' })"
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
                    :value="editingPin.artworkAdjustment.zoom"
                    class="flex-1"
                    @change="patchArtworkOverride({ zoom: Number(($event.target as HTMLInputElement).value) })"
                  >
                  <input
                    type="number"
                    :min="ARTWORK_ZOOM_MIN"
                    :max="ARTWORK_ZOOM_MAX"
                    :value="editingPin.artworkAdjustment.zoom"
                    class="eldra-input w-16 rounded-none px-1.5 py-0.5 text-xs"
                    @change="patchArtworkOverride({ zoom: Number(($event.target as HTMLInputElement).value) })"
                  >
                  <span>%</span>
                </label>

                <label class="flex items-center gap-2 text-[11px] text-eldra-text-faint">
                  <span class="w-16 shrink-0">Horizontal</span>
                  <input
                    type="range"
                    :min="ARTWORK_OFFSET_MIN"
                    :max="ARTWORK_OFFSET_MAX"
                    :value="editingPin.artworkAdjustment.offsetX"
                    class="flex-1"
                    @change="patchArtworkOverride({ offsetX: Number(($event.target as HTMLInputElement).value) })"
                  >
                  <input
                    type="number"
                    :min="ARTWORK_OFFSET_MIN"
                    :max="ARTWORK_OFFSET_MAX"
                    :value="editingPin.artworkAdjustment.offsetX"
                    class="eldra-input w-16 rounded-none px-1.5 py-0.5 text-xs"
                    @change="patchArtworkOverride({ offsetX: Number(($event.target as HTMLInputElement).value) })"
                  >
                </label>

                <label class="flex items-center gap-2 text-[11px] text-eldra-text-faint">
                  <span class="w-16 shrink-0">Vertical</span>
                  <input
                    type="range"
                    :min="ARTWORK_OFFSET_MIN"
                    :max="ARTWORK_OFFSET_MAX"
                    :value="editingPin.artworkAdjustment.offsetY"
                    class="flex-1"
                    @change="patchArtworkOverride({ offsetY: Number(($event.target as HTMLInputElement).value) })"
                  >
                  <input
                    type="number"
                    :min="ARTWORK_OFFSET_MIN"
                    :max="ARTWORK_OFFSET_MAX"
                    :value="editingPin.artworkAdjustment.offsetY"
                    class="eldra-input w-16 rounded-none px-1.5 py-0.5 text-xs"
                    @change="patchArtworkOverride({ offsetY: Number(($event.target as HTMLInputElement).value) })"
                  >
                </label>

                <label class="flex items-center gap-1.5 text-[11px] text-eldra-text-faint">
                  <input
                    type="checkbox"
                    :checked="editingPin.artworkAdjustment.trim"
                    @change="patchArtworkOverride({ trim: ($event.target as HTMLInputElement).checked })"
                  >
                  Trim transparent padding
                </label>
              </div>

              <p v-else class="mt-2 text-xs text-eldra-text-faint">
                Inheriting this Marker Style's own zoom/position/trim settings. Changing them here applies only to this pin.
              </p>
            </div>

            <div>
              <label class="mb-1.5 block text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Summary / Blurb</label>
              <WorldMentionAutocompleteTextarea
                v-model="editingPin.summary"
                :world-id="worldId"
                rows="4"
                textarea-class="eldra-input w-full rounded-none px-4 py-3 text-sm placeholder-[#756a57]"
                placeholder="Short map preview summary. Type @ to mention a world entity..."
              />
            </div>

            <div>
              <div class="mb-1.5 flex items-center justify-between gap-3">
                <label class="block text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Link Existing Article</label>
                <button
                  type="button"
                  class="rounded-lg border border-emerald-400/20 bg-emerald-400/10 px-3 py-1.5 text-xs font-medium text-emerald-200 transition hover:bg-emerald-400/20 disabled:opacity-50"
                  :disabled="creatingEntity || !String(editingPin.title || '').trim()"
                  @click="emit('create-article')"
                >
                  {{ creatingEntity ? 'Creating…' : 'Create Article From Pin' }}
                </button>
              </div>

              <select
                v-model="editingPin.entityId"
                class="eldra-input w-full rounded-none px-4 py-3 text-sm"
              >
                <option :value="null" class="bg-slate-900 text-slate-100">No linked article (pin-only note)</option>
                <option
                  v-for="entity in entityOptions"
                  :key="entity.value"
                  :value="entity.value"
                  class="bg-slate-900 text-slate-100"
                >
                  {{ entity.label }} ({{ entity.type }})
                </option>
              </select>

              <p class="mt-2 text-xs text-eldra-text-faint">
                Only map-relevant entity types are shown here.
              </p>
            </div>

            <div>
              <label class="mb-1.5 block text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Link Destination Map</label>
              <select
                v-model="editingPin.linkedMapId"
                class="eldra-input w-full rounded-none px-4 py-3 text-sm"
              >
                <option :value="null" class="bg-slate-900 text-slate-100">{{ editingPin.inheritedLinkedMap ? 'Use the linked article\'s map' : 'No linked map' }}</option>
                <option
                  v-for="mapOption in mapOptions"
                  :key="mapOption.id"
                  :value="mapOption.id"
                  class="bg-slate-900 text-slate-100"
                >
                  {{ mapOption.title }}
                </option>
              </select>

              <p
                v-if="!editingPin.linkedMapId && editingPin.inheritedLinkedMap"
                class="mt-2 text-xs text-eldra-text-soft"
                data-testid="pin-inherited-map"
              >
                Opens "{{ editingPin.inheritedLinkedMap.title }}", the map set in the linked article's Location Details. Choose a map here to override it.
              </p>
              <p v-else class="mt-2 text-xs text-eldra-text-faint">
                Choose a destination map for drill-down navigation.
              </p>
            </div>

            <div>
              <label class="mb-1.5 block text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Preview Image</label>

              <div
                v-if="editingPin.imageUrl"
                class="eldra-image-frame mb-3 overflow-hidden rounded-none border bg-black/20"
              >
                <img
                  :src="editingPin.imageUrl"
                  alt="Pin preview"
                  class="h-40 w-full object-cover"
                >
              </div>

              <input
                type="file"
                accept="image/*"
                class="block w-full text-sm text-eldra-text-soft file:mr-4 file:rounded-none file:border-0 file:bg-white/[0.08] file:px-4 file:py-2 file:text-sm file:font-medium file:text-white hover:file:bg-white/[0.12]"
                @change="emit('upload-image', $event)"
              >
            </div>

            <div>
              <label class="flex items-start gap-3 text-sm text-eldra-text-soft">
                <input
                  v-model="editingPin.inheritFromEntity"
                  type="checkbox"
                  class="mt-0.5 h-4 w-4 rounded border-white/10 bg-eldra-panel/72"
                >
                <span>Use linked article summary/image when pin fields are empty</span>
              </label>
            </div>

            <div v-if="editingPin.id">
              <label class="mb-1.5 block text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Position</label>

              <div class="eldra-glass-section rounded-none px-4 py-2 text-xs text-eldra-text-faint">
                x: {{ editingPin.x.toFixed(1) }} &nbsp; y: {{ editingPin.y.toFixed(1) }}
              </div>

              <div class="mt-2">
                <button
                  type="button"
                  class="eldra-button w-full rounded-none py-2 text-xs font-semibold uppercase tracking-[0.2em]"
                  @click="emit('start-move')"
                >
                  Move Pin
                </button>
              </div>
            </div>

            <div
              v-else
              class="eldra-glass-section rounded-none px-4 py-2 text-xs text-eldra-text-faint"
            >
              x: {{ editingPin.x.toFixed(1) }} &nbsp; y: {{ editingPin.y.toFixed(1) }}
            </div>
          </div>

          <div
            v-if="canManageVisibility"
            class="border-t border-eldra-accent/22 pt-4"
            data-testid="pin-reveal-linked"
          >
            <label class="flex cursor-pointer items-start gap-3 text-sm text-eldra-text">
              <input
                type="checkbox"
                class="mt-1"
                :checked="revealLinkedContent === true"
                @change="emit('reveal', ($event.target as HTMLInputElement).checked ? 'linked-on' : 'linked-off')"
              >
              <span>
                Reveal linked map and article with this pin
                <span
                  class="ml-2 border px-1.5 py-0.5 text-[10px] uppercase tracking-wider"
                  :class="revealLinkedContent === true ? 'border-eldra-accent text-eldra-accent' : 'border-eldra-accent/24 text-eldra-text-faint'"
                  data-testid="pin-reveal-linked-state"
                >{{ revealLinkedContent === true ? 'On' : 'Off' }}</span>
                <span class="mt-1 block text-xs leading-5 text-eldra-text-faint">
                  When on, revealing this pin to Players also reveals its directly linked map and article. Nothing else
                  changes: GM-only article sections, private map layers and objects, and other pins stay as they are. Hiding the pin never hides them.
                </span>
              </span>
            </label>
          </div>

          <div
            v-if="canManageVisibility && editingPin.id"
            class="border-t border-eldra-accent/22 pt-4"
          >
            <label class="mb-1.5 block text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Visibility</label>

            <div class="flex flex-wrap gap-2">
              <button
                type="button"
                class="rounded-none border px-3 py-1.5 text-xs font-medium transition"
                :class="audience?.mode === 'inherit'
                  ? 'border-eldra-accent/45 bg-eldra-accent/16 text-eldra-text-strong'
                  : 'border-eldra-accent/18 bg-eldra-panel/50 text-eldra-text-faint hover:bg-eldra-accent/8'"
                @click="emit('set-audience', { mode: 'inherit' })"
              >
                Inherit Map Default
              </button>

              <button
                type="button"
                class="rounded-none border px-3 py-1.5 text-xs font-medium transition"
                :class="audience?.mode === 'world'
                  ? 'border-eldra-accent/45 bg-eldra-accent/16 text-eldra-text-strong'
                  : 'border-eldra-accent/18 bg-eldra-panel/50 text-eldra-text-faint hover:bg-eldra-accent/8'"
                @click="emit('set-audience', { mode: 'world' })"
              >
                Visible to Players
              </button>

              <button
                type="button"
                class="rounded-none border px-3 py-1.5 text-xs font-medium transition"
                :class="audience?.mode === 'gm-only'
                  ? 'border-amber-400/45 bg-amber-400/16 text-amber-100'
                  : 'border-eldra-accent/18 bg-eldra-panel/50 text-eldra-text-faint hover:bg-eldra-accent/8'"
                @click="emit('set-audience', { mode: 'gm-only' })"
              >
                GM Only
              </button>

              <button
                type="button"
                class="rounded-none border px-3 py-1.5 text-xs font-medium transition"
                :class="audience?.mode === 'specific-players'
                  ? 'border-sky-400/45 bg-sky-400/16 text-sky-100'
                  : 'border-eldra-accent/18 bg-eldra-panel/50 text-eldra-text-faint hover:bg-eldra-accent/8'"
                @click="emit('set-audience', { mode: 'specific-players', accountIds: specificPlayerAccountIds })"
              >
                Specific Players
              </button>
            </div>

            <div
              v-if="audience?.mode === 'specific-players'"
              class="mt-3 border border-eldra-accent/18 bg-eldra-panel/40 px-3 py-2.5"
            >
              <AudienceMemberPicker
                id-prefix="pin-audience"
                :members="worldMembers || []"
                :selected-account-ids="specificPlayerAccountIds"
                :loading="worldMembersPending"
                :load-error="worldMembersError"
                @update:selected-account-ids="(ids) => emit('set-audience', { mode: 'specific-players', accountIds: ids })"
              />
            </div>

            <div
              v-if="pendingReveal"
              class="mt-3 border border-eldra-accent/40 bg-eldra-panel/60 px-3 py-3 text-sm"
              role="alertdialog"
              aria-label="Confirm reveal"
              data-testid="pin-reveal-confirm"
            >
              <p class="font-medium text-eldra-text">Revealing this pin will also change:</p>
              <ul class="mt-2 list-disc space-y-1 pl-5 text-eldra-text-soft">
                <li v-for="target in pendingReveal" :key="`${target.kind}-${target.id}`">
                  {{ target.kind === 'map' ? 'Map' : 'Article' }} "{{ target.title }}" —
                  <span v-if="target.state === 'will-reveal'">becomes visible to Players</span>
                  <span v-else-if="target.state === 'already-visible'">already visible (no change)</span>
                  <span v-else>cannot be changed: {{ target.message }}</span>
                </li>
              </ul>
              <div class="mt-3 flex gap-2">
                <button type="button" class="eldra-button rounded-none px-3 py-1.5 text-xs" :disabled="revealBusy" data-testid="pin-reveal-confirm-yes" @click="emit('reveal', 'confirm')">Reveal pin and linked content</button>
                <button type="button" class="rounded-none border border-eldra-accent/24 px-3 py-1.5 text-xs text-eldra-text-faint" @click="emit('reveal', 'cancel')">Cancel</button>
              </div>
            </div>

            <div
              v-if="revealResult"
              class="mt-3 border px-3 py-2 text-xs leading-5"
              :class="revealResult.ok ? 'border-eldra-accent/30 text-eldra-text-soft' : 'border-red-400/50 text-red-200'"
              :role="revealResult.ok ? 'status' : 'alert'"
              data-testid="pin-reveal-result"
            >
              <p v-for="(line, i) in revealResult.lines" :key="i">{{ line }}</p>
              <p v-if="!revealResult.ok" class="mt-1">Choose Visible to Players again to retry.</p>
            </div>

            <p class="mt-2 text-xs leading-5 text-eldra-text-faint">
              The base map and every other pin stay as visible as they already are. A hidden map stays hidden no matter what this pin is set to.
            </p>
          </div>
        </div>

        <div class="border-t border-eldra-accent/22 p-5">
          <div class="flex gap-3">
            <button
              type="button"
              class="eldra-button flex-1 rounded-none py-2.5 text-sm"
              @click="emit('close')"
            >
              Cancel
            </button>

            <button
              type="button"
              class="eldra-button flex-1 rounded-none py-2.5 text-sm font-medium disabled:opacity-50"
              :disabled="!String(editingPin.title || '').trim() || savingPin"
              @click="emit('save')"
            >
              {{ savingPin ? 'Saving…' : (editingPin.id ? 'Update Pin' : 'Save Pin') }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>
