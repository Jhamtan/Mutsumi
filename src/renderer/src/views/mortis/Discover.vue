<script setup lang="ts">
/**
 * Mortis discovery page: search Bilibili, resolve videos, collections, favorites or links,
 * preview one part and save it into a playlist.
 *
 * List and search rows only identify a video, not a part, so a multi-part upload is
 * resolved into its parts before anything is previewed. Duration filters are applied again
 * locally on upstream results, and pagination follows the upstream page rather than the
 * filtered row count so later pages stay reachable.
 */
import { computed, ref, shallowRef } from 'vue'
import type {
  BilibiliCandidateDTO,
  BilibiliPreviewDTO,
  BilibiliResolveInput,
  BilibiliSearchInput,
  MusicMetadataDraft
} from '@common/music'
import { normalizeTitlePair } from '@common/music-normalize'
import { mortisError } from '@renderer/i18n/mortis-pages'
import { useMusicStore } from '@renderer/store/music'
import ContentNotice from '@renderer/components/mortis/ContentNotice.vue'
import PlaylistDestination from '@renderer/components/mortis/PlaylistDestination.vue'
import TrackSummary from '@renderer/components/mortis/TrackSummary.vue'
import TrackMetadataDialog from '@renderer/components/mortis/TrackMetadataDialog.vue'
import { latestMortisRequest, useMortisContent } from '@renderer/components/mortis/page-state'

const modes = ['search', 'video', 'collection', 'favorite'] as const
type Mode = (typeof modes)[number]
type Range = Pick<BilibiliSearchInput, 'minSeconds' | 'maxSeconds'>
type Lookup = (BilibiliResolveInput | { kind: 'search'; keyword: string }) & Range
const maxDuration = 31_536_000
const mode = ref<Mode>('search')
const input = ref('')
const owner = ref('')
const min = ref<number | ''>('')
const max = ref<number | ''>('')
const lookup = shallowRef<Lookup | null>(null)
const candidates = shallowRef<BilibiliCandidateDTO[]>([])
const expanded = shallowRef(new Map<string, BilibiliCandidateDTO[]>())
const visibleCandidates = computed(() =>
  [
    ...new Map(
      candidates.value
        .flatMap((candidate) => expanded.value.get(candidateKey(candidate)) ?? [candidate])
        .map((item) => [candidateKey(item), item])
    ).values()
  ].map((candidate) => withDraft(candidate, draftFor(candidate)))
)
const pagination = ref({ page: 0, hasMore: false })
const loading = ref(false)
const lookupError = ref<{ code?: string; append: boolean } | null>(null)
const destination = ref<{ key: string; previewId: string } | null>(null)
const drafts = shallowRef(new Map<string, MusicMetadataDraft>())
const editingKey = ref<string | null>(null)
const music = useMusicStore()
const { copy, capture, action, notice, notify, failure, run, clearNotice } = useMortisContent(
  () => {
    mode.value = 'search'
    input.value = owner.value = ''
    min.value = max.value = ''
    clearLookup()
  }
)
const requests = latestMortisRequest(capture)
const resultsError = computed(() =>
  lookupError.value
    ? mortisError(copy.value, lookupError.value.code, copy.value.discover.error)
    : ''
)

function clearLookup() {
  requests.clear()
  loading.value = false
  lookupError.value = null
  lookup.value = null
  candidates.value = []
  expanded.value = new Map()
  pagination.value = { page: 0, hasMore: false }
  destination.value = null
  drafts.value = new Map()
  editingKey.value = null
}

function setMode(value: Mode) {
  if (mode.value === value || action.value) return
  clearNotice()
  mode.value = value
  input.value = owner.value = ''
  clearLookup()
}

/** A list row and a resolved part of the same video must stay distinct entries. */
function candidateKey(candidate: BilibiliCandidateDTO): string {
  return `${candidate.bvid}:${candidate.page ?? 'video'}`
}

/** Applies a local correction without touching the upstream response or preview cache. */
function withDraft(
  candidate: BilibiliCandidateDTO,
  draft: MusicMetadataDraft | undefined
): BilibiliCandidateDTO {
  if (!draft) return candidate
  const titles = normalizeTitlePair(
    draft.originalTitle,
    draft.translatedTitle,
    candidate.originalTitle ?? candidate.title
  )
  return {
    ...candidate,
    title: titles.originalTitle,
    originalTitle: titles.originalTitle,
    translatedTitle: titles.translatedTitle,
    artist: draft.artist,
    metadataSource: 'manual'
  }
}

