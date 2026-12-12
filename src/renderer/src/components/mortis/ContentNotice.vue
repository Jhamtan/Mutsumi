<script setup lang="ts">
/** Renders a Mortis page notice; errors are announced as alerts, the rest as status text. */
import type { NoticeKind } from './page-state'

defineProps<{ notice: { kind: NoticeKind; message: string } | null }>()
</script>

<template>
  <p
    v-if="notice"
    :role="notice.kind === 'error' ? 'alert' : 'status'"
    class="m-0 rounded-xl border border-solid px-4 py-3 text-sm"
    :class="
      notice.kind === 'error'
        ? 'border-danger-line bg-danger-tint text-danger-ink'
        : 'border-accent-line bg-accent-tint text-accent-ink'
    "
  >
    {{ notice.message }}
  </p>
</template>
