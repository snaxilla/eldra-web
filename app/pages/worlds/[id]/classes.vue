<script setup lang="ts">
import WorldSearchFallbackDrawer from '~/components/world/WorldSearchFallbackDrawer.vue'

definePageMeta({
  layout: 'world-workspace'
})

const route = useRoute()
const worldId = computed(() => String(route.params.id || ''))
const interactivePageRef = ref<{ clearSelection: () => void } | null>(null)
const fallbackDrawerRef = ref<{ clear: () => void } | null>(null)
</script>

<template>
  <!-- `display: contents` -- see backgrounds.vue's own identical comment. -->
  <div class="contents">
    <WorldEntityInteractivePage
      ref="interactivePageRef"
      entity-type="class"
      page-key="classes"
      title="Classes"
      eyebrow="Classes"
      description="Browse imported class references."
      search-placeholder="Search classes..."
      @select="fallbackDrawerRef?.clear()"
    />
    <WorldSearchFallbackDrawer
      ref="fallbackDrawerRef"
      :world-id="worldId"
      @opened="interactivePageRef?.clearSelection()"
    />
  </div>
</template>