function effectiveCandidate(candidate: BilibiliCandidateDTO): BilibiliCandidateDTO {
  return withDraft(candidate, draftFor(candidate))
}

/** A part inherits the correction made on its video row before part selection. */
function draftFor(candidate: BilibiliCandidateDTO): MusicMetadataDraft | undefined {
  return (
    drafts.value.get(candidateKey(candidate)) ??
    (candidate.page === null ? undefined : drafts.value.get(`${candidate.bvid}:video`))
  )
}

const editingCandidate = computed(() => {
  const key = editingKey.value
  if (!key) return null
  return visibleCandidates.value.find((candidate) => candidateKey(candidate) === key) ?? null
})

function editCandidate(candidate: BilibiliCandidateDTO) {
  editingKey.value = candidateKey(candidate)
}

function saveCandidateMetadata(input: MusicMetadataDraft) {
  const key = editingKey.value
  if (!key) return
  const titles = normalizeTitlePair(input.originalTitle, input.translatedTitle)
  drafts.value = new Map(drafts.value).set(key, {
    originalTitle: titles.originalTitle,
    translatedTitle: titles.translatedTitle,
    artist: input.artist
  })
  editingKey.value = null
}

function fitsDuration(
  { durationSeconds }: BilibiliCandidateDTO,
  { minSeconds, maxSeconds }: Range
): boolean {
  if (minSeconds === undefined && maxSeconds === undefined) return true
  return (
    durationSeconds !== null &&
    (minSeconds === undefined || durationSeconds >= minSeconds) &&
    (maxSeconds === undefined || durationSeconds <= maxSeconds)
  )
}

/**
 * Whether the track a candidate would play is still the live, unexpired preview.
 *
 * Saving and choosing a destination both re-check this, because a preview can expire or be
 * replaced by another one between the click and the request.
 */
function matchingPreview(candidate: BilibiliCandidateDTO): BilibiliPreviewDTO | null {
  const preview = music.preview
  if (candidate.page === null || !preview || !(Date.parse(preview.expiresAt) > Date.now()))
    return null
  if (preview.candidate.bvid !== candidate.bvid || preview.candidate.page !== candidate.page)
    return null
  if (candidate.cid !== null && preview.candidate.cid !== candidate.cid) return null
  return preview
}

function submit() {
  if (action.value || !capture().isActive()) return
  const value = input.value.trim()
  if (!value) {
    failure(undefined, (text) => text.discover.inputRequired)
    return
  }
  const range: Range = {
    ...(min.value !== '' ? { minSeconds: min.value } : {}),
    ...(max.value !== '' ? { maxSeconds: max.value } : {})
  }
  const values = Object.values(range)
  if (
    values.some((number) => !Number.isInteger(number) || number! < 0 || number! > maxDuration) ||
    (range.minSeconds !== undefined &&
      range.maxSeconds !== undefined &&
      range.minSeconds > range.maxSeconds)
  ) {
    failure(undefined, (text) => text.discover.rangeInvalid)
    return
  }
  const ownerInput = owner.value.trim()
  const ownerId = Number(ownerInput)
  if (
    mode.value === 'collection' &&
    ownerInput &&
    (!/^\d+$/.test(ownerInput) || !Number.isSafeInteger(ownerId) || ownerId < 1)
  ) {
    failure(undefined, (text) => text.discover.ownerInvalid)
    return
  }
  const request: Lookup =
    mode.value === 'search'
      ? { kind: 'search', keyword: value, ...range }
      : mode.value === 'video'
        ? { kind: 'video', input: value, ...range }
        : {
            kind: mode.value,
            input: value,
            ...(mode.value === 'collection' && ownerInput ? { ownerId } : {}),
            ...range
          }
  clearNotice()
  clearLookup()
  lookup.value = request
  void load(false)
}

