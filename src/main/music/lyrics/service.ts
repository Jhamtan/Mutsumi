/**
 * Lyric cache and lookup orchestration.
 *
 * Automatic lookups are cache-first and run in the background so playback never waits
 * on upstream providers. Each background job is keyed by user and track, remembers the
 * row revision it was scheduled against, and refuses to overwrite manual lyrics or any
 * row changed while it was in flight. Explicit searches and saves are user actions and
 * may therefore replace earlier content.
 */
import type { Transaction } from 'sequelize'
import type { Sequelize } from 'sequelize-typescript'
import type {
  LyricRequestResultDTO,
  LyricSaveInput,
  LyricSearchInput,
  LyricSearchResultDTO,
  TrackLyricDTO
} from '../../../common/music'
import { MusicTrack, MusicTrackLyric } from '../../database/models/music.model'
import { withReadSnapshot } from '../../database/transaction'
import { AppError } from '../../errors'
import type { OperationGuard } from '../../ipc/security'
import logger from '../../logger'
import type { MusicLibrary } from '../library'
import { LYRIC_ERROR_CODES } from './types'
import type {
  LyricEngineQuery,
  LyricEngineRequest,
  LyricEngineResult,
  LyricErrorCode,
  LyricProviderSource,
  LyricSearchEngine,
  LyricSearchOverride
} from './types'

export const LYRIC_NOT_FOUND_COOLDOWN_MS = 30 * 60_000
export const LYRIC_ERROR_RETRY_MS = 2 * 60_000

const LYRIC_ERROR_CODE_SET: ReadonlySet<string> = new Set(LYRIC_ERROR_CODES)

export interface LyricServiceOptions {
  /** Clock used for cooldowns and timestamps; injectable for deterministic tests. */
  now?: () => Date
  notFoundCooldownMs?: number
  errorRetryMs?: number
  /** Notified after an explicit search, save or instrumental mark has been committed. */
  onChange?: (userId: number, lyric: TrackLyricDTO) => void
}

interface AutoLookupSubscriber {
  guard: OperationGuard
  notify?: (lyric: TrackLyricDTO) => void
}

interface AutoLookupJob {
  /** Waiting windows; the job stays alive while at least one subscriber guard passes. */
  subscribers: Set<AutoLookupSubscriber>
  /** Row timestamp observed at scheduling; null means the row did not exist yet. */
  updatedAt: number | null
  /** Set when a manual save or explicit search supersedes this lookup. */
  superseded: boolean
  /** Set when a newer track lookup for the same account replaces this lookup. */
  aborted: boolean
}

type LyricValues = Pick<
  MusicTrackLyric,
  | 'source'
  | 'providerTrackId'
  | 'lrcText'
  | 'translatedLrcText'
  | 'status'
  | 'errorCode'
  | 'matchedAt'
  | 'retryAfter'
>

/** Shapes a stored lyric row for IPC; every field is present and dates are ISO strings. */
export function lyricDto(row: MusicTrackLyric): TrackLyricDTO {
  return {
    trackId: row.trackId,
    source: row.source ?? null,
    providerTrackId: row.providerTrackId ?? null,
    lrcText: row.lrcText ?? null,
    translatedLrcText: row.translatedLrcText ?? null,
    status: row.status,
    errorCode: row.errorCode ?? null,
    matchedAt: row.matchedAt ? row.matchedAt.toISOString() : null,
    retryAfter: row.retryAfter ? row.retryAfter.toISOString() : null,
    updatedAt: row.updatedAt.toISOString()
  }
}

function isUsable(row: MusicTrackLyric): boolean {
  return row.source === 'manual' || row.status === 'matched' || row.status === 'instrumental'
}

function jobKey(userId: number, trackId: number): string {
  return `${userId}:${trackId}`
}

function errorCodeOf(error: unknown): string {
  return error instanceof AppError ? error.code : 'LYRIC_INTERNAL_ERROR'
}

export class LyricService {
  private readonly jobs = new Map<string, AutoLookupJob>()
  private readonly now: () => Date
  private readonly notFoundCooldownMs: number
  private readonly errorRetryMs: number
  private readonly onChange: ((userId: number, lyric: TrackLyricDTO) => void) | undefined

  constructor(
    private readonly database: Sequelize,
    private readonly library: MusicLibrary,
    private readonly engine: LyricSearchEngine,
    options: LyricServiceOptions = {}
  ) {
    this.now = options.now ?? (() => new Date())
    this.notFoundCooldownMs = options.notFoundCooldownMs ?? LYRIC_NOT_FOUND_COOLDOWN_MS
    this.errorRetryMs = options.errorRetryMs ?? LYRIC_ERROR_RETRY_MS
    this.onChange = options.onChange
  }

