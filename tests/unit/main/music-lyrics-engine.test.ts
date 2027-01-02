import { describe, expect, it, vi } from 'vitest'
import { AppError } from '../../../src/main/errors'
import logger from '../../../src/main/logger'
import {
  LYRIC_SEARCH_TIMEOUT_MS,
  LyricEngine,
  createLyricEngine
} from '../../../src/main/music/lyrics/engine'
import {
  isLyricAppError,
  isLyricErrorCode,
  lyricError
} from '../../../src/main/music/lyrics/errors'
import {
  LYRIC_USER_AGENT,
  decodeLyricBase64,
  decodeLyricEntities,
  parseLyricJson
} from '../../../src/main/music/lyrics/http'
import { LrclibProvider } from '../../../src/main/music/lyrics/lrclib'
import { NeteaseProvider } from '../../../src/main/music/lyrics/netease'
import { QqmusicProvider } from '../../../src/main/music/lyrics/qqmusic'
import { buildLyricSearchTerms, normalizeLyricArtist } from '../../../src/main/music/lyrics/terms'
import type {
  LyricEngineQuery,
  LyricErrorCode,
  LyricProviderMatch,
  LyricProviderSource,
  LyricProviderTerm
} from '../../../src/main/music/lyrics/types'

vi.mock('../../../src/main/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

type Lookup = (term: LyricProviderTerm, guard: () => void) => Promise<LyricProviderMatch | null>

function fakeProvider(source: LyricProviderSource, lookup: Lookup = async () => null) {
  return { source, lookup: vi.fn<Lookup>(lookup) }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function inputUrl(input: Parameters<typeof fetch>[0]): URL {
  return new URL(input instanceof Request ? input.url : input.toString())
}

function mockFetch(
  handler: (url: URL, init: RequestInit | undefined) => Response | Promise<Response>
) {
  return vi.fn<typeof fetch>(async (input, init) => {
    return await handler(inputUrl(input), init)
  })
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

async function expectLyricFailure(promise: Promise<unknown>, code: LyricErrorCode): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(AppError)
  await expect(promise).rejects.toMatchObject({ code })
}

const live = (): void => {}
const fast = { throttleMs: 0, timeoutMs: 250, retryDelayMs: 1, guardPollMs: 5 }
const term: LyricProviderTerm = { title: 'Blue Bird', artist: 'Artist', durationSeconds: 200 }

function cancelledError(): AppError {
  return new AppError('The lyric lookup was cancelled.', 'OPERATION_CANCELLED')
}

describe('lyric errors', () => {
  it('builds AppError instances with stable codes and English messages', () => {
    const error = lyricError('LYRIC_RATE_LIMITED')
    expect(error).toBeInstanceOf(AppError)
    expect(error.code).toBe('LYRIC_RATE_LIMITED')
    expect(error.message).toBe('The lyric provider is rate limiting requests.')
    expect(isLyricAppError(error)).toBe(true)
    expect(isLyricErrorCode('LYRIC_TIMEOUT')).toBe(true)
    expect(isLyricErrorCode('OPERATION_CANCELLED')).toBe(false)
    expect(isLyricAppError(cancelledError())).toBe(false)
    expect(isLyricAppError(new Error('plain failure'))).toBe(false)
  })
})

describe('buildLyricSearchTerms', () => {
  const query: LyricEngineQuery = {
    originalTitle: 'Original Song',
    translatedTitle: 'Translated Song',
    rawTitle: 'Raw Upload Title',
    artist: 'Artist',
    durationSeconds: 215
  }

  it('orders original, translated, then raw title rounds', () => {
    expect(buildLyricSearchTerms(query)).toEqual([
      { title: 'Original Song', artist: 'Artist', durationSeconds: 215 },
      { title: 'Translated Song', artist: 'Artist', durationSeconds: 215 },
      { title: 'Raw Upload Title', artist: 'Artist', durationSeconds: 215 }
    ])
  })

  it('de-duplicates titles case-insensitively', () => {
    expect(
      buildLyricSearchTerms({
        ...query,
        originalTitle: 'Song',
        translatedTitle: 'song',
        rawTitle: 'SONG'
      })
    ).toEqual([{ title: 'Song', artist: 'Artist', durationSeconds: 215 }])
    expect(
      buildLyricSearchTerms({
        ...query,
        translatedTitle: '  original   song ',
        rawTitle: 'Raw Upload Title'
      })
    ).toEqual([
      { title: 'Original Song', artist: 'Artist', durationSeconds: 215 },
      { title: 'Raw Upload Title', artist: 'Artist', durationSeconds: 215 }
    ])
  })

  it('falls back to translated and raw titles when the original title is missing', () => {
    expect(buildLyricSearchTerms({ ...query, originalTitle: null })).toEqual([
      { title: 'Translated Song', artist: 'Artist', durationSeconds: 215 },
      { title: 'Raw Upload Title', artist: 'Artist', durationSeconds: 215 }
    ])
    expect(buildLyricSearchTerms({ ...query, originalTitle: null, translatedTitle: null })).toEqual(
      [{ title: 'Raw Upload Title', artist: 'Artist', durationSeconds: 215 }]
    )
    expect(
      buildLyricSearchTerms({
        ...query,
        originalTitle: null,
        translatedTitle: '   ',
        rawTitle: null
      })
    ).toEqual([])
  })

  it('uses a single round when a manual override is present', () => {
    expect(buildLyricSearchTerms(query, { title: '  Custom Title  ' })).toEqual([
      { title: 'Custom Title', artist: 'Artist', durationSeconds: 215 }
    ])
    expect(buildLyricSearchTerms(query, { artist: '  Other Artist ' })).toEqual([
      { title: 'Original Song', artist: 'Other Artist', durationSeconds: 215 }
    ])
    expect(
      buildLyricSearchTerms({ ...query, originalTitle: null }, { artist: 'Other Artist' })
    ).toEqual([{ title: 'Translated Song', artist: 'Other Artist', durationSeconds: 215 }])
    expect(buildLyricSearchTerms(query, { title: 'Custom Title', artist: 'Other Artist' })).toEqual(
      [{ title: 'Custom Title', artist: 'Other Artist', durationSeconds: 215 }]
    )
  })

  it('ignores blank override fields and keeps the normal rounds', () => {
    expect(buildLyricSearchTerms(query, { title: '   ', artist: '' })).toEqual(
      buildLyricSearchTerms(query)
    )
    expect(buildLyricSearchTerms(query, { title: '   ', artist: 'Other Artist' })).toEqual([
      { title: 'Original Song', artist: 'Other Artist', durationSeconds: 215 }
    ])
  })

  it('normalizes artist whitespace and treats blank artists as null', () => {
    expect(normalizeLyricArtist('  Artist \t  Name  ')).toBe('Artist Name')
    expect(normalizeLyricArtist('   ')).toBeNull()
    expect(normalizeLyricArtist(null)).toBeNull()
    expect(buildLyricSearchTerms({ ...query, artist: '  Artist\u3000Name  ' })[0]).toEqual({
      title: 'Original Song',
      artist: 'Artist Name',
      durationSeconds: 215
    })
    expect(buildLyricSearchTerms({ ...query, artist: '   ' })[0].artist).toBeNull()
  })

  it('normalizes unusable durations to zero', () => {
    expect(
      buildLyricSearchTerms({ ...query, durationSeconds: Number.NaN })[0].durationSeconds
    ).toBe(0)
    expect(buildLyricSearchTerms({ ...query, durationSeconds: -3 })[0].durationSeconds).toBe(0)
  })
})

describe('LyricEngine', () => {
  const query: LyricEngineQuery = {
    originalTitle: 'Original Song',
    translatedTitle: 'Translated Song',
    rawTitle: 'Raw Upload Title',
    artist: 'Artist',
    durationSeconds: 215
  }

  it('falls back through providers in fixed order and stops at the first match', async () => {
    const lrclib = fakeProvider('lrclib')
    const netease = fakeProvider('netease')
    const qqmusic = fakeProvider('qqmusic', async () => ({
      status: 'matched',
      providerTrackId: 'q-1',
      lrcText: '[00:00.00]qq lyric',
      translatedLrcText: '[00:00.00]qq translation'
    }))
    const engine = createLyricEngine({ providers: { lrclib, netease, qqmusic } })

    await expect(engine.search(query, { source: 'auto' }, live)).resolves.toEqual({
      status: 'matched',
      source: 'qqmusic',
      providerTrackId: 'q-1',
      lrcText: '[00:00.00]qq lyric',
      translatedLrcText: '[00:00.00]qq translation'
    })
    expect(lrclib.lookup.mock.calls.map(([callTerm]) => callTerm.title)).toEqual([
      'Original Song',
      'Translated Song',
      'Raw Upload Title'
    ])
    expect(netease.lookup).toHaveBeenCalledTimes(3)
    expect(qqmusic.lookup).toHaveBeenCalledTimes(1)
  })

  it('continues with the next provider after an LRCLIB error', async () => {
    const lrclib = fakeProvider('lrclib', async () => {
      throw lyricError('LYRIC_UNAVAILABLE')
    })
    const netease = fakeProvider('netease', async () => ({
      status: 'matched',
      providerTrackId: 'n-1',
      lrcText: '[00:00.00]netease lyric',
      translatedLrcText: '   '
    }))
    const qqmusic = fakeProvider('qqmusic')
    const engine = createLyricEngine({ providers: { lrclib, netease, qqmusic } })

    await expect(engine.search(query, { source: 'auto' }, live)).resolves.toEqual({
      status: 'matched',
      source: 'netease',
      providerTrackId: 'n-1',
      lrcText: '[00:00.00]netease lyric',
      translatedLrcText: null
    })
    expect(lrclib.lookup).toHaveBeenCalledTimes(1)
    expect(netease.lookup).toHaveBeenCalledTimes(1)
    expect(qqmusic.lookup).not.toHaveBeenCalled()
  })

  it('returns an LRCLIB instrumental result immediately and stops the search', async () => {
    const lrclib = fakeProvider('lrclib', async () => ({
      status: 'instrumental',
      providerTrackId: '42'
    }))
    const netease = fakeProvider('netease')
    const qqmusic = fakeProvider('qqmusic')
    const engine = createLyricEngine({ providers: { lrclib, netease, qqmusic } })

    await expect(engine.search(query, { source: 'auto' }, live)).resolves.toEqual({
      status: 'instrumental',
      source: 'lrclib',
      providerTrackId: '42'
    })
    expect(lrclib.lookup).toHaveBeenCalledTimes(1)
    expect(netease.lookup).not.toHaveBeenCalled()
    expect(qqmusic.lookup).not.toHaveBeenCalled()
  })

  it('treats an instrumental result from a fallback provider as final', async () => {
    const lrclib = fakeProvider('lrclib')
    const netease = fakeProvider('netease', async () => ({
      status: 'instrumental',
      providerTrackId: 'n-2'
    }))
    const qqmusic = fakeProvider('qqmusic')
    const engine = createLyricEngine({ providers: { lrclib, netease, qqmusic } })

    await expect(engine.search(query, { source: 'auto' }, live)).resolves.toEqual({
      status: 'instrumental',
      source: 'netease',
      providerTrackId: 'n-2'
    })
    expect(lrclib.lookup).toHaveBeenCalledTimes(3)
    expect(qqmusic.lookup).not.toHaveBeenCalled()
  })

  it('returns not_found only when every provider finishes without an error', async () => {
    const lrclib = fakeProvider('lrclib')
    const netease = fakeProvider('netease')
    const qqmusic = fakeProvider('qqmusic')
    const engine = createLyricEngine({ providers: { lrclib, netease, qqmusic } })

    await expect(engine.search(query, { source: 'auto' }, live)).resolves.toEqual({
      status: 'not_found',
      source: null
    })
    expect(lrclib.lookup).toHaveBeenCalledTimes(3)
    expect(netease.lookup).toHaveBeenCalledTimes(3)
    expect(qqmusic.lookup).toHaveBeenCalledTimes(3)
  })

  it('returns an error when any provider fails even if another provider had no results', async () => {
    const lrclib = fakeProvider('lrclib')
    const netease = fakeProvider('netease', async () => {
      throw lyricError('LYRIC_RATE_LIMITED')
    })
    const qqmusic = fakeProvider('qqmusic')
    const engine = createLyricEngine({ providers: { lrclib, netease, qqmusic } })

    await expect(engine.search(query, { source: 'auto' }, live)).resolves.toEqual({
      status: 'error',
      source: 'netease',
      errorCode: 'LYRIC_RATE_LIMITED'
    })
    expect(lrclib.lookup).toHaveBeenCalledTimes(3)
    expect(netease.lookup).toHaveBeenCalledTimes(1)
    expect(qqmusic.lookup).toHaveBeenCalledTimes(3)
  })

  it('reports the last provider error code', async () => {
    const lrclib = fakeProvider('lrclib', async () => {
      throw lyricError('LYRIC_TIMEOUT')
    })
    const netease = fakeProvider('netease', async () => {
      throw lyricError('LYRIC_PARSE_FAILED')
    })
    const qqmusic = fakeProvider('qqmusic')
    const engine = createLyricEngine({ providers: { lrclib, netease, qqmusic } })

    await expect(engine.search(query, { source: 'auto' }, live)).resolves.toEqual({
      status: 'error',
      source: 'netease',
      errorCode: 'LYRIC_PARSE_FAILED'
    })
    expect(qqmusic.lookup).toHaveBeenCalledTimes(3)
  })

  it('runs only the forced provider and still applies title rounds', async () => {
    const lrclib = fakeProvider('lrclib')
    const netease = fakeProvider('netease')
    const qqmusic = fakeProvider('qqmusic', async (callTerm) =>
      callTerm.title === 'Translated Song'
        ? { status: 'matched', providerTrackId: 'q-2', lrcText: '[00:00.00]second round' }
        : null
    )
    const engine = createLyricEngine({ providers: { lrclib, netease, qqmusic } })

    await expect(engine.search(query, { source: 'qqmusic' }, live)).resolves.toEqual({
      status: 'matched',
      source: 'qqmusic',
      providerTrackId: 'q-2',
      lrcText: '[00:00.00]second round',
      translatedLrcText: null
    })
    expect(qqmusic.lookup.mock.calls.map(([callTerm]) => callTerm.title)).toEqual([
      'Original Song',
      'Translated Song'
    ])
    expect(lrclib.lookup).not.toHaveBeenCalled()
    expect(netease.lookup).not.toHaveBeenCalled()
  })

  it('returns a forced provider error without consulting other providers', async () => {
    const lrclib = fakeProvider('lrclib')
    const netease = fakeProvider('netease', async () => {
      throw lyricError('LYRIC_UNAVAILABLE')
    })
    const qqmusic = fakeProvider('qqmusic')
    const engine = createLyricEngine({ providers: { lrclib, netease, qqmusic } })

    await expect(engine.search(query, { source: 'netease' }, live)).resolves.toEqual({
      status: 'error',
      source: 'netease',
      errorCode: 'LYRIC_UNAVAILABLE'
    })
    expect(lrclib.lookup).not.toHaveBeenCalled()
    expect(qqmusic.lookup).not.toHaveBeenCalled()
  })

  it('uses a single override round across providers', async () => {
    const lrclib = fakeProvider('lrclib', async () => {
      throw lyricError('LYRIC_TIMEOUT')
    })
    const netease = fakeProvider('netease', async () => ({
      status: 'matched',
      providerTrackId: 'n-3',
      lrcText: '[00:00.00]override'
    }))
    const qqmusic = fakeProvider('qqmusic')
    const engine = createLyricEngine({ providers: { lrclib, netease, qqmusic } })

    await expect(
      engine.search(query, { source: 'auto', override: { title: '  Custom Title  ' } }, live)
    ).resolves.toEqual({
      status: 'matched',
      source: 'netease',
      providerTrackId: 'n-3',
      lrcText: '[00:00.00]override',
      translatedLrcText: null
    })
    expect(lrclib.lookup.mock.calls.map(([callTerm]) => callTerm)).toEqual([
      { title: 'Custom Title', artist: 'Artist', durationSeconds: 215 }
    ])
    expect(netease.lookup.mock.calls.map(([callTerm]) => callTerm.title)).toEqual(['Custom Title'])
    expect(qqmusic.lookup).not.toHaveBeenCalled()
  })

  it('never overlaps provider lookups', async () => {
    const events: string[] = []
    let active = 0
    let maxActive = 0
    const firstRound = deferred<null>()
    const neteaseGate = deferred<LyricProviderMatch | null>()
    const tracked = (source: LyricProviderSource, lookup: Lookup) => ({
      source,
      lookup: vi.fn<Lookup>(async (callTerm, guard) => {
        active += 1
        maxActive = Math.max(maxActive, active)
        events.push(`${source}:start:${callTerm.title}`)
        try {
          return await lookup(callTerm, guard)
        } finally {
          active -= 1
          events.push(`${source}:end:${callTerm.title}`)
        }
      })
    })
    const lrclib = tracked('lrclib', async (callTerm) =>
      callTerm.title === 'Original Song' ? await firstRound.promise : null
    )
    const netease = tracked('netease', async () => await neteaseGate.promise)
    const qqmusic = tracked('qqmusic', async () => null)
    const engine = createLyricEngine({ providers: { lrclib, netease, qqmusic } })

    const search = engine.search(query, { source: 'auto' }, live)
    expect(lrclib.lookup).toHaveBeenCalledTimes(1)
    expect(netease.lookup).not.toHaveBeenCalled()

    firstRound.resolve(null)
    await vi.waitFor(() => expect(netease.lookup).toHaveBeenCalledTimes(1))
    expect(qqmusic.lookup).not.toHaveBeenCalled()
    expect(events).toEqual([
      'lrclib:start:Original Song',
      'lrclib:end:Original Song',
      'lrclib:start:Translated Song',
      'lrclib:end:Translated Song',
      'lrclib:start:Raw Upload Title',
      'lrclib:end:Raw Upload Title',
      'netease:start:Original Song'
    ])

    neteaseGate.resolve({
      status: 'matched',
      providerTrackId: 'n-4',
      lrcText: '[00:00.00]sequential'
    })
    await expect(search).resolves.toMatchObject({ status: 'matched', source: 'netease' })
    expect(qqmusic.lookup).not.toHaveBeenCalled()
    expect(maxActive).toBe(1)
  })

  it('propagates guard cancellation raised after a provider call', async () => {
    let revoked = false
    const guard = (): void => {
      if (revoked) throw cancelledError()
    }
    const lrclib = fakeProvider('lrclib', async () => {
      revoked = true
      return null
    })
    const netease = fakeProvider('netease')
    const qqmusic = fakeProvider('qqmusic')
    const engine = createLyricEngine({ providers: { lrclib, netease, qqmusic } })

    await expect(engine.search(query, { source: 'auto' }, guard)).rejects.toMatchObject({
      code: 'OPERATION_CANCELLED'
    })
    expect(lrclib.lookup).toHaveBeenCalledTimes(1)
    expect(netease.lookup).not.toHaveBeenCalled()
    expect(qqmusic.lookup).not.toHaveBeenCalled()
  })

  it('propagates non-lyric provider errors instead of turning them into a result', async () => {
    const cancellation = cancelledError()
    const lrclib = fakeProvider('lrclib', async () => {
      throw cancellation
    })
    const netease = fakeProvider('netease')
    const qqmusic = fakeProvider('qqmusic')
    const engine = createLyricEngine({ providers: { lrclib, netease, qqmusic } })

    await expect(engine.search(query, { source: 'auto' }, live)).rejects.toBe(cancellation)
    expect(netease.lookup).not.toHaveBeenCalled()
    expect(qqmusic.lookup).not.toHaveBeenCalled()
  })

  it('does not call any provider when the guard is already revoked', async () => {
    const lrclib = fakeProvider('lrclib')
    const guard = (): void => {
      throw cancelledError()
    }
    const engine = createLyricEngine({ providers: { lrclib } })

    await expect(engine.search(query, { source: 'auto' }, guard)).rejects.toMatchObject({
      code: 'OPERATION_CANCELLED'
    })
    expect(lrclib.lookup).not.toHaveBeenCalled()
  })

  it('runs the default providers end-to-end with an injected fetcher', async () => {
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = inputUrl(input)
      if (url.hostname === 'lrclib.net') return jsonResponse([])
      if (url.hostname === 'music.163.com' && url.pathname === '/api/search/get') {
        return jsonResponse({
          code: 200,
          result: {
            songs: [
              { id: 7, name: 'Original Song', artists: [{ name: 'Artist' }], duration: 216000 }
            ]
          }
        })
      }
      if (url.hostname === 'music.163.com' && url.pathname === '/api/song/lyric') {
        return jsonResponse({ code: 200, lrc: { lyric: '[00:00.00]found' } })
      }
      throw new Error('Unexpected lyric request')
    })
    const engine: LyricEngine = createLyricEngine({ fetcher, throttleMs: 0, guardPollMs: 5 })

    await expect(engine.search(query, { source: 'auto' }, live)).resolves.toEqual({
      status: 'matched',
      source: 'netease',
      providerTrackId: '7',
      lrcText: '[00:00.00]found',
      translatedLrcText: null
    })
    const hosts = fetcher.mock.calls.map(([input]) => inputUrl(input).hostname)
    expect(hosts.filter((host) => host === 'lrclib.net')).toHaveLength(3)
    expect(hosts.filter((host) => host === 'music.163.com')).toHaveLength(2)
    expect(hosts).not.toContain('c.y.qq.com')
  })

  it('stops on an LRCLIB match without querying fallback providers for translations', async () => {
    const lrclib = fakeProvider('lrclib', async () => ({
      status: 'matched',
      providerTrackId: 'l-1',
      lrcText: '[00:00.00]original only',
      translatedLrcText: null
    }))
    const netease = fakeProvider('netease', async () => ({
      status: 'matched',
      providerTrackId: 'n-1',
      lrcText: '[00:00.00]original only',
      translatedLrcText: '[00:00.00]translated'
    }))
    const qqmusic = fakeProvider('qqmusic')
    const engine = createLyricEngine({ providers: { lrclib, netease, qqmusic } })

    await expect(engine.search(query, { source: 'auto' }, live)).resolves.toEqual({
      status: 'matched',
      source: 'lrclib',
      providerTrackId: 'l-1',
      lrcText: '[00:00.00]original only',
      translatedLrcText: null
    })
    expect(lrclib.lookup).toHaveBeenCalledTimes(1)
    expect(netease.lookup).not.toHaveBeenCalled()
    expect(qqmusic.lookup).not.toHaveBeenCalled()
  })

  it('bounds worst-case sequential latency across all three providers on round-one timeout', async () => {
    let now = 0
    const hosts: string[] = []
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      hosts.push(inputUrl(input).hostname)
      now += 8_000
      const abort = new Error('timeout')
      abort.name = 'TimeoutError'
      throw abort
    })
    const engine = createLyricEngine({
      fetcher,
      clock: () => now,
      sleep: async (ms) => {
        now += ms
      },
      throttleMs: 500,
      timeoutMs: 8_000,
      retryDelayMs: 250
    })
    const result = await engine.search(query, { source: 'auto' }, live)
    // The default 20s budget is exhausted while the NetEase request is in flight; the
    // in-flight timeout may finish, but no further provider or retry is attempted.
    expect(now).toBe(24_250)
    expect(hosts).toEqual(['lrclib.net', 'lrclib.net', 'music.163.com'])
    expect(result).toEqual({
      status: 'error',
      source: 'netease',
      errorCode: 'LYRIC_TIMEOUT'
    })
  })

  it('stops slow-missing rounds once the default 20s search budget is exhausted', async () => {
    let now = 0
    const callsByHost = new Map<string, number>()
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = inputUrl(input)
      const host = url.hostname
      const count = (callsByHost.get(host) ?? 0) + 1
      callsByHost.set(host, count)
      const shouldTimeout =
        (host === 'lrclib.net' && count >= 3) ||
        (host === 'music.163.com' && count === 6) ||
        (host === 'c.y.qq.com' && count === 6)
      now += 8_000
      if (shouldTimeout) {
        const abort = new Error('timeout')
        abort.name = 'TimeoutError'
        throw abort
      }
      if (host === 'lrclib.net') return jsonResponse([])
      if (host === 'music.163.com') {
        const keyword = url.searchParams.get('s') ?? ''
        const title = keyword.replace(` ${query.artist}`, '')
        return url.pathname === '/api/search/get'
          ? jsonResponse({
              code: 200,
              result: {
                songs: [
                  { id: count, name: title, artists: [{ name: query.artist }], duration: 215000 }
                ]
              }
            })
          : jsonResponse({ code: 200, nolyric: true })
      }
      const keyword = url.searchParams.get('w') ?? ''
      const title = keyword.replace(` ${query.artist}`, '')
      return url.pathname === '/soso/fcgi-bin/search_cp'
        ? jsonResponse({
            code: 0,
            data: {
              song: {
                list: [
                  {
                    songmid: `m-${count}`,
                    songname: title,
                    singer: [{ name: query.artist }],
                    interval: 215
                  }
                ]
              }
            }
          })
        : jsonResponse({ code: 0, lyric: '' })
    })
    const engine = createLyricEngine({
      fetcher,
      clock: () => now,
      sleep: async (ms) => {
        now += ms
      },
      throttleMs: 500,
      timeoutMs: 8_000,
      retryDelayMs: 250
    })
    const result = await engine.search(query, { source: 'auto' }, live)
    expect(LYRIC_SEARCH_TIMEOUT_MS).toBe(20_000)
    // LRCLIB slow-misses twice, then its third request starts before the deadline and
    // times out; the budget check stops before any fallback provider is contacted.
    expect(now).toBe(24_000)
    expect([...callsByHost.entries()]).toEqual([['lrclib.net', 3]])
    expect(result).toEqual({
      status: 'error',
      source: 'lrclib',
      errorCode: 'LYRIC_TIMEOUT'
    })
  })

  it('lets caller cancellation win over the search budget deadline', async () => {
    let now = 0
    let revoked = false
    const guard = (): void => {
      if (revoked) throw cancelledError()
    }
    const lrclib = fakeProvider('lrclib', async () => {
      revoked = true
      now = LYRIC_SEARCH_TIMEOUT_MS + 5_000
      return null
    })
    const netease = fakeProvider('netease')
    const qqmusic = fakeProvider('qqmusic')
    const engine = createLyricEngine({
      providers: { lrclib, netease, qqmusic },
      clock: () => now
    })

    await expect(engine.search(query, { source: 'auto' }, guard)).rejects.toMatchObject({
      code: 'OPERATION_CANCELLED'
    })
    expect(netease.lookup).not.toHaveBeenCalled()
    expect(qqmusic.lookup).not.toHaveBeenCalled()
  })

  it('honors a custom search timeout budget', async () => {
    let now = 0
    const lrclib = fakeProvider('lrclib', async () => {
      now += 600
      return null
    })
    const netease = fakeProvider('netease')
    const qqmusic = fakeProvider('qqmusic')
    const engine = createLyricEngine({
      providers: { lrclib, netease, qqmusic },
      clock: () => now,
      searchTimeoutMs: 500
    })

    await expect(engine.search(query, { source: 'auto' }, live)).resolves.toEqual({
      status: 'error',
      source: 'lrclib',
      errorCode: 'LYRIC_TIMEOUT'
    })
    expect(lrclib.lookup).toHaveBeenCalledTimes(1)
    expect(netease.lookup).not.toHaveBeenCalled()
    expect(qqmusic.lookup).not.toHaveBeenCalled()
  })

  it('returns a timeout error when the budget runs out before the next provider lookup', async () => {
    let now = 0
    const lrclib = fakeProvider('lrclib')
    const netease = fakeProvider('netease')
    const qqmusic = fakeProvider('qqmusic')
    const engine = createLyricEngine({
      providers: { lrclib, netease, qqmusic },
      clock: () => (now += 300),
      searchTimeoutMs: 700
    })

    await expect(
      engine.search(query, { source: 'auto', override: { title: 'Single Round' } }, live)
    ).resolves.toEqual({
      status: 'error',
      source: 'netease',
      errorCode: 'LYRIC_TIMEOUT'
    })
    expect(lrclib.lookup).toHaveBeenCalledTimes(1)
    expect(netease.lookup).not.toHaveBeenCalled()
    expect(qqmusic.lookup).not.toHaveBeenCalled()
  })
})

