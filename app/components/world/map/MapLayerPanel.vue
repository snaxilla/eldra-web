<script setup lang="ts">
// Photoshop-style layer stack panel.
//
// Reading the panel: the TOP row draws on top of everything below it, across
// object types -- the panel order IS the rendering order. The Base Map is a
// special, locked row that is always at the very bottom (it is the map image
// itself, not an authored layer, so it cannot be moved, renamed, hidden by
// authors for others, or deleted).
//
// Presentational: owns only transient UI state (which row is expanded, an
// inline rename, a pending delete dialog, a drag in progress). Every real
// change is an emit; the World Map page owns the data and talks to the server.
import type { SceneLayer, SceneModel } from '~/lib/eldra/scene'
import {
  CONTENT_TYPE_LABELS,
  CONTENT_TYPE_OBJECT_NOUN,
  LAYER_CONTENT_TYPES,
  moveToTarget,
  shiftInOrder,
  type LayerContentType
} from '~/lib/eldra/map-layer-stack'
import { buildCardThumbnailUrl } from '~/lib/media/thumbnail-url'

type DeleteDisposition =
  | { kind: 'move'; toLayerId: string }
  | { kind: 'delete'; confirmObjectIds: string[] }

const props = withDefaults(defineProps<{
  open: boolean
  scene: SceneModel
  showTrigger?: boolean
  // Owner/GM-only: who may SEE a layer (shared audience). Distinct from the
  // eye toggle, which is only this viewer's own display.
  canManageVisibility?: boolean
  layerVisibility?: Record<string, 'world' | 'private'>
  // Can this viewer author the stack (add/rename/reorder/lock/opacity/move)?
  canEdit?: boolean
  // A write is in flight / the stack is loading / the last write failed.
  saving?: boolean
  loading?: boolean
  error?: string
  // The stack could not be loaded at all (storage unavailable): show only the
  // error, never a placeholder stack that is not the map's real one.
  unavailable?: boolean
  // Where a new object of each type will go (layer id per content type).
  activeLayerIds?: Partial<Record<LayerContentType, string>>
  selected?: { kind: string; id: string } | null
}>(), {
  showTrigger: true,
  canManageVisibility: false,
  layerVisibility: () => ({}),
  canEdit: false,
  saving: false,
  loading: false,
  error: '',
  unavailable: false,
  activeLayerIds: () => ({}),
  selected: null,
})

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'toggle-layer', payload: { layerId: string; visible: boolean }): void
  (e: 'set-layer-visibility', payload: { layerId: string; visibility: 'world' | 'private' }): void
  (e: 'add-layer', payload: { contentType: LayerContentType; name: string }): void
  (e: 'rename-layer', payload: { layerId: string; name: string }): void
  (e: 'set-layer-locked', payload: { layerId: string; locked: boolean }): void
  (e: 'set-layer-opacity', payload: { layerId: string; opacity: number }): void
  // Bottom -> top ids of the (visible) layers.
  (e: 'reorder-layers', payload: { order: string[] }): void
  (e: 'set-active-layer', payload: { layerId: string }): void
  (e: 'delete-layer', payload: { layerId: string; disposition: DeleteDisposition | null }): void
  (e: 'select-object', payload: { layerId: string; contentType: LayerContentType; objectId: string }): void
  (e: 'move-object-to-layer', payload: { objectId: string; contentType: LayerContentType; toLayerId: string }): void
  (e: 'reorder-object', payload: { objectId: string; contentType: LayerContentType; layerId: string; index: number }): void
}>()

const stackLayers = computed(() => props.scene.layers.filter((layer) => layer.id !== 'base-map'))
// Top row first.
const displayLayers = computed(() => [...stackLayers.value].reverse())

const expanded = ref<Record<string, boolean>>({})
const renamingId = ref('')
const renameDraft = ref('')
const addType = ref<LayerContentType>('image-overlays')
const addName = ref('')
const draggingId = ref('')
const dragOverId = ref('')

function typeOf(layer: SceneLayer): LayerContentType {
  return (layer.contentType || 'pins') as LayerContentType
}

function iconFor(type: LayerContentType) {
  switch (type) {
    case 'pins': return 'i-lucide-map-pin'
    case 'roads': return 'i-lucide-route'
    case 'labels': return 'i-lucide-type'
    case 'tokens': return 'i-lucide-circle-user'
    default: return 'i-lucide-image'
  }
}