  /** Reads the cached row without touching the network, after checking track ownership. */
  async read(userId: number, trackId: number): Promise<TrackLyricDTO | null> {
    return withReadSnapshot(this.database, async (transaction) => {
      await this.library.requireTrack(userId, trackId, transaction)
      const row = await MusicTrackLyric.findOne({ where: { userId, trackId }, transaction })
      return row ? lyricDto(row) : null
    })
  }

  /**
   * Returns the cached row immediately. Missing rows and expired failure rows schedule
   * one deduplicated background lookup; `notify` is called only for the requesting
   * context when that lookup actually commits a result.
   */
  async request(
    userId: number,
    trackId: number,
    guard: OperationGuard,
    notify?: (lyric: TrackLyricDTO) => void
  ): Promise<LyricRequestResultDTO> {
    guard()
    const { track, row } = await withReadSnapshot(this.database, async (transaction) => {
      const track = await this.library.requireTrack(userId, trackId, transaction)
      const row = await MusicTrackLyric.findOne({ where: { userId, trackId }, transaction })
      return { track, row }
    })
    guard()
    // The account plays one track at a time, so any other in-flight lookup is stale now.
    this.abortOtherJobs(userId, trackId)
    const key = jobKey(userId, trackId)
    const current = row ? lyricDto(row) : null
    let job = this.jobs.get(key)
    if (job?.superseded) {
      // A newer explicit action already made this job obsolete; start a fresh lookup.
      this.jobs.delete(key)
      job = undefined
    }
    if (job) {
      if (this.shouldLookup(row)) {
        this.subscribe(job, guard, notify)
        return { lyric: current, searching: true }
      }
      return { lyric: current, searching: false }
    }
    if (!this.shouldLookup(row)) return { lyric: current, searching: false }
    const next: AutoLookupJob = {
      subscribers: new Set(),
      updatedAt: row ? row.updatedAt.getTime() : null,
      superseded: false,
      aborted: false
    }
    this.subscribe(next, guard, notify)
    this.jobs.set(key, next)
    void this.runAutoLookup(userId, trackId, track, next)
    return { lyric: current, searching: true }
  }

  /** Explicit user lookup; it always reaches the engine and may override the title or artist. */
  async search(
    userId: number,
    input: LyricSearchInput,
    guard: OperationGuard
  ): Promise<LyricSearchResultDTO> {
    guard()
    const track = await withReadSnapshot(this.database, (transaction) =>
      this.library.requireTrack(userId, input.trackId, transaction)
    )
    this.supersedePending(userId, input.trackId)
    const override = this.overrideOf(input)
    const result = await this.lookup(
      this.engineQuery(track),
      { source: input.source ?? 'auto', ...(override ? { override } : {}) },
      guard,
      input.trackId
    )
    guard()
    const applied = await this.library.write<LyricSearchResultDTO>(guard, async (transaction) => {
      await this.library.requireTrack(userId, input.trackId, transaction)
      const current = await MusicTrackLyric.findOne({
        where: { userId, trackId: input.trackId },
        transaction
      })
      // Failed explicit lookups keep working lyrics instead of destroying them.
      if (
        (result.status === 'not_found' || result.status === 'error') &&
        current &&
        isUsable(current)
      ) {
        return {
          lyric: lyricDto(current),
          outcome: result.status,
          errorCode: result.status === 'error' ? result.errorCode : null,
          preserved: true
        }
      }
      const row = await this.writeResult(userId, input.trackId, result, current, transaction)
      return {
        lyric: lyricDto(row),
        outcome: result.status,
        errorCode: result.status === 'error' ? result.errorCode : null,
        preserved: false
      }
    })
    guard()
    if (!applied.preserved && applied.lyric) this.emit(userId, applied.lyric)
    return applied
  }

  /** Marks the track as instrumental using manual content that automatic lookups must keep. */
  async markInstrumental(
    userId: number,
    trackId: number,
    guard: OperationGuard
  ): Promise<TrackLyricDTO> {
    this.supersedePending(userId, trackId)
    const lyric = await this.library.write(guard, async (transaction) => {
      await this.library.requireTrack(userId, trackId, transaction)
      const current = await MusicTrackLyric.findOne({ where: { userId, trackId }, transaction })
      const row = await this.persist(
        userId,
        trackId,
        current,
        {
          source: 'manual',
          providerTrackId: null,
          lrcText: null,
          translatedLrcText: null,
          status: 'instrumental',
          errorCode: null,
          matchedAt: this.now(),
          retryAfter: null
        },
        transaction
      )
      return lyricDto(row)
    })
    guard()
    this.emit(userId, lyric)
    return lyric
  }

