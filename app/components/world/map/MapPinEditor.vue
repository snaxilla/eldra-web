<script setup lang="ts">
import MapPinEditorHeader from '~/components/world/map/MapPinEditorHeader.vue'
import type { Audience } from '~/lib/eldra/audience'

type AudienceMember = { accountId: string; displayName: string; role: string }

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
  // Pin Repositioning: true while the parent page is capturing map clicks
  // to update editingPin's position instead of opening a new pin editor.
  // Purely a display flag here -- this component never touches
  // editingPin.x/y itself, same as it never touches persistence.
  moveActive: boolean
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
  // Eligible members of this world for the "Specific Players" picker --
  // the same roster GET /api/worlds/:id/members already returns (see
  // AdminMembersPanel.vue). Owner/GM only, fetched by the parent page.
  worldMembers?: AudienceMember[]
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'save'): void
  (e: 'create-article'): void
  (e: 'upload-image', event: Event): void
  (e: 'start-move'): void
  (e: 'confirm-move'): void
  (e: 'cancel-move'): void
  (e: 'set-audience', value: Audience): void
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

function toggleSpecificPlayer(accountId: string, checked: boolean) {
  const current = specificPlayerAccountIds.value
  const next = checked
    ? Array.from(new Set([...current, accountId]))
    : current.filter((id) => id !== accountId)
  emit('set-audience', { mode: 'specific-players', accountIds: next })
}

const PIN_TYPE_OPTIONS = [
  { label: 'Location', value: 'location' },
  { label: 'Village', value: 'village' },
  { label: 'Town', value: 'town' },
  { label: 'City', value: 'city' },
  { label: 'Capital', value: 'capital' },
  { label: 'Fortress', value: 'fortress' },
  { label: 'Outpost', value: 'outpost' },
  { label: 'Region', value: 'region' },
  { label: 'Wilderness', value: 'wilderness' },
  { label: 'Dungeon', value: 'dungeon' },
  { label: 'Ruin', value: 'ruin' },
  { label: 'Cave', value: 'cave' },
  { label: 'Temple', value: 'temple' },
  { label: 'Landmark', value: 'landmark' },
  { label: 'District', value: 'district' },
  { label: 'Building', value: 'building' },
  { label: 'Shop', value: 'shop' },
  { label: 'Tavern', value: 'tavern' },
  { label: 'Guildhall', value: 'guildhall' },
  { label: 'Residence', value: 'residence' },
  { label: 'Point of Interest', value: 'point_of_interest' }
]

const PIN_COLORS = [
  '#3b82f6', '#10b981', '#f59e0b', '#ef4444',
  '#8b5cf6', '#ec4899', '#06b6d4', '#f97316',
]

