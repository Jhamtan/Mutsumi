<script setup lang="ts">
/**
 * Snake-layout itinerary diagram that renders places and transport legs and emits edit
 * requests for inline editing when enabled.
 */
import type { TransportMode, TransportRole } from '@common/itinerary'
import { useI18nStore } from '@renderer/i18n'
import {
  computeTimes,
  formatDiagramClock,
  formatDuration,
  modeLabel
} from '@renderer/utils/itinerary'

interface DiagramPlace {
  name: string
  stayMinutes: number
}
interface DiagramLeg {
  mode: TransportMode
  durationMinutes: number
}
interface DiagramRow {
  /** Place indices rendered on this row, in travel order. */
  indices: number[]
  /** Index of the last place on the row; the following leg becomes the row break. */
  last: number
  /** A short final row keeps its natural spacing and is padded by a filler. */
  partial: boolean
  /** Alternating rows run right-to-left so the timeline snakes back. */
  reverse: boolean
}

const props = withDefaults(
  defineProps<{
    startTime: Date | string | null
    places: readonly DiagramPlace[]
    legs: readonly DiagramLeg[]
    editable?: boolean
    disabled?: boolean
  }>(),
  { editable: false, disabled: false }
)
const emit = defineEmits<{
  (event: 'edit-place', index: number): void
  (event: 'edit-leg', index: number): void
}>()
const i18nStore = useI18nStore()
const scrollEl = ref<HTMLElement | null>(null)
const nodeProbe = ref<HTMLElement | null>(null)
const legProbe = ref<HTMLElement | null>(null)
// Number of stations that fit on one row; measured from the rendered container.
const columns = ref(Math.max(1, props.places.length))
const stationsPerRow = computed(() => Math.max(1, Math.min(columns.value, props.places.length)))
let resizeObserver: ResizeObserver | undefined

// Invalid or incomplete input renders no timeline instead of guessed times.
const times = computed(() => {
  if (!props.startTime || props.places.length < 2 || props.legs.length !== props.places.length - 1)
    return []
  const start = props.startTime instanceof Date ? props.startTime : new Date(props.startTime)
  if (!Number.isFinite(start.getTime())) return []
  if (props.places.some((place) => !Number.isFinite(place.stayMinutes) || place.stayMinutes < 0))
    return []
  if (props.legs.some((leg) => !Number.isFinite(leg.durationMinutes) || leg.durationMinutes <= 0))
    return []
  return computeTimes(
    start,
    props.places.map((place) => place.stayMinutes),
    props.legs.map((leg) => leg.durationMinutes)
  )
})

/** Chunks the place sequence into rows of `columns` stations. */
const rows = computed<DiagramRow[]>(() => {
  const total = props.places.length
  const size = stationsPerRow.value
  const result: DiagramRow[] = []
  for (let start = 0; start < total; start += size) {
    const indices: number[] = []
    for (let index = start; index < Math.min(start + size, total); index += 1) {
      indices.push(index)
    }
    result.push({
      indices,
      last: indices[indices.length - 1],
      partial: indices.length < size,
      // With one station per row, both ends of every leg share a vertical axis.
      reverse: size > 1 && result.length % 2 === 1
    })
  }
  return result
})

/**
 * Reads the rendered station/leg widths and derives how many stations fit in
 * one row. The widths come from CSS clamp() tokens, so a probe element is used
 * instead of duplicating the size math in script.
 */
function measure(): void {
  const el = scrollEl.value
  if (!el) return
  const nodeWidth = nodeProbe.value?.offsetWidth || 150
  const legWidth = legProbe.value?.offsetWidth || 116
  const style = getComputedStyle(el)
  const padding =
    (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0)
  const available = el.clientWidth - padding
  // k stations need k * node + (k - 1) * leg; solve for the largest k that fits.
  const fit = available > 0 ? Math.floor((available + legWidth) / (nodeWidth + legWidth)) : 1
  columns.value = Math.max(1, fit)
}

