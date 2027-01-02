/**
 * NetEase Cloud Music provider.
 *
 * Uses the public web search and lyric endpoints. The upstream returns Chinese
 * placeholder text for instrumental tracks and tracks without lyrics; those markers are
 * matched as Unicode escapes so the source file stays ASCII-only. Song durations are
 * reported in milliseconds and normalized to seconds for candidate selection.
 */
import { LyricHttp, lyricObject, selectBestLyricCandidate, type LyricProviderOptions } from './http'
import { lyricError } from './errors'
import { buildLyricQueryText } from './terms'
import type {
  LyricProvider,
  LyricProviderMatch,
  LyricProviderSource,
  LyricProviderTerm
} from './types'

const NETEASE_SEARCH_URL = 'https://music.163.com/api/search/get'
const NETEASE_LYRIC_URL = 'https://music.163.com/api/song/lyric'
const NETEASE_HEADERS: Record<string, string> = {
  Referer: 'https://music.163.com/'
}

// NetEase returns these Chinese placeholders instead of structured instrumental flags.
// "Instrumental music" marks an instrumental track; "No lyrics yet" means no result.
const NETEASE_INSTRUMENTAL_MARKER = '\u7eaf\u97f3\u4e50'
const NETEASE_NO_LYRICS_MARKER = '\u6682\u65e0\u6b4c\u8bcd'

interface NeteaseCandidate {
  id: string
  title: string
  artist: string | null
  durationSeconds: number | null
}

const NETEASE_BUSINESS_FIELDS = ['code', 'result', 'lrc', 'tlyric', 'nolyric', 'uncollected']

function neteasePayload(payload: unknown): Record<string, unknown> {
  const record = lyricObject(payload)
  if (!record) throw lyricError('LYRIC_PARSE_FAILED')
  if (!NETEASE_BUSINESS_FIELDS.some((field) => record[field] !== undefined)) {
    throw lyricError('LYRIC_PARSE_FAILED')
  }
  const code = typeof record.code === 'number' ? record.code : null
  if (code === 429) throw lyricError('LYRIC_RATE_LIMITED')
  if (code !== null && code !== 200) throw lyricError('LYRIC_UNAVAILABLE')
  return record
}

function parseNeteaseCandidates(payload: unknown): NeteaseCandidate[] {
  const record = neteasePayload(payload)
  if (record.result === undefined || record.result === null) return []
  const result = lyricObject(record.result)
  if (!result) throw lyricError('LYRIC_PARSE_FAILED')
  if (result.songs === undefined || result.songs === null) return []
  if (!Array.isArray(result.songs)) throw lyricError('LYRIC_PARSE_FAILED')

  const candidates: NeteaseCandidate[] = []
  for (const entry of result.songs) {
    const item = lyricObject(entry)
    if (!item) continue
    const rawId = item.id
    const id =
      typeof rawId === 'number' && Number.isFinite(rawId)
        ? String(rawId)
        : typeof rawId === 'string' && rawId.trim()
          ? rawId.trim()
          : null
    const title = typeof item.name === 'string' ? item.name : ''
    if (!id || !title.trim()) continue

    // Newer responses use `ar`/`dt`; the documented endpoint uses `artists`/`duration`.
    const rawArtists = Array.isArray(item.artists)
      ? item.artists
      : Array.isArray(item.ar)
        ? item.ar
        : []
    const artist = rawArtists
      .map((artist) => lyricObject(artist)?.name)
      .filter((name): name is string => typeof name === 'string' && !!name.trim())
      .join(' / ')
    const rawDuration = typeof item.duration === 'number' ? item.duration : item.dt
    const durationSeconds =
      typeof rawDuration === 'number' && Number.isFinite(rawDuration) && rawDuration > 0
        ? rawDuration / 1000
        : null

    candidates.push({ id, title, artist: artist || null, durationSeconds })
  }
  return candidates
}

function parseNeteaseLyric(payload: unknown, providerTrackId: string): LyricProviderMatch | null {
  const record = neteasePayload(payload)
  if (record.nolyric === true || record.uncollected === true) return null
  if (record.lrc === undefined || record.lrc === null) return null
  const lrc = lyricObject(record.lrc)
  if (!lrc) throw lyricError('LYRIC_PARSE_FAILED')
  if (lrc.lyric === undefined || lrc.lyric === null) return null
  if (typeof lrc.lyric !== 'string') throw lyricError('LYRIC_PARSE_FAILED')

  const lrcText = lrc.lyric.trim()
  if (!lrcText) return null
  if (lrcText.includes(NETEASE_INSTRUMENTAL_MARKER)) {
    return { status: 'instrumental', providerTrackId }
  }
  if (lrcText.includes(NETEASE_NO_LYRICS_MARKER)) return null

  let translatedLrcText: string | null = null
  const tlyric = lyricObject(record.tlyric)
  if (tlyric && typeof tlyric.lyric === 'string') {
    const translated = tlyric.lyric.trim()
    if (translated) translatedLrcText = translated
  }
  return { status: 'matched', providerTrackId, lrcText, translatedLrcText }
}

export class NeteaseProvider implements LyricProvider {
  readonly source: LyricProviderSource = 'netease'
  private readonly http: LyricHttp

  constructor(options: LyricProviderOptions = {}) {
    this.http = new LyricHttp({ ...options, provider: 'netease' })
  }

  async lookup(term: LyricProviderTerm, guard: () => void): Promise<LyricProviderMatch | null> {
    guard()
    const title = term.title.trim()
    if (!title) return null

    const searchParams = new URLSearchParams({
      type: '1',
      limit: '5',
      s: buildLyricQueryText({ title, artist: term.artist })
    })
    const searchPayload = await this.http.json(
      `${NETEASE_SEARCH_URL}?${searchParams.toString()}`,
      guard,
      { headers: NETEASE_HEADERS }
    )
    if (searchPayload === null) return null
    guard()

    const candidates = parseNeteaseCandidates(searchPayload)
    if (candidates.length === 0) return null
    const best = selectBestLyricCandidate({ ...term, title }, candidates, (candidate) => ({
      title: candidate.title,
      artist: candidate.artist,
      durationSeconds: candidate.durationSeconds
    }))
    if (!best) return null
    guard()

    const lyricParams = new URLSearchParams({ id: best.id, lv: '1', kv: '1', tv: '-1' })
    const lyricPayload = await this.http.json(
      `${NETEASE_LYRIC_URL}?${lyricParams.toString()}`,
      guard,
      { headers: NETEASE_HEADERS }
    )
    if (lyricPayload === null) return null
    guard()
    return parseNeteaseLyric(lyricPayload, best.id)
  }
}
