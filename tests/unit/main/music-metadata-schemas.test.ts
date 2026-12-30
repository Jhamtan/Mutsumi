import { describe, expect, it } from 'vitest'
import {
  BilibiliConfirmSchema,
  MusicMetadataUpdateSchema
} from '../../../src/main/ipc/music-schemas'

const valid = {
  trackId: 7,
  originalTitle: ' Alter Ego ',
  translatedTitle: ' 顔 ',
  artist: ' Ave Mujica '
}

describe('music metadata IPC schemas', () => {
  it('trims bounded manual metadata and allows an empty artist', () => {
    expect(MusicMetadataUpdateSchema.parse(valid)).toEqual({
      trackId: 7,
      originalTitle: 'Alter Ego',
      translatedTitle: '顔',
      artist: 'Ave Mujica'
    })
    expect(MusicMetadataUpdateSchema.parse({ ...valid, artist: '  ' }).artist).toBe('')
    expect(MusicMetadataUpdateSchema.parse({ ...valid, artist: null }).artist).toBeNull()
  })

  it.each([
    { ...valid, trackId: 0 },
    { ...valid, trackId: '7' },
    { ...valid, originalTitle: 'x'.repeat(501) },
    { ...valid, translatedTitle: 'x'.repeat(501) },
    { ...valid, artist: 'x'.repeat(201) },
    { ...valid, originalTitle: '', translatedTitle: '   ' },
    { ...valid, sourceUrl: 'https://attacker.test/' },
    { originalTitle: 'Only', translatedTitle: 'Only', artist: null }
  ])('rejects malformed or incomplete manual metadata: %#', (input) => {
    expect(MusicMetadataUpdateSchema.safeParse(input).success).toBe(false)
  })

  it('accepts an untitled original with a translated title', () => {
    expect(
      MusicMetadataUpdateSchema.safeParse({ ...valid, originalTitle: '', translatedTitle: '顔' })
        .success
    ).toBe(true)
  })

  it('validates optional manual metadata sent while confirming a preview', () => {
    expect(
      BilibiliConfirmSchema.safeParse({
        previewId: '00000000-0000-4000-8000-000000000000',
        playlistId: 3,
        metadata: {
          originalTitle: 'Alter Ego',
          translatedTitle: '顔',
          artist: 'Ave Mujica'
        }
      }).success
    ).toBe(true)
    expect(
      BilibiliConfirmSchema.safeParse({
        previewId: '00000000-0000-4000-8000-000000000000',
        playlistId: 3,
        metadata: { originalTitle: '', translatedTitle: '', artist: null }
      }).success
    ).toBe(false)
    expect(
      BilibiliConfirmSchema.safeParse({
        previewId: '00000000-0000-4000-8000-000000000000',
        playlistId: 3,
        metadata: {
          originalTitle: 'Alter Ego',
          translatedTitle: '顔',
          artist: 'Ave Mujica',
          sourceUrl: 'https://attacker.test/'
        }
      }).success
    ).toBe(false)
  })
})