function roleOf(index: number): TransportRole {
  if (index === 0) return 'start'
  return index === props.places.length - 1 ? 'end' : 'middle'
}
function placeHint(index: number): string {
  const text = i18nStore.t.trip
  return roleOf(index) === 'start'
    ? text.editStart
    : roleOf(index) === 'end'
      ? text.editEnd
      : text.editMiddle
}
function clock(value: Date | null | undefined): string {
  return formatDiagramClock(value, props.startTime, i18nStore.locale)
}
/** Two-digit step number shown on each station card. */
function stepLabel(index: number): string {
  return String(index + 1).padStart(2, '0')
}
function editPlace(index: number): void {
  if (props.editable && !props.disabled) emit('edit-place', index)
}
function editLeg(index: number): void {
  if (props.editable && !props.disabled) emit('edit-leg', index)
}

onMounted(() => {
  measure()
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => measure())
    if (scrollEl.value) resizeObserver.observe(scrollEl.value)
  } else if (typeof window !== 'undefined') {
    window.addEventListener('resize', measure)
  }
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  resizeObserver = undefined
  if (typeof window !== 'undefined') window.removeEventListener('resize', measure)
})
</script>

<template>
  <div
    ref="scrollEl"
    class="diagram-scroll"
    data-testid="trip-diagram"
    :class="{ 'is-editable': editable }"
  >
    <div
      class="diagram-canvas relative flex w-full min-w-[var(--node-width)] flex-col gap-[84px]"
      role="group"
      :aria-label="i18nStore.t.trip.viewTitle"
    >
      <span ref="nodeProbe" class="diagram-probe diagram-probe--node" aria-hidden="true"></span>
      <span ref="legProbe" class="diagram-probe diagram-probe--leg" aria-hidden="true"></span>

      <div
        v-for="row in rows"
        :key="row.indices[0]"
        class="diagram-row relative flex w-full items-start"
        :class="{
          'diagram-row--partial': row.partial,
          'diagram-row--reverse flex-row-reverse': row.reverse,
          'diagram-row--single justify-center': stationsPerRow === 1
        }"
      >
        <template v-for="index in row.indices" :key="index">
          <component
            :is="editable ? 'button' : 'div'"
            :type="editable ? 'button' : undefined"
            :disabled="editable ? disabled : undefined"
            class="diagram-place trip-part"
            :data-testid="`trip-place-${index}`"
            :data-role="roleOf(index)"
            :title="editable ? `${placeHint(index)}：${places[index].name}` : undefined"
            :aria-label="editable ? `${placeHint(index)}：${places[index].name}` : undefined"
            @click="editPlace(index)"
          >
            <span v-if="editable" class="edit-hint">{{ placeHint(index) }}</span>
            <span class="place-box">
              <span class="place-badge" aria-hidden="true">{{ stepLabel(index) }}</span>
              <span class="place-name">{{ places[index].name || '…' }}</span>
            </span>
            <span class="place-times">
              <span v-if="index > 0" class="time-row" :data-testid="`arrival-${index}`">
                {{ i18nStore.t.trip.arrival }} {{ clock(times[index]?.arrivalTime) }}
              </span>
              <span
                v-if="roleOf(index) === 'middle'"
                class="time-row"
                :data-testid="`stay-${index}`"
              >
                {{ i18nStore.t.trip.stay }}
                {{ formatDuration(places[index].stayMinutes, i18nStore.locale) || '—' }}
              </span>
              <span
                v-if="roleOf(index) !== 'end'"
                class="time-row"
                :data-testid="`departure-${index}`"
              >
                {{ i18nStore.t.trip.departure }} {{ clock(times[index]?.departureTime) }}
              </span>
            </span>
          </component>

          <component
            :is="editable ? 'button' : 'div'"
            v-if="index < places.length - 1"
            :type="editable ? 'button' : undefined"
            :disabled="editable ? disabled : undefined"
            class="diagram-leg trip-part"
            :class="index < row.last ? 'diagram-leg--inline' : 'diagram-leg--break'"
            :data-testid="`trip-leg-${index}`"
            :title="editable ? i18nStore.t.trip.editMode : undefined"
            :aria-label="
              editable
                ? `${i18nStore.t.trip.editMode}：${places[index].name} → ${places[index + 1]?.name ?? ''}`
                : undefined
            "
            @click="editLeg(index)"
          >
            <span v-if="editable" class="edit-hint">{{ i18nStore.t.trip.editMode }}</span>
            <span class="leg-pill">
              <span class="leg-mode">{{ modeLabel(legs[index].mode, i18nStore.locale) }}</span>
              <span class="leg-duration">{{
                formatDuration(legs[index].durationMinutes, i18nStore.locale) || '—'
              }}</span>
            </span>
            <span
              v-if="index < row.last"
              class="leg-track"
              :class="{ 'scale-x-[-1]': row.reverse }"
              aria-hidden="true"
            ></span>
            <span v-else class="break-track" aria-hidden="true"></span>
          </component>
        </template>

        <span v-if="row.partial" class="row-filler min-w-0 flex-1" aria-hidden="true"></span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.diagram-scroll {
  max-width: 100%;
  overflow-x: auto;
  padding: 26px 2px 8px;
  color: var(--mt-ink);
}

