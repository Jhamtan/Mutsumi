/**
 * QQ Music provider.
 *
 * Uses the public web search and lyric endpoints with a qq.com Referer. Lyric payloads
 * may be Base64 encoded unless `nobase64=1` is honored and may contain HTML entities, so
 * both forms are decoded defensively before the text is accepted.
 */
import {
  LYRIC_USER_AGENT,
  LyricHttp,
  decodeLyricBase64,
  decodeLyricEntities,
  lyricObject,
  selectBestLyricCandidate,
  type LyricProviderOptions
} from './http'
import { lyricError } from './errors'
import { buildLyricQueryText } from './terms'
import type {
  LyricProvider,
  LyricProviderMatch,
  LyricProviderSource,
  LyricProviderTerm
} from './types'

// The older `client_search_cp` endpoint currently answers HTTP 500 for public
// requests; `search_cp` serves the same `data.song.list` shape and stays reachable.
const QQ_SEARCH_URL = 'https://c.y.qq.com/soso/fcgi-bin/search_cp'
const QQ_LYRIC_URL = 'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg'
const QQ_HEADERS: Record<string, string> = {
  Referer: 'https://y.qq.com/',
  'User-Agent': LYRIC_USER_AGENT,
  Accept: 'application/json'
}

// QQ reports instrumental placeholders as ordinary lyric text. Matching them as
// instrumental keeps the chain from caching a bogus "no lyrics" line as a real match.
const QQ_INSTRUMENTAL_MARKER = '\u6ca1\u6709\u586b\u8bcd\u7684\u7eaf\u97f3\u4e50'

interface QqCandidate {
  songmid: string
  title: string
  artist: string | null
  durationSeconds: number | null
}

const QQ_BUSINESS_FIELDS = ['code', 'retcode', 'data', 'lyric', 'trans']

function qqPayload(payload: unknown): Record<string, unknown> {
  const record = lyricObject(payload)
  if (!record) throw lyricError('LYRIC_PARSE_FAILED')
  if (!QQ_BUSINESS_FIELDS.some((field) => record[field] !== undefined)) {
    throw lyricError('LYRIC_PARSE_FAILED')
  }
  const codes = [record.code, record.retcode].filter(
    (value): value is number => typeof value === 'number'
  )
  if (codes.includes(429)) throw lyricError('LYRIC_RATE_LIMITED')
  if (codes.some((code) => code !== 0)) throw lyricError('LYRIC_UNAVAILABLE')
  return record
}

function parseQqCandidates(payload: unknown): QqCandidate[] {
  const record = qqPayload(payload)
  if (record.data === undefined || record.data === null) return []
  const data = lyricObject(record.data)
  if (!data) throw lyricError('LYRIC_PARSE_FAILED')
  if (data.song === undefined || data.song === null) return []
  const song = lyricObject(data.song)
  if (!song) throw lyricError('LYRIC_PARSE_FAILED')
  if (song.list === undefined || song.list === null) return []
  if (!Array.isArray(song.list)) throw lyricError('LYRIC_PARSE_FAILED')

  const candidates: QqCandidate[] = []
  for (const entry of song.list) {
    const item = lyricObject(entry)
    if (!item) continue
    const songmid =
      typeof item.songmid === 'string' && item.songmid.trim() ? item.songmid.trim() : null
    const title = typeof item.songname === 'string' ? item.songname : ''
    if (!songmid || !title.trim()) continue

    // `search_cp` returns `singer`; older/alternate payloads use `singers`.
    const singers = Array.isArray(item.singer)
      ? item.singer
      : Array.isArray(item.singers)
        ? item.singers
        : []
    const artist = singers
      .map((singer) => lyricObject(singer)?.name)
      .filter((name): name is string => typeof name === 'string' && !!name.trim())
      .join(' / ')
    const interval =
      typeof item.interval === 'number' && Number.isFinite(item.interval) && item.interval > 0
        ? item.interval
        : null
    candidates.push({
      songmid,
      title,
      artist: artist || null,
      durationSeconds: interval
    })
  }
  return candidates
}

function parseQqLyric(payload: unknown, providerTrackId: string): LyricProviderMatch | null {
  const record = qqPayload(payload)
  if (record.lyric === undefined || record.lyric === null) return null
  if (typeof record.lyric !== 'string') throw lyricError('LYRIC_PARSE_FAILED')
  const lrcText = decodeLyricEntities(decodeLyricBase64(record.lyric)).trim()
  if (!lrcText) return null
  if (lrcText.includes(QQ_INSTRUMENTAL_MARKER)) {
    return { status: 'instrumental', providerTrackId }
  }

  let translatedLrcText: string | null = null
  if (typeof record.trans === 'string' && record.trans.trim()) {
    const translated = decodeLyricEntities(decodeLyricBase64(record.trans)).trim()
    if (translated) translatedLrcText = translated
  }
  return { status: 'matched', providerTrackId, lrcText, translatedLrcText }
}

export class QqmusicProvider implements LyricProvider {
  readonly source: LyricProviderSource = 'qqmusic'
  private readonly http: LyricHttp

  constructor(options: LyricProviderOptions = {}) {
    this.http = new LyricHttp({ ...options, provider: 'qqmusic' })
  }

  async lookup(term: LyricProviderTerm, guard: () => void): Promise<LyricProviderMatch | null> {
    guard()
    const title = term.title.trim()
    if (!title) return null

    const searchParams = new URLSearchParams({
      w: buildLyricQueryText({ title, artist: term.artist }),
      format: 'json',
      p: '1',
      n: '5',
      t: '0'
    })
    const searchPayload = await this.http.json(
      `${QQ_SEARCH_URL}?${searchParams.toString()}`,
      guard,
      { headers: QQ_HEADERS }
    )
    if (searchPayload === null) return null
    guard()

    const candidates = parseQqCandidates(searchPayload)
    if (candidates.length === 0) return null
    const best = selectBestLyricCandidate({ ...term, title }, candidates, (candidate) => ({
      title: candidate.title,
      artist: candidate.artist,
      durationSeconds: candidate.durationSeconds
    }))
    if (!best) return null
    guard()

    const lyricParams = new URLSearchParams({
      songmid: best.songmid,
      format: 'json',
      nobase64: '1'
    })
    const lyricPayload = await this.http.json(`${QQ_LYRIC_URL}?${lyricParams.toString()}`, guard, {
      headers: QQ_HEADERS
    })
    if (lyricPayload === null) return null
    guard()
    return parseQqLyric(lyricPayload, best.songmid)
  }
}
