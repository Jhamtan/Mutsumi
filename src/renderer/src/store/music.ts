/**
 * Music store: owns the single `HTMLAudioElement`, the queue snapshot and the Bilibili
 * preview that temporarily replaces playback.
 *
 * The main process holds the persisted state; this store only mirrors it and reports actual
 * media events back. Everything is bound to a session snapshot, so replies and events from a
 * previous login are dropped instead of rendered. Local mutations are serialized through one
 * promise tail to keep a later command from being overwritten by an earlier reply, and the
 * media callbacks stay bound to the attachment they were installed for.
 */
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { defineStore } from 'pinia'
import { PLAYBACK_MODES } from '@common/music'
import { normalizeTitlePair } from '@common/music-normalize'
import type {
  BilibiliCandidateDTO,
  BilibiliPreviewDTO,
  LyricRequestResultDTO,
  LyricSaveInput,
  LyricSearchInput,
  LyricSearchSource,
  MusicApi,
  MusicMetadataDraft,
  MusicMetadataUpdateInput,
  MusicPlaylistDTO,
  MusicTrackDTO,
  PlaybackControlInput,
  PlaybackSnapshotDTO,
  PlaybackStateDTO,
  TrackLyricDTO
} from '@common/music'
import { useUserStore } from './user'
import type { RendererSessionSnapshot } from './user'

const PROGRESS_INTERVAL = 6_000
const SEEK_DELAY = 180
const VOLUME_DELAY = 300
const MAX_PREVIEW_AGE = 30 * 60_000
const MAX_QUEUE_SIZE = 1_000
const MAX_TRACK_CACHE = 2_000
const TRACK_BATCH_SIZE = 100
const EMPTY: PlaybackStateDTO = {
  playlistId: null,
  queueTrackIds: [],
  trackId: null,
  positionSeconds: 0,
  volume: 1,
  mode: 'sequential',
  revision: 0
}

type Current = () => boolean
const alwaysCurrent: Current = () => true

type Session = {
  identity: RendererSessionSnapshot
  api: MusicApi
  tail: Promise<void>
  pending: number
  requestedTracks: Set<number>
  unsubscribe?: () => void
  unsubscribeLyrics?: () => void
}

type Attachment = {
  session: Session
  kind: 'library' | 'preview'
  key: number | string
  url: string
  revision: number
  wantsPlay: boolean
  pendingPosition: number | null
  starting: boolean
  started: boolean
  ended: boolean
  lastSaved: number
  dispose: () => void
}

type Progress = Extract<PlaybackControlInput, { action: 'progress' }>

