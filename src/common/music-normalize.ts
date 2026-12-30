/**
 * Heuristic normalization of Bilibili upload titles into display metadata.
 *
 * Upload titles mix song names, translated names, singer credits and upload tags. This
 * parser keeps the original text intact, strips common noise tags and applies a few
 * conservative patterns. Results are guesses: callers must let users compare them with
 * the raw title and correct them manually when needed.
 */
import type { MusicMetadataSource } from './music'

export interface NormalizedMusicMetadata {
  rawTitle: string
  originalTitle: string
  translatedTitle: string
  artist: string | null
  metadataSource: Exclude<MusicMetadataSource, 'manual'>
}

export interface TitlePair {
  originalTitle: string
  translatedTitle: string
}

const NOISE_TOKENS = [
  '完整\\s*OP',
  'OP\\s*完整版',
  '完整版',
  '无损音质',
  '无损',
  '高音质',
  'Hi-?Res',
  '中日歌词首发',
  '中日字幕',
  '中日双语',
  '中文字幕',
  '中英字幕',
  '双语字幕',
  '歌词',
  '中字',
  '首发',
  'Official\\s*Music\\s*Video',
  'Official\\s*Video',
  'Official\\s*Audio',
  'Music\\s*Video',
  '(?<![A-Za-z])MV(?![A-Za-z])',
  '官方\\s*MV',
  '官方',
  '高清',
  '超清',
  '(?<![A-Za-z0-9])4K(?![A-Za-z0-9])',
  '(?<![A-Za-z0-9])1080P(?![A-Za-z0-9])',
  '(?<![A-Za-z0-9])60FPS(?![A-Za-z0-9])',
  '(?<![A-Za-z])OP(?![A-Za-z])',
  '完整'
]

const NOISE_PATTERN = new RegExp(`(?:${NOISE_TOKENS.join('|')})`, 'i')
const BRACKET_PATTERN = /[【[（(]([^【】[\]（）()]*)[】\]）)]/g
const TRAILING_NOISE_PATTERN = new RegExp(
  `[\\s\\-_/|·、,，—–]*\\s*(?:${NOISE_TOKENS.join('|')})\\s*$`,
  'i'
)
const PAREN_PATTERN = /[（(]([^（）()]+)[）)]/
const CREDIT_PATTERN =
  /^(?:feat\.?|ft\.?|with|remix|instrumental|inst\.?|off\s*vocal|karaoke|cover|live|edit|version|ver\.?|short|extended|acoustic)\b/i
const QUOTE_PATTERN = /[「『《]([^」』》]+)[」』》]/
const CV_PATTERN = /(?:CV|C\.V\.|声优|聲優|配音)\s*[:：]\s*([^)）\]】]+)/i
const CV_CLAUSE_PATTERN = /(?:CV|C\.V\.|声优|聲優|配音)\s*[:：]\s*[^)）\]】]+/gi

