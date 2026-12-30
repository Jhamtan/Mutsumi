<script setup lang="ts">
/**
 * Persistent player bar, shared by both workspaces while a queue or preview exists.
 *
 * It renders the library queue or a transient Bilibili preview from the music store and
 * only translates backend error codes into user-facing copy; every transport action is
 * delegated to the store, which owns the audio element. A preview card replaces the saved
 * track without changing the persisted queue or history.
 */
import type { MusicMetadataDraft, MusicTrackDTO } from '@common/music'
import { displayMusicTitle, secondaryMusicTitle } from '@common/music-normalize'
import { mortisPlayerMessages } from '@renderer/i18n/mortis-player'
import { mortisLyricsMessages } from '@renderer/i18n/mortis-lyrics'
import { mortisPages } from '@renderer/i18n/mortis-pages'
import { useI18nStore } from '@renderer/i18n'
import { useMusicStore } from '@renderer/store/music'
import { useUserStore } from '@renderer/store/user'

const music = useMusicStore()
const i18n = useI18nStore()
const users = useUserStore()
const copy = computed(() => mortisPlayerMessages[i18n.locale])
const lyricsCopy = computed(() => mortisLyricsMessages[i18n.locale])
const pageCopy = computed(() => mortisPages[i18n.locale].common)
const queueOpen = ref(false)
const lyricsOpen = ref(false)
const metadataOpen = ref(false)
const editingTrack = ref<MusicTrackDTO | null>(null)
const metadataBusy = ref(false)
const metadataError = ref<string | null>(null)
const failedCover = ref<string | null>(null)
const previewing = computed(() => !!music.preview || music.previewPending)
/**
 * Resolves the card to display together with its localized copy.
 *
 * `card` prefers an active preview, so a preview always shows its own title and source even
 * while the persisted queue still holds a different track.
 */
const card = computed(() => music.preview?.candidate ?? music.currentTrack)
const title = computed(() => (card.value ? displayMusicTitle(card.value) : copy.value.noTrack))
const artist = computed(() =>
  card.value ? (card.value.artist ?? copy.value.unknownArtist) : copy.value.noTrackHint
)
const translated = computed(() => (card.value ? secondaryMusicTitle(card.value) : null))
const rawTitle = computed(() => {
  const raw = card.value?.rawTitle?.trim()
  return raw && raw !== title.value ? raw : null
})
const isBilibili = computed(() => !!music.preview || music.currentTrack?.source === 'bilibili')
const sourceName = computed(() => (isBilibili.value ? copy.value.bilibili : copy.value.local))
const modeLabel = computed(() => `${copy.value.mode}: ${copy.value.modes[music.state.mode]}`)
const maxPosition = computed(() => Math.max(0, music.durationSeconds))
const seekValue = computed(() =>
  copy.value.seekValue
    .replace('{current}', timestamp(music.positionSeconds))
    .replace('{total}', timestamp(music.durationSeconds))
)
const errorMessage = computed(() => {
  switch (music.error) {
    case null:
      return null
    case 'MUSIC_PREVIEW_EXPIRED':
      return copy.value.previewExpired
    case 'MUSIC_MEDIA_UNAVAILABLE':
    case 'MUSIC_STORAGE_UNAVAILABLE':
    case 'MUSIC_FILE_MISSING':
    case 'MUSIC_FILE_INVALID':
      return copy.value.mediaMissing
    default:
      return music.error.startsWith('BILIBILI_') || music.error.startsWith('MUSIC_PREVIEW_')
        ? copy.value.previewUnavailable
        : copy.value.requestFailed
  }
})
const cover = computed(() => {
  if (!isBilibili.value || !card.value?.coverUrl) return null
  try {
    const url = new URL(card.value.coverUrl)
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
    // Match only the image hosts allowed by the app's CSP, never arbitrary media URLs.
    return /^(?:i[0-2]\.hdslb\.com|(?:i[0-2]|archive)\.biliimg\.com)$/.test(url.hostname)
      ? url.origin + url.pathname
      : null
  } catch {
    return null
  }
})

watch(
  cover,
  () => {
    failedCover.value = null
  },
  { flush: 'sync' }
)
watch(
  () => users.sessionRevision,
  () => {
    queueOpen.value = false
    lyricsOpen.value = false
    metadataOpen.value = false
    editingTrack.value = null
    metadataError.value = null
    failedCover.value = null
  },
  { flush: 'sync' }
)