function objectsTopFirst(layer: SceneLayer) {
  return [...(layer.objects || [])]
    .filter((object) => object.properties?.isDraft !== true)
    .reverse()
}

function objectName(object: SceneLayer['objects'] extends (infer T)[] | undefined ? T : never, type: LayerContentType) {
  const text = String(object.name || object.properties?.title || object.properties?.name || '').trim()
  if (text) return text
  return `Untitled ${CONTENT_TYPE_OBJECT_NOUN[type]}`
}

function thumbFor(object: { properties?: Record<string, unknown> }) {
  const url = String(object.properties?.imageUrl || '').trim()
  return url ? buildCardThumbnailUrl(url) : ''
}

function sameTypeLayers(layer: SceneLayer) {
  return stackLayers.value.filter((candidate) => candidate.id !== layer.id && typeOf(candidate) === typeOf(layer))
}

function layersOfTypeCount(type: LayerContentType) {
  return stackLayers.value.filter((layer) => typeOf(layer) === type).length
}

function isActiveLayer(layer: SceneLayer) {
  const active = props.activeLayerIds?.[typeOf(layer)]
  if (active) return active === layer.id
  // Default destination = topmost layer of the type.
  const ofType = stackLayers.value.filter((candidate) => typeOf(candidate) === typeOf(layer))
  return ofType[ofType.length - 1]?.id === layer.id
}

function toggleExpanded(layerId: string) {
  expanded.value = { ...expanded.value, [layerId]: !expanded.value[layerId] }
}

function onLayerToggle(layerId: string, event: Event) {
  emit('toggle-layer', { layerId, visible: (event.target as HTMLInputElement).checked })
}

// ---- layer order -----------------------------------------------------------
const bottomToTopIds = computed(() => stackLayers.value.map((layer) => layer.id))

function emitOrder(next: string[]) {
  if (next !== bottomToTopIds.value) emit('reorder-layers', { order: next })
}

// Display "up" = toward the top of the stack = later in bottom->top order.
function moveLayer(layerId: string, direction: 'up' | 'down') {
  emitOrder(shiftInOrder(bottomToTopIds.value, layerId, direction === 'up' ? 1 : -1))
}

function canMoveLayer(layerId: string, direction: 'up' | 'down') {
  const index = bottomToTopIds.value.indexOf(layerId)
  return direction === 'up' ? index < bottomToTopIds.value.length - 1 : index > 0
}

function onDragStart(layerId: string, event: DragEvent) {
  if (!props.canEdit) return
  draggingId.value = layerId
  event.dataTransfer?.setData('text/plain', layerId)
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
}

function onDragOver(layerId: string, event: DragEvent) {
  if (!draggingId.value) return
  event.preventDefault()
  dragOverId.value = layerId
}

function onDrop(layerId: string, event: DragEvent) {
  event.preventDefault()
  const from = draggingId.value
  draggingId.value = ''
  dragOverId.value = ''
  if (from && from !== layerId) emitOrder(moveToTarget(bottomToTopIds.value, from, layerId))
}

function onDragEnd() {
  draggingId.value = ''
  dragOverId.value = ''
}

// ---- rename ----------------------------------------------------------------
function startRename(layer: SceneLayer) {
  if (!props.canEdit) return
  renamingId.value = layer.id
  renameDraft.value = String(layer.label || '')
}

function commitRename() {
  const id = renamingId.value
  const name = renameDraft.value.trim()
  renamingId.value = ''
  if (!id || !name) return
  const layer = stackLayers.value.find((entry) => entry.id === id)
  if (layer && layer.label !== name) emit('rename-layer', { layerId: id, name })
}

// ---- add -------------------------------------------------------------------
function submitAdd() {
  emit('add-layer', { contentType: addType.value, name: addName.value.trim() })
  addName.value = ''
}

// ---- opacity ---------------------------------------------------------------
function onOpacity(layerId: string, event: Event) {
  emit('set-layer-opacity', { layerId, opacity: Number((event.target as HTMLInputElement).value) })
}