async function load(append: boolean) {
  if (!lookup.value || (append && (!pagination.value.hasMore || loading.value))) return
  const { minSeconds, maxSeconds, ...query } = lookup.value
  const page = append ? pagination.value.page + 1 : 1
  const operation = requests.start()
  if (!operation.isActive()) return
  loading.value = true
  lookupError.value = null
  try {
    const response = await operation.call(() =>
      query.kind === 'search'
        ? window.api.music.searchBilibili({ keyword: query.keyword, minSeconds, maxSeconds, page })
        : window.api.music.resolveBilibili(query.kind === 'video' ? query : { ...query, page })
    )
    if (!response) return
    if (!response.success || !response.data) {
      lookupError.value = { code: response.code, append }
      return
    }
    const rawItems =
      query.kind === 'search' || (minSeconds === undefined && maxSeconds === undefined)
        ? response.data.items
        : response.data.items.filter(
            ({ durationSeconds }) =>
              durationSeconds !== null &&
              (minSeconds === undefined || durationSeconds >= minSeconds) &&
              (maxSeconds === undefined || durationSeconds <= maxSeconds)
          )
    // A manual correction survives an explicit refresh of the same lookup entry.
    const items = rawItems.map((item) => withDraft(item, drafts.value.get(candidateKey(item))))
    const merged = new Map(candidates.value.map((item) => [candidateKey(item), item]))
    for (const item of items) merged.set(candidateKey(item), item)
    candidates.value = [...merged.values()]
    // Filtering a page must not hide later upstream results just because this page has no matches.
    pagination.value = { page: response.data.page, hasMore: response.data.hasMore }
  } catch {
    if (operation.isActive()) lookupError.value = { append }
  } finally {
    if (operation.isActive()) loading.value = false
  }
}

function preview(candidate: BilibiliCandidateDTO) {
  void run(
    'preview',
    (text) => text.discover.previewError,
    async (operation) => {
      destination.value = null
      let target = effectiveCandidate(candidate)
      if (candidate.page === null) {
        // List and keyword results identify a video, not a part. Never assume that P1 is intended.
        const response = await operation.call(() =>
          window.api.music.resolveBilibili({ kind: 'video', input: candidate.bvid })
        )
        if (!operation.isActive() || !response) return
        const parts =
          response.data?.items.filter(
            (item) => item.bvid === candidate.bvid && item.page !== null
          ) ?? []
        if (!response.success || !parts.length) {
          failure(response.code, (text) => text.discover.partError)
          return
        }
        const selected = parts.filter((part) => fitsDuration(part, lookup.value ?? {}))
        if (!selected.length) {
          notify('info', (text) => text.discover.noParts)
          return
        }
        const videoDraft = drafts.value.get(candidateKey(candidate))
        const corrected = selected.map((part) => withDraft(part, videoDraft))
        expanded.value = new Map(expanded.value).set(candidateKey(candidate), corrected)
        if (parts.length > 1) {
          notify('info', (text) => text.discover.choosePart)
          return
        }
        target = corrected[0]
      }
      const draft = draftFor(target) ?? draftFor(candidate)
      const result = draft
        ? await music.playPreview(target, operation.isActive, draft)
        : await music.playPreview(target, operation.isActive)
      if (!operation.isActive()) return
      if (result) notify('success', (text) => text.discover.previewReady)
      else failure(undefined, (text) => text.discover.previewError)
    }
  )
}

function chooseDestination(candidate: BilibiliCandidateDTO) {
  void run(
    'destination',
    (text) => text.playlists.loadError,
    async (operation) => {
      const record = matchingPreview(candidate)
      if (!record) {
        notify('info', (text) => text.discover.previewFirst)
        return
      }
      destination.value = { key: candidateKey(candidate), previewId: record.previewId }
      await music.refreshPlaylists()
      if (operation.isActive() && matchingPreview(candidate)?.previewId !== record.previewId)
        destination.value = null
    }
  )
}

function save(candidate: BilibiliCandidateDTO, playlistId: number) {
  const draft = draftFor(candidate)
  void run(
    'save',
    (text) => text.discover.saveError,
    async (operation) => {
      const record = matchingPreview(candidate)
      if (
        !record ||
        destination.value?.previewId !== record.previewId ||
        destination.value.key !== candidateKey(candidate)
      ) {
        failure(undefined, (text) => text.discover.previewExpired)
        destination.value = null
        return
      }
      const response = await operation.call(() =>
        window.api.music.confirmBilibili({
          previewId: record.previewId,
          playlistId,
          ...(draft ? { metadata: draft } : {})
        })
      )
      if (!response) return
      if (!response.success || !response.data) {
        failure(response.code, (text) => text.discover.saveError)
        return
      }
      music.rememberTracks([response.data])
      destination.value = null
      if (!draft && response.data.metadataSource === 'manual')
        notify('info', (text) => text.discover.metadataProtected)
      else notify('success', (text) => text.discover.saved)
      try {
        await music.refreshPlaylists()
      } catch {
        if (operation.isActive()) notify('warning', (text) => text.common.refreshError)
      }
    }
  )
}

