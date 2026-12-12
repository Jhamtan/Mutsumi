/**
 * Playback state machine.
 *
 * The persisted row holds the queue, current track, position, volume and mode. Live
 * playback (whether audio is actually running, and which media lease belongs to it) is
 * kept in memory per window, because it dies with the session that owns it. Every
 * renderer report carries the revision it was reacting to, so a late `progress` or
 * `ended` event cannot move a newer track or a resumed position.
 */
import { randomInt } from 'node:crypto'
import type {
  MusicMediaDTO,
  PlaybackControlInput,
  PlaybackSnapshotDTO,
  PlaybackStateDTO
} from '../../common/music'
import { MusicPlaybackState } from '../database/models/music.model'
import type { MusicTrack } from '../database/models/music.model'
import { AppError } from '../errors'
import type { MusicContext, MusicFiles } from './files'
import type { MusicLibrary } from './library'
import type { MusicMedia } from './media'

interface Runtime {
  context: MusicContext
  revision: number
  isPlaying: boolean
  counted: boolean
  media: MusicMediaDTO | null
  mediaError: string | null
}

function defaults(): PlaybackStateDTO {
  return {
    playlistId: null,
    queueTrackIds: [],
    trackId: null,
    positionSeconds: 0,
    volume: 1,
    mode: 'sequential',
    revision: 0
  }
}

function toState(row: MusicPlaybackState | null): PlaybackStateDTO {
  if (!row) return defaults()
  const { playlistId, queueTrackIds, trackId, positionSeconds, volume, mode, revision } = row
  return { playlistId, queueTrackIds, trackId, positionSeconds, volume, mode, revision }
}

/**
 * Resolves the next track for a transport action or a natural end.
 *
 * Repeat-one applies only to `ended`, so an explicit next/previous still moves; shuffle
 * picks from the queue without ever returning the current track when another exists.
 */
export function adjacentTrack(
  state: PlaybackStateDTO,
  direction: 'previous' | 'next' | 'ended'
): number | null {
  const { queueTrackIds: queue, mode, trackId } = state
  const i = trackId === null ? -1 : queue.indexOf(trackId)
  if (!queue.length) return null
  if (direction === 'ended' && mode === 'repeat-one' && i >= 0) return queue[i]
  if (mode === 'shuffle') {
    if (queue.length === 1) return queue[0]
    if (i < 0) return queue[randomInt(queue.length)]
    // Pick among the other entries and shift past the current index to avoid a self-repeat.
    const random = randomInt(queue.length - 1)
    return queue[random >= i ? random + 1 : random]
  }
  if (direction === 'previous')
    return queue[i - 1] ?? (mode === 'repeat-all' ? queue[queue.length - 1] : queue[0])
  return queue[i + 1] ?? (mode === 'repeat-all' ? queue[0] : null)
}

/** Persist resume data, but keep live playback and media leases tied to the current window session. */
export class MusicPlayback {
  private readonly active = new WeakMap<object, Runtime>()
  private readonly pending = new WeakMap<object, Promise<void>>()

  constructor(
    private readonly library: MusicLibrary,
    private readonly files: Pick<MusicFiles, 'checkTrack' | 'resolveTrack'>,
    private readonly media: MusicMedia
  ) {}

  // SQLite serializes writers, not IPC arrival order or the in-memory update after COMMIT.
  private runInOrder<T>(context: MusicContext, run: () => Promise<T>): Promise<T> {
    const previous = this.pending.get(context.owner) ?? Promise.resolve()
    const result = previous.then(() => {
      context.guard()
      return run()
    })
    this.pending.set(
      context.owner,
      result.then(
        () => undefined,
        () => undefined
      )
    )
    return result
  }

  get(context: MusicContext): Promise<PlaybackSnapshotDTO> {
    return this.runInOrder(context, () => this.readSnapshot(context))
  }

  control(context: MusicContext, input: PlaybackControlInput): Promise<PlaybackSnapshotDTO> {
    return this.runInOrder(context, () => this.applyControl(context, input))
  }

  private runtime(context: MusicContext, revision: number): Runtime | undefined {
    const activity = this.active.get(context.owner)
    if (activity?.context.userId !== context.userId || activity.revision !== revision)
      return undefined
    try {
      activity.context.guard()
      return activity
    } catch {
      this.active.delete(context.owner)
      return undefined
    }
  }

  private snapshot(
    context: MusicContext,
    state: PlaybackStateDTO,
    track: MusicTrack | null,
    activity?: Runtime,
    mediaError: string | null = activity?.mediaError ?? null
  ): PlaybackSnapshotDTO {
    context.guard()
    let media = activity?.media ?? null
    if (track && !mediaError && (!media || !this.media.isLive(media))) {
      media = this.media.issue(track.mimeType, context.guard, () =>
        this.files.resolveTrack(context.userId, track.id)
      )
    } else if (!track || mediaError) {
      media = null
    }
    const runtime: Runtime = {
      context,
      revision: state.revision,
      isPlaying: !!activity?.isPlaying && !!media,
      counted: !!activity?.counted,
      media,
      mediaError
    }
    this.active.set(context.owner, runtime)
    return { state, isPlaying: runtime.isPlaying, media, mediaError }
  }

