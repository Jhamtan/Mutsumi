import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppError } from '../../../src/main/errors'
import { BilibiliClient, bilibiliSourceUrl } from '../../../src/main/music/bilibili'

const bvid = 'BV1GJ411x7h7'
const secondBvid = 'BV1XN411K7g9'
const thirdBvid = 'BV1qo4y1L73P'
const fourthBvid = 'BV1CZ4y1T7gC'
const viewPath = '/x/web-interface/view'
const navPath = '/x/web-interface/nav'
const searchPath = '/x/web-interface/wbi/search/type'
const playPath = '/x/player/wbi/playurl'
const audioUrl = 'https://upos-sz-mirrorcos.bilivideo.com/audio/part.m4s?temporary=private'

function api(data: unknown, code = 0) {
  return Response.json({ code, data, message: 'untrusted upstream content' })
}

function nav() {
  return api(
    {
      wbi_img: {
        img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
        sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png'
      }
    },
    -101
  )
}

function view(overrides: Record<string, unknown> = {}) {
  return api({
    bvid,
    title: 'Verified upload',
    owner: { name: 'Trusted uploader' },
    duration: 314,
    pic: 'http://i1.hdslb.com/bfs/archive/artwork.jpg?account=ignored',
    videos: 2,
    cid: 137649199,
    rights: { pay: 0 },
    ugc_season: { title: 'Verified collection' },
    pages: [
      { page: 1, cid: 137649199, part: 'First song', duration: 109 },
      { page: 2, cid: 2149652, part: 'Second song', duration: 205 }
    ],
    ...overrides
  })
}

function mockClient(responder: (url: URL) => Response | Promise<Response>) {
  const fetcher = vi.fn<typeof fetch>(async (input, options) => {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    expect(options?.redirect).toBe('manual')
    expect(options?.credentials).toBe('omit')
    expect(options?.method).toBe('GET')
    expect(new Headers(options?.headers).has('cookie')).toBe(false)
    expect(new Headers(options?.headers).has('authorization')).toBe(false)
    expect(url.protocol).toBe('https:')
    return responder(url)
  })
  return { client: new BilibiliClient(fetcher), fetcher }
}

function urls(fetcher: ReturnType<typeof mockClient>['fetcher']) {
  return fetcher.mock.calls.map(([input]) => new URL(input.toString()))
}

function box(type: string, ...pieces: Buffer[]) {
  const payload = Buffer.concat(pieces)
  const header = Buffer.alloc(8)
  header.writeUInt32BE(payload.length + header.length)
  header.write(type, 4, 4, 'ascii')
  return Buffer.concat([header, payload])
}

function track(handler: string, codec: string) {
  const sampleCount = Buffer.alloc(8)
  sampleCount.writeUInt32BE(1, 4)
  const handlerData = Buffer.alloc(24)
  handlerData.write(handler, 8, 'ascii')
  const description = box('stsd', sampleCount, box(codec, Buffer.alloc(28)))
  return box('trak', box('mdia', box('hdlr', handlerData), box('minf', box('stbl', description))))
}

function fragmentedAudio(multiplexed = false, codec = 'mp4a') {
  const tracks = [track('soun', codec)]
  if (multiplexed) tracks.push(track('vide', 'avc1'))
  return Buffer.concat([
    box('ftyp', Buffer.from('isom\0\0\0\0isomiso6')),
    box('moov', ...tracks),
    box('moof'),
    box('mdat', Buffer.alloc(80, 0x81))
  ])
}

// Split box headers across chunks so the parser must carry partial headers between reads.
function streamAudio(bytes: Buffer) {
  let offset = 0
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset === bytes.length) return controller.close()
      const end = Math.min(bytes.length, offset + 5)
      controller.enqueue(new Uint8Array(bytes.subarray(offset, end)))
      offset = end
    }
  })
}

function cdnResponse(bytes: Buffer, length = bytes.length) {
  return new Response(streamAudio(bytes), {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(length)
    }
  })
}

function representation(baseUrl = audioUrl, extra = {}) {
  return { baseUrl, codecs: 'mp4a.40.2', mimeType: 'audio/mp4', bandwidth: 128_000, ...extra }
}

