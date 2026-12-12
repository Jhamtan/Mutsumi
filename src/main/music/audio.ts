/**
 * Local audio handling: format sniffing, tag reading and copy staging.
 *
 * The extension only selects an expected format; the container and codec reported by the
 * parser decide whether the file is accepted, and video-carrying containers are rejected.
 * Staging copies bytes into the managed storage under an exclusive random name and hashes
 * them in the same pass, so a later commit can reference verified content.
 */
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, opendir, unlink } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { basename, extname, isAbsolute, join } from 'node:path'
import { parseFile } from 'music-metadata'
import type { MusicImportResult } from '../../common/music'
import { AppError } from '../errors'
import type { OperationGuard } from '../ipc/security'

const mediaTypes = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  webm: 'audio/webm'
} as const

type AudioExtension = keyof typeof mediaTypes
export const audioExtensions = Object.keys(mediaTypes)
export const MAX_IMPORT_FILES = 200
const MAX_SCAN_ENTRIES = 10_000
const MAX_AUDIO_BYTES = 512 * 1024 * 1024

export interface AudioMetadata {
  title: string
  artist: string | null
  album: string | null
  durationSeconds: number
  mimeType: string
  codec: string | null
  bitrate: number | null
  sampleRate: number | null
  channels: number | null
}

function extension(path: string): AudioExtension | null {
  const suffix = extname(path).slice(1).toLowerCase()
  return Object.prototype.hasOwnProperty.call(mediaTypes, suffix)
    ? (suffix as AudioExtension)
    : null
}

function fileInvalid(): AppError {
  return new AppError('The audio path is not a regular file.', 'MUSIC_FILE_INVALID')
}

export function isMissing(error: unknown): boolean {
  return error != null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT'
}

/** A checked descriptor keeps the streaming operation on the authorized file if its name changes. */
export async function openAudioFile(path: string, managed: boolean): Promise<FileHandle> {
  if (!isAbsolute(path)) throw fileInvalid()
  const before = await lstat(path)
  if (!before.isFile() || (managed && before.nlink !== 1)) throw fileInvalid()
  // O_NONBLOCK avoids waiting on special files if the name changes just before open.
  const file = await open(
    path,
    constants.O_RDONLY |
      (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK)
  )
  try {
    const stat = await file.stat()
    const after = await lstat(path)
    if (
      !stat.isFile() ||
      !after.isFile() ||
      (managed && stat.nlink !== 1) ||
      before.dev !== stat.dev ||
      before.ino !== stat.ino ||
      after.dev !== stat.dev ||
      after.ino !== stat.ino
    ) {
      throw fileInvalid()
    }
    return file
  } catch (error) {
    await file.close()
    throw error
  }
}

function audioInvalid(): AppError {
  return new AppError('The file does not contain supported audio.', 'MUSIC_UNSUPPORTED_AUDIO')
}

function positiveInteger(value: number | undefined): number | null {
  return typeof value === 'number' && value >= 1 && value <= 2_147_483_647
    ? Math.round(value)
    : null
}

export async function inspectAudio(
  filePath: string,
  fallbackTitle: string,
  fallbackDuration?: number
): Promise<AudioMetadata> {
  const ext = extension(filePath)
  if (!ext) throw audioInvalid()
  try {
    const { common, format } = await parseFile(filePath, { duration: true, skipCovers: true })
    const codec = format.codec?.slice(0, 80) ?? null
    const container = format.container ?? ''
    // The MIME type is not chosen from an untrusted extension alone. Reject video and mismatched containers.
    const supported = {
      mp3: container === 'MPEG' && /mpeg.*layer\s*(?:3|iii)\b/i.test(codec ?? ''),
      m4a: format.trackInfo.some(
        (track) => track.codecId === 'mp4a' && track.codecName === 'MPEG-4/AAC'
      ),
      aac: codec === 'AAC' && container.startsWith('ADTS/'),
      flac: container === 'FLAC',
      // The parser also returns names such as ADPCM and "non-PCM (N)" for compressed WAV files.
      wav: /^(?:WAVE|RF64)$/.test(container) && (codec === 'PCM' || codec === 'IEEE_FLOAT'),
      ogg: container === 'Ogg' && /vorbis|opus|flac/i.test(codec ?? ''),
      oga: container === 'Ogg' && /vorbis|opus|flac/i.test(codec ?? ''),
      opus: container === 'Ogg' && /opus/i.test(codec ?? ''),
      webm: /^EBML\/webm$/i.test(container) && /vorbis|opus/i.test(codec ?? '')
    }[ext]
    const duration = format.duration && format.duration > 0 ? format.duration : fallbackDuration
    if (
      !supported ||
      format.hasVideo ||
      !duration ||
      duration <= 0 ||
      !Number.isFinite(duration) ||
      !format.numberOfChannels
    )
      throw audioInvalid()
    return {
      title: common.title?.trim().slice(0, 255) || fallbackTitle.slice(0, 255),
      artist: common.artist?.trim().slice(0, 255) || null,
      album: common.album?.trim().slice(0, 255) || null,
      durationSeconds: duration,
      mimeType: mediaTypes[ext],
      codec,
      bitrate: positiveInteger(format.bitrate),
      sampleRate: positiveInteger(format.sampleRate),
      channels: positiveInteger(format.numberOfChannels)
    }
  } catch (error) {
    if (isMissing(error)) throw new AppError('The audio file is missing.', 'MUSIC_FILE_MISSING')
    if (error instanceof AppError) throw error
    // Parser diagnostics can include the user's file path or tags.
    throw audioInvalid()
  }
}