  private async readSnapshot(context: MusicContext): Promise<PlaybackSnapshotDTO> {
    const data = await this.library.read(async (transaction) => {
      const state = toState(await MusicPlaybackState.findByPk(context.userId, { transaction }))
      const track = state.trackId
        ? await this.library.requireTrack(context.userId, state.trackId, transaction)
        : null
      const mediaError = track
        ? await this.files.checkTrack(track, transaction).then(
            () => null,
            (error: unknown) => {
              if (error instanceof AppError) return error.code
              throw error
            }
          )
        : null
      return { state, track, mediaError }
    })
    return this.snapshot(
      context,
      data.state,
      data.track,
      this.runtime(context, data.state.revision),
      data.mediaError
    )
  }

  private async applyControl(
    context: MusicContext,
    input: PlaybackControlInput
  ): Promise<PlaybackSnapshotDTO> {
    const { userId, guard } = context
    const next = await this.library.write(guard, async (transaction) => {
      const state = toState(await MusicPlaybackState.findByPk(userId, { transaction }))
      const previousTrackId = state.trackId
      const before = this.runtime(context, state.revision)
      let playing = !!before?.isPlaying
      let counted = !!before?.counted
      let dirty = true
      let checkFile = false
      let targetError = before?.mediaError ?? null
      const select = (id: number | null): void => {
        targetError = null
        state.trackId = id
        state.positionSeconds = 0
        state.revision++
        counted = false
        checkFile = !!id
      }
      // A callback queued before a seek, track switch, or logout must not update the new state.
      const rendererReport =
        input.action === 'progress' || input.action === 'started' || input.action === 'ended'
      if (rendererReport && (!playing || input.revision !== state.revision)) {
        dirty = false
      } else
        switch (input.action) {
          case 'play': {
            if (input.playlistId !== undefined) {
              const queue = await this.library.playlistQueue(userId, input.playlistId, transaction)
              state.playlistId = input.playlistId
              state.queueTrackIds = queue
              if (input.trackId !== undefined && !queue.includes(input.trackId))
                throw new AppError('Track not in playlist.', 'MUSIC_TRACK_NOT_FOUND')
              select(input.trackId ?? queue[0] ?? null)
            } else if (input.trackId !== undefined && input.trackId !== state.trackId) {
              if (!state.queueTrackIds.includes(input.trackId)) {
                state.queueTrackIds = [input.trackId]
                state.playlistId = null
              }
              select(input.trackId)
            } else if (state.trackId === null && state.queueTrackIds.length) {
              select(state.queueTrackIds[0])
            }
            if (!state.trackId)
              throw new AppError('The playback queue is empty.', 'MUSIC_QUEUE_EMPTY')
            // Reusing the URL on resume must not make an earlier playback event current again.
            if (!playing && !checkFile) state.revision++
            checkFile = true
            playing = true
            break
          }
          case 'queue': {
            await this.library.assertTrackIds(userId, input.trackIds, transaction)
            if (input.startTrackId !== undefined && !input.trackIds.includes(input.startTrackId))
              throw new AppError('Track not in queue.', 'MUSIC_TRACK_NOT_FOUND')
            state.queueTrackIds = input.trackIds
            state.playlistId = null
            select(input.startTrackId ?? input.trackIds[0] ?? null)
            playing = false
            break
          }
          case 'pause':
            if (playing) state.revision++
            else dirty = false
            playing = false
            break
          case 'next':
          case 'previous':
          case 'ended': {
            if (
              input.action === 'previous' &&
              state.positionSeconds > 3 &&
              state.trackId !== null
            ) {
              state.positionSeconds = 0
              state.revision++
              break
            }
            const id = adjacentTrack(state, input.action)
            if (id !== null) select(id)
            else if (input.action === 'ended') {
              select(state.trackId)
              playing = false
              checkFile = false
            } else dirty = false
            break
          }
          case 'seek':
          case 'progress': {
            if (!state.trackId) {
              if (input.action === 'progress') {
                dirty = false
                break
              }
              throw new AppError('No track is selected.', 'MUSIC_QUEUE_EMPTY')
            }
            const track = await this.library.requireTrack(userId, state.trackId, transaction)
            state.positionSeconds = Math.min(input.positionSeconds, track.durationSeconds)
            if (input.action === 'seek') state.revision++
            break
          }
          case 'started':
            if (playing && !counted && state.trackId !== null) {
              await this.library.recordPlay(userId, state.trackId, transaction)
              counted = true
            }
            dirty = false
            break
          case 'mode':
            state.mode = input.mode
            break
          case 'volume':
            state.volume = input.volume
            break
        }
      const track = state.trackId
        ? await this.library.requireTrack(userId, state.trackId, transaction)
        : null
      if (track && (checkFile || !before)) {
        try {
          await this.files.checkTrack(track, transaction)
          targetError = null
        } catch (error) {
          // Explicit selection can fail; restoration and automatic advancement must return a stopped snapshot.
          if (!(error instanceof AppError) || (checkFile && input.action !== 'ended')) throw error
          targetError = error.code
          playing = false
        }
      }
      if (dirty) await MusicPlaybackState.upsert({ userId, ...state }, { transaction })
      return {
        state,
        track,
        activity: {
          context,
          revision: state.revision,
          isPlaying: playing,
          counted,
          media: before && previousTrackId === state.trackId ? before.media : null,
          mediaError: targetError
        }
      }
    })
    return this.snapshot(context, next.state, next.track, next.activity)
  }
}
