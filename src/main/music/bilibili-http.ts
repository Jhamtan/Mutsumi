/**
 * HTTP plumbing shared by the Bilibili client.
 *
 * Maps upstream statuses and API codes onto stable `BILIBILI_*` error codes without leaking
 * upstream text, transient query strings or local paths. `BilibiliRequest` owns the deadline,
 * the network idle timeout and the abort reason, and re-checks the session guard while a
 * fetch or a body read is waiting, so a revoked session cannot keep downloading.
 */
import { AppError } from '../errors'

const messages = {
  INVALID_INPUT: 'Invalid Bilibili input.',
  BILIBILI_BLOCKED: 'Bilibili did not allow this public request.',
  BILIBILI_RATE_LIMITED: 'Bilibili is limiting requests. Try again later.',
  BILIBILI_NO_PUBLIC_AUDIO: 'No public AAC audio is available for this video.',
  BILIBILI_NOT_FOUND: 'The Bilibili video or list was not found.',
  BILIBILI_PART_REQUIRED: 'Choose a part of this Bilibili video to preview.',
  BILIBILI_TIMEOUT: 'The Bilibili request timed out.',
  BILIBILI_UNAVAILABLE: 'Bilibili returned an unavailable or invalid response.',
  BILIBILI_INVALID_AUDIO: 'Bilibili did not return a complete AAC audio file.',
  BILIBILI_AUDIO_TOO_LARGE: 'The Bilibili audio is larger than the preview limit.',
  BILIBILI_WRITE_FAILED: 'Could not create the Bilibili audio preview.'
}

type BilibiliErrorCode = keyof typeof messages

export function bilibiliError(code: BilibiliErrorCode): AppError {
  // Do not expose upstream messages, URLs with transient query strings, or local paths.
  return new AppError(messages[code], code)
}

export const BILIBILI_METADATA_TIMEOUT_MS = 15_000
const NETWORK_IDLE_TIMEOUT_MS = 12_000
const GUARD_INTERVAL_MS = 250
const JSON_MAX_BYTES = 2 * 1024 * 1024
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const RATE_CODES = new Set([-799, -429, 429])
const BLOCKED_CODES = new Set([-101, -102, -104, -111, -352, -401, -403, -412, 62002, 62004, 62012])