  /** Stores user-edited lyrics as a manual row; the write commits only while the guard is valid. */
  async save(userId: number, input: LyricSaveInput, guard: OperationGuard): Promise<TrackLyricDTO> {
    const lrcText = input.lrcText.trim()
    if (!lrcText) throw new AppError('Lyrics text cannot be empty.', 'MUSIC_LYRIC_INVALID')
    const translated = input.translatedLrcText?.trim()
    const translatedLrcText = translated ? translated : null
    this.supersedePending(userId, input.trackId)
    const lyric = await this.library.write(guard, async (transaction) => {
      await this.library.requireTrack(userId, input.trackId, transaction)
      const current = await MusicTrackLyric.findOne({
        where: { userId, trackId: input.trackId },
        transaction
      })
      const row = await this.persist(
        userId,
        input.trackId,
        current,
        {
          source: 'manual',
          providerTrackId: null,
          lrcText,
          translatedLrcText,
          status: 'matched',
          errorCode: null,
          matchedAt: this.now(),
          retryAfter: null
        },
        transaction
      )
      return lyricDto(row)
    })
    guard()
    this.emit(userId, lyric)
    return lyric
  }

  private shouldLookup(row: MusicTrackLyric | null): boolean {
    if (!row) return true
    if (isUsable(row)) return false
    // Failed rows are retried only after their cooldown (or when no cooldown was stored).
    return !row.retryAfter || row.retryAfter.getTime() <= this.now().getTime()
  }

  private async runAutoLookup(
    userId: number,
    trackId: number,
    track: MusicTrack,
    job: AutoLookupJob
  ): Promise<void> {
    const key = jobKey(userId, trackId)
    const guard = this.jobGuard(job)
    try {
      const result = await this.lookup(this.engineQuery(track), { source: 'auto' }, guard, trackId)
      guard()
      let discardReason: string = 'stale'
      const saved = await this.library.write(guard, async (transaction) => {
        // The track may have been removed while the upstream request was in flight.
        const stillOwned = await MusicTrack.findOne({
          attributes: ['id'],
          where: { id: trackId, userId },
          transaction
        })
        if (!stillOwned) {
          discardReason = 'track_removed'
          return null
        }
        const current = await MusicTrackLyric.findOne({
          where: { userId, trackId },
          transaction
        })
        if (!this.canApplyAutoResult(current, job)) {
          discardReason = 'row_changed'
          return null
        }
        return lyricDto(await this.writeResult(userId, trackId, result, current, transaction))
      })
      if (!saved) {
        logger.warn('[Lyrics] Background lookup result discarded.', {
          trackId,
          reason: discardReason
        })
        return
      }
      if (job.aborted) return
      if (job.superseded) {
        logger.warn('[Lyrics] Background lookup result discarded.', {
          trackId,
          reason: 'superseded'
        })
        return
      }
      guard()
      this.notify(job, saved)
    } catch (error) {
      // A cancelled, superseded or revoked lookup must not persist failures or log noise.
      if (job.aborted || job.superseded || this.isCancelled(guard)) return
      logger.warn('[Lyrics] Background lookup failed.', {
        trackId,
        provider: null,
        code: errorCodeOf(error)
      })
    } finally {
      if (this.jobs.get(key) === job) this.jobs.delete(key)
    }
  }

  private canApplyAutoResult(current: MusicTrackLyric | null, job: AutoLookupJob): boolean {
    if (job.aborted || job.superseded) return false
    if (!current) return job.updatedAt === null
    // Manual content and already usable rows are never replaced by an automatic lookup.
    if (isUsable(current)) return false
    return job.updatedAt !== null && current.updatedAt.getTime() === job.updatedAt
  }

  private async lookup(
    query: LyricEngineQuery,
    request: LyricEngineRequest,
    guard: OperationGuard,
    trackId: number
  ): Promise<LyricEngineResult> {
    let result: LyricEngineResult
    try {
      result = await this.engine.search(query, request, guard)
    } catch (error) {
      // Cancellation must propagate; all other engine failures become a normal error outcome.
      guard()
      const errorCode = this.lyricErrorCode(error)
      this.logFailure(trackId, null, errorCode)
      return { status: 'error', source: null, errorCode }
    }
    if (result.status === 'error') this.logFailure(trackId, result.source, result.errorCode)
    return result
  }

  private lyricErrorCode(error: unknown): LyricErrorCode {
    return error instanceof AppError && LYRIC_ERROR_CODE_SET.has(error.code)
      ? (error.code as LyricErrorCode)
      : 'LYRIC_UNAVAILABLE'
  }

  private logFailure(trackId: number, provider: LyricProviderSource | null, code: string): void {
    logger.warn('[Lyrics] Lookup failed.', { trackId, provider, code })
  }

