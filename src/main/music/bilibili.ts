/**
 * Public Bilibili client: link resolution, keyword search and audio download.
 *
 * Every request is signed and scoped to a `BilibiliRequest` that carries the caller's
 * session guard, so logging out aborts an in-flight download or metadata lookup. Downloads
 * re-resolve the requested part instead of trusting a CDN URL supplied by the caller, and
 * only independent DASH AAC audio representations are accepted.
 */
import { createHash } from 'node:crypto'
import { extname } from 'node:path'
import type {
  BilibiliCandidateDTO,
  BilibiliPageDTO,
  BilibiliResolveInput,
  BilibiliSearchInput
} from '../../common/music'
import { normalizeBilibiliMetadata } from '../../common/music-normalize'
import { fetchBilibiliAudio, selectBilibiliAudio, writeBilibiliAudio } from './bilibili-audio'
import {
  BILIBILI_METADATA_TIMEOUT_MS,
  BilibiliRequest,
  bilibiliError,
  bilibiliHttpsUrl,
  bilibiliObject,
  bilibiliRedirect,
  checkBilibiliStatus,
  discardBilibiliBody,
  readBilibiliApiData
} from './bilibili-http'
import {
  bilibiliCover,
  bilibiliDuration,
  bilibiliInteger,
  bilibiliListingCandidate,
  bilibiliPartSelector,
  bilibiliSourceUrl,
  bilibiliText,
  checkedBilibiliInput,
  checkedBilibiliLink,
  checkedBilibiliPage,
  isBilibiliShortLink,
  mergeBilibiliPartSelectors,
  normalizeBilibiliBvid,
  parseBilibiliListLink,
  parseBilibiliVideoLink,
  type BilibiliListSelector,
  type BilibiliPartSelector
} from './bilibili-input'

export { bilibiliSourceUrl } from './bilibili-input'

const API = 'https://api.bilibili.com'
const REFERER = 'https://www.bilibili.com/'
const PAGE_SIZE = 20
const MAX_SHORT_REDIRECTS = 3
const AUDIO_TIMEOUT_MS = 120_000
const WBI_KEY_LIFETIME_MS = 60 * 60 * 1000
// Only the first 32 entries of the WBI permutation contribute to the signature.
const WBI_KEY_ORDER = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28,
  14, 39, 12, 38, 41, 13
]

type BilibiliParameters = Record<string, string | number>
type BilibiliViewedCandidate = BilibiliCandidateDTO & { cid: number; page: number }

function wbiSafeValue(value: string): string {
  return value.replace(/[!'()*]/g, '')
}

function encodeQuery(params: BilibiliParameters, signed = false): string {
  return Object.keys(params)
    .sort()
    .map((key) => {
      const value = String(params[key])
      return `${encodeURIComponent(key)}=${encodeURIComponent(signed ? wbiSafeValue(value) : value)}`
    })
    .join('&')
}

function checkedKeyword(value: unknown): string {
  if (typeof value !== 'string' || value.length > 200 || !wbiSafeValue(value).trim()) {
    throw bilibiliError('INVALID_INPUT')
  }
  try {
    // Reject unmatched UTF-16 surrogates before constructing a signed query.
    encodeURIComponent(value)
  } catch {
    throw bilibiliError('INVALID_INPUT')
  }
  return value.trim()
}

function checkedSeconds(value: unknown): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || bilibiliInteger(value, 0) === null)
    throw bilibiliError('INVALID_INPUT')
  return value
}

function listingRows(value: unknown): unknown[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw bilibiliError('BILIBILI_UNAVAILABLE')
  return value
}

function listingCandidates(
  rows: unknown[],
  source: 'search' | 'collection' | 'favorite',
  album?: string | null
): BilibiliCandidateDTO[] {
  const seen = new Set<string>()
  const items: BilibiliCandidateDTO[] = []
  for (const row of rows) {
    const candidate = bilibiliListingCandidate(row, source, album)
    if (!candidate || seen.has(candidate.bvid)) continue
    seen.add(candidate.bvid)
    items.push(candidate)
  }
  return items
}

function moreRows(page: number, rows: number, total: unknown, pageSize: unknown): boolean {
  const count = bilibiliInteger(total, 0)
  const size = bilibiliInteger(pageSize) ?? PAGE_SIZE
  return count === null ? rows >= size : page * size < count
}

/** Public Bilibili client. Downloads re-resolve the requested part instead of trusting a CDN URL from the caller. */
export class BilibiliClient {
  private wbiKey?: { value: string; expires: number }

