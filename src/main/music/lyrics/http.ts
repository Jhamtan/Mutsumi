/**
 * Lean HTTP plumbing shared by the lyric providers.
 *
 * Each provider owns one `LyricHttp` instance: requests are serialized, spaced by a
 * minimum interval, bounded by a deadline and response size, and interrupted as soon as
 * the caller's session guard is revoked. Upstream failures are normalized to `LYRIC_*`
 * errors, and logs only carry allowlisted metadata (provider, code, HTTP status).
 */
import logger from '../../logger'
import { AppError } from '../../errors'
import { isLyricAppError, lyricError, lyricErrorMessage } from './errors'
import type { LyricErrorCode, LyricProviderSource, LyricProviderTerm } from './types'

export const LYRIC_HTTP_TIMEOUT_MS = 8_000
export const LYRIC_HTTP_THROTTLE_MS = 500
export const LYRIC_HTTP_MAX_BYTES = 2 * 1024 * 1024
export const LYRIC_RETRY_DELAY_MS = 250
export const LYRIC_USER_AGENT = 'Mutsumi/1.0.5 (https://github.com/Jhamtan/Mutsumi)'
const GUARD_POLL_MS = 100

export interface LyricProviderOptions {
  fetcher?: typeof fetch
  clock?: () => number
  throttleMs?: number
  timeoutMs?: number
  retryDelayMs?: number
  maxBytes?: number
  guardPollMs?: number
  sleep?: (ms: number) => Promise<void>
}

export interface LyricHttpOptions extends LyricProviderOptions {
  provider: LyricProviderSource
}

export interface LyricHttpRequestOptions {
  method?: 'GET' | 'POST'
  headers?: Record<string, string>
  body?: string
  /** Extra attempts after the first request; only transient failures are retried. */
  retries?: number
  retryDelayMs?: number
}

interface LyricAttemptInit {
  method: 'GET' | 'POST'
  headers: Record<string, string>
  body?: string
}