function finiteDuration(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function withCandidateMetadata(
  preview: BilibiliPreviewDTO,
  metadata: MusicMetadataDraft
): BilibiliPreviewDTO {
  const titles = normalizeTitlePair(
    metadata.originalTitle,
    metadata.translatedTitle,
    preview.candidate.originalTitle ?? preview.candidate.title
  )
  return {
    ...preview,
    candidate: {
      ...preview.candidate,
      title: titles.originalTitle,
      originalTitle: titles.originalTitle,
      translatedTitle: titles.translatedTitle,
      artist: metadata.artist,
      metadataSource: 'manual'
    }
  }
}

export const useMusicStore = defineStore('music', () => {
  const users = useUserStore()
  const playback = shallowRef<PlaybackSnapshotDTO | null>(null)
  const library = shallowRef(new Map<number, MusicTrackDTO>())
  const playlists = shallowRef<MusicPlaylistDTO[]>([])
  const preview = shallowRef<BilibiliPreviewDTO | null>(null)
  const previewPending = ref(false)
  const audible = ref(false)
  const playRequested = ref(false)
  const favoritePending = ref(false)
  const playbackError = ref<string | null>(null)
  const clock = ref(0)
  const measuredDuration = ref(0)
  const timelineDraft = ref<number | null>(null)
  const volume = ref(1)
  const lyrics = shallowRef<TrackLyricDTO | null>(null)
  const lyricTrackId = ref<number | null>(null)
  const lyricLoading = ref(false)
  const lyricSearching = ref(false)
  const lyricPending = ref(false)
  const lyricError = ref<string | null>(null)
  const lyricSearchPreserved = ref(false)

  // `enabled` follows the mounted shell, `epoch` marks a session lifetime, and `intent`
  // marks the newest user command. Comparing all three keeps a late reply from an older
  // command or a previous login from taking effect. `volumeDirty` stops a server snapshot
  // from snapping the slider back while the user is still dragging it.
  let enabled = false
  let epoch = 0
  let session: Session | undefined
  let audio: HTMLAudioElement | undefined
  let attachment: Attachment | undefined
  let intent = 0
  let seekVersion = 0
  let volumeVersion = 0
  let volumeDirty = false
  let previousVolume = 1
  let playlistVersion = 0
  let progressTimer: ReturnType<typeof setInterval> | undefined
  let seekTimer: ReturnType<typeof setTimeout> | undefined
  let volumeTimer: ReturnType<typeof setTimeout> | undefined
  let previewTimer: ReturnType<typeof setTimeout> | undefined
  let lyricVersion = 0
  let lyricPendingToken = 0

  const state = computed(() => playback.value?.state ?? EMPTY)
  const hasQueue = computed(() => state.value.queueTrackIds.length > 0)
  const queue = computed(() =>
    state.value.queueTrackIds.map((id) => ({ id, track: library.value.get(id) ?? null }))
  )
  const currentTrack = computed(() => library.value.get(state.value.trackId ?? -1) ?? null)
  const favorites = computed(() => playlists.value.find((item) => item.kind === 'favorites'))
  const isFavorite = computed(
    () => favorites.value?.trackIds.includes(state.value.trackId ?? -1) ?? false
  )
  const playing = computed(() => audible.value || playRequested.value)
  const durationSeconds = computed(
    () =>
      measuredDuration.value ||
      (preview.value
        ? finiteDuration(preview.value.candidate.durationSeconds)
        : finiteDuration(currentTrack.value?.durationSeconds))
  )
  const positionSeconds = computed(() => timelineDraft.value ?? clock.value)
  const error = computed(
    () =>
      playbackError.value ??
      (!preview.value && !previewPending.value ? playback.value?.mediaError : null) ??
      null
  )

  function isLive(scope: Session): boolean {
    return enabled && session === scope && users.matchesSession(scope.identity)
  }

  function activeSession(): Session | undefined {
    return session && isLive(session) ? session : undefined
  }

  function isAttached(item: Attachment): boolean {
    return isLive(item.session) && attachment === item && audio?.getAttribute('src') === item.url
  }

  function cancelProgress(): void {
    clearInterval(progressTimer)
    progressTimer = undefined
  }

  function cancelSeek(): void {
    seekVersion++
    clearTimeout(seekTimer)
    seekTimer = undefined
    timelineDraft.value = null
  }

  function silence(): void {
    if (attachment) attachment.wantsPlay = false
    cancelProgress()
    playRequested.value = false
    audible.value = false
    audio?.pause()
  }

  function detach(): void {
    const old = attachment
    attachment = undefined
    old?.dispose()
    silence()
    cancelSeek()
    measuredDuration.value = 0
    if (audio?.hasAttribute('src')) {
      audio.removeAttribute('src')
      audio.load()
    }
  }

  // Keep results from older local mutations behind the current command and ignore their push echoes.
  function serial<T>(scope: Session, fallback: T, run: () => Promise<T>): Promise<T> {
    scope.pending++
    const operation = scope.tail.then(() => (isLive(scope) ? run() : fallback))
    const result = operation
      .catch(() => fallback)
      .finally(() => {
        scope.pending--
      })
    scope.tail = result.then(() => undefined)
    return result
  }

  /** Caches track metadata for the current queue, trimming the oldest rows beyond the cap. */
  function rememberTracks(tracks: MusicTrackDTO[]): void {
    if (!activeSession() || !tracks.length) return
    const next = new Map(library.value)
    for (const track of tracks) {
      next.delete(track.id)
      next.set(track.id, track)
    }
    if (next.size > MAX_TRACK_CACHE) {
      const retained = new Set(state.value.queueTrackIds)
      for (const id of next.keys()) {
        if (next.size <= MAX_TRACK_CACHE) break
        if (id !== state.value.trackId && !retained.has(id)) next.delete(id)
      }
    }
    library.value = next
  }

  async function hydrateQueue(scope: Session): Promise<void> {
    const getTracks = scope.api.getTracks
    if (typeof getTracks !== 'function' || !isLive(scope)) return
    const ids = [...new Set([...state.value.queueTrackIds, state.value.trackId])].filter(
      (id): id is number => id !== null
    )
    const wanted = new Set(ids)
    for (const id of scope.requestedTracks) {
      if (!wanted.has(id)) scope.requestedTracks.delete(id)
    }
    const missing = ids.filter((id) => !library.value.has(id) && !scope.requestedTracks.has(id))
    for (const id of missing) scope.requestedTracks.add(id)
    for (let offset = 0; offset < missing.length && isLive(scope); offset += TRACK_BATCH_SIZE) {
      const currentIds = new Set(state.value.queueTrackIds)
      const batch = missing
        .slice(offset, offset + TRACK_BATCH_SIZE)
        .filter((id) => currentIds.has(id) || id === state.value.trackId)
      if (!batch.length) continue
      try {
        const result = await getTracks({ trackIds: batch })
        if (isLive(scope) && result.success && result.data) rememberTracks(result.data)
      } catch {
        // The rest of the queue remains usable. A later refresh can retry missing metadata.
      }
    }
  }

  function currentPosition(): number {
    if (!attachment || !audio) return clock.value
    return (
      attachment.pendingPosition ??
      (Number.isFinite(audio.currentTime) ? Math.max(0, audio.currentTime) : clock.value)
    )
  }

  function libraryProgress(): Progress | undefined {
    const item = attachment
    if (
      item?.kind !== 'library' ||
      !isAttached(item) ||
      !audible.value ||
      item.pendingPosition !== null
    )
      return undefined
    return { action: 'progress', positionSeconds: currentPosition(), revision: item.revision }
  }

  function report(item: Attachment, input: PlaybackControlInput): void {
    void serial(item.session, undefined, async () => {
      if (isAttached(item) && item.wantsPlay) await item.session.api.controlPlayback(input)
    })
  }

  function onPlaying(item: Attachment): void {
    if (!isAttached(item) || !item.wantsPlay || audio?.paused || item.pendingPosition !== null)
      return
    audible.value = true
    if (item.kind !== 'library' || item.started) return
    item.started = true
    report(item, { action: 'started', revision: item.revision })
    // Decoder events update the clock only. IPC is independent of timeupdate frequency.
    cancelProgress()
    progressTimer = setInterval(() => {
      if (
        !isAttached(item) ||
        !item.wantsPlay ||
        audio?.paused ||
        audio?.ended ||
        timelineDraft.value !== null
      )
        return
      const sample = libraryProgress()
      if (
        !sample ||
        item.session.pending ||
        Math.abs(sample.positionSeconds - item.lastSaved) < 0.5
      )
        return
      item.lastSaved = sample.positionSeconds
      report(item, sample)
    }, PROGRESS_INTERVAL)
  }

  function failMedia(item: Attachment): void {
    if (!isAttached(item)) return
    detach()
    playbackError.value =
      item.kind === 'preview' ? 'MUSIC_PREVIEW_UNAVAILABLE' : 'MUSIC_MEDIA_UNAVAILABLE'
    if (item.kind === 'library') {
      const version = intent
      void serial(item.session, false, async () => {
        if (version !== intent) return false
        return send(item.session, { action: 'pause' }, { render: false, reportError: false })
      })
    }
  }

  function startAttached(item: Attachment): void {
    const element = audio
    if (!element || !isAttached(item)) return
    if (item.pendingPosition !== null) {
      if (element.readyState < 1) return
      try {
        const duration = finiteDuration(element.duration)
        element.currentTime = duration
          ? Math.min(item.pendingPosition, duration)
          : item.pendingPosition
        clock.value = element.currentTime
        item.lastSaved = clock.value
        item.pendingPosition = null
      } catch {
        failMedia(item)
        return
      }
    }
    if (!item.wantsPlay || item.starting) return
    if (!element.paused) {
      if (audible.value) onPlaying(item)
      return
    }
    item.starting = true
    void Promise.resolve()
      .then(() => {
        if (isAttached(item) && item.wantsPlay) return element.play()
        return undefined
      })
      .then(
        () => {
          item.starting = false
          if (isAttached(item) && item.wantsPlay) onPlaying(item)
          else if (!attachment?.wantsPlay) element.pause()
        },
        () => {
          item.starting = false
          if (item.wantsPlay) failMedia(item)
        }
      )
  }

  function attach(
    scope: Session,
    kind: Attachment['kind'],
    key: Attachment['key'],
    url: string,
    revision: number,
    at: number,
    wantsPlay: boolean,
    reposition: boolean
  ): void {
    if (!isLive(scope)) return
    const old = attachment
    const sameSource = old?.kind === kind && old.key === key && old.url === url
    if (sameSource && old.revision === revision && old.wantsPlay === wantsPlay && !reposition)
      return
    if (!sameSource) detach()
    else {
      old.dispose()
      cancelProgress()
    }
    const element = audio ?? (audio = new Audio())
    element.preload = 'metadata'
    element.volume = volume.value
    const pendingPosition = !sameSource || reposition ? at : old.pendingPosition
    if (pendingPosition !== null) clock.value = pendingPosition
    const item: Attachment = {
      session: scope,
      kind,
      key,
      url,
      revision,
      wantsPlay,
      pendingPosition,
      starting: false,
      started: false,
      ended: false,
      lastSaved: at,
      dispose: () => undefined
    }
    // Bind callbacks to the media and revision they were installed for, not a mutable global URL.
    const events = {
      loadedmetadata: () => {
        if (!isAttached(item)) return
        measuredDuration.value = finiteDuration(element.duration)
        startAttached(item)
      },
      durationchange: () => {
        if (isAttached(item)) measuredDuration.value = finiteDuration(element.duration)
      },
      timeupdate: () => {
        if (isAttached(item) && item.pendingPosition === null) clock.value = currentPosition()
      },
      playing: () => onPlaying(item),
      ended: () => {
        if (
          !isAttached(item) ||
          !item.wantsPlay ||
          item.ended ||
          !element.ended ||
          timelineDraft.value !== null
        )
          return
        item.ended = true
        cancelProgress()
        audible.value = false
        playRequested.value = false
        if (item.kind === 'preview') {
          item.wantsPlay = false
          return
        }
        const version = intent
        void serial(scope, false, async () => {
          if (!isAttached(item) || version !== intent) return false
          return send(
            scope,
            { action: 'ended', revision: item.revision },
            { play: true, seek: true, current: () => version === intent }
          )
        })
      },
      error: () => failMedia(item)
    }
    attachment = item
    for (const [name, listener] of Object.entries(events)) element.addEventListener(name, listener)
    item.dispose = () => {
      for (const [name, listener] of Object.entries(events))
        element.removeEventListener(name, listener)
    }
    playRequested.value = wantsPlay
    if (!wantsPlay) {
      audible.value = false
      element.pause()
    }
    if (!sameSource) element.src = url
    startAttached(item)
  }

  function renderLibrary(
    scope: Session,
    value: PlaybackSnapshotDTO,
    play: boolean,
    seek: boolean
  ): void {
    if (preview.value || previewPending.value) return
    const { state: next, media, mediaError } = value
    if (!media || mediaError || next.trackId === null) {
      detach()
      clock.value = next.positionSeconds
      return
    }
    attach(
      scope,
      'library',
      next.trackId,
      media.url,
      next.revision,
      next.positionSeconds,
      play && value.isPlaying,
      seek
    )
  }

  /**
   * Applies a snapshot unless a newer revision is already shown.
   *
   * `render` decides whether the media element follows it. A track change always
   * repositions, but a same-track snapshot only seeks when the caller asked for it, so a
   * progress echo cannot yank the playhead away from the listener.
   */
  function accept(
    scope: Session,
    value: PlaybackSnapshotDTO,
    render: boolean,
    play: boolean,
    seek: boolean
  ): void {
    if (!isLive(scope) || value.state.revision < state.value.revision) return
    const moved = value.state.revision !== state.value.revision
    playback.value = value
    if (!volumeDirty) {
      volume.value = value.state.volume
      if (volume.value > 0) previousVolume = volume.value
      if (audio) audio.volume = volume.value
    }
    if (render) renderLibrary(scope, value, play, seek && moved)
    void hydrateQueue(scope)
  }

  type ControlOptions = {
    render?: boolean
    play?: boolean
    seek?: boolean
    current?: Current
    reportError?: boolean
  }
  async function send(
    scope: Session,
    input: PlaybackControlInput,
    options: ControlOptions = {}
  ): Promise<boolean> {
    const result = await scope.api.controlPlayback(input).catch(() => undefined)
    if (!isLive(scope)) return false
    const current = options.current?.() ?? true
    if (!result?.success || !result.data) {
      if (current && options.reportError !== false)
        playbackError.value = result?.code ?? 'MUSIC_REQUEST_FAILED'
      return false
    }
    accept(
      scope,
      result.data,
      current && options.render !== false,
      options.play ?? attachment?.wantsPlay ?? false,
      options.seek ?? false
    )
    return current
  }

  async function refreshPlaylists(): Promise<void> {
    const scope = activeSession()
    if (!scope || typeof scope.api.listPlaylists !== 'function') return
    const version = ++playlistVersion
    const result = await scope.api.listPlaylists().catch(() => undefined)
    if (isLive(scope) && version === playlistVersion && result?.success && result.data)
      playlists.value = result.data
  }

  async function refreshPlayback(): Promise<void> {
    const scope = activeSession()
    if (!scope) return
    const version = intent
    await serial(scope, undefined, async () => {
      const result = await scope.api.getPlayback().catch(() => undefined)
      if (!isLive(scope)) return
      if (result?.success && result.data) {
        scope.requestedTracks.clear()
        const playingLibrary = attachment?.kind === 'library' && attachment.wantsPlay
        accept(scope, result.data, version === intent, playingLibrary, false)
      } else if (version === intent) playbackError.value = result?.code ?? 'MUSIC_REQUEST_FAILED'
    })
  }

  /** Drops every lyric view and invalidates in-flight reads, replies and events. */
  function resetLyrics(): void {
    lyricVersion++
    lyricPendingToken++
    lyrics.value = null
    lyricTrackId.value = null
    lyricLoading.value = false
    lyricSearching.value = false
    lyricPending.value = false
    lyricError.value = null
    lyricSearchPreserved.value = false
  }

  function lyricLoadCurrent(scope: Session, trackId: number, version: number): boolean {
    return (
      isLive(scope) &&
      lyricVersion === version &&
      state.value.trackId === trackId &&
      lyricTrackId.value === trackId
    )
  }

  function applyRequestedLyric(trackId: number, result: LyricRequestResultDTO): void {
    if (result.lyric && result.lyric.trackId === trackId) {
      lyrics.value = result.lyric
      lyricTrackId.value = result.lyric.trackId
    }
    const row = lyrics.value
    // A terminal row pushed by the main process must not be flipped back to searching.
    const settled =
      row?.status === 'matched' ||
      row?.status === 'instrumental' ||
      isFutureRetry(row?.retryAfter ?? null)
    lyricSearching.value = result.searching && !settled
  }

  function isFutureRetry(value: string | null): boolean {
    if (!value) return false
    const time = Date.parse(value)
    return Number.isFinite(time) && time > Date.now()
  }

  /**
   * Reads the cached lyric first so text paints before the background request round-trip.
   * `reset` is used for track changes: old lyrics must disappear before the new title is shown.
   */
  async function loadLyrics(scope: Session, trackId: number | null, reset: boolean): Promise<void> {
    const version = ++lyricVersion
    if (reset) {
      lyrics.value = null
      lyricPendingToken++
      lyricPending.value = false
    }
    lyricTrackId.value = trackId
    lyricError.value = null
    lyricSearching.value = false
    lyricSearchPreserved.value = false
    if (trackId === null) {
      lyricLoading.value = false
      return
    }
    lyricLoading.value = true
    const current = (): boolean => lyricLoadCurrent(scope, trackId, version)
    let cacheError: string | null = null
    try {
      if (typeof scope.api.getLyrics === 'function') {
        const cached = await scope.api.getLyrics({ trackId }).catch(() => undefined)
        if (!current()) return
        if (cached?.success && cached.data && cached.data.trackId === trackId) {
          lyrics.value = cached.data
        } else if (!cached?.success) {
          cacheError = cached?.code ?? 'MUSIC_REQUEST_FAILED'
        }
      }
      if (typeof scope.api.requestLyrics === 'function') {
        const requested = await scope.api.requestLyrics({ trackId }).catch(() => undefined)
        if (!current()) return
        if (requested?.success && requested.data) {
          applyRequestedLyric(trackId, requested.data)
        } else if (!lyrics.value) {
          lyricError.value = requested?.code ?? cacheError ?? 'MUSIC_REQUEST_FAILED'
        }
      } else if (!lyrics.value && cacheError) {
        lyricError.value = cacheError
      }
    } finally {
      if (current()) lyricLoading.value = false
    }
  }

  function acceptLyric(scope: Session, value: TrackLyricDTO): void {
    if (!isLive(scope) || value.trackId !== state.value.trackId) return
    lyrics.value = value
    lyricTrackId.value = value.trackId
    if (
      value.status === 'matched' ||
      value.status === 'instrumental' ||
      isFutureRetry(value.retryAfter)
    ) {
      lyricSearching.value = false
    }
    if (value.status === 'matched' || value.status === 'instrumental') {
      lyricError.value = null
      lyricSearchPreserved.value = false
    }
  }

  function beginLyricOperation(trackId: number): number | null {
    if (
      preview.value ||
      previewPending.value ||
      lyricPending.value ||
      state.value.trackId !== trackId
    )
      return null
    // A newer explicit operation supersedes any in-flight cache/request round-trip.
    lyricVersion++
    lyricLoading.value = false
    // A forced lookup supersedes the background job, so its spinner must stop here too.
    lyricSearching.value = false
    const token = ++lyricPendingToken
    lyricPending.value = true
    lyricError.value = null
    lyricSearchPreserved.value = false
    return token
  }

  function lyricOperationCurrent(scope: Session, trackId: number, token: number): boolean {
    return isLive(scope) && state.value.trackId === trackId && lyricPendingToken === token
  }

  function isUsableLyric(value: TrackLyricDTO | null): boolean {
    return (
      value !== null &&
      (value.source === 'manual' || value.status === 'matched' || value.status === 'instrumental')
    )
  }

  /** Re-reads the cache and asks the main process to retry automatic lyrics for the current track. */
  async function refreshLyrics(): Promise<boolean> {
    const scope = activeSession()
    const trackId = state.value.trackId
    if (!scope || trackId === null || preview.value || previewPending.value || lyricPending.value)
      return false
    await loadLyrics(scope, trackId, false)
    return true
  }

  async function searchLyrics(input: {
    source?: LyricSearchSource
    title?: string
    artist?: string
  }): Promise<boolean> {
    const scope = activeSession()
    const trackId = state.value.trackId
    if (
      !scope ||
      trackId === null ||
      preview.value ||
      previewPending.value ||
      lyricPending.value ||
      typeof scope.api.searchLyrics !== 'function'
    )
      return false
    const token = beginLyricOperation(trackId)
    if (token === null) return false
    try {
      const payload: LyricSearchInput = { trackId }
      if (input.source) payload.source = input.source
      const title = input.title?.trim()
      if (title) payload.title = title
      const artist = input.artist?.trim()
      if (artist) payload.artist = artist
      const result = await scope.api.searchLyrics(payload).catch(() => undefined)
      if (!lyricOperationCurrent(scope, trackId, token)) return false
      if (!result?.success || !result.data) {
        lyricError.value = result?.code ?? 'MUSIC_REQUEST_FAILED'
        // A transport failure never clears existing lyrics, so tell the panel they survived.
        lyricSearchPreserved.value = isUsableLyric(lyrics.value)
        return false
      }
      const data = result.data
      if (data.lyric) {
        lyrics.value = data.lyric
        lyricTrackId.value = data.lyric.trackId
      } else if (!data.preserved) {
        lyrics.value = null
      }
      lyricSearching.value = false
      // A preserved failure still tells the user the new lookup failed and kept old lyrics.
      lyricSearchPreserved.value = data.preserved
      lyricError.value =
        data.outcome === 'error' ? (data.errorCode ?? 'MUSIC_REQUEST_FAILED') : null
      return true
    } finally {
      if (lyricPendingToken === token && isLive(scope)) lyricPending.value = false
    }
  }

  async function saveLyrics(input: {
    lrcText: string
    translatedLrcText?: string | null
  }): Promise<boolean> {
    const scope = activeSession()
    const trackId = state.value.trackId
    if (
      !scope ||
      trackId === null ||
      preview.value ||
      previewPending.value ||
      lyricPending.value ||
      typeof scope.api.saveLyrics !== 'function'
    )
      return false
    const lrcText = input.lrcText.trim()
    if (!lrcText) {
      lyricError.value = 'MUSIC_LYRIC_INVALID'
      return false
    }
    const token = beginLyricOperation(trackId)
    if (token === null) return false
    try {
      const payload: LyricSaveInput = { trackId, lrcText }
      if (input.translatedLrcText !== undefined) {
        payload.translatedLrcText = input.translatedLrcText?.trim() || null
      }
      const result = await scope.api.saveLyrics(payload).catch(() => undefined)
      if (!lyricOperationCurrent(scope, trackId, token)) return false
      if (!result?.success || !result.data) {
        lyricError.value = result?.code ?? 'MUSIC_REQUEST_FAILED'
        return false
      }
      lyrics.value = result.data
      lyricTrackId.value = result.data.trackId
      lyricSearching.value = false
      lyricError.value = null
      lyricSearchPreserved.value = false
      return true
    } finally {
      if (lyricPendingToken === token && isLive(scope)) lyricPending.value = false
    }
  }

  async function markLyricsInstrumental(): Promise<boolean> {
    const scope = activeSession()
    const trackId = state.value.trackId
    if (
      !scope ||
      trackId === null ||
      preview.value ||
      previewPending.value ||
      lyricPending.value ||
      typeof scope.api.markLyricsInstrumental !== 'function'
    )
      return false
    const token = beginLyricOperation(trackId)
    if (token === null) return false
    try {
      const result = await scope.api.markLyricsInstrumental({ trackId }).catch(() => undefined)
      if (!lyricOperationCurrent(scope, trackId, token)) return false
      if (!result?.success || !result.data) {
        lyricError.value = result?.code ?? 'MUSIC_REQUEST_FAILED'
        return false
      }
      lyrics.value = result.data
      lyricTrackId.value = result.data.trackId
      lyricSearching.value = false
      lyricError.value = null
      lyricSearchPreserved.value = false
      return true
    } finally {
      if (lyricPendingToken === token && isLive(scope)) lyricPending.value = false
    }
  }

  function startSession(): void {
    const identity = users.captureSession()
    const api = typeof window === 'undefined' ? undefined : window.api?.music
    if (
      !enabled ||
      session ||
      !api ||
      typeof api.getPlayback !== 'function' ||
      typeof api.controlPlayback !== 'function' ||
      identity.userId === null ||
      !users.matchesSession(identity)
    )
      return
    const scope: Session = {
      identity,
      api,
      tail: Promise.resolve(),
      pending: 0,
      requestedTracks: new Set()
    }
    session = scope
    scope.unsubscribe = api.onPlaybackChanged?.((value) => {
      if (!isLive(scope) || scope.pending) return
      const playingLibrary = attachment?.kind === 'library' && attachment.wantsPlay
      accept(scope, value, true, playingLibrary, true)
    })
    scope.unsubscribeLyrics =
      typeof api.onLyricsChanged === 'function'
        ? api.onLyricsChanged((value) => acceptLyric(scope, value))
        : undefined
    void refreshPlayback()
    void refreshPlaylists()
  }

  function dropSession(): void {
    const old = session
    session = undefined
    epoch++
    intent++
    old?.unsubscribe?.()
    old?.unsubscribeLyrics?.()
    clearTimeout(previewTimer)
    clearTimeout(volumeTimer)
    previewTimer = undefined
    volumeTimer = undefined
    volumeDirty = false
    previousVolume = 1
    detach()
    playback.value = null
    library.value = new Map()
    playlists.value = []
    preview.value = null
    previewPending.value = false
    favoritePending.value = false
    playbackError.value = null
    volume.value = 1
    clock.value = 0
    resetLyrics()
  }

  function connect(): void {
    enabled = true
    startSession()
  }

  function disconnect(): void {
    const scope = activeSession()
    const sample = libraryProgress()
    const needsPause = playing.value || playback.value?.isPlaying || !!scope?.pending
    enabled = false
    dropSession()
    // Send while leaving the same authenticated document; do not queue a closure that can run in a new login.
    if (scope && users.matchesSession(scope.identity) && needsPause) {
      if (sample) void scope.api.controlPlayback(sample).catch(() => undefined)
      void scope.api.controlPlayback({ action: 'pause' }).catch(() => undefined)
    }
  }

  watch(
    [
      () => users.sessionRevision,
      () => users.currentUser?.id,
      () => users.authenticationPending,
      () => users.logoutPending
    ],
    () => {
      dropSession()
      const version = epoch
      // The user store updates several refs synchronously; subscribe only to the settled identity.
      queueMicrotask(() => {
        if (version === epoch) startSession()
      })
    },
    { flush: 'sync' }
  )
  // The panel is bound to the persisted library track, so a preview never changes these rows.
  watch(
    () => state.value.trackId,
    (trackId) => {
      const scope = activeSession()
      if (!scope) {
        if (!session) resetLyrics()
        return
      }
      void loadLyrics(scope, trackId, true)
    },
    { flush: 'sync' }
  )
  onScopeDispose(disconnect)

  function clearPreview(): void {
    clearTimeout(previewTimer)
    previewTimer = undefined
    if (attachment?.kind === 'preview') detach()
    preview.value = null
    previewPending.value = false
  }

  function exitPreview(): void {
    if (!preview.value && !previewPending.value) return
    intent++
    playbackError.value = null
    clearPreview()
    const scope = activeSession()
    if (scope && playback.value) renderLibrary(scope, playback.value, false, false)
  }

  async function saveAndPause(
    scope: Session,
    sample: Progress | undefined,
    current: Current
  ): Promise<boolean> {
    if (sample && sample.revision === state.value.revision && playback.value?.isPlaying) {
      await send(scope, sample, { render: false, reportError: false })
    }
    return isLive(scope) && current() && send(scope, { action: 'pause' }, { play: false, current })
  }

  async function playPreview(
    candidate: BilibiliCandidateDTO,
    isCurrent: Current = alwaysCurrent,
    metadata?: MusicMetadataDraft
  ): Promise<BilibiliPreviewDTO | null> {
    const scope = activeSession()
    if (!scope || !isCurrent()) return null
    const version = ++intent
    const current = (): boolean => isLive(scope) && version === intent && isCurrent()
    const sample = libraryProgress()
    clearPreview()
    detach()
    previewPending.value = true
    playbackError.value = null
    try {
      const paused = await serial(
        scope,
        false,
        async () => current() && saveAndPause(scope, sample, current)
      )
      if (!paused || !current()) return null
      const input =
        candidate.page === null
          ? { bvid: candidate.bvid }
          : { bvid: candidate.bvid, page: candidate.page }
      const result = await scope.api.previewBilibili(input)
      if (!current()) return null
      if (!result.success || !result.data) {
        playbackError.value = result.code ?? 'MUSIC_PREVIEW_UNAVAILABLE'
        return null
      }
      const remainingMs = Date.parse(result.data.expiresAt) - Date.now()
      if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
        playbackError.value = 'MUSIC_PREVIEW_EXPIRED'
        return null
      }
      const item = metadata ? withCandidateMetadata(result.data, metadata) : result.data
      preview.value = item
      previewPending.value = false
      attach(scope, 'preview', item.previewId, item.media.url, 0, 0, true, false)
      previewTimer = setTimeout(
        () => {
          if (isLive(scope) && preview.value?.previewId === item.previewId) {
            exitPreview()
            playbackError.value = 'MUSIC_PREVIEW_EXPIRED'
          }
        },
        Math.min(MAX_PREVIEW_AGE, remainingMs)
      )
      return item
    } catch {
      if (current()) playbackError.value = 'MUSIC_PREVIEW_UNAVAILABLE'
      return null
    } finally {
      if (isLive(scope) && version === intent && previewPending.value) {
        previewPending.value = false
        if (playback.value) renderLibrary(scope, playback.value, false, false)
      }
    }
  }

  async function transport(
    action: PlaybackControlInput,
    wantsPlay: boolean,
    rewind = false
  ): Promise<boolean> {
    const scope = activeSession()
    if (!scope) return false
    const version = ++intent
    const sample = libraryProgress()
    const current = (): boolean => version === intent
    clearPreview()
    cancelSeek()
    silence()
    playbackError.value = null
    playRequested.value = wantsPlay
    const result = await serial(scope, false, async () => {
      if (!current()) return false
      if (action.action === 'pause') return saveAndPause(scope, sample, current)
      if (action.action === 'previous' && sample && sample.revision === state.value.revision) {
        await send(scope, sample, { render: false, reportError: false })
        if (!isLive(scope) || !current()) return false
      }
      return send(scope, action, { play: wantsPlay, seek: rewind, current })
    })
    if (isLive(scope) && current() && !result) playRequested.value = false
    return result
  }

  async function playTracks(
    tracks: MusicTrackDTO[],
    startTrackId?: number,
    playlistId?: number,
    isCurrent: Current = alwaysCurrent
  ): Promise<boolean> {
    const scope = activeSession()
    const ids = [...new Set(tracks.map(({ id }) => id))].slice(0, MAX_QUEUE_SIZE)
    if (!scope || !isCurrent() || (!ids.length && playlistId === undefined)) return false
    rememberTracks(tracks)
    const version = ++intent
    const current = (): boolean => version === intent && isCurrent()
    clearPreview()
    cancelSeek()
    silence()
    playbackError.value = null
    playRequested.value = true
    const result = await serial(scope, false, async () => {
      if (!current()) return false
      if (playlistId === undefined) {
        const queued = await send(
          scope,
          { action: 'queue', trackIds: ids, startTrackId },
          { render: false, current }
        )
        if (!queued || !current()) return false
      }
      const played = await send(
        scope,
        {
          action: 'play',
          ...(playlistId === undefined ? {} : { playlistId, trackId: startTrackId })
        },
        { play: true, seek: true, current }
      )
      if (
        !played &&
        isLive(scope) &&
        version === intent &&
        !isCurrent() &&
        playback.value?.isPlaying
      ) {
        await send(scope, { action: 'pause' }, { play: false, current: () => version === intent })
      }
      return played
    })
    if (!result && isLive(scope) && version === intent) playRequested.value = false
    return result
  }

  function togglePlayback(): Promise<boolean> {
    const scope = activeSession()
    if (!scope || previewPending.value) return Promise.resolve(false)
    if (preview.value) {
      const item = preview.value
      const next = !playing.value
      playbackError.value = null
      const from = next && audio?.ended ? 0 : currentPosition()
      attach(scope, 'preview', item.previewId, item.media.url, 0, from, next, !!audio?.ended)
      return Promise.resolve(true)
    }
    return transport(playing.value ? { action: 'pause' } : { action: 'play' }, !playing.value)
  }

  function playQueuedTrack(id: number): Promise<boolean> {
    return state.value.queueTrackIds.includes(id)
      ? transport({ action: 'play', trackId: id }, true, true)
      : Promise.resolve(false)
  }

  function previous(): Promise<boolean> {
    return transport({ action: 'previous' }, playing.value && !preview.value, true)
  }

  function next(): Promise<boolean> {
    return transport({ action: 'next' }, playing.value && !preview.value, true)
  }

  function seek(seconds: number): void {
    const item = attachment
    if (!item || !isAttached(item) || !Number.isFinite(seconds)) return
    const duration = durationSeconds.value
    const target = Math.max(0, duration ? Math.min(seconds, duration) : seconds)
    const version = ++seekVersion
    const command = intent
    // A seek can replace the attachment's revision without changing the track being dragged.
    const targetAttachment = (): Attachment | undefined => {
      const latest = attachment
      if (
        latest &&
        isAttached(latest) &&
        latest.session === item.session &&
        latest.kind === item.kind &&
        latest.key === item.key &&
        seekVersion === version &&
        intent === command
      )
        return latest
      return undefined
    }
    clearTimeout(seekTimer)
    timelineDraft.value = target
    seekTimer = setTimeout(() => {
      seekTimer = undefined
      const latest = targetAttachment()
      if (!latest) {
        if (version === seekVersion) timelineDraft.value = null
        return
      }
      if (latest.kind === 'preview') {
        latest.pendingPosition = target
        startAttached(latest)
        timelineDraft.value = null
        return
      }
      void serial(item.session, false, async () => {
        const current = targetAttachment()
        if (!current) return false
        return send(
          item.session,
          { action: 'seek', positionSeconds: target },
          { seek: true, play: current.wantsPlay, current: () => !!targetAttachment() }
        )
      }).finally(() => {
        if (isLive(item.session) && version === seekVersion) timelineDraft.value = null
      })
    }, SEEK_DELAY)
  }

  function setVolume(nextVolume: number): void {
    const scope = activeSession()
    if (!scope || !Number.isFinite(nextVolume)) return
    const target = Math.max(0, Math.min(1, nextVolume))
    if (target > 0) previousVolume = target
    volume.value = target
    if (audio) audio.volume = target
    const version = ++volumeVersion
    volumeDirty = true
    clearTimeout(volumeTimer)
    volumeTimer = setTimeout(() => {
      volumeTimer = undefined
      void serial(scope, false, async () => {
        if (version !== volumeVersion) return false
        const result = await send(
          scope,
          { action: 'volume', volume: target },
          { render: false, current: () => version === volumeVersion }
        )
        if (isLive(scope) && version === volumeVersion) {
          volumeDirty = false
          volume.value = state.value.volume
          if (audio) audio.volume = volume.value
        }
        return result
      })
    }, VOLUME_DELAY)
  }

  function toggleMute(): void {
    setVolume(volume.value === 0 ? previousVolume : 0)
  }

  function nextMode(): Promise<boolean> {
    const scope = activeSession()
    if (!scope) return Promise.resolve(false)
    return serial(scope, false, async () => {
      const mode =
        PLAYBACK_MODES[(PLAYBACK_MODES.indexOf(state.value.mode) + 1) % PLAYBACK_MODES.length]
      return send(scope, { action: 'mode', mode }, { render: false })
    })
  }

  async function toggleFavorite(): Promise<boolean> {
    const scope = activeSession()
    const id = state.value.trackId
    if (!scope || id === null || preview.value || previewPending.value || favoritePending.value)
      return false
    favoritePending.value = true
    try {
      if (!favorites.value) await refreshPlaylists()
      const list = favorites.value
      if (!list || !isLive(scope)) return false
      const input = { playlistId: list.id, trackIds: [id] }
      const result = await (list.trackIds.includes(id)
        ? scope.api.removeFromPlaylist(input)
        : scope.api.addToPlaylist(input))
      if (!isLive(scope)) return false
      if (!result.success || !result.data) {
        playbackError.value = result.code ?? 'MUSIC_REQUEST_FAILED'
        return false
      }
      playlistVersion++
      playlists.value = playlists.value.map((entry) =>
        entry.id === list.id ? result.data! : entry
      )
      return true
    } catch {
      if (isLive(scope)) playbackError.value = 'MUSIC_REQUEST_FAILED'
      return false
    } finally {
      if (isLive(scope)) favoritePending.value = false
    }
  }

  async function openSource(): Promise<boolean> {
    const scope = activeSession()
    if (!scope) return false
    const candidate = preview.value?.candidate
    const track = currentTrack.value
    if (!candidate && track?.source !== 'bilibili') return false
    const input = candidate
      ? { bvid: candidate.bvid, ...(candidate.page === null ? {} : { page: candidate.page }) }
      : { trackId: track!.id }
    const result = await scope.api.openBilibiliSource(input).catch(() => undefined)
    if (!isLive(scope)) return false
    if (!result?.success) playbackError.value = result?.code ?? 'MUSIC_OPEN_SOURCE_FAILED'
    return !!result?.success
  }

  /** Saves manual metadata for a library row and updates every cached copy used by the player. */
  async function updateMetadata(input: MusicMetadataUpdateInput): Promise<MusicTrackDTO | null> {
    const scope = activeSession()
    if (!scope || typeof scope.api.updateMetadata !== 'function') return null
    const result = await serial<MusicTrackDTO | null>(scope, null, async () => {
      const response = await scope.api.updateMetadata(input)
      if (!isLive(scope) || !response.success || !response.data) return null
      rememberTracks([response.data])
      return response.data
    })
    return result
  }

  return {
    state,
    hasQueue,
    queue,
    playlists,
    preview,
    previewPending,
    currentTrack,
    favorites,
    isFavorite,
    favoritePending,
    playing,
    durationSeconds,
    positionSeconds,
    volume,
    error,
    lyrics,
    lyricTrackId,
    lyricLoading,
    lyricSearching,
    lyricPending,
    lyricError,
    lyricSearchPreserved,
    connect,
    disconnect,
    refreshPlaylists,
    refreshPlayback,
    rememberTracks,
    playTracks,
    playPreview,
    exitPreview,
    togglePlayback,
    playQueuedTrack,
    previous,
    next,
    seek,
    nextMode,
    setVolume,
    toggleMute,
    toggleFavorite,
    openSource,
    updateMetadata,
    refreshLyrics,
    searchLyrics,
    saveLyrics,
    markLyricsInstrumental
  }
})
