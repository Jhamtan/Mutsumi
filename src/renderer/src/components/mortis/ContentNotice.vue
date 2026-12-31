<script setup lang="ts">
/** Renders a Mortis page notice; errors are announced as alerts, the rest as status text. */
import type { NoticeKind } from './page-state'

defineProps<{ notice: { kind: NoticeKind; message: string } | null }>()

// Semantic notice palette: success green, info blue, warning amber, error red.
const noticeClass: Record<NoticeKind, string> = {
  error: 'border-danger-line bg-danger-tint text-danger-ink',
  success: 'border-brand-line bg-success-tint text-success-ink',
  warning: 'border-warning-line bg-warning-tint text-warning-ink',
  info: 'border-accent-line bg-info-tint text-info-ink'
}
</script>

<template>
  <p
    v-if="notice"
    :role="notice.kind === 'error' ? 'alert' : 'status'"
    class="m-0 rounded-xl border border-solid px-4 py-3 text-sm"
    :class="noticeClass[notice.kind]"
  >
    {{ notice.message }}
  </p>
</template>
