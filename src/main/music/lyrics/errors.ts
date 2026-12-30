/**
 * Lyric-domain errors.
 *
 * Upstream failures are normalized to the stable `LYRIC_*` codes declared in
 * `types.ts`, so the persistence service can decide whether to retry or surface the
 * failure without inspecting provider payloads. Cancellation and programmer errors are
 * intentionally left untouched.
 */
import { AppError } from '../../errors'
import { LYRIC_ERROR_CODES, type LyricErrorCode } from './types'

const LYRIC_ERROR_MESSAGES: Record<LyricErrorCode, string> = {
  LYRIC_TIMEOUT: 'The lyric request timed out.',
  LYRIC_RATE_LIMITED: 'The lyric provider is rate limiting requests.',
  LYRIC_PARSE_FAILED: 'The lyric provider returned an invalid response.',
  LYRIC_UNAVAILABLE: 'The lyric provider is unavailable.'
}

/** Returns the user-safe English message for a lyric error code. */
export function lyricErrorMessage(code: LyricErrorCode): string {
  return LYRIC_ERROR_MESSAGES[code]
}

/** Builds an `AppError` carrying a lyric error code and a safe English message. */
export function lyricError(code: LyricErrorCode): AppError {
  // Never embed upstream text, query strings or local paths in error messages.
  return new AppError(lyricErrorMessage(code), code)
}

/** Narrows an arbitrary value to one of the stable lyric error codes. */
export function isLyricErrorCode(value: unknown): value is LyricErrorCode {
  return typeof value === 'string' && (LYRIC_ERROR_CODES as readonly string[]).includes(value)
}

/** True only for errors that represent an expected upstream lyric failure. */
export function isLyricAppError(error: unknown): error is AppError & { code: LyricErrorCode } {
  return error instanceof AppError && isLyricErrorCode(error.code)
}