export async function scanAudioFolder(
  folder: string,
  guard: OperationGuard
): Promise<{ paths: string[]; issues: MusicImportResult['issues']; truncated: boolean }> {
  const paths: string[] = []
  const issues: MusicImportResult['issues'] = []
  const pending = [folder]
  let entries = 0
  while (pending.length) {
    guard()
    const current = pending.pop()!
    try {
      if (!(await lstat(current)).isDirectory()) continue
      for await (const entry of await opendir(current)) {
        guard()
        if (++entries > MAX_SCAN_ENTRIES) return { paths, issues, truncated: true }
        const path = join(current, entry.name)
        if (entry.isDirectory()) pending.push(path)
        if (entry.isFile() && extension(path)) {
          if (paths.length === MAX_IMPORT_FILES) return { paths, issues, truncated: true }
          paths.push(path)
        }
      }
    } catch (error) {
      guard()
      if (error instanceof AppError) throw error
      if (current === folder)
        throw new AppError('The selected audio folder cannot be read.', 'MUSIC_SCAN_FAILED')
      // A vanished or unreadable subfolder must not discard the rest of a native selection.
      if (issues.length === MAX_IMPORT_FILES) return { paths, issues, truncated: true }
      issues.push({ name: basename(current), code: 'MUSIC_SCAN_FAILED' })
    }
  }
  return { paths, issues, truncated: false }
}

/** Copy from an approved source to an exclusive, randomly named destination. */
export async function stageAudioCopy(
  source: string,
  destinationArea: string,
  guard: OperationGuard,
  managed = false
): Promise<{ filePath: string; sha256: string; sizeBytes: number; fallbackTitle: string }> {
  guard()
  const ext = extension(source)
  if (!ext) throw audioInvalid()
  const filePath = join(destinationArea, `${randomUUID()}.${ext}`)
  const hash = createHash('sha256')
  let sizeBytes = 0
  let incoming: FileHandle | undefined
  let outgoing: FileHandle | undefined
  try {
    incoming = await openAudioFile(source, managed)
    const info = await incoming.stat()
    if (!info.size || info.size > MAX_AUDIO_BYTES)
      throw new AppError(
        'Audio file is empty or exceeds the import size limit.',
        'MUSIC_AUDIO_SIZE'
      )
    guard()
    outgoing = await open(filePath, 'wx', 0o600)
    for await (const chunk of incoming.createReadStream()) {
      guard()
      sizeBytes += chunk.length
      if (sizeBytes > MAX_AUDIO_BYTES) {
        throw new AppError('Audio exceeds the import size limit.', 'MUSIC_AUDIO_SIZE')
      }
      hash.update(chunk)
      await outgoing.writeFile(chunk)
    }
    const after = await lstat(source)
    if (
      sizeBytes !== info.size ||
      after.dev !== info.dev ||
      after.ino !== info.ino ||
      after.mtimeMs !== info.mtimeMs
    )
      throw fileInvalid()
    // Flush the staged bytes before a caller can commit a database row pointing at them.
    await outgoing.sync()
    await outgoing.close()
    guard()
    return {
      filePath,
      sha256: hash.digest('hex'),
      sizeBytes,
      fallbackTitle: basename(source, extname(source))
    }
  } catch (error) {
    await incoming?.close().catch(() => undefined)
    if (outgoing) {
      await outgoing.close().catch(() => undefined)
      await unlink(filePath).catch(() => undefined)
    }
    if (error instanceof AppError) throw error
    throw new AppError(
      isMissing(error) ? 'The audio file is missing.' : 'Unable to copy the audio file.',
      isMissing(error) ? 'MUSIC_FILE_MISSING' : 'MUSIC_COPY_FAILED'
    )
  }
}