function timestamp(time: number): string {
  const seconds = Math.floor(Math.max(0, Number.isFinite(time) ? time : 0))
  const minutes = Math.floor(seconds / 60)
  const tail = (seconds % 60).toString().padStart(2, '0')
  return minutes >= 60
    ? `${Math.floor(minutes / 60)}:${(minutes % 60).toString().padStart(2, '0')}:${tail}`
    : `${minutes}:${tail}`
}

function coverFailed(event: Event): void {
  const url = (event.currentTarget as HTMLImageElement).getAttribute('src')
  if (url === cover.value) failedCover.value = url
}

function seek(event: Event): void {
  music.seek((event.currentTarget as HTMLInputElement).valueAsNumber)
}

function setVolume(event: Event): void {
  music.setVolume((event.currentTarget as HTMLInputElement).valueAsNumber / 100)
}

function openMetadata(): void {
  if (!music.currentTrack) return
  metadataError.value = null
  editingTrack.value = music.currentTrack
  metadataOpen.value = true
}

async function saveMetadata(input: MusicMetadataDraft): Promise<void> {
  const track = editingTrack.value
  if (!track || metadataBusy.value) return
  metadataBusy.value = true
  metadataError.value = null
  try {
    const saved = await music.updateMetadata({ trackId: track.id, ...input })
    if (!saved) {
      metadataError.value = pageCopy.value.metadataSaveError
      return
    }
    metadataOpen.value = false
    editingTrack.value = null
  } finally {
    metadataBusy.value = false
  }
}

const modeIcon = computed(() =>
  music.state.mode === 'sequential'
    ? 'i-ep-sort-down'
    : music.state.mode === 'shuffle'
      ? 'i-ep-switch'
      : 'i-ep-refresh'
)
const iconButton =
  'relative inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border-none bg-transparent p-0 text-ink-muted transition-colors hover:bg-accent-tint hover:text-accent-ink disabled:cursor-not-allowed disabled:opacity-40'
</script>