.diagram-canvas {
  --node-width: clamp(116px, 10.5vw, 150px);
  --leg-width: clamp(116px, 9vw, 168px);
  --node-height: 92px;
}

/* Hidden probes expose the resolved clamp() widths to the row calculation. */
.diagram-probe {
  position: absolute;
  top: 0;
  left: 0;
  height: 0;
  visibility: hidden;
  pointer-events: none;
}

.diagram-probe--node {
  width: var(--node-width);
}

.diagram-probe--leg {
  width: var(--leg-width);
}

.trip-part {
  box-sizing: border-box;
  position: relative;
  margin: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: center;
}

.diagram-place {
  display: block;
  flex: 0 0 var(--node-width);
  width: var(--node-width);
  padding: 0;
}

/* Station card: flat surface, role-colored top bar and a step badge. */
.place-box {
  position: relative;
  display: flex;
  height: var(--node-height);
  align-items: center;
  justify-content: center;
  overflow: hidden;
  padding: 24px 12px 10px;
  border: 1px solid var(--mt-line);
  border-radius: 14px;
  background: var(--mt-surface);
  transition:
    border-color 0.16s ease,
    background-color 0.16s ease;
}

.place-box::before {
  content: '';
  position: absolute;
  inset: 0 0 auto;
  height: 3px;
  background: var(--mt-accent);
}

.diagram-place[data-role='start'] .place-box::before,
.diagram-place[data-role='end'] .place-box::before {
  background: var(--mt-brand);
}

.place-badge {
  position: absolute;
  top: 9px;
  left: 10px;
  padding: 1px 5px;
  border-radius: 6px;
  background: var(--mt-accent-tint);
  color: var(--mt-accent-ink);
  font-size: var(--mt-text-micro);
  font-weight: 700;
  line-height: 1.5;
  letter-spacing: 0.02em;
}

.diagram-place[data-role='start'] .place-badge,
.diagram-place[data-role='end'] .place-badge {
  background: var(--mt-brand-tint);
  color: var(--mt-brand-ink);
}

.place-name {
  display: -webkit-box;
  overflow: hidden;
  font-size: clamp(17px, 1.35vw, 22px);
  font-weight: 600;
  line-height: 1.25;
  text-align: center;
  overflow-wrap: anywhere;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
}

.place-times {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 10px;
  padding-left: 2px;
  text-align: left;
}

