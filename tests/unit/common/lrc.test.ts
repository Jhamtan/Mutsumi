import { describe, expect, it } from 'vitest'
import { activeLrcLineIndex, parseLrc } from '../../../src/common/lrc'
import { LYRIC_SOURCES, LYRIC_STATUSES } from '../../../src/common/music'

describe('LRC parsing', () => {
  it('parses metadata, offsets, fractional timestamps and sorted lines', () => {
    const doc = parseLrc(
      [
        '[ti:Song]',
        '[ar:Artist]',
        '[offset:500]',
        '[00:12.50]Second line',
        '[00:05.5]First line',
        '[00:05.500][00:20.123]Repeated line',
        '[00:30.00]',
        'Unsynchronized trailing text'
      ].join('\n')
    )
    expect(doc.synced).toBe(true)
    expect(doc.lines).toEqual([
      { time: 5_000, text: 'First line', translation: null },
      { time: 5_000, text: 'Repeated line', translation: null },
      { time: 12_000, text: 'Second line', translation: null },
      { time: 19_623, text: 'Repeated line', translation: null },
      { time: 29_500, text: '', translation: null }
    ])
    expect(doc.plain).toEqual([])
  })

  it('keeps plain text documents untimed and ignores blank lines', () => {
    const doc = parseLrc('\nFirst verse\n\nSecond verse\n[ar:Artist]')
    expect(doc.synced).toBe(false)
    expect(doc.lines).toEqual([])
    expect(doc.plain).toEqual(['First verse', 'Second verse'])
  })

  it('attaches translations within tolerance and drops distant ones', () => {
    const doc = parseLrc(
      '[00:01.00]Hello\n[00:10.00]World\n[00:20.00]End',
      '[00:01.20]你好\n[00:10.80]世界\n[00:25.00]远'
    )
    expect(doc.lines).toEqual([
      { time: 1_000, text: 'Hello', translation: '你好' },
      { time: 10_000, text: 'World', translation: '世界' },
      { time: 20_000, text: 'End', translation: null }
    ])
  })

  it('handles null, empty, and malformed inputs safely', () => {
    expect(parseLrc(null)).toEqual({ lines: [], synced: false, plain: [] })
    expect(parseLrc('')).toEqual({ lines: [], synced: false, plain: [] })
    const malformed = parseLrc('[00:99.00]Invalid seconds\n[:::]broken')
    expect(malformed.synced).toBe(false)
    expect(malformed.plain).toEqual(['Invalid seconds', '[:::]broken'])
  })
})

describe('active LRC line lookup', () => {
  const { lines } = parseLrc('[00:01.00]a\n[00:02.50]b\n[00:02.50]c\n[00:04.00]d')

  it('falls back from binary search when the position has no lines or is invalid', () => {
    expect(activeLrcLineIndex([], 5)).toBe(-1)
    expect(activeLrcLineIndex(lines, Number.NaN)).toBe(-1)
    expect(activeLrcLineIndex(lines, -1)).toBe(-1)
  })

  it('returns the last line at or before the position, including duplicate timestamps', () => {
    expect(activeLrcLineIndex(lines, 0.999)).toBe(-1)
    expect(activeLrcLineIndex(lines, 1)).toBe(0)
    expect(activeLrcLineIndex(lines, 2.5)).toBe(2)
    expect(activeLrcLineIndex(lines, 10)).toBe(3)
  })
})

describe('lyric constants', () => {
  it('exposes stable source and status identifiers', () => {
    expect(LYRIC_SOURCES).toEqual(['lrclib', 'netease', 'qqmusic', 'manual'])
    expect(LYRIC_STATUSES).toEqual(['matched', 'instrumental', 'not_found', 'error'])
  })
})