/** Internal failure that remembers whether the HTTP layer considers it transient. */
class LyricHttpFailure extends AppError {
  constructor(
    code: LyricErrorCode,
    readonly status: number | null,
    readonly retryable: boolean
  ) {
    super(lyricErrorMessage(code), code)
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function discardLyricBody(response: Response): void {
  if (response.body && !response.body.locked) void response.body.cancel().catch(() => {})
}

function isAbortLike(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const name = (error as { name?: unknown }).name
  const code = (error as { code?: unknown }).code
  return name === 'AbortError' || name === 'TimeoutError' || code === 'ABORT_ERR'
}

function httpStatusError(status: number): LyricHttpFailure {
  if (status === 429) return new LyricHttpFailure('LYRIC_RATE_LIMITED', status, false)
  // Only 5xx responses are worth another attempt; other statuses are deterministic.
  return new LyricHttpFailure('LYRIC_UNAVAILABLE', status, status >= 500)
}

function isRetryableLyricFailure(error: unknown): boolean {
  if (error instanceof LyricHttpFailure) return error.retryable
  return isLyricAppError(error) && error.code === 'LYRIC_TIMEOUT'
}

function lyricContentLength(response: Response): number | null {
  const raw = response.headers.get('content-length')
  if (raw === null) return null
  if (!/^\d+$/.test(raw)) return Number.NaN
  return Number(raw)
}

function retryCount(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0
  return Math.max(0, Math.floor(value))
}

/**
 * Per-provider HTTP client with serial throttling and session-aware cancellation.
 *
 * The queue keeps at most one request in flight per provider and spaces request starts
 * by `throttleMs`, which is enough to be polite to the public lyric APIs without a
 * process-wide scheduler. A new client is created for each provider instance.
 */
export class LyricHttp {
  private readonly provider: LyricProviderSource
  private readonly fetcher: typeof fetch
  private readonly timeoutMs: number
  private readonly throttleMs: number
  private readonly retryDelayMs: number
  private readonly maxBytes: number
  private readonly guardPollMs: number
  private readonly clock: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private queue: Promise<void> = Promise.resolve()
  private lastStart = Number.NEGATIVE_INFINITY

  constructor(options: LyricHttpOptions) {
    this.provider = options.provider
    this.fetcher = options.fetcher ?? ((input, init) => globalThis.fetch(input, init))
    this.timeoutMs = Math.max(1, options.timeoutMs ?? LYRIC_HTTP_TIMEOUT_MS)
    this.throttleMs = Math.max(0, options.throttleMs ?? LYRIC_HTTP_THROTTLE_MS)
    this.retryDelayMs = Math.max(0, options.retryDelayMs ?? LYRIC_RETRY_DELAY_MS)
    this.maxBytes = Math.max(1, options.maxBytes ?? LYRIC_HTTP_MAX_BYTES)
    this.guardPollMs = Math.max(1, options.guardPollMs ?? GUARD_POLL_MS)
    this.clock = options.clock ?? Date.now
    this.sleep = options.sleep ?? defaultSleep
  }

  /** Requests JSON; returns null for HTTP 404 (no result) and throws LYRIC_PARSE_FAILED on bad JSON. */
  async json(
    url: string,
    guard: () => void,
    options: LyricHttpRequestOptions = {}
  ): Promise<unknown | null> {
    const text = await this.text(url, guard, options)
    if (text === null) return null
    try {
      return parseLyricJson(text)
    } catch {
      const error = lyricError('LYRIC_PARSE_FAILED')
      this.logFailure(error)
      throw error
    }
  }

  /** Requests text; returns null for HTTP 404 (no result). */
  async text(
    url: string,
    guard: () => void,
    options: LyricHttpRequestOptions = {}
  ): Promise<string | null> {
    const attempts = retryCount(options.retries) + 1
    const retryDelayMs = Math.max(0, options.retryDelayMs ?? this.retryDelayMs)
    let lastError: unknown
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      guard()
      try {
        return await this.attemptText(url, guard, options)
      } catch (error) {
        lastError = error
        this.logFailure(error)
        if (!isRetryableLyricFailure(error) || attempt + 1 >= attempts) throw error
        // Re-check the session around the backoff so a revoked lookup stops here.
        guard()
        await this.sleep(retryDelayMs)
        guard()
      }
    }
    throw lastError
  }

  private async attemptText(
    url: string,
    guard: () => void,
    options: LyricHttpRequestOptions
  ): Promise<string | null> {
    return await this.enqueue(guard, async () => {
      guard()
      const request = new LyricHttpRequest(this.timeoutMs, guard, this.guardPollMs)
      try {
        const response = await request.fetch(this.fetcher, url, {
          method: options.method ?? 'GET',
          headers: {
            Accept: 'application/json',
            'User-Agent': LYRIC_USER_AGENT,
            ...options.headers
          },
          body: options.body
        })
        if (response.status === 404) {
          discardLyricBody(response)
          return null
        }
        if (!response.ok) {
          discardLyricBody(response)
          throw httpStatusError(response.status)
        }
        return await request.readText(response, this.maxBytes)
      } finally {
        request.close()
      }
    })
  }

  private enqueue<T>(guard: () => void, task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      guard()
      const wait = this.lastStart + this.throttleMs - this.clock()
      if (wait > 0) {
        await this.sleep(wait)
        guard()
      }
      this.lastStart = this.clock()
      return await task()
    })
    // Keep the chain alive after failures so one failed lookup cannot reject later ones.
    this.queue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private logFailure(error: unknown): void {
    if (!isLyricAppError(error)) return
    const status = error instanceof LyricHttpFailure ? error.status : null
    // Only allowlisted fields: never log upstream bodies, query strings or local paths.
    logger.warn('Lyric provider request failed', {
      provider: this.provider,
      code: error.code,
      status
    })
  }
}

class LyricHttpRequest {
  private readonly controller = new AbortController()
  private readonly deadline: NodeJS.Timeout
  private readonly guardTimer: NodeJS.Timeout

  constructor(
    timeoutMs: number,
    private readonly guard: () => void,
    guardPollMs: number
  ) {
    this.check()
    this.deadline = setTimeout(() => this.controller.abort(lyricError('LYRIC_TIMEOUT')), timeoutMs)
    // A session may be revoked while fetch or a body read is waiting for the network.
    this.guardTimer = setInterval(() => {
      try {
        this.check()
      } catch (error) {
        this.controller.abort(error)
      }
    }, guardPollMs)
    this.deadline.unref?.()
    this.guardTimer.unref?.()
  }

  check(): void {
    const signal = this.controller.signal
    if (signal.aborted) throw signal.reason ?? lyricError('LYRIC_TIMEOUT')
    this.guard()
  }

  close(): void {
    clearTimeout(this.deadline)
    clearInterval(this.guardTimer)
    if (!this.controller.signal.aborted) this.controller.abort()
  }