.time-row {
  display: flex;
  align-items: center;
  color: var(--mt-ink-muted);
  font-size: var(--mt-text-caption);
  font-weight: 500;
  line-height: 1.45;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

/* Connectors ------------------------------------------------------------- */

.diagram-leg {
  display: block;
  height: var(--node-height);
}

/* Horizontal connector between two stations on the same row. */
.diagram-leg--inline {
  flex: 1 0 var(--leg-width);
  min-width: var(--leg-width);
  padding: 0 10px;
}

.diagram-row--partial .diagram-leg--inline {
  flex: 0 0 var(--leg-width);
}

/* Snaking rows: the break hangs under the left-most station and the track
   arrow points back to the right. */
.diagram-row--reverse .diagram-leg--break {
  right: auto;
  left: calc(var(--node-width) / 2);
  transform: translateX(-50%);
}

/* Row break: the leg that would leave the row, drawn as a downward arrow
   hanging below the last station. */
.diagram-leg--break {
  position: absolute;
  top: calc(100% + 8px);
  right: calc(var(--node-width) / 2);
  display: flex;
  height: auto;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 0;
  transform: translateX(50%);
}

/* A single-column route centers both stations and their connector on the same axis. */
.diagram-row--single .diagram-leg--break {
  right: 50%;
}

.leg-pill {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 0 4px;
  row-gap: 0;
  padding: 2px 8px;
  border: 1px solid var(--mt-accent-line);
  border-radius: 999px;
  background: var(--mt-accent-tint);
  color: var(--mt-accent-ink);
  font-size: var(--mt-text-micro);
  font-weight: 600;
  line-height: 1.6;
  /* Preferred single-line width; max-width lets over-long labels wrap instead of
     clipping. width:max-content matters because an absolutely positioned pill with
     left:50% would otherwise shrink-to-fit into half the leg column. */
  width: max-content;
  max-width: 100%;
  white-space: normal;
  text-align: center;
  transition:
    border-color 0.16s ease,
    color 0.16s ease;
}

.diagram-leg--inline .leg-pill {
  position: absolute;
  bottom: calc(50% + 9px);
  left: 50%;
  transform: translateX(-50%);
}

.leg-mode,
.leg-duration {
  white-space: nowrap;
}

.leg-duration {
  opacity: 0.85;
}

.leg-duration::before {
  content: '·';
  margin-right: 5px;
  opacity: 0.55;
}

.leg-track {
  position: absolute;
  top: calc(50% - 1px);
  right: 10px;
  left: 10px;
  height: 2px;
  border-radius: 999px;
  background: var(--mt-accent-line);
}

.leg-track::before {
  content: '';
  position: absolute;
  top: 50%;
  left: -1px;
  width: 5px;
  height: 5px;
  transform: translateY(-50%);
  border-radius: 999px;
  background: var(--mt-accent);
}

.leg-track::after {
  content: '';
  position: absolute;
  top: 50%;
  right: -2px;
  width: 7px;
  height: 7px;
  transform: translateY(-50%) rotate(45deg);
  border-top: 2px solid var(--mt-accent);
  border-right: 2px solid var(--mt-accent);
  border-radius: 1px;
}

.break-track {
  position: relative;
  width: 2px;
  height: 18px;
  border-radius: 999px;
  background: var(--mt-accent-line);
}

.break-track::after {
  content: '';
  position: absolute;
  bottom: -1px;
  left: 50%;
  width: 7px;
  height: 7px;
  transform: translateX(-50%) rotate(45deg);
  border-bottom: 2px solid var(--mt-accent);
  border-right: 2px solid var(--mt-accent);
  border-radius: 1px;
}

.diagram-leg--break .edit-hint {
  top: auto;
  bottom: -24px;
}

.edit-hint {
  position: absolute;
  z-index: 1;
  top: -22px;
  left: 50%;
  padding: 3px 7px;
  border-radius: 6px;
  background: var(--mt-brand-tint);
  color: var(--mt-brand-ink);
  font-size: 11px;
  line-height: 1.4;
  white-space: nowrap;
  pointer-events: none;
  opacity: 0;
  transform: translateX(-50%);
}

.is-editable .trip-part:not(:disabled) {
  cursor: pointer;
}

.is-editable .trip-part:hover .edit-hint,
.is-editable .trip-part:focus-visible .edit-hint {
  opacity: 1;
}

.is-editable .diagram-place:not(:disabled):hover .place-box,
.is-editable .diagram-place:focus-visible .place-box {
  border-color: var(--mt-accent-line);
  background: var(--mt-surface-muted);
}

.is-editable .diagram-leg:not(:disabled):hover .leg-pill,
.is-editable .diagram-leg:focus-visible .leg-pill {
  border-color: var(--mt-accent);
}

.trip-part:focus-visible {
  outline: 2px solid var(--mt-accent);
  outline-offset: 5px;
}

.trip-part:disabled {
  cursor: wait;
}
</style>
