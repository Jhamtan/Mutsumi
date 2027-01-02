<script setup lang="ts">
/**
 * Online lyrics drawer for the active library track.
 *
 * Lyrics stay bound to the persisted track even while a Bilibili preview is playing, so the
 * panel replaces its content with a preview notice instead of showing another track's words.
 * Search, manual edits and the instrumental mark only update the store; the main process owns
 * persistence and pushes finished background lookups back through the music store.
 */
import { activeLrcLineIndex, parseLrc } from '@common/lrc'
import { LYRIC_SEARCH_SOURCES } from '@common/music'
import type { LyricSearchSource } from '@common/music'
import { displayMusicTitle } from '@common/music-normalize'
import { useI18nStore } from '@renderer/i18n'
import { mortisLyricsMessages } from '@renderer/i18n/mortis-lyrics'
import { useMusicStore } from '@renderer/store/music'

type LyricsViewState =
  'preview' | 'noTrack' | 'loading' | 'instrumental' | 'notFound' | 'error' | 'matched' | 'empty'

defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()

const ERROR_CODES = [
  'LYRIC_TIMEOUT',
  'LYRIC_RATE_LIMITED',
  'LYRIC_PARSE_FAILED',
  'LYRIC_UNAVAILABLE',
  'MUSIC_LYRIC_INVALID'
] as const
type LyricErrorCode = (typeof ERROR_CODES)[number]

const FILE_SIZE_LIMIT = 200 * 1024
// Matches the IPC LyricSaveSchema limit for each lyric text field.
const LYRIC_TEXT_MAX_LENGTH = 100_000
const noticeClass =
  'flex flex-col items-center gap-1.5 rounded-xl border border-dashed border-line bg-surface-muted p-5 text-center text-sm text-ink-muted'

const music = useMusicStore()
const i18n = useI18nStore()
const copy = computed(() => mortisLyricsMessages[i18n.locale])