  private async network<T>(start: () => Promise<T>): Promise<T> {
    this.check()
    const signal = this.controller.signal
    return await new Promise<T>((resolve, reject) => {
      const onAbort = (): void => {
        reject(signal.reason ?? lyricError('LYRIC_TIMEOUT'))
      }
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
      start().then(
        (value) => {
          signal.removeEventListener('abort', onAbort)
          resolve(value)
        },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort)
          reject(error)
        }
      )
    })
  }

  async fetch(fetcher: typeof fetch, url: string, init: LyricAttemptInit): Promise<Response> {
    try {
      this.check()
      return await this.network(async () => {
        const response = await fetcher(url, {
          method: init.method,
          headers: init.headers,
          body: init.body,
          signal: this.controller.signal,
          redirect: 'follow',
          credentials: 'omit'
        })
        if (this.controller.signal.aborted) discardLyricBody(response)
        return response
      })
    } catch (error) {
      // Our own abort reason wins over whatever the fetch implementation reported.
      if (this.controller.signal.aborted) {
        throw this.controller.signal.reason ?? lyricError('LYRIC_TIMEOUT')
      }
      if (isAbortLike(error)) throw lyricError('LYRIC_TIMEOUT')
      if (isLyricAppError(error)) throw error
      // Preserve non-lyric AppErrors (for example cancellation raised by the guard).
      if (error instanceof AppError) throw error
      this.guard()
      throw new LyricHttpFailure('LYRIC_UNAVAILABLE', null, true)
    }
  }

  async readText(response: Response, maxBytes: number): Promise<string> {
    try {
      this.check()
      const declared = lyricContentLength(response)
      if (declared !== null && (!Number.isSafeInteger(declared) || declared > maxBytes)) {
        throw new LyricHttpFailure('LYRIC_UNAVAILABLE', response.status, false)
      }
      const reader = response.body?.getReader()
      if (!reader) {
        const buffer = Buffer.from(await this.network(() => response.arrayBuffer()))
        this.check()
        if (buffer.byteLength > maxBytes) {
          throw new LyricHttpFailure('LYRIC_UNAVAILABLE', response.status, false)
        }
        return buffer.toString('utf8')
      }
      let size = 0
      const chunks: Buffer[] = []
      let done = false
      try {
        while (!done) {
          const result = await this.network(() => reader.read())
          done = result.done === true
          this.check()
          if (!done && result.value && result.value.byteLength > 0) {
            size += result.value.byteLength
            if (size > maxBytes) {
              throw new LyricHttpFailure('LYRIC_UNAVAILABLE', response.status, false)
            }
            chunks.push(
              Buffer.from(result.value.buffer, result.value.byteOffset, result.value.byteLength)
            )
          }
        }
      } finally {
        if (!done) void reader.cancel().catch(() => {})
        reader.releaseLock()
      }
      return Buffer.concat(chunks, size).toString('utf8')
    } catch (error) {
      if (this.controller.signal.aborted) {
        throw this.controller.signal.reason ?? lyricError('LYRIC_TIMEOUT')
      }
      if (isAbortLike(error)) throw lyricError('LYRIC_TIMEOUT')
      if (isLyricAppError(error)) throw error
      if (error instanceof AppError) throw error
      this.guard()
      throw new LyricHttpFailure('LYRIC_UNAVAILABLE', response.status, true)
    }
  }
}

/** Parses a JSON body, tolerating a JSONP callback wrapper used by some QQ endpoints. */
export function parseLyricJson(text: string): unknown {
  const trimmed = text.trim()
  if (!trimmed) throw new SyntaxError('Empty lyric response')
  try {
    return JSON.parse(trimmed)
  } catch (error) {
    const wrapped = /^[A-Za-z_$][\w$]*\s*\(([\s\S]*)\)\s*;?$/.exec(trimmed)
    if (!wrapped) throw error
    return JSON.parse(wrapped[1])
  }
}

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  nbsp: ' ',
  quot: '"'
}

/** Decodes the small HTML entity set QQ Music uses in lyric payloads in a single pass. */
export function decodeLyricEntities(value: string): string {
  return value.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (entity, body: string) => {
    if (body.startsWith('#')) {
      const hex = body[1] === 'x' || body[1] === 'X'
      const codePoint = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10)
      if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) return entity
      try {
        return String.fromCodePoint(codePoint)
      } catch {
        return entity
      }
    }
    return NAMED_HTML_ENTITIES[body.toLowerCase()] ?? entity
  })
}

/**
 * QQ Music returns Base64 lyrics unless `nobase64=1` is honored. Plain LRC text contains
 * brackets, colons and spaces, so a compact Base64 alphabet is a reliable discriminator.
 */
export function decodeLyricBase64(value: string): string {
  const compact = value.replace(/\s+/g, '')
  if (compact.length < 8 || compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
    return value
  }
  const decoded = Buffer.from(compact, 'base64').toString('utf8')
  if (!decoded || decoded.includes('\uFFFD')) return value
  // Reject decodes that look like binary data rather than lyric text.
  if (hasBinaryControlCharacters(decoded)) return value
  return decoded
}

function hasBinaryControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return true
  }
  return false
}