function collapse(value: string): string {
  return value
    .replace(/\u3000/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function trimSeparators(value: string): string {
  return collapse(value.replace(/^[\s\-_/|·、,，—–]+/, '').replace(/[\s\-_/|·、,，—–]+$/, ''))
}

function tidyTitle(value: string): string {
  return trimSeparators(collapse(value).replace(/[（([【]\s*[）)\]】]/g, ' '))
}

function stripNoiseTags(value: string): string {
  let text = value.replace(/\u3000/g, ' ')
  let previous = ''
  while (previous !== text) {
    previous = text
    text = text.replace(BRACKET_PATTERN, (whole, inner: string) =>
      !inner.trim() || NOISE_PATTERN.test(inner) ? ' ' : whole
    )
  }
  while (TRAILING_NOISE_PATTERN.test(text)) {
    text = text.replace(TRAILING_NOISE_PATTERN, ' ')
  }
  return tidyTitle(text)
}

function stripCv(value: string): string {
  return tidyTitle(value.replace(CV_CLAUSE_PATTERN, ' '))
}

function cleanArtist(value: string | null | undefined): string | null {
  if (!value) return null
  const cleaned = trimSeparators(collapse(value.replace(CV_CLAUSE_PATTERN, ' ')))
  return cleaned || null
}

function extractCv(value: string): string | null {
  const match = CV_PATTERN.exec(value)
  return match ? cleanArtist(match[1]) : null
}

/**
 * Fills a missing original or translated title with the other side.
 *
 * The UI and database always store both names so switching display languages or leaving
 * one field blank never produces an empty track label.
 */
export function normalizeTitlePair(
  originalTitle: string | null | undefined,
  translatedTitle: string | null | undefined,
  fallbackTitle = ''
): TitlePair {
  const original = collapse(originalTitle ?? '')
  const translated = collapse(translatedTitle ?? '')
  if (original) return { originalTitle: original, translatedTitle: translated || original }
  if (translated) return { originalTitle: translated, translatedTitle: translated }
  const fallback = collapse(fallbackTitle)
  return { originalTitle: fallback, translatedTitle: fallback }
}

function splitTitlePair(part: string): { pair: TitlePair; found: boolean } {
  const text = tidyTitle(part)
  const match = PAREN_PATTERN.exec(text)
  if (match) {
    const inner = tidyTitle(match[1])
    const outside = tidyTitle(text.replace(match[0], ' '))
    if (inner && outside && !NOISE_PATTERN.test(inner) && !CREDIT_PATTERN.test(inner)) {
      // The bracketed name is the original title and the surrounding text is the translation.
      return { pair: { originalTitle: inner, translatedTitle: outside }, found: true }
    }
  }
  return { pair: normalizeTitlePair(text, text), found: false }
}

function finalize(
  rawTitle: string,
  cleaned: string,
  pair: TitlePair,
  artist: string | null,
  fallbackArtist: string | null | undefined,
  extracted: boolean
): NormalizedMusicMetadata {
  const titles = normalizeTitlePair(pair.originalTitle, pair.translatedTitle, rawTitle)
  const changed = cleaned !== collapse(rawTitle)
  return {
    rawTitle,
    originalTitle: titles.originalTitle,
    translatedTitle: titles.translatedTitle,
    artist: artist ?? cleanArtist(fallbackArtist),
    metadataSource: extracted || changed ? 'auto' : 'fallback'
  }
}

/**
 * Parses a raw Bilibili video or part title into display metadata.
 *
 * `fallbackArtist` is the uploader name, used only when the title carries no explicit
 * artist or CV credit.
 */
export function normalizeBilibiliMetadata(
  rawTitleValue: string,
  fallbackArtist?: string | null
): NormalizedMusicMetadata {
  const rawTitle = rawTitleValue.trim()
  if (!rawTitle) {
    return {
      rawTitle: '',
      originalTitle: '',
      translatedTitle: '',
      artist: cleanArtist(fallbackArtist),
      metadataSource: 'fallback'
    }
  }
  const cleaned = stripNoiseTags(rawTitle)

  const quote = QUOTE_PATTERN.exec(cleaned)
  if (quote) {
    const quoted = tidyTitle(quote[1])
    const { pair } = splitTitlePair(quoted)
    let artist = extractCv(cleaned)
    if (!artist) {
      const after = tidyTitle(
        stripCv(cleaned.slice(quote.index + quote[0].length)).replace(/^[\s\-_/|·、,，—–]+/, '')
      )
      if (after) artist = after
    }
    if (!artist) {
      const before = tidyTitle(cleaned.slice(0, quote.index))
      if (/\s+[-–—]\s+$/.test(before)) {
        const name = tidyTitle(before.replace(/\s+[-–—]\s+$/, ''))
        if (name) artist = name
      }
    }
    return finalize(rawTitle, cleaned, pair, artist, fallbackArtist, true)
  }

  let artist = extractCv(cleaned)
  let titleText = artist ? stripCv(cleaned) : cleaned
  let extracted = !!artist

  const dash = /\s+[-–—]\s+/.exec(titleText)
  if (dash) {
    const left = tidyTitle(titleText.slice(0, dash.index))
    const right = tidyTitle(titleText.slice(dash.index + dash[0].length))
    if (left && right) {
      titleText = right
      if (!artist) artist = left
      extracted = true
    }
  } else {
    const slash = /\s+[/／]\s+/.exec(titleText)
    if (slash) {
      const left = tidyTitle(titleText.slice(0, slash.index))
      const right = tidyTitle(titleText.slice(slash.index + slash[0].length))
      if (left && right) {
        titleText = left
        if (!artist) artist = right
        extracted = true
      }
    }
  }

  const { pair, found } = splitTitlePair(titleText)
  return finalize(rawTitle, cleaned, pair, artist, fallbackArtist, extracted || found)
}

/** Returns the standardized primary title, falling back for legacy rows. */
export function displayMusicTitle(item: {
  title: string
  originalTitle?: string | null
  translatedTitle?: string | null
}): string {
  return item.originalTitle || item.translatedTitle || item.title
}

/** Returns the translated title only when it differs from the primary title. */
export function secondaryMusicTitle(item: {
  title: string
  originalTitle?: string | null
  translatedTitle?: string | null
}): string | null {
  const primary = displayMusicTitle(item)
  const translated = item.translatedTitle?.trim()
  return translated && translated !== primary ? translated : null
}
