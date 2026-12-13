<script setup lang="ts">
// Player World Map pass. The SAME message whether no map exists in this
// World at all or none of them are readable by the current viewer -- the
// viewer cannot (and must not be able to) tell those two cases apart, so
// showing a different message for each would itself leak which case it
// is. Distinct from the page's own loading/error states (see
// app/pages/worlds/[id]/index.vue's `mapsLoading`/`mapsError`), which
// never render this component -- this is reserved for the plain,
// expected "nothing to show right now" case.
defineProps<{
  // Gates the upload/default-map guidance line only -- an ordinary Player
  // has no use for it and should see nothing but the flavor copy.
  canManageMaps: boolean
}>()
</script>

<template>
  <div class="flex h-full items-center justify-center">
    <div class="max-w-sm text-center">
      <div
        class="eldra-ornament-emblem mx-auto h-16 w-16 animate-[eldra-compass-drift_70s_linear_infinite] motion-reduce:animate-none"
        aria-hidden="true"
      />

      <div class="mt-5 text-xs uppercase tracking-[0.3em] text-[#9f9278]">
        Uncharted for now
      </div>

      <div class="mt-3 text-lg text-[#d8ceb8]">
        The world reveals its secrets in due time.
      </div>

      <div
        v-if="canManageMaps"
        class="mt-5 text-sm text-[#9f9278]"
      >
        Upload a map and set one as the default world map.
      </div>
    </div>
  </div>
</template>

<style scoped>
@keyframes eldra-compass-drift {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}
</style>