<template>
  <section
    :aria-label="copy.player"
    data-testid="mortis-player"
    class="w-full shrink-0 border-0 border-t border-solid border-line bg-surface px-3 py-2.5 text-ink sm:px-5"
  >
    <div
      class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-2 xl:grid-cols-[minmax(0,1fr)_minmax(230px,1.5fr)_minmax(0,1fr)] xl:gap-x-5"
    >
      <div class="col-start-1 row-start-1 flex min-w-0 items-center gap-2 xl:row-span-2 xl:gap-3">
        <div
          class="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-brand-tint text-brand-ink sm:h-12 sm:w-12"
        >
          <img
            v-if="cover && failedCover !== cover"
            :key="cover"
            :src="cover"
            class="h-full w-full object-cover"
            alt=""
            referrerpolicy="no-referrer"
            decoding="async"
            @error="coverFailed"
          />
          <span v-else class="i-ep-headset text-xl" aria-hidden="true"></span>
        </div>
        <div class="min-w-0">
          <div class="flex min-w-0 items-center gap-1.5">
            <p class="truncate text-sm font-semibold" :title="title">{{ title }}</p>
            <span
              v-if="card && !music.previewPending"
              class="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
              :class="
                isBilibili ? 'bg-accent-tint text-accent-ink' : 'bg-brand-tint text-brand-ink'
              "
              >{{ sourceName }}</span
            >
          </div>
          <p class="truncate text-xs text-ink-muted" :title="artist">{{ artist }}</p>
          <p v-if="translated" class="truncate text-[11px] text-ink-muted" :title="translated">
            {{ translated }}
          </p>
          <button
            v-if="rawTitle && isBilibili && !music.previewPending"
            type="button"
            data-testid="mortis-player-raw-title"
            class="block max-w-full cursor-pointer truncate border-none bg-transparent p-0 text-left text-[11px] text-ink-muted hover:text-accent-ink"
            :title="`${pageCopy.rawTitle}: ${rawTitle}`"
            :aria-label="`${pageCopy.rawTitle}: ${rawTitle}`"
            @click="music.openSource()"
          >
            {{ pageCopy.rawTitle }}: {{ rawTitle }}
          </button>
          <p
            v-else-if="rawTitle"
            class="m-0 truncate text-[11px] text-ink-muted"
            :title="`${pageCopy.rawTitle}: ${rawTitle}`"
          >
            {{ pageCopy.rawTitle }}: {{ rawTitle }}
          </p>
        </div>
        <button
          v-if="music.currentTrack && !previewing"
          type="button"
          :class="[iconButton, music.isFavorite ? '!text-danger-ink' : '']"
          :disabled="music.favoritePending"
          :title="music.isFavorite ? copy.unfavorite : copy.favorite"
          :aria-label="music.isFavorite ? copy.unfavorite : copy.favorite"
          :aria-pressed="music.isFavorite"
          @click="music.toggleFavorite()"
        >
          <svg
            class="h-[17px] w-[17px]"
            :fill="music.isFavorite ? 'currentColor' : 'none'"
            stroke="currentColor"
            stroke-width="1.8"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path
              d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"
            />
          </svg>
        </button>
        <button
          v-if="card && isBilibili && !music.previewPending"
          type="button"
          :class="iconButton"
          :aria-label="copy.openSource"
          :title="copy.openSource"
          @click="music.openSource()"
        >
          <span class="i-ep-top-right" aria-hidden="true"></span>
        </button>
        <button
          v-if="music.currentTrack && !previewing"
          type="button"
          :class="iconButton"
          :aria-label="pageCopy.metadataEdit"
          :title="pageCopy.metadataEdit"
          data-testid="mortis-player-edit-metadata"
          @click="openMetadata"
        >
          <span class="i-ep-edit" aria-hidden="true"></span>
        </button>
        <button
          v-if="music.currentTrack && !previewing"
          type="button"
          :class="iconButton"
          :aria-label="lyricsCopy.open"
          :title="lyricsCopy.open"
          :aria-expanded="lyricsOpen"
          aria-haspopup="dialog"
          data-testid="mortis-player-lyrics"
          @click="lyricsOpen = !lyricsOpen"
        >
          <span class="i-ep-document" aria-hidden="true"></span>
        </button>
      </div>

      <div
        class="col-start-2 row-start-1 flex shrink-0 items-center justify-end gap-0.5 sm:gap-2 xl:justify-center"
      >
        <button
          v-if="!previewing"
          type="button"
          :class="iconButton"
          :title="copy.previous"
          :aria-label="copy.previous"
          :disabled="!music.hasQueue"
          @click="music.previous()"
        >
          <span class="i-ep-d-arrow-left" aria-hidden="true"></span>
        </button>
        <span
          v-else
          class="max-w-[9rem] truncate rounded-full bg-accent-tint px-2 py-0.5 text-xs font-semibold text-accent-ink"
          role="status"
          >{{ music.previewPending ? copy.loadingPreview : copy.preview }}</span
        >
        <button
          type="button"
          class="btn-primary-colors inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border-none p-0 text-lg transition-colors disabled:cursor-not-allowed disabled:opacity-50"
          :title="music.playing ? copy.pause : copy.play"
          :aria-label="music.playing ? copy.pause : copy.play"
          :disabled="
            music.previewPending ||
            (!music.preview && !music.hasQueue && music.state.trackId === null)
          "
          @click="music.togglePlayback()"
        >
          <span
            :class="music.playing ? 'i-ep-video-pause' : 'i-ep-caret-right'"
            aria-hidden="true"
          ></span>
        </button>
        <template v-if="!previewing">
          <button
            type="button"
            :class="iconButton"
            :title="copy.next"
            :aria-label="copy.next"
            :disabled="!music.hasQueue"
            @click="music.next()"
          >
            <span class="i-ep-d-arrow-right" aria-hidden="true"></span>
          </button>
          <button
            type="button"
            :class="iconButton"
            :title="modeLabel"
            :aria-label="modeLabel"
            @click="music.nextMode()"
          >
            <span :class="modeIcon" aria-hidden="true"></span>
            <span
              v-if="music.state.mode === 'repeat-one'"
              class="absolute right-1 top-0.5 text-[9px] font-bold"
              aria-hidden="true"
              >1</span
            >
          </button>
        </template>
        <button
          v-else
          type="button"
          :class="iconButton"
          :title="copy.exitPreview"
          :aria-label="copy.exitPreview"
          @click="music.exitPreview()"
        >
          <span class="i-ep-close" aria-hidden="true"></span>
        </button>
      </div>

      <div
        class="col-start-1 row-start-2 flex min-w-0 items-center gap-2 text-[11px] tabular-nums text-ink-muted xl:col-start-2"
      >
        <span>{{ timestamp(music.positionSeconds) }}</span>
        <input
          class="h-4 min-w-0 flex-1 cursor-pointer accent-brand disabled:cursor-not-allowed"
          type="range"
          min="0"
          :max="maxPosition || 1"
          step="any"
          :value="Math.min(music.positionSeconds, maxPosition)"
          :disabled="!maxPosition || music.previewPending"
          :aria-label="copy.progress"
          :aria-valuetext="seekValue"
          @input="seek"
        />
        <span>{{ timestamp(music.durationSeconds) }}</span>
      </div>

      <div
        class="col-start-2 row-start-2 flex shrink-0 items-center justify-end gap-1 sm:gap-2 xl:col-start-3 xl:row-span-2 xl:row-start-1"
      >
        <button
          type="button"
          :class="iconButton"
          :title="music.volume ? copy.mute : copy.unmute"
          :aria-label="music.volume ? copy.mute : copy.unmute"
          :aria-pressed="music.volume === 0"
          @click="music.toggleMute()"
        >
          <svg
            class="h-4 w-4"
            fill="none"
            stroke="currentColor"
            stroke-linecap="round"
            stroke-linejoin="round"
            stroke-width="1.8"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path d="m11 5-6 4H2v6h3l6 4z" />
            <path v-if="music.volume" d="M16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14" />
            <path v-else d="m16 9 6 6m0-6-6 6" />
          </svg>
        </button>
        <input
          class="h-4 w-12 cursor-pointer accent-accent sm:w-[4.5rem] xl:w-24"
          type="range"
          min="0"
          max="100"
          :value="Math.round(music.volume * 100)"
          :aria-label="copy.volume"
          @input="setVolume"
        />
        <button
          type="button"
          :class="iconButton"
          :aria-expanded="queueOpen"
          aria-haspopup="dialog"
          :aria-label="copy.queue"
          :title="copy.queue"
          @click="queueOpen = true"
        >
          <span class="i-ep-list" aria-hidden="true"></span>
        </button>
      </div>
    </div>

    <p v-if="errorMessage" role="status" class="mt-1.5 text-xs text-danger-ink">
      {{ errorMessage }}
    </p>

    <el-drawer
      v-model="queueOpen"
      :title="copy.queue"
      size="min(420px, 100vw)"
      append-to-body
      destroy-on-close
    >
      <div class="text-ink">
        <p
          v-if="!music.hasQueue"
          class="rounded-xl border border-dashed border-line bg-surface-muted p-5 text-center text-sm text-ink-muted"
        >
          {{ copy.emptyQueue }}
        </p>
        <template v-else>
          <p class="mb-3 text-xs font-semibold text-ink-muted">
            {{ copy.queueCount.replace('{count}', String(music.queue.length)) }}
          </p>
          <ol class="m-0 flex list-none flex-col gap-1 p-0">
            <li v-for="(entry, index) in music.queue" :key="entry.id">
              <button
                type="button"
                :aria-current="entry.id === music.state.trackId ? 'true' : undefined"
                class="flex w-full cursor-pointer items-center gap-3 rounded-lg border-none bg-transparent px-2.5 py-2 text-left hover:bg-accent-tint"
                :class="
                  entry.id === music.state.trackId ? 'bg-brand-tint text-brand-ink' : 'text-ink'
                "
                @click="music.playQueuedTrack(entry.id)"
              >
                <span
                  class="w-5 shrink-0 text-center text-xs tabular-nums text-ink-muted"
                  aria-hidden="true"
                  >{{ index + 1 }}</span
                >
                <span class="min-w-0 flex-1">
                  <span class="block truncate text-sm font-semibold">{{
                    entry.track
                      ? displayMusicTitle(entry.track)
                      : copy.queuedTrack.replace('{number}', String(index + 1))
                  }}</span>
                  <span v-if="entry.track" class="block truncate text-xs text-ink-muted">{{
                    entry.track.artist ?? copy.unknownArtist
                  }}</span>
                </span>
                <span
                  v-if="entry.id === music.state.trackId"
                  class="i-ep-headset shrink-0 text-brand-ink"
                  :title="copy.selectedTrack"
                  aria-hidden="true"
                ></span>
              </button>
            </li>
          </ol>
        </template>
      </div>
    </el-drawer>
    <TrackMetadataDialog
      :track="metadataOpen ? editingTrack : null"
      :busy="metadataBusy"
      :error="metadataError"
      @save="saveMetadata"
      @close="metadataOpen = false"
    />
    <LyricsPanel v-model="lyricsOpen" />
  </section>
</template>