  constructor(private readonly fetcher: typeof fetch = fetch) {}

  async resolve(input: BilibiliResolveInput, guard?: () => void): Promise<BilibiliPageDTO> {
    return this.withRequest(BILIBILI_METADATA_TIMEOUT_MS, guard, async (request) => {
      const value = checkedBilibiliInput(input.input)
      if (input.kind === 'video') {
        const bare = normalizeBilibiliBvid(value)
        let hints: BilibiliPartSelector = {}
        const target = bare
          ? { bvid: bare }
          : await this.resolveLink(
              checkedBilibiliLink(value),
              parseBilibiliVideoLink,
              request,
              (url) => {
                hints = mergeBilibiliPartSelectors(hints, bilibiliPartSelector(url))
              }
            )
        const selection = mergeBilibiliPartSelectors(hints, target)
        const { parts } = await this.video(target.bvid, request)
        const items = parts.filter(
          (part) =>
            (selection.page === undefined || selection.page === part.page) &&
            (selection.cid === undefined || selection.cid === part.cid)
        )
        if (!items.length) throw bilibiliError('BILIBILI_NOT_FOUND')
        request.check()
        return { items, page: 1, hasMore: false }
      }
      if (input.kind !== 'collection' && input.kind !== 'favorite')
        throw bilibiliError('INVALID_INPUT')
      const kind = input.kind
      const page = checkedBilibiliPage(input.page) ?? 1
      const owner = input.ownerId
      if (owner !== undefined && (typeof owner !== 'number' || !bilibiliInteger(owner))) {
        throw bilibiliError('INVALID_INPUT')
      }
      const id = bilibiliInteger(kind === 'favorite' ? value.replace(/^ml(?=\d+$)/, '') : value)
      const target: BilibiliListSelector = id
        ? { id, type: kind === 'collection' ? 'season' : 'favorite' }
        : await this.resolveLink(
            checkedBilibiliLink(value),
            (url) => parseBilibiliListLink(kind, url),
            request
          )
      if (owner !== undefined && target.owner !== undefined && target.owner !== owner) {
        throw bilibiliError('INVALID_INPUT')
      }
      return this.list({ ...target, owner: target.owner ?? owner }, page, request)
    })
  }

  async search(input: BilibiliSearchInput, guard?: () => void): Promise<BilibiliPageDTO> {
    return this.withRequest(BILIBILI_METADATA_TIMEOUT_MS, guard, async (request) => {
      const keyword = checkedKeyword(input.keyword)
      const page = checkedBilibiliPage(input.page) ?? 1
      const min = checkedSeconds(input.minSeconds)
      const max = checkedSeconds(input.maxSeconds)
      if (min !== undefined && max !== undefined && min > max) throw bilibiliError('INVALID_INPUT')
      const data = await this.api(
        '/x/web-interface/wbi/search/type',
        { search_type: 'video', keyword, page },
        request,
        true
      )
      const rows = listingRows(data.result)
      const items = listingCandidates(rows, 'search').filter(
        ({ durationSeconds }) =>
          (min === undefined && max === undefined) ||
          (durationSeconds !== null &&
            (min === undefined || durationSeconds >= min) &&
            (max === undefined || durationSeconds <= max))
      )
      const pages = bilibiliInteger(data.numPages, 0)
      request.check()
      // Keep upstream pagination even when none of the results on this page pass the filter.
      return {
        items,
        page,
        hasMore:
          pages === null
            ? moreRows(page, rows.length, data.numResults, data.pagesize)
            : page < pages
      }
    })
  }

  async download(
    input: { bvid: string; page?: number },
    destination: string,
    guard?: () => void
  ): Promise<{
    candidate: BilibiliCandidateDTO
    sizeBytes: number
    sha256: string
    codec: string
    bitrate: number | null
  }> {
    const { candidate, audio } = await this.withRequest(
      BILIBILI_METADATA_TIMEOUT_MS,
      guard,
      async (request) => {
        const bvid = normalizeBilibiliBvid(input.bvid)
        const page = checkedBilibiliPage(input.page)
        if (
          !bvid ||
          typeof destination !== 'string' ||
          extname(destination).toLowerCase() !== '.m4a'
        ) {
          throw bilibiliError('INVALID_INPUT')
        }
        const { parts, multipart } = await this.video(bvid, request)
        if (page === undefined && multipart) throw bilibiliError('BILIBILI_PART_REQUIRED')
        const candidate = parts.find((part) => part.page === (page ?? 1))
        if (!candidate) throw bilibiliError('BILIBILI_NOT_FOUND')
        const data = await this.api(
          '/x/player/wbi/playurl',
          { bvid, cid: candidate.cid, fnval: 16, fnver: 0, force_host: 2 },
          request,
          true
        )
        const audio = selectBilibiliAudio(data)
        request.check()
        return { candidate, audio }
      }
    )
    return this.withRequest(AUDIO_TIMEOUT_MS, guard, async (request) => {
      const response = await fetchBilibiliAudio(this.fetcher, audio.mirrors, request)
      const file = await writeBilibiliAudio(response, destination, request)
      return { candidate, ...file, codec: audio.codec, bitrate: audio.bitrate }
    })
  }

