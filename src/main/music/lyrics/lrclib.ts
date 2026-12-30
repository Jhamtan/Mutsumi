/**
 * LRCLIB provider.
 *
 * Uses the public `/api/search` endpoint with a descriptive User-Agent as required by
 * LRCLIB. Candidates are filtered by duration tolerance, then ranked so synced lyrics
 * beat plain lyrics and the closest recording wins. Network failures, timeouts and 5xx
 * responses are retried once; rate limits are never retried.
 */
import {
  LYRIC_RETRY_DELAY_MS,
  LYRIC_USER_AGENT,
  LyricHttp,
  lyricObject,
  selectBestLyricCandidate,
  type LyricProviderOptions
} from './http'
import { lyricError } from './errors'
import type {
  LyricProvider,
  LyricProviderMatch,
  LyricProviderSource,
  LyricProviderTerm
} from './types'

const LRCLIB_SEARCH_URL = 'https://lrclib.net/api/search'
const LRCLIB_HEADERS: Record<string, string> = {
  'User-Agent': LYRIC_USER_AGENT,
  Accept: 'application/json'
}

interface LrclibCandidateBase {
  id: string
  title: string
  artist: string | null
  durationSeconds: number | null
}

type LrclibCandidate =
  | (LrclibCandidateBase & { kind: 'synced' | 'plain'; lrcText: string })
  | (LrclibCandidateBase & { kind: 'instrumental' })

const LRCLIB_PREFERENCE: Record<LrclibCandidate['kind'], number> = {
  synced: 2,
  plain: 1,
  instrumental: 0
}

function parseLrclibCandidate(value: unknown): LrclibCandidate | null {
  const item = lyricObject(value)
  if (!item) return null
  const rawId = item.id
  const id =
    typeof rawId === 'number' && Number.isFinite(rawId)
      ? String(rawId)
      : typeof rawId === 'string' && rawId.trim()
        ? rawId.trim()
        : null
  if (!id) return null

  const base: LrclibCandidateBase = {
    id,
    title: typeof item.trackName === 'string' ? item.trackName : '',
    artist: typeof item.artistName === 'string' && item.artistName.trim() ? item.artistName : null,
    durationSeconds:
      typeof item.duration === 'number' && Number.isFinite(item.duration) && item.duration > 0
        ? item.duration
        : null
  }

  if (item.instrumental === true) return { ...base, kind: 'instrumental' }

  const synced = typeof item.syncedLyrics === 'string' ? item.syncedLyrics.trim() : ''
  if (synced) return { ...base, kind: 'synced', lrcText: synced }
  const plain = typeof item.plainLyrics === 'string' ? item.plainLyrics.trim() : ''
  if (plain) return { ...base, kind: 'plain', lrcText: plain }
  return null
}

export class LrclibProvider implements LyricProvider {
  readonly source: LyricProviderSource = 'lrclib'
  private readonly http: LyricHttp
  private readonly retryDelayMs: number

  constructor(options: LyricProviderOptions = {}) {
    this.http = new LyricHttp({ ...options, provider: 'lrclib' })
    this.retryDelayMs = Math.max(0, options.retryDelayMs ?? LYRIC_RETRY_DELAY_MS)
  }

  async lookup(term: LyricProviderTerm, guard: () => void): Promise<LyricProviderMatch | null> {
    guard()
    const title = term.title.trim()
    if (!title) return null

    const params = new URLSearchParams({ track_name: title })
    const artist = term.artist?.trim()
    if (artist) params.set('artist_name', artist)
    if (Number.isFinite(term.durationSeconds) && term.durationSeconds > 0) {
      params.set('duration', String(Math.round(term.durationSeconds)))
    }

    const payload = await this.http.json(`${LRCLIB_SEARCH_URL}?${params.toString()}`, guard, {
      headers: LRCLIB_HEADERS,
      retries: 1,
      retryDelayMs: this.retryDelayMs
    })
    if (payload === null) return null
    if (!Array.isArray(payload)) throw lyricError('LYRIC_PARSE_FAILED')
    guard()

    const candidates: LrclibCandidate[] = []
    for (const entry of payload) {
      const candidate = parseLrclibCandidate(entry)
      if (candidate) candidates.push(candidate)
    }
    if (candidates.length === 0) return null

    const best = selectBestLyricCandidate(
      term,
      candidates,
      (candidate) => ({
        title: candidate.title,
        artist: candidate.artist,
        durationSeconds: candidate.durationSeconds
      }),
      {
        prefer: (candidate) => LRCLIB_PREFERENCE[candidate.kind],
        requireTitle: true,
        // LRCLIB's search already filters by artist; rank artist matches without rejecting
        // labels that differ only in credited names.
        requireArtist: false
      }
    )
    if (!best) return null

    if (best.kind === 'instrumental') {
      return { status: 'instrumental', providerTrackId: best.id }
    }
    return {
      status: 'matched',
      providerTrackId: best.id,
      lrcText: best.lrcText,
      translatedLrcText: null
    }
  }
}
