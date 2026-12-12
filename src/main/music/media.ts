/**
 * Media leases for audio playback.
 *
 * The renderer cannot read the filesystem, so every track is exposed as an opaque
 * `mutsumi-audio://media/<id>` URL whose resolver is supplied by the main process. A lease
 * carries the session guard that minted it, so logging out invalidates URLs that are
 * already opened, not only later requests.
 */
import { randomBytes } from 'node:crypto'
import { pipeline, Readable, Transform } from 'node:stream'
import type { MusicMediaDTO } from '../../common/music'
import type { OperationGuard } from '../ipc/security'
import { isMissing, openAudioFile } from './audio'

export const MUSIC_MEDIA_SCHEME = 'mutsumi-audio'
const leasePattern = /^mutsumi-audio:\/\/media\/([a-f0-9]{64})$/
const IDLE_TTL_MS = 30 * 60_000
const MAX_LEASES = 128

export interface ResolvedAudio {
  filePath: string
  mimeType: string
}

interface Lease {
  media: MusicMediaDTO
  guard: OperationGuard
  resolve: () => Promise<ResolvedAudio>
  expiresAt: number
  idleUntil: number
}

/**
 * Parses the `Range` header of a media request.
 *
 * Returns a full-length range when the header is absent, `null` when the header is
 * unsatisfiable (the caller answers 416), and never trusts a client-supplied offset beyond
 * the real file size. `bytes=-N` means the last N bytes, not a start offset.
 */
export function byteRange(
  header: string | null,
  size: number
): { start: number; end: number; partial: boolean } | null {
  if (header === null || !/^bytes=/i.test(header))
    return { start: 0, end: size - 1, partial: false }
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header)
  if (!match || (!match[1] && !match[2]) || size < 1) return null
  const [, first, last] = match
  // Bound values by the actual file before using them as offsets, even for huge decimal ranges.
  const start = first ? Number(first) : Math.max(0, size - Number(last))
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1
  return start <= end ? { start, end, partial: true } : null
}

/** No renderer path is ever accepted. Each opaque URL is backed by an authenticated resolver. */
export class MusicMedia {
  private readonly leases = new Map<string, Lease>()

  issue(
    mimeType: string,
    guard: OperationGuard,
    resolve: Lease['resolve'],
    expiresAt = Infinity
  ): MusicMediaDTO {
    guard()
    const now = Date.now()
    for (const [id, lease] of this.leases) {
      if (lease.expiresAt <= now || lease.idleUntil <= now) this.leases.delete(id)
    }
    if (this.leases.size >= MAX_LEASES) this.leases.delete(this.leases.keys().next().value!)
    const id = randomBytes(32).toString('hex')
    const media = { url: `${MUSIC_MEDIA_SCHEME}://media/${id}`, mimeType }
    this.leases.set(id, { media, guard, resolve, expiresAt, idleUntil: now + IDLE_TTL_MS })
    return media
  }

  private getLease(url: string): Lease | undefined {
    const id = leasePattern.exec(url)?.[1]
    if (!id) return undefined
    const lease = this.leases.get(id)
    if (!lease || lease.expiresAt <= Date.now() || lease.idleUntil <= Date.now()) {
      this.leases.delete(id)
      return undefined
    }
    return lease
  }

  isLive(media: MusicMediaDTO): boolean {
    const lease = this.getLease(media.url)
    try {
      lease?.guard()
      if (lease) lease.idleUntil = Date.now() + IDLE_TTL_MS
      return !!lease
    } catch {
      return false
    }
  }

  async serve(request: Request): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
    }
    const lease = this.getLease(request.url)
    if (!lease) return new Response(null, { status: 404 })
    const assertActive = (): void => {
      if (lease.expiresAt <= Date.now()) throw new Error('Expired audio lease')
      lease.guard()
    }
    try {
      assertActive()
    } catch {
      return new Response(null, { status: 403 })
    }
    let file: Awaited<ReturnType<typeof openAudioFile>> | undefined
    try {
      const { filePath, mimeType } = await lease.resolve()
      if (mimeType !== lease.media.mimeType) return new Response(null, { status: 404 })
      assertActive()
      file = await openAudioFile(filePath, true)
      assertActive()
      const { size } = await file.stat()
      assertActive()
      if (!size) return new Response(null, { status: 404 })
      // Range is defined for GET. A HEAD response describes the entire representation.
      const range = byteRange(request.method === 'GET' ? request.headers.get('range') : null, size)
      const headers = new Headers({
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        'Content-Type': mimeType,
        'X-Content-Type-Options': 'nosniff'
      })
      if (!range) {
        headers.set('Content-Range', `bytes */${size}`)
        return new Response(null, { status: 416, headers })
      }
      const { start, end, partial } = range
      lease.idleUntil = Date.now() + IDLE_TTL_MS
      headers.set('Content-Length', String(end - start + 1))
      if (partial) headers.set('Content-Range', `bytes ${start}-${end}/${size}`)
      const status = partial ? 206 : 200
      if (request.method === 'HEAD') return new Response(null, { status, headers })
      // A logout or system lock can revoke an already open stream, not just later range requests.
      const checked = new Transform({
        transform(chunk: Buffer, _encoding, done): void {
          try {
            assertActive()
            lease.idleUntil = Date.now() + IDLE_TTL_MS
            done(null, chunk)
          } catch (error) {
            done(error as Error)
          }
        }
      })
      // A seek can abandon a response without draining its body or reaching EOF.
      pipeline(
        file.createReadStream({ start, end, signal: request.signal }),
        checked,
        () => undefined
      )
      file = undefined // The read stream now owns the file descriptor.
      return new Response(Readable.toWeb(checked) as ReadableStream<Uint8Array>, {
        status,
        headers
      })
    } catch (error) {
      try {
        assertActive()
      } catch {
        return new Response(null, { status: 403 })
      }
      const code = error && typeof error === 'object' && 'code' in error ? error.code : null
      return new Response(null, {
        status: isMissing(error) || code === 'MUSIC_FILE_MISSING' ? 404 : 409
      })
    } finally {
      await file?.close().catch(() => undefined)
    }
  }
}