  private async withRequest<T>(
    timeout: number,
    guard: (() => void) | undefined,
    execute: (request: BilibiliRequest) => Promise<T>
  ): Promise<T> {
    const request = new BilibiliRequest(timeout, guard)
    try {
      return await execute(request)
    } finally {
      request.close()
    }
  }

  private async resolveLink<T>(
    initial: URL,
    pick: (url: URL) => T | null,
    request: BilibiliRequest,
    onShort?: (url: URL) => void
  ): Promise<T> {
    let url = initial
    const visited = new Set<string>()
    for (let redirects = 0; ; redirects++) {
      const target = pick(url)
      if (target) return target
      if (!isBilibiliShortLink(url) || redirects >= MAX_SHORT_REDIRECTS) {
        throw bilibiliError(redirects ? 'BILIBILI_BLOCKED' : 'INVALID_INPUT')
      }
      onShort?.(url)
      // Tracking and selection parameters do not need to be sent to the shortener.
      const clean = new URL(url.pathname, url.origin)
      if (visited.has(clean.href)) throw bilibiliError('BILIBILI_BLOCKED')
      visited.add(clean.href)
      const response = await request.fetch(this.fetcher, clean, { Accept: '*/*' })
      try {
        const location = bilibiliRedirect(response)
        if (!location) {
          checkBilibiliStatus(response)
          throw bilibiliError('BILIBILI_BLOCKED')
        }
        const next = bilibiliHttpsUrl(location, clean)
        if (!next) throw bilibiliError('BILIBILI_BLOCKED')
        url = next
      } finally {
        discardBilibiliBody(response)
      }
    }
  }

  private async api(
    path: string,
    params: BilibiliParameters,
    request: BilibiliRequest,
    wbi = false
  ): Promise<Record<string, unknown>> {
    const url = new URL(path, API)
    if (wbi) {
      const key = await this.signingKey(request)
      const query = encodeQuery({ ...params, wts: Math.floor(Date.now() / 1000) }, true)
      const signature = createHash('md5')
        .update(query + key)
        .digest('hex')
      url.search = `${query}&w_rid=${signature}`
    } else {
      url.search = encodeQuery(params)
    }
    const response = await request.fetch(this.fetcher, url, {
      Accept: 'application/json',
      Referer: REFERER
    })
    return readBilibiliApiData(response, request, path === '/x/web-interface/nav')
  }