// ---- object rows -----------------------------------------------------------
function isSelected(kind: LayerContentType, objectId: string) {
  const selectedKind = props.selected?.kind
  const map: Record<LayerContentType, string> = { 'pins': 'pin', 'roads': 'road', 'labels': 'label', 'image-overlays': 'overlay', 'tokens': 'token', 'effects': 'area-template' }
  return selectedKind === map[kind] && String(props.selected?.id) === String(objectId)
}

function moveObjectWithin(layer: SceneLayer, objectId: string, direction: 'up' | 'down') {
  const ids = (layer.objects || []).filter((o) => o.properties?.isDraft !== true).map((o) => String(o.objectId))
  const from = ids.indexOf(objectId)
  if (from === -1) return
  // Display "up" = later in bottom->top order.
  const to = Math.max(0, Math.min(ids.length - 1, from + (direction === 'up' ? 1 : -1)))
  if (to === from) return
  emit('reorder-object', { objectId, contentType: typeOf(layer), layerId: layer.id, index: to })
}

function canMoveObject(layer: SceneLayer, objectId: string, direction: 'up' | 'down') {
  const ids = (layer.objects || []).filter((o) => o.properties?.isDraft !== true).map((o) => String(o.objectId))
  const index = ids.indexOf(objectId)
  return direction === 'up' ? index > -1 && index < ids.length - 1 : index > 0
}

// Reveal confirmation: moving something a Player cannot see into a layer a
// Player CAN see makes it visible. The server enforces this for everyone; the
// Owner/GM gets a plain warning first.
const pendingMove = ref<{ objectId: string; contentType: LayerContentType; toLayerId: string; toName: string } | null>(null)

function audienceOf(layerId: string): 'world' | 'private' {
  return props.layerVisibility?.[layerId] === 'private' ? 'private' : 'world'
}

function requestMove(layer: SceneLayer, objectId: string, event: Event) {
  const toLayerId = (event.target as HTMLSelectElement).value
  ;(event.target as HTMLSelectElement).value = ''
  if (!toLayerId) return
  const target = stackLayers.value.find((entry) => entry.id === toLayerId)
  const move = { objectId, contentType: typeOf(layer), toLayerId, toName: String(target?.label || 'that layer') }
  if (props.canManageVisibility && audienceOf(layer.id) === 'private' && audienceOf(toLayerId) === 'world') {
    pendingMove.value = move
    return
  }
  emit('move-object-to-layer', move)
}

function confirmPendingMove() {
  const move = pendingMove.value
  pendingMove.value = null
  if (move) emit('move-object-to-layer', { objectId: move.objectId, contentType: move.contentType, toLayerId: move.toLayerId })
}

// ---- delete ----------------------------------------------------------------
type PendingDelete = { layerId: string; name: string; count: number; objectIds: string[]; choice: 'move' | 'delete'; toLayerId: string; confirmed: boolean }
const pendingDelete = ref<PendingDelete | null>(null)

function startDelete(layer: SceneLayer) {
  const objectIds = (layer.objects || []).filter((o) => o.properties?.isDraft !== true).map((o) => String(o.objectId))
  const targets = sameTypeLayers(layer)
  pendingDelete.value = {
    layerId: layer.id,
    name: String(layer.label || 'this layer'),
    count: objectIds.length,
    objectIds,
    choice: targets.length ? 'move' : 'delete',
    toLayerId: targets[targets.length - 1]?.id || '',
    confirmed: false,
  }
}

function confirmDelete() {
  const pending = pendingDelete.value
  if (!pending) return
  pendingDelete.value = null
  if (pending.count === 0) {
    emit('delete-layer', { layerId: pending.layerId, disposition: null })
  } else if (pending.choice === 'move' && pending.toLayerId) {
    emit('delete-layer', { layerId: pending.layerId, disposition: { kind: 'move', toLayerId: pending.toLayerId } })
  } else if (pending.choice === 'delete' && pending.confirmed) {
    emit('delete-layer', { layerId: pending.layerId, disposition: { kind: 'delete', confirmObjectIds: pending.objectIds } })
  }
}

const canConfirmDelete = computed(() => {
  const pending = pendingDelete.value
  if (!pending) return false
  if (pending.count === 0) return true
  return pending.choice === 'move' ? !!pending.toLayerId : pending.confirmed
})

