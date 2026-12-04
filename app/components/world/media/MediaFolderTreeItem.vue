<script setup lang="ts">
// Production acceptance repair (Unified Gallery, shared browser) --
// recursive folder-tree node, one level of the tree per instance. Nuxt
// auto-imports components globally by filename, so this file can
// reference its own tag (`MediaFolderTreeItem`) inside its own template
// to recurse for children -- no manual registration needed, same
// convention this codebase already relies on for every other
// auto-imported component.
import type { MediaFolder, FolderScope } from '~/composables/useMediaBrowser'

const props = defineProps<{
  folder: MediaFolder
  depth: number
  childrenByParent: Map<string | null, MediaFolder[]>
  scope: FolderScope
  expanded: Set<string>
}>()

const emit = defineEmits<{
  (e: 'select' | 'toggle', folderId: string): void
}>()

const children = computed(() => {
  const rows = props.childrenByParent.get(props.folder.id) || []
  return rows.slice().sort((a, b) => a.name.localeCompare(b.name))
})

const hasChildren = computed(() => children.value.length > 0)
const isExpanded = computed(() => props.expanded.has(props.folder.id))
</script>

<template>
  <li>
    <div
      class="flex items-center gap-1"
      :style="{ paddingLeft: `${depth * 14}px` }"
    >
      <button
        v-if="hasChildren"
        type="button"
        class="flex h-5 w-5 shrink-0 items-center justify-center text-[#9f9278] transition"
        :aria-label="isExpanded ? `Collapse ${folder.name}` : `Expand ${folder.name}`"
        @click="emit('toggle', folder.id)"
      >
        <span class="inline-block transition-transform" :class="isExpanded ? 'rotate-90' : ''">&#9656;</span>
      </button>
      <span v-else class="h-5 w-5 shrink-0" />

      <button
        type="button"
        class="min-w-0 flex-1 truncate rounded-none px-2 py-1.5 text-left text-sm transition"
        :class="scope === folder.id ? 'bg-[rgba(201,164,90,0.16)] text-[#fff7df]' : 'text-[#d8ceb8] hover:bg-[rgba(201,164,90,0.08)]'"
        @click="emit('select', folder.id)"
      >
        {{ folder.name }}
      </button>
    </div>

    <ul v-if="hasChildren && isExpanded" class="space-y-1">
      <MediaFolderTreeItem
        v-for="child in children"
        :key="child.id"
        :folder="child"
        :depth="depth + 1"
        :children-by-parent="childrenByParent"
        :scope="scope"
        :expanded="expanded"
        @select="(id) => emit('select', id)"
        @toggle="(id) => emit('toggle', id)"
      />
    </ul>
  </li>
</template>