const previewing = computed(() => !!music.preview || music.previewPending)
const hasTrack = computed(() => !!music.currentTrack || music.state.trackId !== null)
const canOperate = computed(() => hasTrack.value && !previewing.value)
const lyrics = computed(() => music.lyrics)
const doc = computed(() =>
  parseLrc(lyrics.value?.lrcText ?? '', lyrics.value?.translatedLrcText ?? null)
)
const plainLines = computed(() => {
  if (doc.value.synced) return []
  if (doc.value.plain.length) return doc.value.plain
  return (lyrics.value?.lrcText ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
})
const activeIndex = computed(() =>
  doc.value.synced ? activeLrcLineIndex(doc.value.lines, music.positionSeconds) : -1
)
const sourceLabel = computed(() =>
  lyrics.value?.source ? copy.value.sources[lyrics.value.source] : null
)
const statusLabel = computed(() => (lyrics.value ? copy.value.status[lyrics.value.status] : null))
const viewState = computed<LyricsViewState>(() => {
  if (previewing.value) return 'preview'
  if (!hasTrack.value) return 'noTrack'
  if (music.lyricLoading && !lyrics.value) return 'loading'
  const row = lyrics.value
  if (row?.status === 'instrumental') return 'instrumental'
  if (row?.status === 'not_found') return 'notFound'
  if (row?.status === 'error') return 'error'
  if (row?.status === 'matched') return row.lrcText?.trim() ? 'matched' : 'empty'
  if (music.lyricError) return 'error'
  return 'notFound'
})

function errorText(code: string | null): string {
  if (code && (ERROR_CODES as readonly string[]).includes(code)) {
    return copy.value.errors[code as LyricErrorCode]
  }
  return copy.value.errors.generic
}

const errorMessage = computed(() => errorText(music.lyricError ?? lyrics.value?.errorCode ?? null))
const retryLabel = computed(() => {
  const value = lyrics.value?.retryAfter
  if (!value) return null
  const time = Date.parse(value)
  if (!Number.isFinite(time)) return null
  let formatted: string
  try {
    formatted = new Intl.DateTimeFormat(i18n.locale === 'zh' ? 'zh-CN' : 'en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }).format(time)
  } catch {
    formatted = new Date(time).toLocaleString()
  }
  return copy.value.retryAfter.replace('{time}', formatted)
})
const showStandaloneError = computed(() => viewState.value !== 'error' && !!music.lyricError)
const showPreservedHint = computed(
  () =>
    music.lyricSearchPreserved &&
    (lyrics.value?.status === 'matched' || lyrics.value?.status === 'instrumental') &&
    canOperate.value
)

// Search keywords start from the track metadata. Switching tracks resets everything, while
// same-track metadata edits only refresh fields the user has not edited by hand.
const searchSource = ref<LyricSearchSource>('auto')
const searchTitle = ref('')
const searchArtist = ref('')
const searchSubmitting = ref(false)
const searchError = ref<string | null>(null)
const searchDisabled = computed(
  () => !canOperate.value || music.lyricPending || searchSubmitting.value
)

const manualOpen = ref(false)
const lrcDraft = ref('')
const translatedDraft = ref('')
const manualError = ref<string | null>(null)
const manualSaving = ref(false)
const savedNotice = ref(false)
const manualBusy = computed(() => music.lyricPending || manualSaving.value)
const manualDisabled = computed(() => manualBusy.value || !canOperate.value)

const lineList = ref<HTMLElement | null>(null)

let syncedTrackId: number | null | undefined
let autoSearch = { title: '', artist: '' }

watch(
  () => {
    const track = music.currentTrack
    return [track?.id ?? null, track ? displayMusicTitle(track) : '', track?.artist ?? ''] as const
  },
  ([trackId, title, artist]) => {
    if (trackId !== syncedTrackId) {
      syncedTrackId = trackId
      searchSource.value = 'auto'
      searchTitle.value = title
      searchArtist.value = artist
      searchError.value = null
      manualOpen.value = false
      manualError.value = null
      savedNotice.value = false
      lrcDraft.value = ''
      translatedDraft.value = ''
    } else {
      if (searchTitle.value === autoSearch.title) searchTitle.value = title
      if (searchArtist.value === autoSearch.artist) searchArtist.value = artist
    }
    autoSearch = { title, artist }
  },
  { immediate: true }
)

watch(manualOpen, (open) => {
  if (!open) return
  manualError.value = null
  savedNotice.value = false
  // Reopening the editor starts from the saved manual/online text when nothing was typed.
  if (
    !lrcDraft.value &&
    !translatedDraft.value &&
    lyrics.value?.status === 'matched' &&
    lyrics.value.lrcText
  ) {
    lrcDraft.value = lyrics.value.lrcText
    translatedDraft.value = lyrics.value.translatedLrcText ?? ''
  }
})

// Follow the active line during playback; jsdom does not implement scrollIntoView.
watch([activeIndex, doc], async ([index]) => {
  if (index < 0) return
  await nextTick()
  const element = lineList.value?.querySelector<HTMLElement>(`[data-index="${index}"]`)
  if (element && typeof element.scrollIntoView === 'function') {
    element.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }
})

function setOpen(value: boolean): void {
  emit('update:modelValue', value)
}

function seekTo(time: number): void {
  music.seek(time / 1000)
}

async function refresh(): Promise<void> {
  if (!canOperate.value || music.lyricPending || music.lyricLoading) return
  searchError.value = null
  await music.refreshLyrics()
}

async function markInstrumental(): Promise<void> {
  if (!canOperate.value || music.lyricPending || lyrics.value?.status === 'instrumental') return
  savedNotice.value = false
  await music.markLyricsInstrumental()
}

async function submitSearch(): Promise<void> {
  if (searchDisabled.value) return
  const trackId = music.state.trackId
  searchError.value = null
  searchSubmitting.value = true
  try {
    const title = searchTitle.value.trim()
    const artist = searchArtist.value.trim()
    const ok = await music.searchLyrics({
      source: searchSource.value,
      ...(title ? { title } : {}),
      ...(artist ? { artist } : {})
    })
    if (!ok && !music.lyricError && music.state.trackId === trackId) {
      searchError.value = copy.value.search.searchFailed
    }
  } finally {
    searchSubmitting.value = false
  }
}

function importFile(event: Event): void {
  const input = event.currentTarget as HTMLInputElement
  const file = input.files?.[0]
  // Reset the input so choosing the same file again still emits a change event.
  input.value = ''
  if (!file) return
  manualError.value = null
  savedNotice.value = false
  if (file.size > FILE_SIZE_LIMIT) {
    manualError.value = copy.value.manual.fileTooLarge
    return
  }
  const trackId = music.state.trackId
  const reader = new FileReader()
  reader.onload = () => {
    if (music.state.trackId !== trackId) return
    const text = typeof reader.result === 'string' ? reader.result : ''
    if (text.length > LYRIC_TEXT_MAX_LENGTH) {
      manualError.value = copy.value.manual.textTooLong
      return
    }
    lrcDraft.value = text
    translatedDraft.value = ''
    manualError.value = null
  }
  reader.onerror = () => {
    if (music.state.trackId === trackId) manualError.value = copy.value.manual.readFailed
  }
  try {
    reader.readAsText(file)
  } catch {
    manualError.value = copy.value.manual.readFailed
  }
}

async function saveManual(): Promise<void> {
  if (manualDisabled.value) return
  manualError.value = null
  savedNotice.value = false
  const lrcText = lrcDraft.value.trim()
  if (!lrcText) {
    manualError.value = copy.value.manual.emptyLyric
    return
  }
  const translated = translatedDraft.value.trim()
  if (lrcText.length > LYRIC_TEXT_MAX_LENGTH || translated.length > LYRIC_TEXT_MAX_LENGTH) {
    manualError.value = copy.value.manual.textTooLong
    return
  }
  const trackId = music.state.trackId
  manualSaving.value = true
  try {
    const ok = await music.saveLyrics({
      lrcText,
      translatedLrcText: translated || null
    })
    if (!ok) {
      if (!music.lyricError && music.state.trackId === trackId) {
        manualError.value = copy.value.manual.saveFailed
      }
      return
    }
    if (music.state.trackId !== trackId) return
    lrcDraft.value = ''
    translatedDraft.value = ''
    manualOpen.value = false
    savedNotice.value = true
  } finally {
    manualSaving.value = false
  }
}
</script>

<template>
  <el-drawer
    :model-value="modelValue"
    :title="copy.title"
    size="min(480px, 100vw)"
    append-to-body
    @update:model-value="setOpen"
  >
    <div class="flex flex-col gap-4 text-ink" data-testid="mortis-lyrics-panel">
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div
          v-if="lyrics && !previewing && hasTrack"
          class="flex flex-wrap items-center gap-1.5"
          data-testid="mortis-lyrics-badges"
        >
          <span
            v-if="sourceLabel"
            class="rounded-full px-2 py-0.5 text-[11px] font-semibold"
            :class="
              lyrics.source === 'manual'
                ? 'bg-accent-tint text-accent-ink'
                : 'bg-brand-tint text-brand-ink'
            "
            data-testid="mortis-lyrics-source-badge"
            >{{ sourceLabel }}</span
          >
          <span
            v-if="statusLabel"
            class="rounded-full bg-surface-muted px-2 py-0.5 text-[11px] font-semibold text-ink-muted"
            >{{ statusLabel }}</span
          >
          <span v-if="doc.synced" class="text-[11px] text-ink-muted">{{
            copy.lineCount.replace('{count}', String(doc.lines.length))
          }}</span>
        </div>
        <button
          type="button"
          class="locale-button !h-8 !px-2 disabled:cursor-not-allowed disabled:opacity-50"
          :aria-label="copy.close"
          :title="copy.close"
          data-testid="mortis-lyrics-close"
          @click="setOpen(false)"
        >
          <span class="i-ep-close" aria-hidden="true"></span>
        </button>
      </div>

      <p
        v-if="viewState === 'preview'"
        role="status"
        data-testid="mortis-lyrics-preview"
        :class="noticeClass"
      >
        <span class="i-ep-headset text-xl text-brand-ink" aria-hidden="true"></span>
        <span>{{ copy.empty.previewUnsupported }}</span>
      </p>
      <p
        v-else-if="viewState === 'noTrack'"
        role="status"
        data-testid="mortis-lyrics-empty"
        :class="noticeClass"
      >
        <span class="i-ep-headset text-xl text-brand-ink" aria-hidden="true"></span>
        <span>{{ copy.empty.noTrack }}</span>
      </p>
      <div
        v-else-if="viewState === 'loading'"
        role="status"
        data-testid="mortis-lyrics-loading"
        class="flex flex-col gap-2 rounded-xl bg-surface-muted p-4"
      >
        <p class="m-0 flex items-center gap-2 text-sm text-ink-muted">
          <span class="i-ep-loading animate-spin text-base text-accent-ink" aria-hidden="true" />
          {{ copy.empty.loading }}
        </p>
        <div class="h-3 w-11/12 animate-pulse rounded-lg bg-surface"></div>
        <div class="h-3 w-9/12 animate-pulse rounded-lg bg-surface"></div>
        <div class="h-3 w-10/12 animate-pulse rounded-lg bg-surface"></div>
      </div>
      <div
        v-else-if="viewState === 'instrumental'"
        data-testid="mortis-lyrics-instrumental"
        :class="noticeClass"
      >
        <span class="i-ep-headset text-2xl text-brand-ink" aria-hidden="true"></span>
        <p class="m-0 text-sm font-semibold text-ink">{{ copy.empty.instrumental }}</p>
      </div>
      <div
        v-else-if="viewState === 'notFound'"
        role="status"
        data-testid="mortis-lyrics-not-found"
        :class="noticeClass"
      >
        <span class="i-ep-search text-2xl text-brand-ink" aria-hidden="true"></span>
        <p class="m-0 text-sm font-semibold text-ink">{{ copy.empty.notFound }}</p>
        <p class="m-0 text-xs text-ink-muted">{{ copy.empty.notFoundHint }}</p>
        <p v-if="retryLabel" class="m-0 text-[11px] text-ink-soft">{{ retryLabel }}</p>
      </div>
      <div
        v-else-if="viewState === 'error'"
        role="alert"
        data-testid="mortis-lyrics-error"
        :class="noticeClass"
      >
        <span class="i-ep-warning text-2xl text-danger-ink" aria-hidden="true"></span>
        <p class="m-0 text-sm font-semibold text-danger-ink">{{ copy.empty.error }}</p>
        <p class="m-0 text-xs text-ink-muted">{{ errorMessage }}</p>
        <p class="m-0 text-xs text-ink-muted">{{ copy.empty.errorHint }}</p>
        <p v-if="retryLabel" class="m-0 text-[11px] text-ink-soft">{{ retryLabel }}</p>
      </div>
      <template v-else-if="viewState === 'matched'">
        <div
          v-if="doc.synced && doc.lines.length"
          data-testid="mortis-lyrics-synced"
          class="flex flex-col gap-2"
        >
          <ol
            ref="lineList"
            class="m-0 flex max-h-[46vh] list-none flex-col gap-0.5 overflow-y-auto p-0"
          >
            <li v-for="(line, index) in doc.lines" :key="`${line.time}-${index}`">
              <button
                type="button"
                :data-index="index"
                :aria-current="index === activeIndex ? 'true' : undefined"
                class="flex w-full cursor-pointer flex-col rounded-xl border-none bg-transparent px-3 py-2 text-left transition-all"
                :class="
                  index === activeIndex
                    ? 'scale-[1.01] bg-accent-tint font-semibold text-accent-ink'
                    : 'text-ink-muted opacity-70 hover:bg-surface-muted hover:opacity-100'
                "
                @click="seekTo(line.time)"
              >
                <span class="block min-h-[1.25rem] text-sm">{{ line.text }}</span>
                <span
                  v-if="line.translation"
                  class="mt-0.5 block text-xs"
                  :class="index === activeIndex ? 'text-accent-ink opacity-80' : 'text-ink-muted'"
                  >{{ line.translation }}</span
                >
              </button>
            </li>
          </ol>
          <p class="m-0 text-[11px] text-ink-soft">{{ copy.manual.clickToSeekHint }}</p>
        </div>
        <div
          v-else-if="plainLines.length"
          data-testid="mortis-lyrics-plain"
          class="flex flex-col gap-2"
        >
          <h3 class="m-0 text-xs font-semibold tracking-[0.12em] text-ink-soft uppercase">
            {{ copy.plainHeading }}
          </h3>
          <div class="flex flex-col gap-1 rounded-xl bg-surface-muted p-3">
            <p
              v-for="(line, index) in plainLines"
              :key="`${index}-${line}`"
              class="m-0 break-words text-sm text-ink"
            >
              {{ line }}
            </p>
          </div>
          <p class="m-0 text-[11px] text-ink-soft">{{ copy.manual.unsyncedHint }}</p>
        </div>
        <p v-else :class="noticeClass" data-testid="mortis-lyrics-matched-empty">
          {{ copy.empty.matchedEmpty }}
        </p>
      </template>
      <p v-else :class="noticeClass">{{ copy.empty.matchedEmpty }}</p>

      <p
        v-if="showStandaloneError"
        role="alert"
        data-testid="mortis-lyrics-error-message"
        class="m-0 rounded-xl border border-solid border-danger-line bg-danger-tint px-3 py-2 text-xs text-danger-ink"
      >
        {{ errorMessage }}
      </p>
      <p
        v-if="showPreservedHint"
        role="status"
        data-testid="mortis-lyrics-preserved"
        class="m-0 text-xs text-ink-muted"
      >
        {{ copy.search.preservedHint }}
      </p>

      <div class="flex flex-wrap gap-2">
        <button
          type="button"
          class="btn-secondary !min-h-9 !w-auto !px-3"
          :disabled="!canOperate || music.lyricPending || music.lyricLoading"
          data-testid="mortis-lyrics-refresh"
          @click="refresh"
        >
          <span class="i-ep-refresh" aria-hidden="true"></span>
          {{ copy.actions.refresh }}
        </button>
        <button
          type="button"
          class="btn-secondary !min-h-9 !w-auto !px-3"
          :disabled="!canOperate || music.lyricPending || lyrics?.status === 'instrumental'"
          data-testid="mortis-lyrics-instrumental-action"
          @click="markInstrumental"
        >
          <span class="i-ep-headset" aria-hidden="true"></span>
          {{ copy.actions.markInstrumental }}
        </button>
        <button
          type="button"
          class="locale-button disabled:cursor-not-allowed disabled:opacity-50"
          :aria-expanded="manualOpen"
          :disabled="!canOperate"
          data-testid="mortis-lyrics-manual-toggle"
          @click="manualOpen = !manualOpen"
        >
          <span class="i-ep-edit-pen" aria-hidden="true"></span>
          {{ manualOpen ? copy.actions.manualClose : copy.actions.manualToggle }}
        </button>
      </div>

      <section
        v-if="manualOpen"
        data-testid="mortis-lyrics-manual"
        class="flex flex-col gap-3 rounded-xl border border-solid border-line bg-surface-muted p-3"
      >
        <h3 class="m-0 text-xs font-semibold text-ink">{{ copy.manual.title }}</h3>
        <label class="flex flex-col gap-1 text-xs font-semibold text-ink">
          {{ copy.manual.lrcLabel }}
          <textarea
            v-model="lrcDraft"
            data-testid="mortis-lyrics-lrc"
            rows="8"
            spellcheck="false"
            :placeholder="copy.manual.lrcPlaceholder"
            :disabled="manualDisabled"
            class="min-h-[10rem] resize-y rounded-xl border border-solid border-line bg-surface px-3 py-2 font-mono text-xs text-ink placeholder:text-ink-muted disabled:cursor-not-allowed disabled:opacity-60"
          ></textarea>
        </label>
        <label class="flex flex-col gap-1 text-xs font-semibold text-ink">
          {{ copy.manual.translatedLabel }}
          <textarea
            v-model="translatedDraft"
            data-testid="mortis-lyrics-translated"
            rows="4"
            spellcheck="false"
            :placeholder="copy.manual.translatedPlaceholder"
            :disabled="manualDisabled"
            class="min-h-[5rem] resize-y rounded-xl border border-solid border-line bg-surface px-3 py-2 font-mono text-xs text-ink placeholder:text-ink-muted disabled:cursor-not-allowed disabled:opacity-60"
          ></textarea>
        </label>
        <div class="flex flex-wrap items-center gap-2">
          <label
            class="locale-button disabled:cursor-not-allowed disabled:opacity-50"
            :class="manualDisabled ? 'pointer-events-none opacity-50' : ''"
          >
            <span class="i-ep-upload" aria-hidden="true"></span>
            {{ copy.manual.chooseFile }}
            <input
              type="file"
              accept=".lrc,text/plain"
              data-testid="mortis-lyrics-file"
              class="sr-only"
              :disabled="manualDisabled"
              @change="importFile"
            />
          </label>
          <button
            type="button"
            class="btn-primary !min-h-9 !w-auto !px-3"
            :disabled="manualDisabled"
            data-testid="mortis-lyrics-save"
            @click="saveManual"
          >
            {{ manualSaving ? copy.manual.saving : copy.manual.save }}
          </button>
        </div>
        <p
          v-if="manualError"
          role="alert"
          data-testid="mortis-lyrics-manual-error"
          class="m-0 text-xs text-danger-ink"
        >
          {{ manualError }}
        </p>
      </section>
      <p
        v-if="savedNotice"
        role="status"
        data-testid="mortis-lyrics-saved"
        class="m-0 text-xs text-brand-ink"
      >
        {{ copy.manual.saved }}
      </p>

      <form
        data-testid="mortis-lyrics-search"
        class="flex flex-col gap-3 rounded-xl border border-solid border-line bg-surface-muted p-3"
        @submit.prevent="submitSearch"
      >
        <h3 class="m-0 text-xs font-semibold text-ink">{{ copy.search.title }}</h3>
        <label class="flex flex-col gap-1 text-xs font-semibold text-ink">
          {{ copy.search.sourceLabel }}
          <select
            v-model="searchSource"
            data-testid="mortis-lyrics-source"
            :disabled="searchDisabled"
            class="min-h-10 min-w-0 rounded-xl border border-solid border-line bg-surface px-3 text-sm text-ink disabled:cursor-not-allowed disabled:opacity-60"
          >
            <option v-for="source in LYRIC_SEARCH_SOURCES" :key="source" :value="source">
              {{ copy.sources[source] }}
            </option>
          </select>
        </label>
        <div class="flex flex-wrap gap-2">
          <label class="flex min-w-[10rem] flex-1 flex-col gap-1 text-xs font-semibold text-ink">
            {{ copy.search.titleLabel }}
            <input
              v-model="searchTitle"
              type="text"
              data-testid="mortis-lyrics-search-title"
              :placeholder="copy.search.titlePlaceholder"
              :disabled="searchDisabled"
              class="min-h-10 min-w-0 rounded-xl border border-solid border-line bg-surface px-3 text-sm text-ink placeholder:text-ink-muted disabled:cursor-not-allowed disabled:opacity-60"
            />
          </label>
          <label class="flex min-w-[10rem] flex-1 flex-col gap-1 text-xs font-semibold text-ink">
            {{ copy.search.artistLabel }}
            <input
              v-model="searchArtist"
              type="text"
              data-testid="mortis-lyrics-search-artist"
              :placeholder="copy.search.artistPlaceholder"
              :disabled="searchDisabled"
              class="min-h-10 min-w-0 rounded-xl border border-solid border-line bg-surface px-3 text-sm text-ink placeholder:text-ink-muted disabled:cursor-not-allowed disabled:opacity-60"
            />
          </label>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            class="btn-secondary !min-h-9 !w-auto !px-3"
            :disabled="searchDisabled"
            data-testid="mortis-lyrics-search-submit"
          >
            <span class="i-ep-search" aria-hidden="true"></span>
            {{ searchSubmitting ? copy.search.searching : copy.search.search }}
          </button>
          <p
            v-if="music.lyricSearching || searchSubmitting"
            role="status"
            data-testid="mortis-lyrics-searching"
            class="m-0 flex items-center gap-1.5 text-xs text-accent-ink"
          >
            <span class="i-ep-loading animate-spin" aria-hidden="true"></span>
            {{ copy.status.searching }}
          </p>
        </div>
        <p
          v-if="searchError"
          role="alert"
          data-testid="mortis-lyrics-search-error"
          class="m-0 text-xs text-danger-ink"
        >
          {{ searchError }}
        </p>
      </form>
    </div>
  </el-drawer>
</template>
