import { describe, expect, it } from 'vitest'
import {
  displayMusicTitle,
  normalizeBilibiliMetadata,
  normalizeTitlePair,
  secondaryMusicTitle
} from '../../../src/common/music-normalize'

describe('Bilibili metadata normalization', () => {
  it('extracts the quoted title, CV singer, and strips upload noise tags', () => {
    const result = normalizeBilibiliMetadata(
      '【中日歌词首发/完整OP】FX战士久留美OP「FX战士久留美」 福賀くるみ(CV:鈴木愛奈)【无损音质】',
      'Uploader'
    )
    expect(result).toMatchObject({
      originalTitle: 'FX战士久留美',
      translatedTitle: 'FX战士久留美',
      artist: '鈴木愛奈',
      metadataSource: 'auto'
    })
    expect(result.rawTitle).toBe(
      '【中日歌词首发/完整OP】FX战士久留美OP「FX战士久留美」 福賀くるみ(CV:鈴木愛奈)【无损音质】'
    )
  })

  it('keeps the translated title and artist after a quoted song name', () => {
    const result = normalizeBilibiliMetadata(
      '【中日字幕/OP完整版】末班列车去哪里了？OP「GA-TAN GO-TON」/ 中島怜',
      'Uploader'
    )
    expect(result).toMatchObject({
      originalTitle: 'GA-TAN GO-TON',
      translatedTitle: 'GA-TAN GO-TON',
      artist: '中島怜',
      metadataSource: 'auto'
    })
  })

  it('splits an artist prefix and a translated name in parentheses', () => {
    const result = normalizeBilibiliMetadata(
      'Ave Mujica - 顔（Alter Ego）(Official Music Video)',
      'Uploader'
    )
    expect(result).toMatchObject({
      originalTitle: 'Alter Ego',
      translatedTitle: '顔',
      artist: 'Ave Mujica',
      metadataSource: 'auto'
    })
  })

  it('strips noise suffixes and separators without losing a plain title', () => {
    const result = normalizeBilibiliMetadata(
      '夜に駆ける - Official Music Video [无损音质]',
      'ayase'
    )
    expect(result).toMatchObject({
      originalTitle: '夜に駆ける',
      translatedTitle: '夜に駆ける',
      artist: 'ayase',
      metadataSource: 'auto'
    })
    const suffix = normalizeBilibiliMetadata('米津玄師 - Lemon MV', 'uploader')
    expect(suffix).toMatchObject({
      originalTitle: 'Lemon',
      translatedTitle: 'Lemon',
      artist: '米津玄師'
    })
  })

  it('falls back to the uploader and keeps the raw title when nothing can be extracted', () => {
    const result = normalizeBilibiliMetadata('plain upload title', 'Some Uploader')
    expect(result).toMatchObject({
      rawTitle: 'plain upload title',
      originalTitle: 'plain upload title',
      translatedTitle: 'plain upload title',
      artist: 'Some Uploader',
      metadataSource: 'fallback'
    })
  })

  it('fills a missing title side from the other side', () => {
    expect(normalizeTitlePair('Colorful', null)).toEqual({
      originalTitle: 'Colorful',
      translatedTitle: 'Colorful'
    })
    expect(normalizeTitlePair('', '色彩')).toEqual({
      originalTitle: '色彩',
      translatedTitle: '色彩'
    })
    expect(normalizeTitlePair('', '')).toEqual({ originalTitle: '', translatedTitle: '' })
  })

  it('selects display and secondary titles for rows without standardized metadata', () => {
    expect(displayMusicTitle({ title: 'Legacy' })).toBe('Legacy')
    expect(displayMusicTitle({ title: 'Legacy', originalTitle: 'Original' })).toBe('Original')
    expect(displayMusicTitle({ title: 'Legacy', translatedTitle: 'Translated' })).toBe('Translated')
    expect(
      secondaryMusicTitle({
        title: 'Legacy',
        originalTitle: 'Original',
        translatedTitle: 'Translated'
      })
    ).toBe('Translated')
    expect(
      secondaryMusicTitle({ title: 'Legacy', originalTitle: 'Same', translatedTitle: 'Same' })
    ).toBeNull()
  })

  it('handles an empty raw title without throwing', () => {
    expect(normalizeBilibiliMetadata('   ', 'Uploader')).toEqual({
      rawTitle: '',
      originalTitle: '',
      translatedTitle: '',
      artist: 'Uploader',
      metadataSource: 'fallback'
    })
  })
})