export function bilibiliObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/** Reject ambiguous syntax before URL normalization; callers then check the destination host. */
export function bilibiliHttpsUrl(value: string, base?: URL): URL | null {
  const scheme = /^[a-z][a-z\d+.-]*:/i.test(value)
  const authority = /^(?:https:)?\/\/([^/?#]+)/i.exec(value)?.[1]
  if (
    !value ||
    value.length > 4096 ||
    /[\s\\]/.test(value) ||
    ((!base || scheme) && (!/^https:\/\//i.test(value) || !authority)) ||
    (value.startsWith('//') && !authority) ||
    (authority && !/^[a-z0-9.-]+(?::443)?$/i.test(authority)) ||
    /(?:^|\/)(?:\.|%2e)(?:\.|%2e)?(?=\/|$)/i.test(value.split(/[?#]/, 1)[0])
  )
    return null
  try {
    const url = new URL(value, base)
    return url.protocol === 'https:' && !url.username && !url.password && !url.port ? url : null
  } catch {
    return null
  }
}

export function discardBilibiliBody(response: Response): void {
  if (response.body && !response.body.locked) void response.body.cancel().catch(() => {})
}

export function bilibiliRedirect(response: Response): string | null {
  if (!REDIRECT_STATUSES.has(response.status)) return null
  const location = response.headers.get('location')
  if (!location) throw bilibiliError('BILIBILI_BLOCKED')
  return location
}

export function checkBilibiliStatus(response: Response): void {
  if (response.ok) return
  if (response.status === 429) throw bilibiliError('BILIBILI_RATE_LIMITED')
  if ([401, 403, 412, 451].includes(response.status)) throw bilibiliError('BILIBILI_BLOCKED')
  if ([404, 410].includes(response.status)) throw bilibiliError('BILIBILI_NOT_FOUND')
  throw bilibiliError('BILIBILI_UNAVAILABLE')
}

export function bilibiliMediaType(response: Response): string | undefined {
  return response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
}

export function bilibiliContentLength(response: Response): number | null {
  const length = response.headers.get('content-length')
  if (length === null) return null
  if (!/^\d+$/.test(length)) return Number.NaN
  return Number(length)
}

export class BilibiliRequest {
  private readonly controller = new AbortController()
  private readonly deadline: NodeJS.Timeout
  private readonly guardTimer?: NodeJS.Timeout

  constructor(
    timeoutMs: number,
    private readonly guard?: () => void
  ) {
    this.check()
    this.deadline = setTimeout(() => this.expire(), timeoutMs)
    if (guard) {
      // A session may end while fetch or a stream read is waiting for the network.
      this.guardTimer = setInterval(() => {
        try {
          this.check()
        } catch (error) {
          this.controller.abort(error)
        }
      }, GUARD_INTERVAL_MS)
    }
  }

  check(): void {
    this.controller.signal.throwIfAborted()
    this.guard?.()
  }

  close(): void {
    clearTimeout(this.deadline)
    clearInterval(this.guardTimer)
    this.controller.abort()
  }

  private expire(): void {
    this.controller.abort(bilibiliError('BILIBILI_TIMEOUT'))
  }

  private async network<T>(start: () => Promise<T>): Promise<T> {
    this.check()
    const signal = this.controller.signal
    const idle = setTimeout(() => this.expire(), NETWORK_IDLE_TIMEOUT_MS)
    let onAbort: (() => void) | undefined
    try {
      return await new Promise<T>((resolve, reject) => {
        onAbort = () => reject(signal.reason)
        signal.addEventListener('abort', onAbort, { once: true })
        start().then(resolve, reject)
      })
    } catch {
      this.check()
      throw bilibiliError('BILIBILI_UNAVAILABLE')
    } finally {
      clearTimeout(idle)
      if (onAbort) signal.removeEventListener('abort', onAbort)
    }
  }

  async fetch(fetcher: typeof fetch, url: URL, headers: Record<string, string>): Promise<Response> {
    const signal = this.controller.signal
    const response = await this.network(async () => {
      const result = await fetcher(url.href, {
        method: 'GET',
        signal,
        redirect: 'manual',
        credentials: 'omit',
        headers
      })
      if (signal.aborted) discardBilibiliBody(result)
      return result
    })
    try {
      this.check()
      if (response.redirected || (response.url && response.url !== url.href)) {
        throw bilibiliError('BILIBILI_BLOCKED')
      }
    } catch (error) {
      discardBilibiliBody(response)
      throw error
    }
    return response
  }

  async *chunks(response: Response): AsyncGenerator<Buffer, void, void> {
    const reader = response.body?.getReader()
    if (!reader) return
    let done = false
    try {
      while (!done) {
        const { done: ended, value } = await this.network(() => reader.read())
        done = ended === true
        this.check()
        if (!done && value?.byteLength) {
          yield Buffer.from(value.buffer, value.byteOffset, value.byteLength)
        }
      }
    } finally {
      if (!done) void reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  }
}

export async function readBilibiliApiData(
  response: Response,
  request: BilibiliRequest,
  allowAnonymousNav = false
): Promise<Record<string, unknown>> {
  try {
    if (bilibiliRedirect(response)) throw bilibiliError('BILIBILI_BLOCKED')
    checkBilibiliStatus(response)
    const mediaType = bilibiliMediaType(response)
    if (mediaType === 'text/html') throw bilibiliError('BILIBILI_BLOCKED')
    const length = bilibiliContentLength(response)
    if (length !== null && (!Number.isSafeInteger(length) || length > JSON_MAX_BYTES)) {
      throw bilibiliError('BILIBILI_UNAVAILABLE')
    }

    let size = 0
    const chunks: Buffer[] = []
    for await (const chunk of request.chunks(response)) {
      size += chunk.length
      if (size > JSON_MAX_BYTES) throw bilibiliError('BILIBILI_UNAVAILABLE')
      chunks.push(chunk)
    }

    let payload: Record<string, unknown> | undefined
    try {
      payload = bilibiliObject(JSON.parse(Buffer.concat(chunks, size).toString('utf8')))
    } catch {
      throw bilibiliError('BILIBILI_UNAVAILABLE')
    }
    const code = payload?.code
    const data = bilibiliObject(payload?.data)
    if (typeof code !== 'number') throw bilibiliError('BILIBILI_UNAVAILABLE')
    if (RATE_CODES.has(code)) throw bilibiliError('BILIBILI_RATE_LIMITED')
    if (payload?.v_voucher || data?.v_voucher) throw bilibiliError('BILIBILI_BLOCKED')
    if (code === -404 || code === 62001) throw bilibiliError('BILIBILI_NOT_FOUND')
    // The anonymous nav endpoint publishes the WBI round keys with code -101.
    if (allowAnonymousNav && code === -101 && bilibiliObject(data?.wbi_img) && data) return data
    if (BLOCKED_CODES.has(code)) throw bilibiliError('BILIBILI_BLOCKED')
    if (code !== 0 || !data) throw bilibiliError('BILIBILI_UNAVAILABLE')
    return data
  } finally {
    discardBilibiliBody(response)
  }
}
