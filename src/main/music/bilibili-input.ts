/**
 * Parsing and normalization of Bilibili identifiers, links and upstream fields.
 *
 * Upstream JSON is untrusted: every value is narrowed to a safe integer, a bounded string or
 * a canonical URL before it reaches a service. Links are only accepted from the video, space
 * and short-link hosts, and the returned selector is normalized so the same video always
 * maps to the same stored source URL.
 */
import type { BilibiliCandidateDTO } from '../../common/music'
import { normalizeBilibiliMetadata } from '../../common/music-normalize'
import { bilibiliError, bilibiliHttpsUrl, bilibiliObject } from './bilibili-http'

const VIDEO_HOSTS = new Set(['www.bilibili.com', 'bilibili.com', 'm.bilibili.com'])
const SHORT_HOSTS = new Set(['b23.tv', 'bili2233.cn'])
const MAX_PAGE = 10_000
const MAX_TEXT = 500
const HTML_ENTITIES = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', ' ']
])

export interface BilibiliPartSelector {
  page?: number
  cid?: number
}

export interface BilibiliVideoSelector extends BilibiliPartSelector {
  bvid: string
}

export interface BilibiliListSelector {
  type: 'season' | 'series' | 'favorite'
  id: number
  owner?: number
}

/** Normalize the prefix only: the remaining characters are a case-sensitive video identifier. */
export function normalizeBilibiliBvid(value: unknown): string | null {
  return typeof value === 'string' && value.length === 12 && /^[Bb][Vv][a-zA-Z0-9]{10}$/.test(value)
    ? `BV${value.slice(2)}`
    : null
}

export function bilibiliInteger(value: unknown, minimum = 1): number | null {
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  return typeof number === 'number' && Number.isSafeInteger(number) && number >= minimum
    ? number
    : null
}

export function checkedBilibiliPage(value: unknown): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !bilibiliInteger(value) || value > MAX_PAGE) {
    throw bilibiliError('INVALID_INPUT')
  }
  return value
}

export function bilibiliSourceUrl(bvid: string, page?: number): string {
  const id = normalizeBilibiliBvid(bvid)
  if (!id) throw bilibiliError('INVALID_INPUT')
  const part = checkedBilibiliPage(page)
  return `https://www.bilibili.com/video/${id}${part === undefined ? '' : `?p=${part}`}`
}

export function checkedBilibiliInput(value: unknown): string {
  if (typeof value !== 'string' || value.length > 4096 || !value.trim()) {
    throw bilibiliError('INVALID_INPUT')
  }
  return value.trim()
}

export function checkedBilibiliLink(value: string): URL {
  const url = bilibiliHttpsUrl(value)
  if (!url) throw bilibiliError('INVALID_INPUT')
  return url
}

export function isBilibiliShortLink(url: URL): boolean {
  return SHORT_HOSTS.has(url.hostname) && /^\/[A-Za-z0-9]{1,32}\/?$/.test(url.pathname)
}

function singleParameter(url: URL, key: string): string | undefined {
  const values = url.searchParams.getAll(key)
  if (values.length > 1) throw bilibiliError('INVALID_INPUT')
  return values[0]
}

function numberParameter(url: URL, key: string): number | undefined {
  const value = singleParameter(url, key)
  if (value === undefined) return undefined
  const number = bilibiliInteger(value)
  if (number === null) throw bilibiliError('INVALID_INPUT')
  return number
}

export function bilibiliPartSelector(url: URL): BilibiliPartSelector {
  return { page: checkedBilibiliPage(numberParameter(url, 'p')), cid: numberParameter(url, 'cid') }
}

export function mergeBilibiliPartSelectors(
  first: BilibiliPartSelector,
  second: BilibiliPartSelector
): BilibiliPartSelector {
  if (
    (first.page !== undefined && second.page !== undefined && first.page !== second.page) ||
    (first.cid !== undefined && second.cid !== undefined && first.cid !== second.cid)
  )
    throw bilibiliError('INVALID_INPUT')
  return { page: first.page ?? second.page, cid: first.cid ?? second.cid }
}

export function parseBilibiliVideoLink(url: URL): BilibiliVideoSelector | null {
  if (!VIDEO_HOSTS.has(url.hostname)) return null
  const path = /^\/video\/([a-zA-Z0-9]{12})\/?$/.exec(url.pathname)
  const bvid = normalizeBilibiliBvid(path?.[1])
  return bvid ? { bvid, ...bilibiliPartSelector(url) } : null
}

