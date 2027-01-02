/**
 * Shared LRC parsing used by the lyric panel and tests.
 *
 * The parser is intentionally tolerant: providers and hand-written files use two or three
 * fractional digits, multiple timestamps per line, metadata tags and optional `[offset:]`
 * corrections. Timestamps are normalized to milliseconds so the renderer can binary-search
 * the active line from the player clock without re-parsing on every tick.
 */

export interface LrcLine {
  /** Start time in milliseconds. */
  time: number
  text: string
  translation: string | null
}

export interface LrcDocument {
  lines: LrcLine[]
  /** True when at least one timestamped line exists; false means plain text only. */
  synced: boolean
  /** Non-empty text lines of an untimed document, in source order. */
  plain: string[]
}

const TIME_TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g
const META_TAG = /^\[([a-z]+):([^\]]*)\]$/i
const OFFSET_TAG = /^\[offset:\s*([+-]?\d+)\s*\]$/i
const TRANSLATION_TOLERANCE_MS = 1_000

interface TimedLine {
  time: number
  text: string
}

function parseFraction(fraction: string | undefined): number {
  if (!fraction) return 0
  if (fraction.length === 1) return Number(fraction) * 100
  if (fraction.length === 2) return Number(fraction) * 10
  return Number(fraction)
}

function parseOffset(text: string): number {
  for (const raw of text.split(/\r?\n/)) {
    const match = OFFSET_TAG.exec(raw.trim())
    if (match) {
      const value = Number(match[1])
      if (Number.isFinite(value)) return value
    }
  }
  return 0
}

function parseTimed(text: string, offsetMs: number): { timed: TimedLine[]; plain: string[] } {
  const timed: TimedLine[] = []
  const plain: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    if (META_TAG.test(line) && !TIME_TAG.test(line)) {
      // Reset the global regex lastIndex before the next line looks for timestamps.
      TIME_TAG.lastIndex = 0
      continue
    }
    TIME_TAG.lastIndex = 0
    const times: number[] = []
    let match: RegExpExecArray | null
    while ((match = TIME_TAG.exec(line)) !== null) {
      const minutes = Number(match[1])
      const seconds = Number(match[2])
      if (!Number.isFinite(minutes) || !Number.isFinite(seconds) || seconds >= 60) continue
      times.push(minutes * 60_000 + seconds * 1_000 + parseFraction(match[3]))
    }
    TIME_TAG.lastIndex = 0
    const text = line.replace(TIME_TAG, '').trim()
    if (times.length) {
      for (const time of times) {
        // Positive offsets make lyrics appear earlier, matching the LRC convention.
        timed.push({ time: Math.max(0, time - offsetMs), text })
      }
    } else if (text) {
      plain.push(text)
    }
  }
  timed.sort((a, b) => a.time - b.time)
  return { timed, plain }
}

function mergeTranslations(original: TimedLine[], translated: TimedLine[]): LrcLine[] {
  const lines: LrcLine[] = original.map(({ time, text }) => ({ time, text, translation: null }))
  if (!translated.length) return lines
  // Both lists are sorted by time, so the candidate window only moves forward.
  let start = 0
  for (const entry of translated) {
    while (start < lines.length && lines[start].time < entry.time - TRANSLATION_TOLERANCE_MS) {
      start++
    }
    let best = -1
    let bestDelta = TRANSLATION_TOLERANCE_MS + 1
    for (let i = start; i < lines.length; i++) {
      const delta = Math.abs(lines[i].time - entry.time)
      if (delta > TRANSLATION_TOLERANCE_MS) {
        if (lines[i].time > entry.time) break
        continue
      }
      const preferUnfilled =
        lines[i].translation === null && best >= 0 && lines[best].translation !== null
      if (delta < bestDelta || (delta === bestDelta && preferUnfilled)) {
        bestDelta = delta
        best = i
      }
    }
    if (best >= 0) {
      lines[best].translation = entry.text
    }
  }
  return lines
}

/**
 * Parses an original LRC and an optional translation LRC into one synchronized document.
 *
 * Translation lines are attached to the closest original timestamp within one second so
 * small provider rounding differences do not drop translations.
 */
export function parseLrc(
  text: string | null | undefined,
  translatedText?: string | null
): LrcDocument {
  const source = text ?? ''
  const original = parseTimed(source, parseOffset(source))
  if (!original.timed.length) {
    return { lines: [], synced: false, plain: original.plain }
  }
  const translationSource = translatedText ?? ''
  const translated = translationSource
    ? parseTimed(translationSource, parseOffset(translationSource)).timed
    : []
  return { lines: mergeTranslations(original.timed, translated), synced: true, plain: [] }
}

/** Returns the index of the last line at or before `positionSeconds`, or -1 before line one. */
export function activeLrcLineIndex(lines: readonly LrcLine[], positionSeconds: number): number {
  if (!lines.length || !Number.isFinite(positionSeconds)) return -1
  const target = positionSeconds * 1_000
  let low = 0
  let high = lines.length - 1
  let found = -1
  while (low <= high) {
    const mid = (low + high) >> 1
    if (lines[mid].time <= target) {
      found = mid
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return found
}