const ICON_OPTIONS = [
  { label: 'Marker', value: 'marker', symbol: '●' },
  { label: 'City', value: 'city', symbol: '▦' },
  { label: 'Castle', value: 'castle', symbol: '♜' },
  { label: 'Tower', value: 'tower', symbol: '▮' },
  { label: 'Dungeon', value: 'dungeon', symbol: '⛓' },
  { label: 'Temple', value: 'temple', symbol: '⛪' },
  { label: 'Camp', value: 'camp', symbol: '△' },
  { label: 'Harbor', value: 'harbor', symbol: '⚓' },
  { label: 'Ruins', value: 'ruins', symbol: '◫' },
  { label: 'Quest', value: 'quest', symbol: '★' },
  { label: 'Skull', value: 'skull', symbol: '☠' },
  { label: 'Book', value: 'book', symbol: '☰' },
]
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
                <label class="mb-1.5 block text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Type</label>
                <select
                  v-model="editingPin.pinType"
                  class="eldra-input w-full rounded-none px-4 py-2.5 text-sm text-eldra-accent-text"
                >
                  <option
                    v-for="opt in PIN_TYPE_OPTIONS"
                    :key="opt.value"
                    :value="opt.value"
                    class="bg-[#090909] text-eldra-accent-text"
                  >
                    {{ opt.label }}
                  </option>
                </select>
              </div>
            <div>
              <label class="mb-1.5 block text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Color</label>
              <div class="flex flex-wrap gap-2">
                <button
                  v-for="c in PIN_COLORS"
                  :key="c"
                  type="button"
                  class="h-7 w-7 rounded-full border-2 transition"
                  :style="{ background: c, borderColor: editingPin.color === c ? 'white' : 'transparent' }"
                  @click="editingPin.color = c"
                />
              </div>
            </div>

            <div>
              <label class="mb-1.5 block text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Marker Style</label>
              <div class="grid grid-cols-2 gap-2">
                <button
                  v-for="opt in ICON_OPTIONS"
                  :key="opt.value"
                  type="button"
                  class="rounded-none border px-3 py-2 text-left transition"
                  :class="editingPin.icon === opt.value
                    ? 'border-eldra-accent/48 bg-eldra-accent/14 text-eldra-text-strong'
                    : 'border-eldra-accent/22 bg-eldra-panel/72 text-eldra-text-soft hover:bg-eldra-accent/10'"
                  @click="editingPin.icon = opt.value"
                >
                  <div class="text-lg leading-none">{{ opt.symbol }}</div>
                  <div class="mt-1 text-xs">{{ opt.label }}</div>
                </button>
              </div>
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
                <option :value="null" class="bg-slate-900 text-slate-100">No linked map</option>
                <option
                  v-for="mapOption in mapOptions"
                  :key="mapOption.id"
                  :value="mapOption.id"
                  class="bg-slate-900 text-slate-100"
                >
                  {{ mapOption.title }}
                </option>
              </select>

              <p class="mt-2 text-xs text-eldra-text-faint">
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

              <div
                v-if="!moveActive"
                class="mt-2"
              >
                <button
                  type="button"
                  class="eldra-button w-full rounded-none py-2 text-xs font-semibold uppercase tracking-[0.2em]"
                  @click="emit('start-move')"
                >
                  Move Pin
                </button>
              </div>

              <div
                v-else
                class="mt-2 space-y-2"
              >
                <p class="text-xs text-eldra-text-faint">
                  Click the map to reposition this pin. Esc cancels.
                </p>

                <div class="flex gap-2">
                  <button
                    type="button"
                    class="eldra-button flex-1 rounded-none py-2 text-xs font-semibold uppercase tracking-[0.2em]"
                    @click="emit('cancel-move')"
                  >
                    Cancel
                  </button>

                  <button
                    type="button"
                    class="eldra-button flex-1 rounded-none py-2 text-xs font-semibold uppercase tracking-[0.2em]"
                    @click="emit('confirm-move')"
                  >
                    Done
                  </button>
                </div>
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
              class="mt-3 space-y-1.5 border border-eldra-accent/18 bg-eldra-panel/40 px-3 py-2.5"
            >
              <p class="text-xs text-eldra-text-faint">
                Visible only to the members checked below (and the GM). Check or uncheck to add or remove someone at any time.
              </p>

              <label
                v-for="member in worldMembers"
                :key="member.accountId"
                class="flex items-center gap-2 py-0.5 text-xs text-eldra-text-soft"
              >
                <input
                  type="checkbox"
                  class="h-3.5 w-3.5 rounded border-white/10 bg-eldra-panel/72"
                  :checked="specificPlayerAccountIds.includes(member.accountId)"
                  @change="toggleSpecificPlayer(member.accountId, ($event.target as HTMLInputElement).checked)"
                >
                <span>{{ member.displayName }} <span class="text-eldra-text-faint">({{ member.role }})</span></span>
              </label>

              <p v-if="!worldMembers?.length" class="text-xs text-eldra-text-faint">
                No other members in this world yet.
              </p>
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
