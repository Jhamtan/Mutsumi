/**
 * Pure helpers that turn stored track metadata into lyric search rounds.
 *
 * Titles are tried in priority order (original, translated, raw) and de-duplicated
 * case-insensitively, so a fallback provider never repeats the same query. A manual
 * override collapses the lookup to a single round.
 */
import type {
  LyricEngineQuery,
  LyricProviderTerm,
  LyricSearchOverride,
  LyricSearchTerm
} from './types'

const MAX_SEARCH_ROUNDS = 3

function collapseWhitespace(value: string | null | undefined): string {
  return (value ?? '')
    .replace(/\u3000/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Collapses whitespace and treats a blank artist as absent. */
export function normalizeLyricArtist(value: string | null | undefined): string | null {
  const artist = collapseWhitespace(value)
  return artist || null
}

function normalizeDuration(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0
}

/** Joins the title and artist into the free-text query used by web search APIs. */
export function buildLyricQueryText(term: Pick<LyricProviderTerm, 'title' | 'artist'>): string {
  return [term.title.trim(), term.artist?.trim() ?? ''].filter(Boolean).join(' ')
}

/**
 * Builds the ordered search rounds for a lookup.
 *
 * Blank override fields are ignored. When any override field is non-blank only that
 * single round is attempted, so a user-edited search never silently falls back to the
 * stored metadata.
 */
export function buildLyricSearchTerms(
  query: LyricEngineQuery,
  override?: LyricSearchOverride
): LyricSearchTerm[] {
  const durationSeconds = normalizeDuration(query.durationSeconds)
  const storedArtist = normalizeLyricArtist(query.artist)
  const overrideTitle = collapseWhitespace(override?.title)
  const overrideArtist = collapseWhitespace(override?.artist)

  if (overrideTitle || overrideArtist) {
    const title =
      overrideTitle ||
      collapseWhitespace(query.originalTitle) ||
      collapseWhitespace(query.translatedTitle) ||
      collapseWhitespace(query.rawTitle)
    if (!title) return []
    return [{ title, artist: overrideArtist || storedArtist, durationSeconds }]
  }

  const terms: LyricSearchTerm[] = []
  const seen = new Set<string>()
  const addTitle = (value: string | null | undefined): void => {
    const title = collapseWhitespace(value)
    if (!title) return
    const key = title.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    terms.push({ title, artist: storedArtist, durationSeconds })
  }
  addTitle(query.originalTitle)
  addTitle(query.translatedTitle)
  addTitle(query.rawTitle)
  return terms.slice(0, MAX_SEARCH_ROUNDS)
}