function openSource(candidate: BilibiliCandidateDTO) {
  void run(
    'source',
    (text) => text.common.openSourceError,
    async (operation) => {
      const response = await operation.call(() =>
        window.api.music.openBilibiliSource({
          bvid: candidate.bvid,
          ...(candidate.page !== null ? { page: candidate.page } : {})
        })
      )
      if (response && !response.success)
        failure(response.code, (text) => text.common.openSourceError)
    }
  )
}
</script>

<template>
  <div class="page-container space-y-5">
    <header class="mb-0 flex items-start gap-4">
      <span class="brand-symbol mt-1" aria-hidden="true"><span class="i-ep-compass" /></span>
      <div>
        <p class="eyebrow m-0">{{ copy.discover.eyebrow }}</p>
        <h1 class="page-head-title mb-0">{{ copy.discover.title }}</h1>
        <p class="page-subtitle mb-0">{{ copy.discover.subtitle }}</p>
      </div>
    </header>

    <form
      class="app-surface space-y-4 rounded-2xl p-4 sm:p-5"
      data-testid="mortis-discover-form"
      novalidate
      @submit.prevent="submit"
    >
      <div class="flex flex-wrap gap-2" role="group" :aria-label="copy.discover.modeLabel">
        <button
          v-for="item in modes"
          :key="item"
          type="button"
          :data-testid="`mortis-mode-${item}`"
          :aria-pressed="mode === item"
          :disabled="Boolean(action)"
          class="rounded-full border border-solid px-3 py-1.5 text-xs font-semibold cursor-pointer disabled:cursor-not-allowed"
          :class="
            mode === item
              ? 'border-brand-line bg-brand-tint text-brand-ink'
              : 'border-line bg-surface text-ink-muted hover:bg-surface-muted'
          "
          @click="setMode(item)"
        >
          {{ copy.discover.modes[item] }}
        </button>
      </div>
      <div class="flex flex-wrap items-end gap-3">
        <label class="flex min-w-56 flex-1 flex-col gap-1.5 text-xs font-semibold text-ink">
          {{ copy.discover.labels[mode] }}
          <input
            v-model="input"
            data-testid="mortis-discover-input"
            :maxlength="mode === 'search' ? 100 : 1024"
            :placeholder="copy.discover.placeholders[mode]"
            class="min-h-10 rounded-xl border border-solid border-line bg-surface px-3 text-sm text-ink placeholder:text-ink-muted"
          />
        </label>
        <label
          v-if="mode === 'collection'"
          class="flex min-w-36 flex-col gap-1.5 text-xs font-semibold text-ink"
        >
          {{ copy.discover.owner }}
          <input
            v-model="owner"
            inputmode="numeric"
            maxlength="16"
            class="min-h-10 rounded-xl border border-solid border-line bg-surface px-3 text-sm text-ink"
          />
        </label>
        <button type="submit" class="btn-primary !min-h-10 !w-auto" :disabled="Boolean(action)">
          <span class="i-ep-search" aria-hidden="true" />{{
            mode === 'search' ? copy.common.search : copy.discover.lookup
          }}
        </button>
      </div>
      <fieldset class="m-0 flex flex-wrap items-end gap-3 border-none p-0">
        <legend class="mb-1.5 text-xs text-ink-muted">{{ copy.discover.rangeLegend }}</legend>
        <label class="flex flex-col gap-1 text-xs text-ink-muted">
          {{ copy.discover.min }}
          <input
            v-model.number="min"
            type="number"
            min="0"
            step="1"
            :max="maxDuration"
            data-testid="mortis-duration-min"
            class="h-9 w-30 rounded-lg border border-solid border-line bg-surface px-2 text-sm text-ink"
          />
        </label>
        <label class="flex flex-col gap-1 text-xs text-ink-muted">
          {{ copy.discover.max }}
          <input
            v-model.number="max"
            type="number"
            min="0"
            step="1"
            :max="maxDuration"
            data-testid="mortis-duration-max"
            class="h-9 w-30 rounded-lg border border-solid border-line bg-surface px-2 text-sm text-ink"
          />
        </label>
      </fieldset>
    </form>

    <ContentNotice :notice="notice" />
    <section :aria-busy="loading" class="space-y-3" aria-labelledby="mortis-results-title">
      <h2 v-if="lookup" id="mortis-results-title" class="m-0 text-base font-semibold text-ink">
        {{ copy.discover.results }}
      </h2>
      <div v-if="resultsError" class="flex flex-wrap items-center gap-3">
        <ContentNotice :notice="{ kind: 'error', message: resultsError }" />
        <button type="button" class="locale-button" @click="load(lookupError?.append ?? false)">
          {{ copy.common.retry }}
        </button>
      </div>
      <div
        v-else-if="!loading && !visibleCandidates.length"
        class="panel-empty !min-h-44 px-5 py-8"
      >
        <span class="panel-empty-icon" aria-hidden="true"><span class="i-ep-headset" /></span>
        <p class="panel-empty-title m-0">{{ lookup ? copy.discover.empty : copy.discover.idle }}</p>
        <p class="panel-empty-hint m-0 mt-1">
          {{
            lookup
              ? pagination.hasMore
                ? copy.discover.nextHint
                : copy.discover.emptyHint
              : copy.discover.idleHint
          }}
        </p>
      </div>
      <ul v-if="visibleCandidates.length" class="app-surface m-0 list-none rounded-2xl p-0">
        <li
          class="border-0 border-b border-solid border-line bg-surface-muted px-3 py-2 text-xs text-ink-muted sm:px-4"
          role="note"
          data-testid="mortis-candidate-metadata-hint"
        >
          {{ copy.common.metadataHint }}
        </li>
        <li
          v-for="candidate in visibleCandidates"
          :key="candidateKey(candidate)"
          class="space-y-2 border-0 border-b border-solid border-line px-3 py-3 last:border-0 sm:px-4"
        >
          <div class="flex flex-wrap items-center gap-3">
            <TrackSummary
              :item="candidate"
              source="bilibili"
              class="min-w-45"
              @open-source="openSource(candidate)"
            />
            <div class="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="mortis-preview"
                :aria-label="copy.common.trackAction(copy.discover.preview, candidate.title)"
                class="locale-button"
                :disabled="Boolean(action)"
                @click="preview(candidate)"
              >
                <span class="i-ep-video-play" aria-hidden="true" />{{
                  matchingPreview(candidate) ? copy.discover.previewReady : copy.discover.preview
                }}
              </button>
              <button
                type="button"
                data-testid="mortis-save-candidate"
                :aria-label="copy.common.trackAction(copy.common.addToPlaylist, candidate.title)"
                class="locale-button"
                :disabled="Boolean(action)"
                @click="chooseDestination(candidate)"
              >
                {{ copy.common.addToPlaylist }}
              </button>
              <button
                type="button"
                data-testid="mortis-candidate-source"
                :aria-label="copy.common.trackAction(copy.common.openSource, candidate.title)"
                class="locale-button"
                :disabled="Boolean(action)"
                @click="openSource(candidate)"
              >
                {{ copy.common.openSource }}
              </button>
              <button
                type="button"
                data-testid="mortis-candidate-edit"
                class="locale-button"
                :aria-label="copy.common.trackAction(copy.common.metadataEdit, candidate.title)"
                :disabled="Boolean(action)"
                @click="editCandidate(candidate)"
              >
                {{ copy.common.metadataOpen }}
              </button>
            </div>
          </div>
          <PlaylistDestination
            v-if="destination?.key === candidateKey(candidate)"
            :playlists="music.playlists"
            :busy="Boolean(action)"
            @save="save(candidate, $event)"
            @cancel="destination = null"
          />
        </li>
      </ul>
      <p v-if="loading" class="m-0 text-sm text-ink-muted" role="status">
        {{ copy.common.loading }}
      </p>
      <button
        v-if="pagination.hasMore && !lookupError"
        type="button"
        data-testid="mortis-discover-more"
        class="btn-secondary !min-h-9 !w-auto"
        :disabled="loading || Boolean(action)"
        @click="load(true)"
      >
        {{ copy.common.loadMore }}
      </button>
    </section>
    <TrackMetadataDialog
      :track="editingCandidate"
      @save="saveCandidateMetadata"
      @close="editingKey = null"
    />
  </div>
</template>