function downloadClient(
  audio: Record<string, unknown>,
  cdn: (url: URL) => Response,
  details?: Response
) {
  return mockClient((url) => {
    if (url.origin === 'https://api.bilibili.com') {
      if (url.pathname === viewPath) return details ?? view({ videos: 1, pages: [] })
      if (url.pathname === navPath) return nav()
      if (url.pathname === playPath) return api(audio)
      throw new Error('Unexpected endpoint')
    }
    return cdn(url)
  })
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('public Bilibili metadata', () => {
  it('keeps BV suffix case and materializes trusted P/CID pairs', async () => {
    const { client, fetcher } = mockClient((url) => {
      expect(url.origin).toBe('https://api.bilibili.com')
      expect(url.pathname).toBe(viewPath)
      expect([...url.searchParams]).toEqual([['bvid', bvid]])
      return view()
    })
    const resolved = await client.resolve({ kind: 'video', input: ` bv${bvid.slice(2)} ` })
    expect(resolved).toEqual({
      page: 1,
      hasMore: false,
      items: [
        {
          bvid,
          cid: 137649199,
          page: 1,
          title: 'First song',
          rawTitle: 'First song',
          originalTitle: 'First song',
          translatedTitle: 'First song',
          artist: 'Trusted uploader',
          metadataSource: 'fallback',
          album: 'Verified collection',
          durationSeconds: 109,
          coverUrl: 'https://i1.hdslb.com/bfs/archive/artwork.jpg',
          sourceUrl: bilibiliSourceUrl(bvid, 1)
        },
        expect.objectContaining({
          bvid,
          cid: 2149652,
          page: 2,
          title: 'Second song',
          durationSeconds: 205
        })
      ]
    })
    await expect(
      client.resolve({
        kind: 'video',
        input: `${bilibiliSourceUrl(bvid, 2)}&cid=2149652&ignored=x`
      })
    ).resolves.toMatchObject({ items: [expect.objectContaining({ cid: 2149652, page: 2 })] })
    await expect(
      client.resolve({ kind: 'video', input: `${bilibiliSourceUrl(bvid, 2)}&cid=137649199` })
    ).rejects.toMatchObject({ code: 'BILIBILI_NOT_FOUND' })
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(bilibiliSourceUrl(`bv${bvid.slice(2)}`)).toBe(`https://www.bilibili.com/video/${bvid}`)
    expect(() => bilibiliSourceUrl(bvid, 0)).toThrow(AppError)
    expect(() => bilibiliSourceUrl(`${bvid}\n`)).toThrow(AppError)
  })

  it('does not assign the whole upload title and duration to a partly listed multipart video', async () => {
    const { client } = mockClient(() =>
      view({ pages: [{ page: 2, cid: 42, part: 'Only visible song' }] })
    )
    await expect(client.resolve({ kind: 'video', input: bvid })).resolves.toMatchObject({
      items: [{ page: 2, cid: 42, title: 'Only visible song', durationSeconds: null }]
    })
  })

  it('rejects malformed and deceptive URLs without fetching', async () => {
    const { client, fetcher } = mockClient(() => view())
    for (const input of [
      `https://www.bilibili.com.attacker.test/video/${bvid}`,
      `https://www.bilibili.com@attacker.test/video/${bvid}`,
      `https://user:password@www.bilibili.com/video/${bvid}`,
      `https://www.bilibili.com:84/video/${bvid}`,
      `http://www.bilibili.com/video/${bvid}`,
      `https://www.bilibili.com/bangumi/play/${bvid}`,
      `https://www.bilibili.com/video/${bvid}/more`,
      `https://www.bilibili.com/path/../video/${bvid}`,
      `https://www.bilibili.com/video/%42${bvid.slice(1)}`,
      `https://www.bilibili.com/video/${bvid}?p=1&p=2`,
      `https://www.bilibili.com/video/${bvid}?p=-1`,
      `https://b23.tv/arbitrary/route?next=${bvid}`,
      `prefix ${bvid}`
    ])
      await expect(client.resolve({ kind: 'video', input })).rejects.toMatchObject({
        code: 'INVALID_INPUT'
      })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('follows bounded short links, not the video HTML or a redirect outside the allowlist', async () => {
    const { client, fetcher } = mockClient((url) => {
      if (url.hostname === 'b23.tv') return Response.redirect('https://bili2233.cn/second', 301)
      if (url.hostname === 'bili2233.cn')
        return Response.redirect(`https://m.bilibili.com/video/${bvid}`, 302)
      return view()
    })
    const result = await client.resolve({
      kind: 'video',
      input: 'https://b23.tv/start?p=2&share=private'
    })
    expect(result.items.map((item) => item.cid)).toEqual([2149652])
    expect(urls(fetcher).map((u) => u.href)).toEqual([
      'https://b23.tv/start',
      'https://bili2233.cn/second',
      `https://api.bilibili.com${viewPath}?bvid=${bvid}`
    ])

    for (const target of [
      'http://b23.tv/next',
      'https://127.0.0.1/private',
      'https://api.bilibili.com/private'
    ]) {
      const blocked = mockClient(() => Response.redirect(target))
      await expect(
        blocked.client.resolve({ kind: 'video', input: 'https://b23.tv/start' })
      ).rejects.toMatchObject({ code: 'BILIBILI_BLOCKED' })
      expect(blocked.fetcher).toHaveBeenCalledTimes(1)
    }
    const loop = mockClient((url) =>
      Response.redirect(`https://b23.tv/link${Number(url.pathname.slice(5)) + 1}`)
    )
    await expect(
      loop.client.resolve({ kind: 'video', input: 'https://b23.tv/link0' })
    ).rejects.toMatchObject({ code: 'BILIBILI_BLOCKED' })
    expect(loop.fetcher).toHaveBeenCalledTimes(3)
  })

  it('uses ID and link selectors, normalizes items, and uses upstream pagination', async () => {
    const { client, fetcher } = mockClient((url) => {
      if (url.pathname === '/x/polymer/web-space/seasons_archives_list')
        return api({
          page: { page_size: 20, total: 43 },
          meta: { mid: 7, season_id: 1234, name: 'Album name' },
          archives: [
            { bvid, title: 'Live set', duration: 120 },
            { bvid: secondBvid, title: 'Restricted', ugc_pay: 1 }
          ]
        })
      if (url.pathname === '/x/series/archives')
        return api({
          page: { size: 20, total: 1 },
          archives: [{ bvid: secondBvid, title: 'Series song' }]
        })
      return api({
        info: { id: 5678, mid: 7 },
        has_more: true,
        medias: [
          { bv_id: bvid, title: 'Favorite', type: 2, attr: 0, page: 5, upper: { name: 'Creator' } },
          { bvid: secondBvid, title: 'Gone', type: 2, attr: 9 },
          { bvid: thirdBvid, title: 'Other', type: 21 }
        ]
      })
    })
    await expect(
      client.resolve({ kind: 'collection', input: '1234', page: 2 })
    ).resolves.toMatchObject({
      page: 2,
      hasMore: true,
      items: [{ bvid, title: 'Live set', album: 'Album name', cid: null, page: null }]
    })
    await expect(
      client.resolve({
        kind: 'collection',
        input: 'https://space.bilibili.com/7/channel/collectiondetail?sid=1234',
        page: 3
      })
    ).resolves.toMatchObject({ page: 3, hasMore: false })
    await expect(
      client.resolve({
        kind: 'collection',
        input: 'https://space.bilibili.com/7/lists/5678?type=series'
      })
    ).resolves.toMatchObject({ items: [{ bvid: secondBvid, title: 'Series song' }] })
    await expect(
      client.resolve({
        kind: 'favorite',
        input: 'https://space.bilibili.com/7/favlist?fid=5678&ftype=create',
        page: 3
      })
    ).resolves.toMatchObject({
      page: 3,
      hasMore: true,
      items: [{ bvid, artist: 'Creator', page: null }]
    })
    await expect(
      client.resolve({
        kind: 'favorite',
        input: 'https://www.bilibili.com/medialist/detail/ml5678'
      })
    ).resolves.toMatchObject({ page: 1, hasMore: true })
    await expect(
      client.resolve({
        kind: 'favorite',
        input: `https://www.bilibili.com/list/ml5678?bvid=${secondBvid}&oid=42`
      })
    ).resolves.toMatchObject({ items: [{ bvid, title: 'Favorite' }] })
    const requests = urls(fetcher)
    expect(requests.at(-1)?.searchParams.get('media_id')).toBe('5678')
    expect(Object.fromEntries(requests[0].searchParams)).toEqual({
      mid: '0',
      season_id: '1234',
      page_num: '2',
      page_size: '20'
    })
    expect(Object.fromEntries(requests[1].searchParams)).toMatchObject({
      mid: '7',
      season_id: '1234'
    })
    expect(Object.fromEntries(requests[2].searchParams)).toMatchObject({ series_id: '5678' })
    expect(Object.fromEntries(requests[3].searchParams)).toMatchObject({
      media_id: '5678',
      pn: '3',
      ps: '20'
    })
    await expect(
      client.resolve({ kind: 'favorite', input: '5678', ownerId: 8 })
    ).rejects.toMatchObject({ code: 'BILIBILI_NOT_FOUND' })
  })

  it('signs ordinary WBI search and filters inclusive duration bounds without treating results as HTML', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1702204169000)
    const { client, fetcher } = mockClient((url) => {
      if (url.pathname === navPath) return nav()
      expect(url.pathname).toBe(searchPath)
      const query = `keyword=rock%20test%20%26%20mix&page=${url.searchParams.get('page')}&search_type=video&wts=1702204169`
      const signature = createHash('md5')
        .update(`${query}ea1db124af3c7062474693fa704f4ff8`)
        .digest('hex')
      expect(url.search).toBe(`?${query}&w_rid=${signature}`)
      return api({
        numPages: 4,
        result: [
          {
            type: 'video',
            bvid,
            title: '<em class="keyword">Rock</em> &amp; Mix',
            author: '&lt;i&gt;Creator&lt;/i&gt;',
            duration: '00:05:00',
            pic: '//i0.hdslb.com/cover.jpg'
          },
          {
            bvid: secondBvid,
            title: 'Long session',
            duration: '1:00:00',
            pic: 'https://attacker.test/cover.jpg'
          },
          { bvid: thirdBvid, title: 'Short session', duration: '4:59' },
          { bvid: fourthBvid, title: 'Invalid duration', duration: '1:66:00' }
        ]
      })
    })
    const result = await client.search({
      keyword: 'rock (test)! & mix',
      page: 2,
      minSeconds: 300,
      maxSeconds: 3600
    })
    expect(result).toMatchObject({
      page: 2,
      hasMore: true,
      items: [
        {
          bvid,
          title: 'Rock & Mix',
          artist: 'Creator',
          durationSeconds: 300,
          coverUrl: 'https://i0.hdslb.com/cover.jpg'
        },
        { bvid: secondBvid, durationSeconds: 3600, coverUrl: null }
      ]
    })
    await expect(
      client.search({ keyword: 'rock (test)! & mix', page: 3, minSeconds: 3601 })
    ).resolves.toEqual({ items: [], page: 3, hasMore: true })
    expect(urls(fetcher).filter((url) => url.pathname === navPath)).toHaveLength(1)
    await expect(
      client.search({ keyword: 'mix', minSeconds: 3, maxSeconds: 2 })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it.each([
    [() => new Response(null, { status: 429 }), 'BILIBILI_RATE_LIMITED'],
    [() => api(null, -799), 'BILIBILI_RATE_LIMITED'],
    [() => api(null, -412), 'BILIBILI_BLOCKED'],
    [() => api({ v_voucher: 'upstream private data' }), 'BILIBILI_BLOCKED'],
    [
      () =>
        new Response('<html>browser verification</html>', {
          headers: { 'Content-Type': 'text/html' }
        }),
      'BILIBILI_BLOCKED'
    ],
    [() => Response.redirect('https://api.bilibili.com/private'), 'BILIBILI_BLOCKED'],
    [() => api(null, -404), 'BILIBILI_NOT_FOUND'],
    [() => api({ body: 'x'.repeat(2 * 1024 * 1024) }), 'BILIBILI_UNAVAILABLE']
  ])(
    'reports public API rejection without retrying or exposing upstream response details',
    async (response, code) => {
      const { client, fetcher } = mockClient(response as () => Response)
      const pending = client.resolve({ kind: 'video', input: bvid })
      await expect(pending).rejects.toMatchObject({ code })
      await expect(pending).rejects.not.toThrow(/upstream (?:content|private data)/)
      expect(fetcher).toHaveBeenCalledTimes(1)
    }
  )

  it('times out a stalled response and preserves a session guard error during network waits', async () => {
    vi.useFakeTimers()
    const stalled = mockClient(() => new Promise(() => {}))
    const timeout = expect(
      stalled.client.resolve({ kind: 'video', input: bvid })
    ).rejects.toMatchObject({ code: 'BILIBILI_TIMEOUT' })
    await vi.advanceTimersByTimeAsync(12_000)
    await timeout
    expect(stalled.fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true)

    const ended = new AppError('Session ended.', 'SESSION_CHANGED')
    let revoked = false
    const guard = () => {
      if (revoked) throw ended
    }
    const cancelled = expect(
      stalled.client.resolve({ kind: 'video', input: bvid }, guard)
    ).rejects.toBe(ended)
    revoked = true
    await vi.advanceTimersByTimeAsync(250)
    await cancelled
    expect(stalled.fetcher.mock.calls[1][1]?.signal?.aborted).toBe(true)
  })
})

describe('public Bilibili audio downloads', () => {
  let directory: string
  let destination: string

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'mutsumi-bilibili-'))
    destination = join(directory, 'random-preview.m4a')
  })
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  it('re-resolves the requested part and streams the highest allowed independent AAC representation', async () => {
    const bytes = fragmentedAudio()
    const { client, fetcher } = downloadClient(
      {
        dash: {
          video: [representation('https://attacker.test/never.m4s')],
          audio: [
            representation(audioUrl, { bandwidth: 64_000 }),
            representation('https://xy127x0x0x1.mcdn.bilivideo.cn:8082/audio.m4s', {
              codecs: 'mp4a.40.5',
              bandwidth: 128_000,
              backupUrl: ['http://upos-mirror.bilivideo.com/a.m4s', audioUrl]
            })
          ]
        }
      },
      (url) => {
        if (url.href === audioUrl)
          return new Response(null, { status: 302, headers: { Location: '/audio/redirected.m4s' } })
        expect(url.href).toBe('https://upos-sz-mirrorcos.bilivideo.com/audio/redirected.m4s')
        return new Response(streamAudio(bytes), {
          headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(bytes.length) }
        })
      },
      view()
    )
    const input = {
      bvid,
      page: 2,
      cid: 1,
      title: 'Not from the API',
      url: 'https://attacker.test/never'
    }
    const result = await client.download(input, destination)
    expect(result).toMatchObject({
      codec: 'mp4a.40.5',
      bitrate: 128_000,
      sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      candidate: {
        bvid,
        page: 2,
        cid: 2149652,
        title: 'Second song',
        artist: 'Trusted uploader',
        sourceUrl: bilibiliSourceUrl(bvid, 2)
      }
    })
    expect(await readFile(destination)).toEqual(bytes)
    const play = urls(fetcher).find((url) => url.pathname === playPath)
    expect(Object.fromEntries(play!.searchParams)).toMatchObject({
      bvid,
      cid: '2149652',
      fnval: '16',
      force_host: '2',
      w_rid: expect.stringMatching(/^[\da-f]{32}$/)
    })
    expect(urls(fetcher)).toHaveLength(5)
  })

  it('requires a page for multipart uploads, even if only one part was returned', async () => {
    const audio = { dash: { audio: [representation()] } }
    const cdn = vi.fn(() => cdnResponse(fragmentedAudio()))
    for (const details of [view(), view({ pages: [{ page: 1, cid: 42, part: 'First song' }] })]) {
      const { client, fetcher } = downloadClient(audio, cdn, details)
      await expect(client.download({ bvid }, destination)).rejects.toMatchObject({
        code: 'BILIBILI_PART_REQUIRED'
      })
      expect(urls(fetcher).map((url) => url.pathname)).toEqual([viewPath])
    }
    const single = downloadClient(audio, cdn)
    await expect(single.client.download({ bvid }, destination)).resolves.toMatchObject({
      candidate: { bvid, page: 1, cid: 137649199 }
    })
    expect(cdn).toHaveBeenCalledOnce()
  })

  it('uses only distinct public backup mirrors for temporary failures of the selected rendition', async () => {
    const bytes = fragmentedAudio()
    const second = 'https://upos-mirror.bilivideo.com/audio/part.m4s'
    const third = 'https://upos-backup.bilivideo.com/audio/part.m4s'
    const cdn = vi.fn((url: URL) => {
      if (url.href === audioUrl) throw new TypeError('connection lost')
      if (url.href === second) return new Response(null, { status: 502 })
      return cdnResponse(bytes)
    })
    const { client } = downloadClient(
      {
        dash: {
          audio: [
            representation(audioUrl, {
              backup_url: [audioUrl, 'https://external.test/file.m4s', second, third]
            })
          ]
        }
      },
      cdn
    )
    await expect(client.download({ bvid }, destination)).resolves.toMatchObject({
      sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex')
    })
    expect(cdn.mock.calls.map(([url]) => url.href)).toEqual([audioUrl, second, third])
    expect(await readFile(destination)).toEqual(bytes)
  })

  it('limits temporary mirror failures to three distinct endpoints', async () => {
    const backupUrl = Array.from(
      { length: 5 },
      (_, i) => `https://backup-${i}.bilivideo.com/part.m4s`
    )
    const cdn = vi.fn(() => new Response(null, { status: 504 }))
    const { client } = downloadClient(
      { dash: { audio: [representation(audioUrl, { backupUrl })] } },
      cdn
    )
    await expect(client.download({ bvid }, destination)).rejects.toMatchObject({
      code: 'BILIBILI_UNAVAILABLE'
    })
    expect(cdn).toHaveBeenCalledTimes(3)
    await expect(stat(destination)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('does not request muxed, restricted, unsupported-codec, or untrusted audio URLs', async () => {
    for (const audio of [
      { durl: [{ url: audioUrl }] },
      { dash: { video: [representation()] } },
      {
        dash: {
          audio: [representation(audioUrl, { codecs: 'mp4a.40.34' })],
          flac: { audio: representation() }
        }
      },
      {
        dash: {
          audio: [
            representation('https://bilivideo.com.attacker.test/track.m4s'),
            representation('https://127.0.0.1/track.m4s')
          ]
        }
      }
    ]) {
      const cdn = vi.fn(() => cdnResponse(fragmentedAudio()))
      const { client } = downloadClient(audio, cdn)
      await expect(client.download({ bvid }, destination)).rejects.toMatchObject({
        code: 'BILIBILI_NO_PUBLIC_AUDIO'
      })
      expect(cdn).not.toHaveBeenCalled()
    }
    const restricted = downloadClient(
      {},
      () => cdnResponse(fragmentedAudio()),
      view({ rights: { pay: 1 } })
    )
    await expect(restricted.client.download({ bvid }, destination)).rejects.toMatchObject({
      code: 'BILIBILI_BLOCKED'
    })
    expect(restricted.fetcher).toHaveBeenCalledTimes(1)
    await expect(stat(destination)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('does not switch mirrors on a blocked redirect, access denial, rate limit, or Retry-After', async () => {
    const audio = {
      dash: {
        audio: [representation(audioUrl, { backupUrl: ['https://backup.bilivideo.com/part.m4s'] })]
      }
    }
    const cases = [
      [() => Response.redirect('https://external.test/track.m4s'), 'BILIBILI_BLOCKED'],
      [
        () => Response.redirect('http://upos-sz-mirrorcos.bilivideo.com/redirected.m4s'),
        'BILIBILI_BLOCKED'
      ],
      [
        () => Response.redirect('https://upos-sz-mirrorcos.bilivideo.com:84/redirected.m4s'),
        'BILIBILI_BLOCKED'
      ],
      [
        () => Response.redirect('https://upos-sz-mirrorcos.bilivideo.com/redirected.mp4'),
        'BILIBILI_BLOCKED'
      ],
      [() => new Response(null, { status: 403 }), 'BILIBILI_BLOCKED'],
      [() => new Response(null, { status: 429 }), 'BILIBILI_RATE_LIMITED'],
      [
        () =>
          new Response('<html>unavailable</html>', {
            status: 503,
            headers: { 'Content-Type': 'text/html' }
          }),
        'BILIBILI_UNAVAILABLE'
      ],
      [
        () => new Response(null, { status: 503, headers: { 'Retry-After': '60' } }),
        'BILIBILI_UNAVAILABLE'
      ]
    ] as const
    for (const [response, code] of cases) {
      const cdn = vi.fn(response)
      const { client } = downloadClient(audio, cdn)
      await expect(client.download({ bvid }, destination)).rejects.toMatchObject({ code })
      expect(cdn).toHaveBeenCalledTimes(1)
      await expect(stat(destination)).rejects.toMatchObject({ code: 'ENOENT' })
    }
  })

  it('rejects oversized, partial, mislabeled, muxed, or truncated media and leaves no partial file', async () => {
    const bytes = fragmentedAudio()
    const cases = [
      [() => cdnResponse(bytes, 128 * 1024 * 1024 + 1), 'BILIBILI_AUDIO_TOO_LARGE'],
      [() => cdnResponse(bytes, bytes.length + 1), 'BILIBILI_INVALID_AUDIO'],
      [() => cdnResponse(bytes.subarray(0, bytes.length - 1)), 'BILIBILI_INVALID_AUDIO'],
      [() => cdnResponse(fragmentedAudio(true)), 'BILIBILI_INVALID_AUDIO'],
      [() => cdnResponse(fragmentedAudio(false, 'alac')), 'BILIBILI_INVALID_AUDIO'],
      [
        () => cdnResponse(Buffer.from('arbitrary text masquerading as audio')),
        'BILIBILI_INVALID_AUDIO'
      ],
      [
        () =>
          new Response(streamAudio(bytes), {
            status: 206,
            headers: {
              'Content-Type': 'audio/mp4',
              'Content-Length': String(bytes.length),
              'Content-Range': `bytes 0-${bytes.length - 1}/${bytes.length * 2}`
            }
          }),
        'BILIBILI_INVALID_AUDIO'
      ]
    ] as const
    for (const [response, code] of cases) {
      const cdn = vi.fn(response)
      const { client } = downloadClient(
        {
          dash: {
            audio: [
              representation(audioUrl, { backupUrl: ['https://backup.bilivideo.com/part.m4s'] })
            ]
          }
        },
        cdn
      )
      await expect(client.download({ bvid }, destination)).rejects.toMatchObject({ code })
      expect(cdn).toHaveBeenCalledOnce()
      await expect(stat(destination)).rejects.toMatchObject({ code: 'ENOENT' })
    }
  })

  it('uses exclusive creation and does not remove a path replaced while streaming', async () => {
    const bytes = fragmentedAudio()
    await writeFile(destination, 'existing file')
    const existing = downloadClient({ dash: { audio: [representation()] } }, () =>
      cdnResponse(bytes)
    )
    await expect(existing.client.download({ bvid }, destination)).rejects.toMatchObject({
      code: 'BILIBILI_WRITE_FAILED'
    })
    expect(await readFile(destination, 'utf8')).toBe('existing file')
    await rm(destination)

    let reading = false
    const changed = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          if (!reading) {
            reading = true
            controller.enqueue(new Uint8Array(bytes.subarray(0, 20)))
            return
          }
          await rename(destination, join(directory, 'moved-preview.m4a'))
          await writeFile(destination, 'replacement file')
          controller.error(new Error('network interrupted'))
        }
      },
      { highWaterMark: 0 }
    )
    const moved = downloadClient(
      { dash: { audio: [representation()] } },
      () => new Response(changed, { headers: { 'Content-Type': 'audio/mp4' } })
    )
    await expect(moved.client.download({ bvid }, destination)).rejects.toMatchObject({
      code: 'BILIBILI_UNAVAILABLE'
    })
    expect(await readFile(destination, 'utf8')).toBe('replacement file')
  })

  it('preserves the session guard error and removes its owned partial if the session changes during streaming', async () => {
    const bytes = fragmentedAudio()
    const ended = new AppError('Session ended.', 'SESSION_CHANGED')
    let reading = false
    let revoked = false
    let priorBytes = 0
    const cancelled = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          if (!reading) {
            reading = true
            controller.enqueue(new Uint8Array(bytes.subarray(0, 20)))
            return
          }
          priorBytes = (await stat(destination)).size
          revoked = true
          controller.enqueue(new Uint8Array(bytes.subarray(20)))
          controller.close()
        }
      },
      { highWaterMark: 0 }
    )
    const { client } = downloadClient(
      { dash: { audio: [representation()] } },
      () => new Response(cancelled, { headers: { 'Content-Type': 'audio/mp4' } })
    )
    await expect(
      client.download({ bvid }, destination, () => {
        if (revoked) throw ended
      })
    ).rejects.toBe(ended)
    expect(priorBytes).toBe(20)
    await expect(stat(destination)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
