/**
 * Selection, download and validation of Bilibili audio representations.
 *
 * Only independent DASH AAC tracks are eligible; muxed, Dolby, FLAC and preview streams are
 * rejected so the stored file is audio-only. The body is validated while it streams: the MP4
 * box structure is walked as it arrives, so a valid `ftyp` prefix cannot hide a video track
 * or a truncated tail, and the destination file is only accepted after the full body passes.
 */
import { createHash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { lstat, open, unlink, type FileHandle } from 'node:fs/promises'
import { AppError } from '../errors'
import {
  bilibiliContentLength,
  bilibiliError,
  bilibiliHttpsUrl,
  bilibiliMediaType,
  bilibiliObject,
  bilibiliRedirect,
  checkBilibiliStatus,
  discardBilibiliBody,
  type BilibiliRequest
} from './bilibili-http'
import { bilibiliInteger } from './bilibili-input'

const MAX_AUDIO_BYTES = 128 * 1024 * 1024
const MAX_MOVIE_HEADER_BYTES = 512 * 1024
const MAX_CDN_REDIRECTS = 3
const MAX_CDN_MIRRORS = 3
// Some public mirrors label even independent audio as video/mp4; the track check below is decisive.
const CDN_CONTENT_TYPES = new Set([
  'audio/mp4',
  'video/mp4',
  'application/mp4',
  'application/octet-stream'
])

interface BilibiliAudio {
  mirrors: URL[]
  codec: string
  bitrate: number | null
}

function audioUrl(value: string, base?: URL): URL | null {
  const url = bilibiliHttpsUrl(value, base)
  if (
    !url ||
    url.hash ||
    /(?:^|\.)mcdn\.bilivideo\.cn$/.test(url.hostname) ||
    !/\.(?:m4s|m4a)$/i.test(url.pathname)
  )
    return null
  // Prefer publicly routed content mirrors. Do not allow arbitrary hosts or alternate ports
  // (including peer CDN addresses), even if the API included them in its response.
  return /^(?:[a-z0-9-]+\.)+(?:bilivideo\.(?:com|cn)|acgvideo\.com)$/.test(url.hostname) ||
    /^upos-[a-z0-9-]+\.akamaized\.net$/.test(url.hostname)
    ? url
    : null
}

export function selectBilibiliAudio(data: Record<string, unknown>): BilibiliAudio {
  if (data.is_preview === 1 || data.is_preview === true) throw bilibiliError('BILIBILI_BLOCKED')
  const tracks = bilibiliObject(data.dash)?.audio
  let selected: BilibiliAudio | undefined
  // Only normal independent DASH audio: no durl/muxed tracks, Dolby, FLAC, or preview streams.
  for (const value of Array.isArray(tracks) ? tracks : []) {
    const track = bilibiliObject(value)
    const codec = track?.codecs
    if (
      !track ||
      typeof codec !== 'string' ||
      !/^mp4a\.40\.(?:2|5|29)$/.test(codec) ||
      (track.mimeType ?? track.mime_type) !== 'audio/mp4'
    )
      continue
    const bitrate = bilibiliInteger(track.bandwidth)
    if (selected && (bitrate ?? 0) <= (selected.bitrate ?? 0)) continue
    const backup = track.backupUrl ?? track.backup_url
    const mirrors: URL[] = []
    for (const value of [track.baseUrl, track.base_url, ...(Array.isArray(backup) ? backup : [])]) {
      const url = typeof value === 'string' ? audioUrl(value) : null
      if (!url || mirrors.some((mirror) => mirror.href === url.href)) continue
      mirrors.push(url)
      if (mirrors.length === MAX_CDN_MIRRORS) break
    }
    if (mirrors.length) selected = { mirrors, codec, bitrate }
  }
  if (!selected) throw bilibiliError('BILIBILI_NO_PUBLIC_AUDIO')
  return selected
}

export async function fetchBilibiliAudio(
  fetcher: typeof fetch,
  mirrors: URL[],
  request: BilibiliRequest
): Promise<Response> {
  // A mirror may be offline. Never retry a provider denial, a rejected body, or a failed write.
  for (const [index, url] of mirrors.entries()) {
    const lastMirror = index + 1 === mirrors.length
    let response: Response
    try {
      response = await fetchAudioMirror(fetcher, url, request)
    } catch (error) {
      request.check()
      if (lastMirror || !(error instanceof AppError) || error.code !== 'BILIBILI_UNAVAILABLE') {
        throw error
      }
      continue
    }
    if (
      lastMirror ||
      ![502, 503, 504].includes(response.status) ||
      response.headers.has('retry-after') ||
      bilibiliMediaType(response) === 'text/html'
    ) {
      return response
    }
    discardBilibiliBody(response)
  }
  throw bilibiliError('BILIBILI_NO_PUBLIC_AUDIO')
}

async function fetchAudioMirror(
  fetcher: typeof fetch,
  initial: URL,
  request: BilibiliRequest
): Promise<Response> {
  let url = initial
  for (let redirects = 0; ; redirects++) {
    const response = await request.fetch(fetcher, url, {
      Accept: 'audio/mp4, application/octet-stream',
      'Accept-Encoding': 'identity',
      Referer: 'https://www.bilibili.com/'
    })
    try {
      const location = bilibiliRedirect(response)
      if (!location) return response
      const next = audioUrl(location, url)
      if (!next || redirects >= MAX_CDN_REDIRECTS) throw bilibiliError('BILIBILI_BLOCKED')
      url = next
    } finally {
      if (response.status >= 300 && response.status < 400) discardBilibiliBody(response)
    }
  }
}

function rejectAudio(): never {
  throw bilibiliError('BILIBILI_INVALID_AUDIO')
}

function audioResponseLength(response: Response): number | null {
  checkBilibiliStatus(response)
  const type = bilibiliMediaType(response)
  if (type === 'text/html') throw bilibiliError('BILIBILI_BLOCKED')
  const encoding = response.headers.get('content-encoding')?.trim().toLowerCase()
  if (!type || !CDN_CONTENT_TYPES.has(type) || (encoding && encoding !== 'identity')) rejectAudio()
  const length = bilibiliContentLength(response)
  if (length !== null && length > MAX_AUDIO_BYTES) throw bilibiliError('BILIBILI_AUDIO_TOO_LARGE')
  if (length !== null && (!Number.isSafeInteger(length) || length <= 0)) rejectAudio()
  const range = response.headers.get('content-range')
  if (response.status === 206 && length !== null && range === `bytes 0-${length - 1}/${length}`) {
    // Some CDN nodes use 206 even when delivering the entire object.
    return length
  }
  if (response.status !== 200 || range !== null) rejectAudio()
  return length
}

function mp4BoxHeader(
  buffer: Buffer,
  offset: number
): { type: string; size: number; header: number } {
  if (buffer.length - offset < 8) rejectAudio()
  const size32 = buffer.readUInt32BE(offset)
  const header = size32 === 1 ? 16 : 8
  if (buffer.length - offset < header) rejectAudio()
  const size = size32 === 1 ? Number(buffer.readBigUInt64BE(offset + 8)) : size32
  if (size < header || size > MAX_AUDIO_BYTES) rejectAudio()
  return { type: buffer.toString('latin1', offset + 4, offset + 8), size, header }
}

function mp4Children(body: Buffer): Array<{ type: string; body: Buffer }> {
  const children: Array<{ type: string; body: Buffer }> = []
  for (let offset = 0; offset < body.length;) {
    const { type, size, header } = mp4BoxHeader(body, offset)
    if (offset + size > body.length || children.length >= 4096) rejectAudio()
    children.push({ type, body: body.subarray(offset + header, offset + size) })
    offset += size
  }
  return children
}

function oneMp4Child(body: Buffer, type: string): Buffer {
  const matches = mp4Children(body).filter((child) => child.type === type)
  if (matches.length !== 1) rejectAudio()
  return matches[0].body
}

function verifyIndependentAac(movie: Buffer): void {
  const media = oneMp4Child(oneMp4Child(movie, 'trak'), 'mdia')
  const handler = oneMp4Child(media, 'hdlr')
  if (handler.length < 12 || handler.toString('latin1', 8, 12) !== 'soun') rejectAudio()
  const table = oneMp4Child(oneMp4Child(media, 'minf'), 'stbl')
  const description = oneMp4Child(table, 'stsd')
  if (description.length < 8 || description[0] !== 0 || description.readUInt32BE(4) !== 1)
    rejectAudio()
  const entries = mp4Children(description.subarray(8))
  if (entries.length !== 1 || entries[0].type !== 'mp4a' || entries[0].body.length < 28)
    rejectAudio()
}

// Check the container as it arrives. Only the bounded initialization boxes are held in memory;
// the stream cannot use a valid ftyp prefix to hide video tracks or a truncated final box.
class IndependentBilibiliAac {
  private readonly header = Buffer.alloc(16)
  private headerBytes = 0
  private headerSize = 8
  private remaining = 0
  private type = ''
  private retained: Buffer | undefined
  private hasFileType = false
  private hasMovie = false
  private hasMedia = false

  append(chunk: Buffer): void {
    for (let offset = 0; offset < chunk.length;) {
      if (this.remaining > 0) {
        const count = Math.min(this.remaining, chunk.length - offset)
        if (this.retained) {
          chunk.copy(this.retained, this.retained.length - this.remaining, offset, offset + count)
        }
        offset += count
        this.remaining -= count
        if (this.remaining === 0) this.finishBox()
        continue
      }
      const count = Math.min(this.headerSize - this.headerBytes, chunk.length - offset)
      chunk.copy(this.header, this.headerBytes, offset, offset + count)
      this.headerBytes += count
      offset += count
      if (this.headerBytes !== this.headerSize) continue
      if (this.headerSize === 8 && this.header.readUInt32BE(0) === 1) {
        this.headerSize = 16
        continue
      }
      this.startBox()
    }
  }

  finish(): void {
    if (this.headerBytes || this.remaining || !this.hasMovie || !this.hasMedia) rejectAudio()
  }

  private startBox(): void {
    const { type, size, header } = mp4BoxHeader(this.header, 0)
    this.headerBytes = 0
    this.headerSize = 8
    this.type = type
    this.remaining = size - header
    if (!this.hasFileType && type !== 'ftyp') rejectAudio()
    if (type === 'ftyp') {
      if (
        this.hasFileType ||
        this.remaining < 8 ||
        this.remaining > 4096 ||
        this.remaining % 4 !== 0
      )
        rejectAudio()
      this.retained = Buffer.alloc(this.remaining)
    } else if (type === 'moov') {
      if (this.hasMovie || this.remaining === 0 || this.remaining > MAX_MOVIE_HEADER_BYTES)
        rejectAudio()
      this.retained = Buffer.alloc(this.remaining)
    } else if (type === 'mdat') {
      if (!this.hasMovie || this.remaining === 0) rejectAudio()
    }
    if (this.remaining === 0) this.finishBox()
  }

  private finishBox(): void {
    if (this.type === 'ftyp') this.hasFileType = true
    if (this.type === 'moov' && this.retained) {
      verifyIndependentAac(this.retained)
      this.hasMovie = true
    }
    if (this.type === 'mdat') this.hasMedia = true
    this.retained = undefined
  }
}

async function writeAll(file: FileHandle, chunk: Buffer, request: BilibiliRequest): Promise<void> {
  for (let offset = 0; offset < chunk.length;) {
    request.check()
    const result = await file.write(chunk, offset, chunk.length - offset).catch(() => {
      throw bilibiliError('BILIBILI_WRITE_FAILED')
    })
    if (!result.bytesWritten) throw bilibiliError('BILIBILI_WRITE_FAILED')
    offset += result.bytesWritten
  }
}

async function ownedPath(destination: string, identity: BigIntStats): Promise<BigIntStats | null> {
  const current = await lstat(destination, { bigint: true }).catch(() => null)
  return current?.isFile() &&
    current.ino === identity.ino &&
    current.dev === identity.dev &&
    current.birthtimeNs === identity.birthtimeNs
    ? current
    : null
}

/** Verify the audio as it streams; the file is usable only after the complete body passes. */
export async function writeBilibiliAudio(
  response: Response,
  destination: string,
  request: BilibiliRequest
): Promise<{ sizeBytes: number; sha256: string }> {
  let file: FileHandle | undefined
  let identity: BigIntStats | undefined
  let finished = false
  try {
    const length = audioResponseLength(response)
    if (!response.body) rejectAudio()
    request.check()
    try {
      file = await open(destination, 'wx', 0o600)
      identity = await file.stat({ bigint: true })
    } catch {
      throw bilibiliError('BILIBILI_WRITE_FAILED')
    }
    const validator = new IndependentBilibiliAac()
    const hash = createHash('sha256')
    let size = 0
    for await (const chunk of request.chunks(response)) {
      size += chunk.length
      if (size > MAX_AUDIO_BYTES) throw bilibiliError('BILIBILI_AUDIO_TOO_LARGE')
      if (length !== null && size > length) rejectAudio()
      validator.append(chunk)
      hash.update(chunk)
      await writeAll(file, chunk, request)
    }
    validator.finish()
    if (length !== null && length !== size) rejectAudio()
    request.check()
    await file.close().catch(() => {
      throw bilibiliError('BILIBILI_WRITE_FAILED')
    })
    file = undefined
    const completed = await ownedPath(destination, identity)
    request.check()
    if (!completed || completed.size !== BigInt(size)) throw bilibiliError('BILIBILI_WRITE_FAILED')
    finished = true
    return { sizeBytes: size, sha256: hash.digest('hex') }
  } finally {
    discardBilibiliBody(response)
    await file?.close().catch(() => {})
    // EXCL gives ownership of a newly created partial; leave an existing or replaced path alone.
    if (!finished && identity && (await ownedPath(destination, identity))) {
      await unlink(destination).catch(() => {})
    }
  }
}
