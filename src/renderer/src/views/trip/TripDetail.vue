<script setup lang="ts">
/** Trip detail page showing the itinerary diagram with navigation to the editor. */
import type { ItineraryDTO } from '@common/itinerary'
import { useI18nStore } from '@renderer/i18n'
import { useSessionOperation } from '@renderer/composables/useSessionOperation'
import { formatTripDate } from '@renderer/utils/itinerary'

const props = defineProps<{ itineraryId: string }>()
const router = useRouter()
const operations = useSessionOperation()
const i18nStore = useI18nStore()
const itinerary = ref<ItineraryDTO | null>(null)
const loading = ref(true)
const failed = ref(false)
const subtitle = computed(() => {
  const date = formatTripDate(itinerary.value?.startTime, i18nStore.locale)
  return date
    ? i18nStore.t.trip.diagramSubtitle.replace('{date}', date)
    : i18nStore.t.trip.diagramEmptyDate
})

async function load(): Promise<void> {
  const operation = operations.capture()
  if (!operation.isActive()) return
  // Reject a malformed route id locally instead of issuing an IPC call with NaN.
  const id = Number(props.itineraryId)
  if (!Number.isSafeInteger(id) || id <= 0) {
    failed.value = true
    loading.value = false
    return
  }
  loading.value = true
  failed.value = false
  try {
    const response = await operation.call(() => window.api.getItinerary(id))
    if (!operation.isActive() || !response || Number(props.itineraryId) !== id) return
    if (!response.success || !response.data || response.data.id !== id) {
      failed.value = true
      return
    }
    itinerary.value = response.data
  } catch {
    if (operation.isActive()) failed.value = true
  } finally {
    if (operation.isActive()) loading.value = false
  }
}

function openEditor(): void {
  if (!operations.capture().isActive() || !itinerary.value || loading.value) return
  void router.push(`/trips/${itinerary.value.id}/edit`)
}

onMounted(() => {
  void load()
})
</script>

<template>
  <div class="page-container">
    <header class="page-head">
      <div class="min-w-0">
        <router-link to="/trips" class="back-link">
          <span class="i-ep-arrow-left" aria-hidden="true"></span>
          {{ i18nStore.t.trip.backToList }}
        </router-link>
        <h1 class="page-head-title mt-3 break-words" data-testid="trip-name">
          {{ itinerary?.name || i18nStore.t.trip.viewTitle }}
        </h1>
        <p class="page-subtitle" data-testid="trip-subtitle">{{ subtitle }}</p>
      </div>
    </header>

    <div v-if="loading" class="app-surface rounded-[18px] p-6">
      <el-skeleton :rows="6" animated />
    </div>
    <div v-else-if="failed" class="panel-empty empty-state" role="alert">
      <p>{{ i18nStore.t.trip.notFound }}</p>
      <button
        type="button"
        class="btn-secondary btn-compact mt-4"
        data-testid="trip-retry"
        @click="load"
      >
        {{ i18nStore.t.photowall.retry }}
      </button>
    </div>
    <div
      v-else-if="itinerary"
      class="diagram-entry"
      role="button"
      tabindex="0"
      :aria-label="i18nStore.t.trip.editDiagram"
      :title="i18nStore.t.trip.editDiagram"
      data-testid="edit-trip-diagram"
      @click="openEditor"
      @keydown.enter.prevent="openEditor"
      @keydown.space.prevent="openEditor"
    >
      <TripDiagram
        :start-time="itinerary.startTime"
        :places="itinerary.places"
        :legs="itinerary.legs"
      />
      <span class="diagram-edit-hint">{{ i18nStore.t.trip.editDiagram }}</span>
    </div>
  </div>
</template>

<style scoped>
.diagram-entry {
  position: relative;
  padding: 18px 22px 22px;
  border: 1px solid var(--mt-line);
  border-radius: 18px;
  background: var(--mt-surface);
  box-shadow: var(--mt-shadow-panel);
  cursor: pointer;
  transition: border-color 0.16s ease;
}
.diagram-entry:hover {
  border-color: var(--mt-brand-line);
}
.diagram-entry:focus-visible {
  outline: 2px solid var(--mt-brand);
  outline-offset: 4px;
}
.diagram-edit-hint {
  display: block;
  margin-top: 12px;
  color: var(--mt-brand-ink);
  font-size: 12px;
  text-align: center;
  opacity: 0;
}
.diagram-entry:hover .diagram-edit-hint,
.diagram-entry:focus-visible .diagram-edit-hint {
  opacity: 1;
}
@media (max-width: 720px) {
  .diagram-entry {
    padding: 14px 12px 24px;
  }
}
</style>
