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
  <!-- `display: contents` -- never participates in layout itself, so
       WorldEntityInteractivePage's own `h-full` cascade from the
       workspace shell's slot is unaffected; this exists only to satisfy
       Vue's single-template-root convention once a second, independent
       `WorldSearchFallbackDrawer` sibling (position: fixed, so layout
       -inert either way) is added. -->
  <div class="contents">
    <WorldEntityInteractivePage
      ref="interactivePageRef"
      entity-type="background"
      page-key="backgrounds"
      title="Backgrounds"
      eyebrow="Backgrounds"
      description="Browse imported backgrounds."
      search-placeholder="Search backgrounds..."
      @select="fallbackDrawerRef?.clear()"
    />
    <WorldSearchFallbackDrawer
      ref="fallbackDrawerRef"
      :world-id="worldId"
      @opened="interactivePageRef?.clearSelection()"
    />
  </div>
</template>