export function parseBilibiliListLink(
  kind: 'collection' | 'favorite',
  url: URL
): BilibiliListSelector | null {
  if (url.hostname === 'space.bilibili.com') {
    if (kind === 'collection') {
      const current = /^\/(\d+)\/lists\/(\d+)\/?$/.exec(url.pathname)
      if (current) {
        const owner = bilibiliInteger(current[1])
        const id = bilibiliInteger(current[2])
        const type = singleParameter(url, 'type') ?? 'season'
        if (owner && id && (type === 'season' || type === 'series')) return { type, id, owner }
      }
      const legacy = /^\/(\d+)\/channel\/(collection|series)detail\/?$/.exec(url.pathname)
      if (legacy) {
        const owner = bilibiliInteger(legacy[1])
        const id = numberParameter(url, 'sid')
        if (owner && id) return { type: legacy[2] === 'series' ? 'series' : 'season', id, owner }
      }
    } else {
      const space = /^\/(\d+)\/favlist\/?$/.exec(url.pathname)
      if (space) {
        const owner = bilibiliInteger(space[1])
        const id = numberParameter(url, 'fid')
        if (owner && id) return { type: 'favorite', id, owner }
      }
    }
  }
  if (kind === 'favorite' && VIDEO_HOSTS.has(url.hostname)) {
    const path =
      /^\/(?:list|medialist\/detail)\/ml(\d+)\/?$/.exec(url.pathname) ??
      /^\/medialist\/play\/ml(\d+)(?:\/p\d+)?\/?$/.exec(url.pathname)
    const id = bilibiliInteger(path?.[1])
    if (id) return { type: 'favorite', id }
  }
  return null
}

export function bilibiliDuration(value: unknown): number | null {
  if (typeof value !== 'string' || !value.includes(':')) return bilibiliInteger(value, 0)
  const parts = /^(?:(\d+):)?(\d+):(\d{1,2})$/.exec(value.trim())
  if (!parts) return null
  const hours = parts[1] === undefined ? 0 : Number(parts[1])
  const minutes = Number(parts[2])
  const seconds = Number(parts[3])
  if (seconds >= 60 || (parts[1] !== undefined && minutes >= 60)) return null
  return bilibiliInteger(hours * 3600 + minutes * 60 + seconds, 0)
}

export function bilibiliText(value: unknown): string | null {
  return typeof value === 'string'
    ? value.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT).trimEnd() || null
    : null
}

function stripMarkup(value: string): string {
  return value.replace(/<!--[\s\S]*?-->|<\/?[a-z][^<>]*>/gi, '')
}

export function bilibiliSearchText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const unescaped = stripMarkup(value).replace(
    /&(#\d+|#x[\da-f]+|[a-z]+);/gi,
    (whole: string, entity: string) => {
      const key = entity.toLowerCase()
      if (!key.startsWith('#')) return HTML_ENTITIES.get(key) ?? whole
      const point = key.startsWith('#x') ? Number.parseInt(key.slice(2), 16) : Number(key.slice(1))
      return point >= 32 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
        ? String.fromCodePoint(point)
        : ''
    }
  )
  return bilibiliText(stripMarkup(unescaped))
}

export function bilibiliCover(value: unknown): string | null {
  if (typeof value !== 'string') return null
  // Older metadata returns http: or a protocol-relative image. Only known image hosts are retained.
  const candidate = value.startsWith('//') ? `https:${value}` : value.replace(/^http:/i, 'https:')
  const url = bilibiliHttpsUrl(candidate)
  if (!url || !/^(?:i[0-2]\.hdslb\.com|(?:i[0-2]|archive)\.biliimg\.com)$/.test(url.hostname))
    return null
  return `${url.origin}${url.pathname}`
}

export function bilibiliListingCandidate(
  value: unknown,
  source: 'search' | 'collection' | 'favorite',
  album: string | null = null
): BilibiliCandidateDTO | null {
  const data = bilibiliObject(value)
  if (!data) return null
  if (
    source === 'favorite' &&
    ((data.type !== undefined && data.type !== 2) || (data.attr !== undefined && data.attr !== 0))
  )
    return null
  if (source === 'search' && data.type !== undefined && data.type !== 'video') return null
  if ((typeof data.state === 'number' && data.state < 0) || bilibiliInteger(data.ugc_pay))
    return null
  const bvid = normalizeBilibiliBvid(data.bvid ?? data.bv_id)
  const text = source === 'search' ? bilibiliSearchText : bilibiliText
  const title = text(data.title)
  if (!bvid || !title) return null
  const uploader = text(
    data.author ?? bilibiliObject(data.upper)?.name ?? bilibiliObject(data.owner)?.name
  )
  const metadata = normalizeBilibiliMetadata(title, uploader)
  return {
    bvid,
    cid: null,
    page: null,
    title: metadata.originalTitle,
    rawTitle: metadata.rawTitle,
    originalTitle: metadata.originalTitle,
    translatedTitle: metadata.translatedTitle,
    artist: metadata.artist,
    metadataSource: metadata.metadataSource,
    album,
    durationSeconds: bilibiliDuration(data.duration),
    coverUrl: bilibiliCover(data.pic ?? data.cover),
    sourceUrl: bilibiliSourceUrl(bvid)
  }
}