const buttonClass = 'inline-flex h-8 w-8 items-center justify-center rounded-none border border-eldra-accent/18 text-eldra-text-soft transition hover:bg-eldra-accent/10 disabled:cursor-not-allowed disabled:opacity-35'
</script>

<template>
  <button
    v-if="props.showTrigger"
    type="button"
    class="eldra-map-control absolute bottom-6 left-[calc(var(--eldra-map-inset-left,0px)+1.5rem)] z-30 inline-flex items-center gap-2 rounded-none px-4 py-2 text-sm font-semibold"
    @click="emit('close')"
  >
    <UIcon
      name="i-lucide-layers-3"
      class="h-4 w-4 text-eldra-accent-text"
    />
    <span>Layers</span>
  </button>

  <Transition
    enter-from-class="-translate-x-full opacity-0"
    enter-active-class="transition duration-200"
    leave-to-class="-translate-x-full opacity-0"
    leave-active-class="transition duration-200"
  >
    <div
      v-if="open"
      class="eldra-ornate-panel eldra-glass-surface isolate absolute top-32 z-30 flex max-h-[calc(100%-9rem)] w-[min(22rem,calc(100vw-2rem))] flex-col rounded-none border p-4 left-[calc(var(--eldra-map-inset-left,0px)+1rem)] transition-[left] duration-200"
      aria-label="Map layers"
    >
      <span class="eldra-ornament-frame" aria-hidden="true" />

      <div class="flex items-center justify-between gap-2">
        <h2 class="eldra-display text-sm uppercase text-eldra-text">
          Map Layers
        </h2>
        <span
          class="text-[11px] text-eldra-text-faint"
          role="status"
          aria-live="polite"
        >
          <template v-if="props.loading">Loading…</template>
          <template v-else-if="props.saving">Saving…</template>
        </span>
      </div>
      <span class="eldra-ornament-divider mt-2" aria-hidden="true" />

      <p
        v-if="props.error"
        class="mt-3 rounded-none border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs text-red-200"
        role="alert"
      >
        {{ props.error }}
      </p>

      <p v-if="!props.unavailable" class="mt-3 text-[11px] leading-4 text-eldra-text-faint">
        The top row draws on top. Eye = only your own display.
      </p>

      <div
        v-if="!props.unavailable"
        class="mt-3 min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1"
        role="list"
      >
        <div
          v-for="layer in displayLayers"
          :key="layer.id"
          role="listitem"
          class="border bg-eldra-panel/40"
          :class="dragOverId === layer.id ? 'border-eldra-accent/70' : 'border-eldra-accent/14'"
          :draggable="props.canEdit && renamingId !== layer.id"
          @dragstart="onDragStart(layer.id, $event)"
          @dragover="onDragOver(layer.id, $event)"
          @drop="onDrop(layer.id, $event)"
          @dragend="onDragEnd"
        >
          <div class="flex items-center gap-1.5 px-1.5 py-1">
            <button
              type="button"
              :class="buttonClass"
              :aria-expanded="!!expanded[layer.id]"
              :aria-label="`${expanded[layer.id] ? 'Collapse' : 'Expand'} ${layer.label}`"
              @click="toggleExpanded(layer.id)"
            >
              <UIcon
                :name="expanded[layer.id] ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
                class="h-4 w-4"
              />
            </button>

            <label class="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center">
              <input
                :checked="layer.visible"
                type="checkbox"
                class="sr-only"
                :aria-label="`Show ${layer.label} (only for you)`"
                @change="onLayerToggle(layer.id, $event)"
              >
              <UIcon
                :name="layer.visible ? 'i-lucide-eye' : 'i-lucide-eye-off'"
                class="h-4 w-4"
                :class="layer.visible ? 'text-eldra-accent-text' : 'text-eldra-text-faint'"
              />
            </label>

            <UIcon
              :name="iconFor(typeOf(layer))"
              class="h-4 w-4 shrink-0 text-eldra-text-faint"
              :aria-label="CONTENT_TYPE_LABELS[typeOf(layer)]"
            />

            <input
              v-if="renamingId === layer.id"
              v-model="renameDraft"
              type="text"
              maxlength="60"
              class="eldra-input min-w-0 flex-1 rounded-none px-2 py-1 text-sm"
              :aria-label="`Rename ${layer.label}`"
              @keydown.enter.prevent="commitRename"
              @keydown.esc.prevent="renamingId = ''"
              @blur="commitRename"
            >
            <button
              v-else
              type="button"
              class="h-8 min-w-0 flex-1 truncate text-left text-sm leading-8 text-eldra-text-soft"
              :title="props.canEdit ? 'Click to choose as the destination for new objects; double-click to rename' : String(layer.label)"
              @click="props.canEdit && emit('set-active-layer', { layerId: layer.id })"
              @dblclick="startRename(layer)"
            >
              {{ layer.label }}
              <span
                v-if="isActiveLayer(layer)"
                class="ml-1 text-[10px] uppercase tracking-wider text-eldra-accent-text"
              >· new {{ CONTENT_TYPE_LABELS[typeOf(layer)].toLowerCase() }} go here</span>
            </button>

            <button
              v-if="props.canEdit"
              type="button"
              :class="buttonClass"
              :aria-pressed="layer.locked"
              :aria-label="`${layer.locked ? 'Unlock' : 'Lock'} ${layer.label}`"
              @click="emit('set-layer-locked', { layerId: layer.id, locked: !layer.locked })"
            >
              <UIcon
                :name="layer.locked ? 'i-lucide-lock' : 'i-lucide-lock-open'"
                class="h-4 w-4"
              />
            </button>
            <UIcon
              v-else-if="layer.locked"
              name="i-lucide-lock"
              class="h-4 w-4 shrink-0 text-eldra-text-faint"
              aria-label="Locked"
            />
          </div>

          <div
            v-if="expanded[layer.id]"
            class="space-y-2 border-t border-eldra-accent/12 px-2 py-2"
          >
            <div
              v-if="props.canEdit"
              class="flex flex-wrap items-center gap-1"
            >
              <button
                type="button"
                :class="buttonClass"
                :disabled="!canMoveLayer(layer.id, 'up')"
                :aria-label="`Move ${layer.label} up (draw above)`"
                @click="moveLayer(layer.id, 'up')"
              >
                <UIcon name="i-lucide-arrow-up" class="h-4 w-4" />
              </button>
              <button
                type="button"
                :class="buttonClass"
                :disabled="!canMoveLayer(layer.id, 'down')"
                :aria-label="`Move ${layer.label} down (draw below)`"
                @click="moveLayer(layer.id, 'down')"
              >
                <UIcon name="i-lucide-arrow-down" class="h-4 w-4" />
              </button>
              <button
                type="button"
                :class="buttonClass"
                :aria-label="`Rename ${layer.label}`"
                @click="startRename(layer)"
              >
                <UIcon name="i-lucide-pencil" class="h-4 w-4" />
              </button>
              <button
                type="button"
                :class="buttonClass"
                :disabled="layersOfTypeCount(typeOf(layer)) <= 1"
                :title="layersOfTypeCount(typeOf(layer)) <= 1 ? `Keep at least one ${CONTENT_TYPE_LABELS[typeOf(layer)]} layer` : `Delete ${layer.label}`"
                :aria-label="`Delete ${layer.label}`"
                @click="startDelete(layer)"
              >
                <UIcon name="i-lucide-trash-2" class="h-4 w-4" />
              </button>
            </div>

            <label
              v-if="props.canEdit"
              class="flex items-center gap-2 text-[11px] text-eldra-text-faint"
            >
              Opacity
              <input
                :value="layer.opacity ?? 1"
                type="range"
                min="0"
                max="1"
                step="0.05"
                class="min-w-0 flex-1"
                :aria-label="`${layer.label} opacity`"
                @change="onOpacity(layer.id, $event)"
              >
              <span class="w-9 text-right">{{ Math.round((layer.opacity ?? 1) * 100) }}%</span>
            </label>

            <div
              v-if="props.canManageVisibility && layer.id in props.layerVisibility"
              class="flex gap-1.5"
            >
              <button
                type="button"
                class="rounded-none border px-2 py-1 text-[11px] font-medium transition"
                :class="props.layerVisibility[layer.id] === 'world'
                  ? 'border-eldra-accent/45 bg-eldra-accent/16 text-eldra-text-strong'
                  : 'border-eldra-accent/18 bg-eldra-panel/50 text-eldra-text-faint hover:bg-eldra-accent/8'"
                @click="emit('set-layer-visibility', { layerId: layer.id, visibility: 'world' })"
              >
                Visible to Players
              </button>
              <button
                type="button"
                class="rounded-none border px-2 py-1 text-[11px] font-medium transition"
                :class="props.layerVisibility[layer.id] === 'private'
                  ? 'border-amber-400/45 bg-amber-400/16 text-amber-100'
                  : 'border-eldra-accent/18 bg-eldra-panel/50 text-eldra-text-faint hover:bg-eldra-accent/8'"
                @click="emit('set-layer-visibility', { layerId: layer.id, visibility: 'private' })"
              >
                GM Only
              </button>
            </div>

            <p
              v-if="!objectsTopFirst(layer).length"
              class="text-[11px] text-eldra-text-faint"
            >
              Empty. New {{ CONTENT_TYPE_LABELS[typeOf(layer)].toLowerCase() }} you create will appear here when this is the destination layer.
            </p>

            <ul
              v-else
              class="space-y-1"
            >
              <li
                v-for="object in objectsTopFirst(layer)"
                :key="object.objectId"
                class="flex items-center gap-1.5 border px-1.5 py-1"
                :class="isSelected(typeOf(layer), String(object.objectId)) ? 'border-eldra-accent/60 bg-eldra-accent/12' : 'border-transparent'"
              >
                <img
                  v-if="typeOf(layer) === 'image-overlays' && thumbFor(object)"
                  :src="thumbFor(object)"
                  alt=""
                  class="h-6 w-6 shrink-0 object-cover"
                  loading="lazy"
                >
                <UIcon
                  v-else
                  :name="iconFor(typeOf(layer))"
                  class="h-4 w-4 shrink-0 text-eldra-text-faint"
                />
                <button
                  type="button"
                  class="min-w-0 flex-1 truncate text-left text-xs text-eldra-text-soft"
                  @click="emit('select-object', { layerId: layer.id, contentType: typeOf(layer), objectId: String(object.objectId) })"
                >
                  {{ objectName(object, typeOf(layer)) }}
                </button>

                <template v-if="props.canEdit && !layer.locked">
                  <button
                    type="button"
                    :class="buttonClass"
                    :disabled="!canMoveObject(layer, String(object.objectId), 'up')"
                    :aria-label="`Move ${objectName(object, typeOf(layer))} up within ${layer.label}`"
                    @click="moveObjectWithin(layer, String(object.objectId), 'up')"
                  >
                    <UIcon name="i-lucide-arrow-up" class="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    :class="buttonClass"
                    :disabled="!canMoveObject(layer, String(object.objectId), 'down')"
                    :aria-label="`Move ${objectName(object, typeOf(layer))} down within ${layer.label}`"
                    @click="moveObjectWithin(layer, String(object.objectId), 'down')"
                  >
                    <UIcon name="i-lucide-arrow-down" class="h-3.5 w-3.5" />
                  </button>
                  <select
                    v-if="sameTypeLayers(layer).length"
                    class="eldra-input h-8 w-20 rounded-none px-1 text-[11px]"
                    :aria-label="`Move ${objectName(object, typeOf(layer))} to another layer`"
                    @change="requestMove(layer, String(object.objectId), $event)"
                  >
                    <option value="">
                      Move to…
                    </option>
                    <option
                      v-for="target in sameTypeLayers(layer)"
                      :key="target.id"
                      :value="target.id"
                      :disabled="target.locked"
                    >
                      {{ target.label }}{{ target.locked ? ' (locked)' : '' }}
                    </option>
                  </select>
                </template>
              </li>
            </ul>
          </div>
        </div>

        <!-- The base map: a special locked row, always the bottom of the stack. -->
        <div
          role="listitem"
          class="flex items-center gap-1.5 border border-eldra-accent/14 bg-eldra-panel/25 px-1.5 py-1"
        >
          <span class="inline-flex h-8 w-8 items-center justify-center">
            <UIcon name="i-lucide-map" class="h-4 w-4 text-eldra-text-faint" />
          </span>
          <span class="min-w-0 flex-1 truncate text-sm text-eldra-text-soft">Base Map</span>
          <UIcon
            name="i-lucide-lock"
            class="h-4 w-4 shrink-0 text-eldra-text-faint"
            aria-label="Locked, always the bottom layer"
          />
        </div>
      </div>

      <!-- Pending dialogs (inline, so keyboard/touch need no extra overlay). -->
      <div
        v-if="pendingMove"
        class="mt-3 border border-amber-400/40 bg-amber-400/10 p-3 text-xs text-amber-100"
        role="alertdialog"
        aria-label="Confirm making this object visible to Players"
      >
        <p>Moving this into “{{ pendingMove.toName }}” makes it visible to Players. Continue?</p>
        <div class="mt-2 flex gap-2">
          <button type="button" class="eldra-button rounded-none px-3 py-1" @click="confirmPendingMove">
            Move and reveal
          </button>
          <button type="button" class="rounded-none border border-eldra-accent/24 px-3 py-1" @click="pendingMove = null">
            Cancel
          </button>
        </div>
      </div>

      <div
        v-if="pendingDelete"
        class="mt-3 space-y-2 border border-red-400/40 bg-red-500/10 p-3 text-xs text-red-100"
        role="alertdialog"
        :aria-label="`Delete layer ${pendingDelete.name}`"
      >
        <p v-if="pendingDelete.count === 0">
          Delete the empty layer “{{ pendingDelete.name }}”?
        </p>
        <template v-else>
          <p>“{{ pendingDelete.name }}” still holds {{ pendingDelete.count }} object{{ pendingDelete.count === 1 ? '' : 's' }}. Choose what happens to them:</p>
          <label v-if="sameTypeLayers(stackLayers.find((l) => l.id === pendingDelete!.layerId)!).length" class="flex items-start gap-2">
            <input v-model="pendingDelete.choice" type="radio" value="move" class="mt-0.5">
            <span class="flex-1">
              Move them to
              <select
                v-model="pendingDelete.toLayerId"
                class="eldra-input ml-1 rounded-none px-1 py-0.5"
                :disabled="pendingDelete.choice !== 'move'"
              >
                <option
                  v-for="target in sameTypeLayers(stackLayers.find((l) => l.id === pendingDelete!.layerId)!)"
                  :key="target.id"
                  :value="target.id"
                >{{ target.label }}</option>
              </select>
            </span>
          </label>
          <label class="flex items-start gap-2">
            <input v-model="pendingDelete.choice" type="radio" value="delete" class="mt-0.5">
            <span>Delete them with the layer (cannot be undone)</span>
          </label>
          <label v-if="pendingDelete.choice === 'delete'" class="flex items-start gap-2">
            <input v-model="pendingDelete.confirmed" type="checkbox" class="mt-0.5">
            <span>I understand {{ pendingDelete.count }} object{{ pendingDelete.count === 1 ? '' : 's' }} will be permanently deleted.</span>
          </label>
        </template>
        <div class="flex gap-2">
          <button
            type="button"
            class="rounded-none border border-red-400/40 bg-red-500/20 px-3 py-1 disabled:opacity-40"
            :disabled="!canConfirmDelete"
            @click="confirmDelete"
          >
            Delete layer
          </button>
          <button type="button" class="rounded-none border border-eldra-accent/24 px-3 py-1" @click="pendingDelete = null">
            Cancel
          </button>
        </div>
      </div>

      <form
        v-if="props.canEdit && !props.unavailable"
        class="mt-3 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1.5 border-t border-eldra-accent/14 pt-3"
        @submit.prevent="submitAdd"
      >
        <input
          v-model="addName"
          type="text"
          maxlength="60"
          placeholder="New layer name"
          aria-label="New layer name"
          class="eldra-input col-span-2 min-w-0 rounded-none px-2 py-1.5 text-sm"
        >
        <select
          v-model="addType"
          aria-label="New layer type"
          class="eldra-input min-w-0 rounded-none px-2 py-1.5 text-sm"
        >
          <option
            v-for="type in LAYER_CONTENT_TYPES"
            :key="type"
            :value="type"
          >
            {{ CONTENT_TYPE_LABELS[type] }}
          </option>
        </select>
        <button
          type="submit"
          class="eldra-button inline-flex items-center gap-1 rounded-none px-3 py-1.5 text-sm font-semibold"
          :disabled="props.saving"
        >
          <UIcon name="i-lucide-plus" class="h-4 w-4" />
          Add Layer
        </button>
      </form>
    </div>
  </Transition>
</template>