  private async signingKey(request: BilibiliRequest): Promise<string> {
    if (this.wbiKey && this.wbiKey.expires > Date.now()) return this.wbiKey.value
    const data = await this.api('/x/web-interface/nav', {}, request)
    const assets = bilibiliObject(data.wbi_img)
    const keys = [assets?.img_url, assets?.sub_url].map((value) =>
      typeof value === 'string' ? /\/([a-f\d]{32})\.png(?:[?#].*)?$/i.exec(value)?.[1] : undefined
    )
    if (!keys[0] || !keys[1]) throw bilibiliError('BILIBILI_UNAVAILABLE')
    const raw = keys[0] + keys[1]
    const value = WBI_KEY_ORDER.map((index) => raw[index]).join('')
    this.wbiKey = { value, expires: Date.now() + WBI_KEY_LIFETIME_MS }
    return value
  }

  private async video(
    bvid: string,
    request: BilibiliRequest
  ): Promise<{ parts: BilibiliViewedCandidate[]; multipart: boolean }> {
    const data = await this.api('/x/web-interface/view', { bvid }, request)
    if (normalizeBilibiliBvid(data.bvid) !== bvid) throw bilibiliError('BILIBILI_UNAVAILABLE')
    const rights = bilibiliObject(data.rights)
    if (
      (typeof data.state === 'number' && data.state < 0) ||
      data.is_chargeable_season === true ||
      data.is_upower_exclusive === true ||
      data.is_upower_preview === true ||
      bilibiliInteger(rights?.pay) ||
      bilibiliInteger(rights?.ugc_pay) ||
      bilibiliInteger(rights?.arc_pay)
    ) {
      throw bilibiliError('BILIBILI_BLOCKED')
    }
    const title = bilibiliText(data.title)
    if (!title) throw bilibiliError('BILIBILI_UNAVAILABLE')
    const uploader = bilibiliText(bilibiliObject(data.owner)?.name)
    const album = bilibiliText(bilibiliObject(data.ugc_season)?.title)
    const coverUrl = bilibiliCover(data.pic)
    const partCount = bilibiliInteger(data.videos) ?? 1
    const rows = listingRows(data.pages)
    // A partial listing does not make a multipart upload a single selectable song.
    const multipart = partCount > 1 || rows.length > 1
    const parts: BilibiliViewedCandidate[] = []
    const pages = new Set<number>()
    if (rows.length === 0 && partCount === 1)
      rows.push({ cid: data.cid, page: 1, duration: data.duration })
    for (const row of rows) {
      const part = bilibiliObject(row)
      const page = bilibiliInteger(part?.page)
      const cid = bilibiliInteger(part?.cid)
      if (!page || !cid || pages.has(page)) throw bilibiliError('BILIBILI_UNAVAILABLE')
      pages.add(page)
      const rawTitle = multipart ? (bilibiliText(part?.part) ?? title) : title
      const metadata = normalizeBilibiliMetadata(rawTitle, uploader)
      parts.push({
        bvid,
        cid,
        page,
        title: metadata.originalTitle,
        rawTitle: metadata.rawTitle,
        originalTitle: metadata.originalTitle,
        translatedTitle: metadata.translatedTitle,
        artist: metadata.artist,
        metadataSource: metadata.metadataSource,
        album,
        coverUrl,
        durationSeconds: bilibiliDuration(part?.duration ?? (multipart ? null : data.duration)),
        sourceUrl: bilibiliSourceUrl(bvid, page)
      })
    }
    if (!parts.length) throw bilibiliError('BILIBILI_UNAVAILABLE')
    return { parts: parts.sort((a, b) => a.page - b.page), multipart }
  }

  private async list(
    target: BilibiliListSelector,
    page: number,
    request: BilibiliRequest
  ): Promise<BilibiliPageDTO> {
    const { id, owner, type } = target
    if (type === 'favorite') {
      const data = await this.api(
        '/x/v3/fav/resource/list',
        { media_id: id, pn: page, ps: PAGE_SIZE, platform: 'web' },
        request
      )
      const info = bilibiliObject(data.info)
      this.checkListIdentity(id, owner, info?.id, info?.mid)
      const rows = listingRows(data.medias)
      const items = listingCandidates(rows, 'favorite')
      request.check()
      return {
        items,
        page,
        hasMore:
          typeof data.has_more === 'boolean'
            ? data.has_more
            : moreRows(page, rows.length, info?.media_count, PAGE_SIZE)
      }
    }
    const data =
      type === 'series'
        ? await this.api(
            '/x/series/archives',
            { mid: owner ?? 0, series_id: id, pn: page, ps: PAGE_SIZE },
            request
          )
        : await this.api(
            '/x/polymer/web-space/seasons_archives_list',
            { mid: owner ?? 0, season_id: id, page_num: page, page_size: PAGE_SIZE },
            request
          )
    const meta = bilibiliObject(data.meta)
    this.checkListIdentity(
      id,
      owner,
      type === 'series' ? meta?.series_id : meta?.season_id,
      meta?.mid
    )
    const pagination = bilibiliObject(data.page)
    const rows = listingRows(data.archives)
    const items = listingCandidates(rows, 'collection', bilibiliText(meta?.name))
    request.check()
    return {
      items,
      page,
      hasMore: moreRows(
        page,
        rows.length,
        pagination?.total ?? meta?.total,
        pagination?.page_size ?? pagination?.size
      )
    }
  }

  private checkListIdentity(
    id: number,
    owner: number | undefined,
    reportedId: unknown,
    reportedOwner: unknown
  ): void {
    if (
      (reportedId !== undefined && bilibiliInteger(reportedId) !== id) ||
      (owner !== undefined &&
        reportedOwner !== undefined &&
        bilibiliInteger(reportedOwner) !== owner)
    ) {
      throw bilibiliError('BILIBILI_NOT_FOUND')
    }
  }
}