/** Collapses whitespace and lower-cases text for case-insensitive metadata comparison. */
export function normalizeLyricText(value: string | null | undefined): string {
  return (value ?? '')
    .replace(/\u3000/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

// Punctuation and spacing vary between providers, so containment uses letter/number keys.
function compactLyricText(value: string | null | undefined): string {
  return normalizeLyricText(value).replace(/[^\p{L}\p{N}]+/gu, '')
}

/** Duration window within which a candidate is considered the same recording. */
export function lyricDurationTolerance(durationSeconds: number): number {
  return Math.max(10, durationSeconds * 0.05)
}

export interface LyricCandidateFields {
  title: string | null | undefined
  artist?: string | null
  durationSeconds?: number | null
}

export interface LyricCandidateMatchOptions {
  requireTitle?: boolean
  requireArtist?: boolean
}

export interface LyricCandidateMatch {
  titleExact: boolean
  titleMatched: boolean
  artistExact: boolean
  artistMatched: boolean
  durationDiffSeconds: number | null
}

/**
 * Compares a search term with a provider candidate.
 *
 * Title and artist use case-insensitive normalized containment. Both are required by
 * default; LRCLIB can relax the artist requirement because its search endpoint already
 * filters by artist. A known candidate duration must stay within the tolerance window.
 */
export function matchLyricCandidate(
  term: Pick<LyricProviderTerm, 'title' | 'artist' | 'durationSeconds'>,
  candidate: LyricCandidateFields,
  options: LyricCandidateMatchOptions = {}
): LyricCandidateMatch | null {
  const { requireTitle = true, requireArtist = true } = options

  const title = compactLyricText(term.title)
  const candidateTitle = compactLyricText(candidate.title)
  const titleExact = !!title && title === candidateTitle
  const titleMatched =
    !!title &&
    !!candidateTitle &&
    (titleExact || title.includes(candidateTitle) || candidateTitle.includes(title))
  if (requireTitle && !titleMatched) return null

  const artist = compactLyricText(term.artist)
  const candidateArtist = compactLyricText(candidate.artist)
  const artistExact = !!artist && artist === candidateArtist
  const artistMatched =
    !!artist &&
    !!candidateArtist &&
    (artistExact || artist.includes(candidateArtist) || candidateArtist.includes(artist))
  if (requireArtist && artist && candidateArtist && !artistMatched) return null

  let durationDiffSeconds: number | null = null
  const duration = term.durationSeconds
  const candidateDuration = candidate.durationSeconds
  if (
    Number.isFinite(duration) &&
    duration > 0 &&
    typeof candidateDuration === 'number' &&
    Number.isFinite(candidateDuration) &&
    candidateDuration > 0
  ) {
    durationDiffSeconds = Math.abs(candidateDuration - duration)
    if (durationDiffSeconds > lyricDurationTolerance(duration)) return null
  }

  return { titleExact, titleMatched, artistExact, artistMatched, durationDiffSeconds }
}

export interface LyricCandidateSelectionOptions<T> {
  /** Higher values win before any other ranking criterion (for example synced over plain). */
  prefer?: (item: T) => number
  requireTitle?: boolean
  requireArtist?: boolean
}

function isBetterLyricCandidate(
  preference: number,
  match: LyricCandidateMatch,
  bestPreference: number,
  bestMatch: LyricCandidateMatch
): boolean {
  if (preference !== bestPreference) return preference > bestPreference
  if (match.titleExact !== bestMatch.titleExact) return match.titleExact
  if (match.titleMatched !== bestMatch.titleMatched) return match.titleMatched
  if (match.artistExact !== bestMatch.artistExact) return match.artistExact
  if (match.artistMatched !== bestMatch.artistMatched) return match.artistMatched
  const diff = match.durationDiffSeconds
  const bestDiff = bestMatch.durationDiffSeconds
  if (diff === null) return false
  if (bestDiff === null) return true
  return diff < bestDiff
}

/** Picks the best candidate for a term, keeping the first one on a complete tie. */
export function selectBestLyricCandidate<T>(
  term: Pick<LyricProviderTerm, 'title' | 'artist' | 'durationSeconds'>,
  items: readonly T[],
  describe: (item: T) => LyricCandidateFields,
  options: LyricCandidateSelectionOptions<T> = {}
): T | null {
  const { prefer = () => 0, requireTitle = true, requireArtist = true } = options
  let best: { item: T; preference: number; match: LyricCandidateMatch } | null = null
  for (const item of items) {
    const match = matchLyricCandidate(term, describe(item), { requireTitle, requireArtist })
    if (!match) continue
    const preference = prefer(item)
    if (!best || isBetterLyricCandidate(preference, match, best.preference, best.match)) {
      best = { item, preference, match }
    }
  }
  return best?.item ?? null
}

/** Returns the value as a plain object when it is a non-array object. */
export function lyricObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}