describe('LrclibProvider', () => {
  it('searches with a descriptive User-Agent and prefers synced lyrics', async () => {
    const fetcher = mockFetch(() =>
      jsonResponse([
        {
          id: 1,
          trackName: 'Blue Bird',
          artistName: 'Artist',
          duration: 200,
          instrumental: false,
          plainLyrics: '[00:00.00]plain',
          syncedLyrics: null
        },
        {
          id: 2,
          trackName: 'Blue Bird',
          artistName: 'Artist',
          duration: 205,
          instrumental: false,
          plainLyrics: null,
          syncedLyrics: '[00:00.00]synced'
        }
      ])
    )
    const provider = new LrclibProvider({ ...fast, fetcher })

    await expect(provider.lookup(term, live)).resolves.toEqual({
      status: 'matched',
      providerTrackId: '2',
      lrcText: '[00:00.00]synced',
      translatedLrcText: null
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
    const url = inputUrl(fetcher.mock.calls[0][0])
    expect(url.origin).toBe('https://lrclib.net')
    expect(url.pathname).toBe('/api/search')
    expect(url.searchParams.get('track_name')).toBe('Blue Bird')
    expect(url.searchParams.get('artist_name')).toBe('Artist')
    expect(url.searchParams.get('duration')).toBe('200')
    const headers = new Headers(fetcher.mock.calls[0][1]?.headers)
    expect(headers.get('user-agent')).toBe(LYRIC_USER_AGENT)
    expect(headers.get('user-agent')).toContain('github.com/Jhamtan/Mutsumi')
    expect(headers.get('accept')).toBe('application/json')
  })

  it('filters candidates by duration tolerance and prefers the closest match', async () => {
    const fetcher = mockFetch(() =>
      jsonResponse([
        {
          id: 1,
          trackName: 'Blue Bird',
          artistName: 'Artist',
          duration: 225,
          instrumental: false,
          syncedLyrics: '[00:00.00]too far',
          plainLyrics: null
        },
        {
          id: 2,
          trackName: 'Blue Bird',
          artistName: 'Artist',
          duration: 209,
          instrumental: false,
          syncedLyrics: '[00:00.00]far',
          plainLyrics: null
        },
        {
          id: 3,
          trackName: 'Blue Bird',
          artistName: 'Artist',
          duration: 197,
          instrumental: false,
          syncedLyrics: '[00:00.00]close',
          plainLyrics: null
        }
      ])
    )
    const provider = new LrclibProvider({ ...fast, fetcher })

    await expect(provider.lookup(term, live)).resolves.toEqual({
      status: 'matched',
      providerTrackId: '3',
      lrcText: '[00:00.00]close',
      translatedLrcText: null
    })
  })

  it('rejects candidates outside the duration tolerance', async () => {
    const fetcher = mockFetch(() =>
      jsonResponse([
        {
          id: 1,
          trackName: 'Blue Bird',
          artistName: 'Artist',
          duration: 211,
          instrumental: false,
          syncedLyrics: '[00:00.00]wrong length',
          plainLyrics: null
        }
      ])
    )
    const provider = new LrclibProvider({ ...fast, fetcher })

    await expect(provider.lookup(term, live)).resolves.toBeNull()
  })

  it('accepts a 5% duration window for longer tracks', async () => {
    const candidates = [314, 316].map((duration, index) => ({
      id: index + 1,
      trackName: 'Long Song',
      artistName: 'Artist',
      duration,
      instrumental: false,
      syncedLyrics: `[00:00.00]${duration}`,
      plainLyrics: null
    }))
    const fetcher = mockFetch(() => jsonResponse(candidates))
    const provider = new LrclibProvider({ ...fast, fetcher })

    await expect(
      provider.lookup({ title: 'Long Song', artist: 'Artist', durationSeconds: 300 }, live)
    ).resolves.toMatchObject({
      status: 'matched',
      providerTrackId: '1',
      lrcText: '[00:00.00]314'
    })
  })

  it('returns instrumental when the selected item is flagged instrumental', async () => {
    const fetcher = mockFetch(() =>
      jsonResponse([
        {
          id: 77,
          trackName: 'Blue Bird',
          artistName: 'Artist',
          duration: 200,
          instrumental: true,
          syncedLyrics: null,
          plainLyrics: null
        }
      ])
    )
    const provider = new LrclibProvider({ ...fast, fetcher })

    await expect(provider.lookup(term, live)).resolves.toEqual({
      status: 'instrumental',
      providerTrackId: '77'
    })
  })

  it('skips items without lyrics that are not marked instrumental', async () => {
    const fetcher = mockFetch(() =>
      jsonResponse([
        {
          id: 78,
          trackName: 'Blue Bird',
          artistName: 'Artist',
          duration: 200,
          instrumental: false,
          syncedLyrics: '   ',
          plainLyrics: null
        }
      ])
    )
    const provider = new LrclibProvider({ ...fast, fetcher })

    await expect(provider.lookup(term, live)).resolves.toBeNull()
  })

  it('returns null for an empty result list', async () => {
    const fetcher = mockFetch(() => jsonResponse([]))
    const provider = new LrclibProvider({ ...fast, fetcher })

    await expect(provider.lookup(term, live)).resolves.toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('treats HTTP 404 as no result without retrying', async () => {
    const fetcher = mockFetch(() => new Response('missing', { status: 404 }))
    const provider = new LrclibProvider({ ...fast, fetcher })

    await expect(provider.lookup(term, live)).resolves.toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('maps HTTP 429 to LYRIC_RATE_LIMITED without retrying and logs allowlisted fields', async () => {
    const fetcher = mockFetch(() => new Response('slow down', { status: 429 }))
    const provider = new LrclibProvider({ ...fast, fetcher })

    await expectLyricFailure(provider.lookup(term, live), 'LYRIC_RATE_LIMITED')
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith('Lyric provider request failed', {
      provider: 'lrclib',
      code: 'LYRIC_RATE_LIMITED',
      status: 429
    })
  })

  it('retries a transient network failure once', async () => {
    let calls = 0
    const fetcher = vi.fn<typeof fetch>(async () => {
      calls += 1
      if (calls === 1) throw new TypeError('fetch failed')
      return jsonResponse([
        {
          id: 5,
          trackName: 'Blue Bird',
          artistName: 'Artist',
          duration: 200,
          instrumental: false,
          syncedLyrics: '[00:00.00]recovered',
          plainLyrics: null
        }
      ])
    })
    const provider = new LrclibProvider({ ...fast, fetcher })

    await expect(provider.lookup(term, live)).resolves.toMatchObject({
      status: 'matched',
      providerTrackId: '5',
      lrcText: '[00:00.00]recovered'
    })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('retries HTTP 5xx once and then reports LYRIC_UNAVAILABLE', async () => {
    const fetcher = mockFetch(() => new Response('upstream error', { status: 503 }))
    const provider = new LrclibProvider({ ...fast, fetcher })

    await expectLyricFailure(provider.lookup(term, live), 'LYRIC_UNAVAILABLE')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('retries a timeout once and then reports LYRIC_TIMEOUT', async () => {
    const fetcher = vi.fn<typeof fetch>(() => new Promise<Response>(() => {}))
    const provider = new LrclibProvider({ ...fast, fetcher, timeoutMs: 15 })

    await expectLyricFailure(provider.lookup(term, live), 'LYRIC_TIMEOUT')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('reports LYRIC_PARSE_FAILED for invalid JSON or a non-array payload without retrying', async () => {
    const invalidJson = mockFetch(() => new Response('not json', { status: 200 }))
    await expectLyricFailure(
      new LrclibProvider({ ...fast, fetcher: invalidJson }).lookup(term, live),
      'LYRIC_PARSE_FAILED'
    )
    expect(invalidJson).toHaveBeenCalledTimes(1)

    const wrongShape = mockFetch(() => jsonResponse({ result: 'unexpected' }))
    await expectLyricFailure(
      new LrclibProvider({ ...fast, fetcher: wrongShape }).lookup(term, live),
      'LYRIC_PARSE_FAILED'
    )
    expect(wrongShape).toHaveBeenCalledTimes(1)

    const emptyBody = mockFetch(() => new Response('   ', { status: 200 }))
    await expectLyricFailure(
      new LrclibProvider({ ...fast, fetcher: emptyBody }).lookup(term, live),
      'LYRIC_PARSE_FAILED'
    )
    expect(emptyBody).toHaveBeenCalledTimes(1)
  })

  it('rejects responses larger than the configured size limit', async () => {
    const fetcher = mockFetch(() => new Response('x'.repeat(512), { status: 200 }))
    const provider = new LrclibProvider({ ...fast, fetcher, maxBytes: 64 })

    await expectLyricFailure(provider.lookup(term, live), 'LYRIC_UNAVAILABLE')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('propagates guard cancellation and aborts an in-flight request', async () => {
    let revoked = false
    const guard = (): void => {
      if (revoked) throw cancelledError()
    }
    const fetcher = vi.fn<typeof fetch>(() => {
      revoked = true
      return new Promise<Response>(() => {})
    })
    const provider = new LrclibProvider({ ...fast, fetcher, timeoutMs: 1000, guardPollMs: 5 })

    await expect(provider.lookup(term, guard)).rejects.toMatchObject({
      code: 'OPERATION_CANCELLED'
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(vi.mocked(logger.warn)).not.toHaveBeenCalled()
  })

  it('checks the guard before any network request', async () => {
    const fetcher = mockFetch(() => jsonResponse([]))
    const guard = (): void => {
      throw cancelledError()
    }
    const provider = new LrclibProvider({ ...fast, fetcher })

    await expect(provider.lookup(term, guard)).rejects.toMatchObject({
      code: 'OPERATION_CANCELLED'
    })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('serializes concurrent lookups and spaces them by the throttle interval', async () => {
    let now = 0
    const starts: number[] = []
    const sleeps: number[] = []
    const fetcher = vi.fn<typeof fetch>(async () => {
      starts.push(now)
      return jsonResponse([])
    })
    const provider = new LrclibProvider({
      ...fast,
      throttleMs: 500,
      fetcher,
      clock: () => now,
      sleep: async (ms) => {
        sleeps.push(ms)
        now += ms
      }
    })

    const results = await Promise.all([provider.lookup(term, live), provider.lookup(term, live)])
    expect(results).toEqual([null, null])
    expect(starts).toEqual([0, 500])
    expect(sleeps).toEqual([500])
  })

  it('re-checks the guard before and after a throttle wait so revoked requests never fetch', async () => {
    const now = 0
    let revoked = false
    const guard = (): void => {
      if (revoked) throw cancelledError()
    }
    const fetcher = mockFetch(() => jsonResponse([]))
    let sleepStarted = false
    let releaseSleep: (() => void) | undefined
    const sleeps: number[] = []
    const provider = new LrclibProvider({
      ...fast,
      throttleMs: 500,
      fetcher,
      clock: () => now,
      sleep: async (ms) => {
        sleeps.push(ms)
        sleepStarted = true
        await new Promise<void>((resolve) => {
          releaseSleep = resolve
        })
      }
    })

    await expect(provider.lookup(term, live)).resolves.toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(1)

    // Revoked after entering the queue but before the throttle wait starts.
    const preWait = provider.lookup(term, guard)
    revoked = true
    await expect(preWait).rejects.toMatchObject({ code: 'OPERATION_CANCELLED' })
    expect(sleeps).toEqual([])
    expect(fetcher).toHaveBeenCalledTimes(1)

    // Revoked while the queued request is sleeping out the throttle interval.
    revoked = false
    const queued = provider.lookup(term, guard)
    await vi.waitFor(() => expect(sleepStarted).toBe(true))
    revoked = true
    releaseSleep!()
    await expect(queued).rejects.toMatchObject({ code: 'OPERATION_CANCELLED' })
    expect(sleeps).toEqual([500])
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})

describe('NeteaseProvider', () => {
  const song = (overrides: Record<string, unknown> = {}) => ({
    id: 1001,
    name: 'Blue Bird',
    artists: [{ name: 'Artist' }],
    duration: 201000,
    ...overrides
  })

  it('searches, selects the best song, and returns the lyric with translation', async () => {
    const fetcher = mockFetch((url) => {
      if (url.pathname === '/api/search/get') {
        return jsonResponse({
          code: 200,
          result: {
            songs: [
              song({ id: 1000, artists: [{ name: 'Some Other Artist' }] }),
              song({ id: 1001, duration: 203000 }),
              song({ id: 1002, duration: 200000 })
            ]
          }
        })
      }
      if (url.pathname === '/api/song/lyric') {
        return jsonResponse({
          code: 200,
          lrc: { lyric: '[00:00.00]netease lyric' },
          tlyric: { lyric: '[00:00.00]netease translation' }
        })
      }
      throw new Error('Unexpected NetEase request')
    })
    const provider = new NeteaseProvider({ ...fast, fetcher })

    await expect(provider.lookup(term, live)).resolves.toEqual({
      status: 'matched',
      providerTrackId: '1002',
      lrcText: '[00:00.00]netease lyric',
      translatedLrcText: '[00:00.00]netease translation'
    })
    expect(fetcher).toHaveBeenCalledTimes(2)
    const searchUrl = inputUrl(fetcher.mock.calls[0][0])
    expect(searchUrl.origin).toBe('https://music.163.com')
    expect(searchUrl.pathname).toBe('/api/search/get')
    expect(searchUrl.searchParams.get('type')).toBe('1')
    expect(searchUrl.searchParams.get('limit')).toBe('5')
    expect(searchUrl.searchParams.get('s')).toBe('Blue Bird Artist')
    const lyricUrl = inputUrl(fetcher.mock.calls[1][0])
    expect(lyricUrl.pathname).toBe('/api/song/lyric')
    expect(lyricUrl.searchParams.get('id')).toBe('1002')
    expect(lyricUrl.searchParams.get('lv')).toBe('1')
    expect(lyricUrl.searchParams.get('kv')).toBe('1')
    expect(lyricUrl.searchParams.get('tv')).toBe('-1')
  })

  it('matches titles and artists by case-insensitive containment', async () => {
    const fetcher = mockFetch((url) => {
      if (url.pathname === '/api/search/get') {
        return jsonResponse({
          code: 200,
          result: {
            songs: [
              song({
                id: 2002,
                name: 'blue bird (live version)',
                artists: [{ name: 'The Artist' }]
              })
            ]
          }
        })
      }
      return jsonResponse({ code: 200, lrc: { lyric: '[00:00.00]live lyric' } })
    })
    const provider = new NeteaseProvider({ ...fast, fetcher })

    await expect(provider.lookup(term, live)).resolves.toMatchObject({
      status: 'matched',
      providerTrackId: '2002',
      lrcText: '[00:00.00]live lyric',
      translatedLrcText: null
    })
  })

  it('returns null without requesting lyrics when no candidate fits the duration', async () => {
    const fetcher = mockFetch(() =>
      jsonResponse({ code: 200, result: { songs: [song({ duration: 260000 })] } })
    )
    const provider = new NeteaseProvider({ ...fast, fetcher })

    await expect(provider.lookup(term, live)).resolves.toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('treats the NetEase instrumental placeholder as instrumental', async () => {
    const fetcher = mockFetch((url) => {
      if (url.pathname === '/api/search/get') {
        return jsonResponse({ code: 200, result: { songs: [song()] } })
      }
      return jsonResponse({
        code: 200,
        lrc: { lyric: '[00:00.00]\u7eaf\u97f3\u4e50\uff0c\u8bf7\u6b23\u8d4f' }
      })
    })
    const provider = new NeteaseProvider({ ...fast, fetcher })

    await expect(provider.lookup(term, live)).resolves.toEqual({
      status: 'instrumental',
      providerTrackId: '1001'
    })
  })

  it('returns null for empty lyrics or the no-lyrics placeholder', async () => {
    for (const lyric of ['', '[00:00.00]\u6682\u65e0\u6b4c\u8bcd']) {
      const fetcher = mockFetch((url) => {
        if (url.pathname === '/api/search/get') {
          return jsonResponse({ code: 200, result: { songs: [song()] } })
        }
        return jsonResponse({ code: 200, lrc: { lyric } })
      })
      const provider = new NeteaseProvider({ ...fast, fetcher })
      await expect(provider.lookup(term, live)).resolves.toBeNull()
    }
  })

  it('returns null for empty search results or a missing lrc block', async () => {
    const emptySearch = mockFetch(() => jsonResponse({ code: 200, result: { songs: [] } }))
    await expect(
      new NeteaseProvider({ ...fast, fetcher: emptySearch }).lookup(term, live)
    ).resolves.toBeNull()
    expect(emptySearch).toHaveBeenCalledTimes(1)

    const missingLrc = mockFetch((url) => {
      if (url.pathname === '/api/search/get') {
        return jsonResponse({ code: 200, result: { songs: [song()] } })
      }
      return jsonResponse({ code: 200, nolyric: true })
    })
    await expect(
      new NeteaseProvider({ ...fast, fetcher: missingLrc }).lookup(term, live)
    ).resolves.toBeNull()
  })

  it('treats HTTP 404 as no result', async () => {
    const fetcher = mockFetch(() => new Response('missing', { status: 404 }))
    const provider = new NeteaseProvider({ ...fast, fetcher })

    await expect(provider.lookup(term, live)).resolves.toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('maps upstream failures and malformed payloads to lyric error codes', async () => {
    const limited = mockFetch(() => new Response('rate limited', { status: 429 }))
    await expectLyricFailure(
      new NeteaseProvider({ ...fast, fetcher: limited }).lookup(term, live),
      'LYRIC_RATE_LIMITED'
    )
    expect(limited).toHaveBeenCalledTimes(1)

    const unavailable = mockFetch(() => new Response('server error', { status: 500 }))
    await expectLyricFailure(
      new NeteaseProvider({ ...fast, fetcher: unavailable }).lookup(term, live),
      'LYRIC_UNAVAILABLE'
    )
    expect(unavailable).toHaveBeenCalledTimes(1)

    const invalidJson = mockFetch(() => new Response('<html>blocked</html>', { status: 200 }))
    await expectLyricFailure(
      new NeteaseProvider({ ...fast, fetcher: invalidJson }).lookup(term, live),
      'LYRIC_PARSE_FAILED'
    )

    const wrongShape = mockFetch(() => jsonResponse({ code: 200, result: { songs: 'nope' } }))
    await expectLyricFailure(
      new NeteaseProvider({ ...fast, fetcher: wrongShape }).lookup(term, live),
      'LYRIC_PARSE_FAILED'
    )

    const emptyBody = mockFetch(() => new Response('', { status: 200 }))
    await expectLyricFailure(
      new NeteaseProvider({ ...fast, fetcher: emptyBody }).lookup(term, live),
      'LYRIC_PARSE_FAILED'
    )

    const jsonRateLimited = mockFetch(() => jsonResponse({ code: 429 }))
    await expectLyricFailure(
      new NeteaseProvider({ ...fast, fetcher: jsonRateLimited }).lookup(term, live),
      'LYRIC_RATE_LIMITED'
    )

    const riskBlocked = mockFetch(() => jsonResponse({ code: -460, message: 'Cheating' }))
    await expectLyricFailure(
      new NeteaseProvider({ ...fast, fetcher: riskBlocked }).lookup(term, live),
      'LYRIC_UNAVAILABLE'
    )

    // An HTTP 200 empty shell without any business field is a parse failure, not "no result".
    const emptyShell = mockFetch(() => jsonResponse({}))
    await expectLyricFailure(
      new NeteaseProvider({ ...fast, fetcher: emptyShell }).lookup(term, live),
      'LYRIC_PARSE_FAILED'
    )
    const unknownShell = mockFetch(() => jsonResponse({ foo: 'bar' }))
    await expectLyricFailure(
      new NeteaseProvider({ ...fast, fetcher: unknownShell }).lookup(term, live),
      'LYRIC_PARSE_FAILED'
    )
  })

  it('stops between the search and lyric requests when the guard is revoked', async () => {
    let revoked = false
    const guard = (): void => {
      if (revoked) throw cancelledError()
    }
    const fetcher = mockFetch((url) => {
      if (url.pathname === '/api/search/get') {
        revoked = true
        return jsonResponse({ code: 200, result: { songs: [song()] } })
      }
      throw new Error('Lyric request should not be sent')
    })
    const provider = new NeteaseProvider({ ...fast, fetcher })

    await expect(provider.lookup(term, guard)).rejects.toMatchObject({
      code: 'OPERATION_CANCELLED'
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})

describe('QqmusicProvider', () => {
  const qqSong = (overrides: Record<string, unknown> = {}) => ({
    songmid: 'mid-1001',
    songname: 'Blue Bird',
    singer: [{ name: 'Artist' }],
    interval: 201,
    ...overrides
  })

  function qqFetcher(lyricResponse: unknown, songs: unknown[] = [qqSong()]) {
    return mockFetch((url) => {
      if (url.pathname === '/soso/fcgi-bin/search_cp') {
        return jsonResponse({ code: 0, data: { song: { list: songs } } })
      }
      if (url.pathname === '/lyric/fcgi-bin/fcg_query_lyric_new.fcg') {
        return jsonResponse(lyricResponse)
      }
      throw new Error('Unexpected QQ Music request')
    })
  }

  it('searches with the QQ Referer and returns plain lyrics with translation', async () => {
    const fetcher = qqFetcher({
      retcode: 0,
      code: 0,
      lyric: '[00:00.00]qq lyric',
      trans: '[00:00.00]qq translation'
    })
    const provider = new QqmusicProvider({ ...fast, fetcher })

    await expect(provider.lookup(term, live)).resolves.toEqual({
      status: 'matched',
      providerTrackId: 'mid-1001',
      lrcText: '[00:00.00]qq lyric',
      translatedLrcText: '[00:00.00]qq translation'
    })
    expect(fetcher).toHaveBeenCalledTimes(2)
    const searchUrl = inputUrl(fetcher.mock.calls[0][0])
    expect(searchUrl.origin).toBe('https://c.y.qq.com')
    expect(searchUrl.pathname).toBe('/soso/fcgi-bin/search_cp')
    expect(searchUrl.searchParams.get('w')).toBe('Blue Bird Artist')
    expect(searchUrl.searchParams.get('format')).toBe('json')
    expect(searchUrl.searchParams.get('p')).toBe('1')
    expect(searchUrl.searchParams.get('n')).toBe('5')
    expect(searchUrl.searchParams.get('t')).toBe('0')
    const lyricUrl = inputUrl(fetcher.mock.calls[1][0])
    expect(lyricUrl.pathname).toBe('/lyric/fcgi-bin/fcg_query_lyric_new.fcg')
    expect(lyricUrl.searchParams.get('songmid')).toBe('mid-1001')
    expect(lyricUrl.searchParams.get('format')).toBe('json')
    expect(lyricUrl.searchParams.get('nobase64')).toBe('1')
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('referer')).toBe('https://y.qq.com/')
    expect(new Headers(fetcher.mock.calls[1][1]?.headers).get('referer')).toBe('https://y.qq.com/')
  })

  it('decodes Base64 lyrics and translations', async () => {
    const lyric = '[00:00.00]base64 lyric'
    const trans = '[00:00.00]base64 translation'
    const fetcher = qqFetcher({
      retcode: 0,
      lyric: Buffer.from(lyric, 'utf8').toString('base64'),
      trans: Buffer.from(trans, 'utf8').toString('base64')
    })
    const provider = new QqmusicProvider({ ...fast, fetcher })

    await expect(provider.lookup(term, live)).resolves.toEqual({
      status: 'matched',
      providerTrackId: 'mid-1001',
      lrcText: lyric,
      translatedLrcText: trans
    })
  })

  it('treats the QQ instrumental placeholder as instrumental', async () => {
    const fetcher = qqFetcher({
      code: 0,
      lyric:
        '[00:00.00]\u6b64\u6b4c\u66f2\u4e3a\u6ca1\u6709\u586b\u8bcd\u7684\u7eaf\u97f3\u4e50\uff0c\u8bf7\u60a8\u6b23\u8d4f'
    })
    const provider = new QqmusicProvider({ ...fast, fetcher })

    await expect(provider.lookup(term, live)).resolves.toEqual({
      status: 'instrumental',
      providerTrackId: 'mid-1001'
    })
  })

  it('keeps accepting the legacy singers field', async () => {
    const fetcher = qqFetcher({ retcode: 0, code: 0, lyric: '[00:00.00]legacy' }, [
      qqSong({ singer: undefined, singers: [{ name: 'Artist' }] })
    ])
    const provider = new QqmusicProvider({ ...fast, fetcher })

    await expect(provider.lookup(term, live)).resolves.toMatchObject({
      status: 'matched',
      lrcText: '[00:00.00]legacy'
    })
  })

  it('decodes HTML entities in lyrics and translations in a single pass', async () => {
    const fetcher = qqFetcher({
      retcode: 0,
      lyric: '[00:00.00]A&#58; &apos;B&apos; &amp; &quot;C&quot; &#x27;D&#x27;',
      trans: '[00:00.00]&lt;trans&gt; &amp;apos;'
    })
    const provider = new QqmusicProvider({ ...fast, fetcher })

    await expect(provider.lookup(term, live)).resolves.toEqual({
      status: 'matched',
      providerTrackId: 'mid-1001',
      lrcText: "[00:00.00]A: 'B' & \"C\" 'D'",
      translatedLrcText: '[00:00.00]<trans> &apos;'
    })
  })

  it('applies entity decoding after Base64 decoding', async () => {
    const lyric = Buffer.from('[00:00.00]It&apos;s fine', 'utf8').toString('base64')
    const fetcher = qqFetcher({ retcode: 0, lyric })
    const provider = new QqmusicProvider({ ...fast, fetcher })

    await expect(provider.lookup(term, live)).resolves.toMatchObject({
      status: 'matched',
      lrcText: "[00:00.00]It's fine",
      translatedLrcText: null
    })
  })

  it('selects the closest matching candidate by title, artist, and duration', async () => {
    const fetcher = qqFetcher({ retcode: 0, lyric: '[00:00.00]selected' }, [
      qqSong({ songmid: 'wrong-artist', singer: [{ name: 'Other' }], interval: 201 }),
      qqSong({ songmid: 'wrong-length', interval: 240 }),
      qqSong({ songmid: 'right', interval: 199 })
    ])
    const provider = new QqmusicProvider({ ...fast, fetcher })

    await expect(provider.lookup(term, live)).resolves.toMatchObject({
      status: 'matched',
      providerTrackId: 'right',
      lrcText: '[00:00.00]selected'
    })
    expect(inputUrl(fetcher.mock.calls[1][0]).searchParams.get('songmid')).toBe('right')
  })

  it('returns null for empty lyrics, empty results, or unmatched candidates', async () => {
    const emptyLyric = qqFetcher({ retcode: 0, lyric: '   ', trans: '[00:00.00]ignored' })
    await expect(
      new QqmusicProvider({ ...fast, fetcher: emptyLyric }).lookup(term, live)
    ).resolves.toBeNull()

    const emptyList = qqFetcher({ retcode: 0, lyric: '[00:00.00]never used' }, [])
    await expect(
      new QqmusicProvider({ ...fast, fetcher: emptyList }).lookup(term, live)
    ).resolves.toBeNull()
    expect(emptyList).toHaveBeenCalledTimes(1)

    const noMatch = qqFetcher({ retcode: 0, lyric: '[00:00.00]never used' }, [
      qqSong({ songname: 'Another Song' })
    ])
    await expect(
      new QqmusicProvider({ ...fast, fetcher: noMatch }).lookup(term, live)
    ).resolves.toBeNull()
    expect(noMatch).toHaveBeenCalledTimes(1)
  })

  it('maps QQ failures and malformed payloads to lyric error codes', async () => {
    const limited = mockFetch(() => new Response('rate limited', { status: 429 }))
    await expectLyricFailure(
      new QqmusicProvider({ ...fast, fetcher: limited }).lookup(term, live),
      'LYRIC_RATE_LIMITED'
    )
    expect(limited).toHaveBeenCalledTimes(1)

    const unavailable = mockFetch(() => new Response('server error', { status: 503 }))
    await expectLyricFailure(
      new QqmusicProvider({ ...fast, fetcher: unavailable }).lookup(term, live),
      'LYRIC_UNAVAILABLE'
    )
    expect(unavailable).toHaveBeenCalledTimes(1)

    const invalidJson = mockFetch(() => new Response('<html>blocked</html>', { status: 200 }))
    await expectLyricFailure(
      new QqmusicProvider({ ...fast, fetcher: invalidJson }).lookup(term, live),
      'LYRIC_PARSE_FAILED'
    )

    const wrongShape = mockFetch(() => jsonResponse({ code: 0, data: { song: { list: 'nope' } } }))
    await expectLyricFailure(
      new QqmusicProvider({ ...fast, fetcher: wrongShape }).lookup(term, live),
      'LYRIC_PARSE_FAILED'
    )

    const rejectedCode = mockFetch(() => jsonResponse({ code: 0, retcode: -1, data: {} }))
    await expectLyricFailure(
      new QqmusicProvider({ ...fast, fetcher: rejectedCode }).lookup(term, live),
      'LYRIC_UNAVAILABLE'
    )

    const emptyBody = mockFetch(() => new Response('', { status: 200 }))
    await expectLyricFailure(
      new QqmusicProvider({ ...fast, fetcher: emptyBody }).lookup(term, live),
      'LYRIC_PARSE_FAILED'
    )

    const jsonRateLimited = mockFetch(() => jsonResponse({ code: 0, retcode: 429 }))
    await expectLyricFailure(
      new QqmusicProvider({ ...fast, fetcher: jsonRateLimited }).lookup(term, live),
      'LYRIC_RATE_LIMITED'
    )

    const riskBlocked = mockFetch(() => jsonResponse({ code: 1000 }))
    await expectLyricFailure(
      new QqmusicProvider({ ...fast, fetcher: riskBlocked }).lookup(term, live),
      'LYRIC_UNAVAILABLE'
    )

    // An HTTP 200 empty shell without code, retcode or business fields is a parse failure.
    const emptyShell = mockFetch(() => jsonResponse({}))
    await expectLyricFailure(
      new QqmusicProvider({ ...fast, fetcher: emptyShell }).lookup(term, live),
      'LYRIC_PARSE_FAILED'
    )
    const unknownShell = mockFetch(() => jsonResponse({ foo: 'bar' }))
    await expectLyricFailure(
      new QqmusicProvider({ ...fast, fetcher: unknownShell }).lookup(term, live),
      'LYRIC_PARSE_FAILED'
    )

    const jsonpFetcher = mockFetch((url) => {
      if (url.pathname === '/soso/fcgi-bin/search_cp') {
        return new Response(
          `callback(${JSON.stringify({ code: 0, data: { song: { list: [qqSong()] } } })});`,
          { status: 200 }
        )
      }
      return new Response(
        `MusicJsonCallback(${JSON.stringify({ code: 0, lyric: '[00:00.00]jsonp' })})`,
        {
          status: 200
        }
      )
    })
    await expect(
      new QqmusicProvider({ ...fast, fetcher: jsonpFetcher }).lookup(term, live)
    ).resolves.toEqual({
      status: 'matched',
      providerTrackId: 'mid-1001',
      lrcText: '[00:00.00]jsonp',
      translatedLrcText: null
    })
  })
})

describe('lyric decoding helpers', () => {
  it('decodes Base64 only when the payload looks encoded', () => {
    const lrc = '[00:00.00]plain lyric'
    expect(decodeLyricBase64(Buffer.from(lrc, 'utf8').toString('base64'))).toBe(lrc)
    expect(decodeLyricBase64(lrc)).toBe(lrc)
    expect(decodeLyricBase64('short')).toBe('short')
    expect(decodeLyricBase64('')).toBe('')
  })

  it('decodes named, decimal, and hexadecimal entities in one pass', () => {
    expect(decodeLyricEntities('&apos;a&apos; &quot;b&quot; &lt;c&gt; &#58; &#x3A;')).toBe(
      '\'a\' "b" <c> : :'
    )
    expect(decodeLyricEntities('&amp;apos;')).toBe('&apos;')
    expect(decodeLyricEntities('&unknown; &#0; &#x110000;')).toBe('&unknown; &#0; &#x110000;')
  })

  it('parses plain JSON and a JSONP callback wrapper', () => {
    expect(parseLyricJson('{"code":0,"lyric":"x"}')).toEqual({ code: 0, lyric: 'x' })
    expect(parseLyricJson('callback({"code":0,"lyric":"x"});')).toEqual({
      code: 0,
      lyric: 'x'
    })
    expect(() => parseLyricJson('<html>blocked</html>')).toThrow()
    expect(() => parseLyricJson('   ')).toThrow()
  })
})