  private engineQuery(track: MusicTrack): LyricEngineQuery {
    return {
      // Local imports may only carry `title`; use it as the original title for lookups.
      originalTitle: track.originalTitle ?? track.title,
      translatedTitle: track.translatedTitle ?? null,
      rawTitle: track.rawTitle ?? null,
      artist: track.artist ?? null,
      durationSeconds: track.durationSeconds
    }
  }

  private overrideOf(input: LyricSearchInput): LyricSearchOverride | undefined {
    const title = input.title?.trim()
    const artist = input.artist?.trim()
    if (!title && !artist) return undefined
    return {
      ...(title ? { title } : {}),
      ...(artist ? { artist } : {})
    }
  }

  private supersedePending(userId: number, trackId: number): void {
    const job = this.jobs.get(jobKey(userId, trackId))
    if (job) job.superseded = true
  }

  /** Only one automatic lookup per account is active at a time. */
  private abortOtherJobs(userId: number, trackId: number): void {
    const activeKey = jobKey(userId, trackId)
    const prefix = `${userId}:`
    for (const [key, job] of this.jobs) {
      if (key === activeKey || !key.startsWith(prefix)) continue
      job.aborted = true
      this.jobs.delete(key)
    }
  }

  private async writeResult(
    userId: number,
    trackId: number,
    result: LyricEngineResult,
    current: MusicTrackLyric | null,
    transaction: Transaction
  ): Promise<MusicTrackLyric> {
    const now = this.now()
    let values: LyricValues
    switch (result.status) {
      case 'matched':
        values = {
          source: result.source,
          providerTrackId: result.providerTrackId ?? null,
          lrcText: result.lrcText,
          translatedLrcText: result.translatedLrcText ?? null,
          status: 'matched',
          errorCode: null,
          matchedAt: now,
          retryAfter: null
        }
        break
      case 'instrumental':
        values = {
          source: result.source,
          providerTrackId: result.providerTrackId ?? null,
          lrcText: null,
          translatedLrcText: null,
          status: 'instrumental',
          errorCode: null,
          matchedAt: now,
          retryAfter: null
        }
        break
      case 'not_found':
        values = {
          source: null,
          providerTrackId: null,
          lrcText: null,
          translatedLrcText: null,
          status: 'not_found',
          errorCode: null,
          matchedAt: null,
          retryAfter: new Date(now.getTime() + this.notFoundCooldownMs)
        }
        break
      case 'error':
        values = {
          source: null,
          providerTrackId: null,
          lrcText: null,
          translatedLrcText: null,
          status: 'error',
          errorCode: result.errorCode,
          matchedAt: null,
          retryAfter: new Date(now.getTime() + this.errorRetryMs)
        }
        break
    }
    return this.persist(userId, trackId, current, values, transaction)
  }

  private async persist(
    userId: number,
    trackId: number,
    current: MusicTrackLyric | null,
    values: LyricValues,
    transaction: Transaction
  ): Promise<MusicTrackLyric> {
    if (current) {
      await current.update(values, { transaction })
      return current
    }
    return MusicTrackLyric.create({ userId, trackId, ...values }, { transaction })
  }

  private isCancelled(guard: OperationGuard): boolean {
    try {
      guard()
      return false
    } catch {
      return true
    }
  }

  private subscribe(
    job: AutoLookupJob,
    guard: OperationGuard,
    notify?: (lyric: TrackLyricDTO) => void
  ): void {
    job.subscribers.add(notify ? { guard, notify } : { guard })
  }

  /** The job survives while it is neither cancelled nor all waiting windows are gone. */
  private jobGuard(job: AutoLookupJob): OperationGuard {
    return () => {
      if (job.aborted || job.superseded) {
        throw new AppError('The lyric lookup was cancelled.', 'OPERATION_CANCELLED')
      }
      let lastError: unknown = null
      for (const subscriber of job.subscribers) {
        try {
          subscriber.guard()
          return
        } catch (error) {
          lastError = error
        }
      }
      throw lastError ?? new AppError('The lyric lookup was cancelled.', 'OPERATION_CANCELLED')
    }
  }

  private notify(job: AutoLookupJob, lyric: TrackLyricDTO): void {
    for (const subscriber of job.subscribers) {
      if (!subscriber.notify) continue
      try {
        subscriber.guard()
        subscriber.notify(lyric)
      } catch {
        // One window's failure must not prevent the other waiting windows from updating.
      }
    }
  }

  private emit(userId: number, lyric: TrackLyricDTO): void {
    try {
      this.onChange?.(userId, lyric)
    } catch {
      // A listener failure must not turn a committed lyric change into a failed request.
    }
  }
}
