/**
 * Contracts shared by the lyric engine (providers and fallback ordering) and the
 * persistence service. Keeping them in one module lets both halves be developed and
 * tested independently without importing each other's implementation details.
 */
import type { LyricSearchSource, LyricSource } from '../../../common/music'

export type LyricProviderSource = Exclude<LyricSource, 'manual'>

export const LYRIC_PROVIDER_ORDER: readonly LyricProviderSource[] = ['lrclib', 'netease', 'qqmusic']

export const LYRIC_ERROR_CODES = [
  'LYRIC_TIMEOUT',
  'LYRIC_RATE_LIMITED',
  'LYRIC_PARSE_FAILED',
  'LYRIC_UNAVAILABLE'
] as const
export type LyricErrorCode = (typeof LYRIC_ERROR_CODES)[number]

/** One search attempt: normalized title plus optional artist and track length. */
export interface LyricProviderTerm {
  title: string
  artist: string | null
  durationSeconds: number
}

/** A provider either found lyrics, found an explicit instrumental track, or returns null. */
export interface LyricProviderMatch {
  status: 'matched' | 'instrumental'
  providerTrackId: string | null
  lrcText?: string
  translatedLrcText?: string | null
}

/** A pluggable upstream. Implementations normalize failures into `AppError` with LYRIC_* codes. */
export interface LyricProvider {
  readonly source: LyricProviderSource
  /** Resolves null for "no result"; throws `AppError` (LYRIC_*) for transport or parse errors. */
  lookup(term: LyricProviderTerm, guard: () => void): Promise<LyricProviderMatch | null>
}

/** Inputs available from the stored track; all fields are plain metadata, never a file path. */
export interface LyricEngineQuery {
  originalTitle: string | null
  translatedTitle: string | null
  rawTitle: string | null
  artist: string | null
  durationSeconds: number
}

/** User-edited search terms; when either is present only the override round is attempted. */
export interface LyricSearchOverride {
  title?: string
  artist?: string
}

export interface LyricEngineRequest {
  source: LyricSearchSource
  override?: LyricSearchOverride
}

export type LyricEngineResult =
  | {
      status: 'matched'
      source: LyricProviderSource
      providerTrackId: string | null
      lrcText: string
      translatedLrcText: string | null
    }
  | {
      status: 'instrumental'
      source: LyricProviderSource
      providerTrackId: string | null
    }
  | { status: 'not_found'; source: null }
  | { status: 'error'; source: LyricProviderSource | null; errorCode: LyricErrorCode }

/** Engine surface consumed by the lyric service. */
export interface LyricSearchEngine {
  search(
    query: LyricEngineQuery,
    request: LyricEngineRequest,
    guard: () => void
  ): Promise<LyricEngineResult>
}

/** Builds the ordered, de-duplicated search rounds for a track. */
export interface LyricSearchTerm {
  title: string
  artist: string | null
  durationSeconds: number
}
