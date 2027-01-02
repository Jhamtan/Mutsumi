/**
 * Sequential multi-source lyric search.
 *
 * Providers are attempted in a fixed order and never concurrently. A provider that
 * throws a `LYRIC_*` error loses its remaining title rounds so a broken upstream cannot
 * multiply timeouts, while the next provider still runs. Any lyric error makes the final
 * outcome an error because coverage is incomplete; only a run in which every provider
 * finished without an error is a definitive `not_found`. Cancellation errors are never
 * converted into a result.
 */
import { isLyricAppError, lyricError } from './errors'
import { LrclibProvider } from './lrclib'
import { NeteaseProvider } from './netease'
import { QqmusicProvider } from './qqmusic'
import { buildLyricSearchTerms } from './terms'
import type { LyricProviderOptions } from './http'
import {
  LYRIC_PROVIDER_ORDER,
  type LyricEngineQuery,
  type LyricEngineRequest,
  type LyricEngineResult,
  type LyricErrorCode,
  type LyricProvider,
  type LyricProviderMatch,
  type LyricProviderSource,
  type LyricSearchEngine,
  type LyricSearchTerm
} from './types'

export const LYRIC_SEARCH_TIMEOUT_MS = 20_000

export interface LyricEngineOptions extends LyricProviderOptions {
  /** Test or caller overrides; a missing source falls back to the default provider. */
  providers?: Partial<Record<LyricProviderSource, LyricProvider>>
  /** Total wall-clock budget for the whole sequential search. */
  searchTimeoutMs?: number
}

interface LyricProviderFailure {
  source: LyricProviderSource
  errorCode: LyricErrorCode
}

const MAX_ROUNDS_PER_PROVIDER = 3

function normalizeLyricBlock(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text || null
}

export class LyricEngine implements LyricSearchEngine {
  private readonly injectedProviders: Partial<Record<LyricProviderSource, LyricProvider>>
  private readonly providerOptions: LyricProviderOptions
  private readonly clock: () => number
  private readonly searchTimeoutMs: number
  private readonly lazyProviders = new Map<LyricProviderSource, LyricProvider>()

  constructor(options: LyricEngineOptions = {}) {
    this.injectedProviders = options.providers ?? {}
    this.clock = options.clock ?? Date.now
    this.searchTimeoutMs = Math.max(1, options.searchTimeoutMs ?? LYRIC_SEARCH_TIMEOUT_MS)
    this.providerOptions = {
      fetcher: options.fetcher,
      clock: options.clock,
      throttleMs: options.throttleMs,
      timeoutMs: options.timeoutMs,
      retryDelayMs: options.retryDelayMs,
      maxBytes: options.maxBytes,
      guardPollMs: options.guardPollMs,
      sleep: options.sleep
    }
  }

  async search(
    query: LyricEngineQuery,
    request: LyricEngineRequest,
    guard: () => void
  ): Promise<LyricEngineResult> {
    guard()
    const deadline = this.clock() + this.searchTimeoutMs
    const budgetGuard = (): void => {
      // Always check caller cancellation first so OPERATION_CANCELLED wins over timeout.
      guard()
      if (this.clock() >= deadline) throw lyricError('LYRIC_TIMEOUT')
    }
    const terms: LyricSearchTerm[] = buildLyricSearchTerms(query, request.override).slice(
      0,
      MAX_ROUNDS_PER_PROVIDER
    )
    const order: readonly LyricProviderSource[] =
      request.source === 'auto' ? LYRIC_PROVIDER_ORDER : [request.source]
    let failure: LyricProviderFailure | null = null

    for (const source of order) {
      guard()
      const provider = this.resolveProvider(source)
      for (const term of terms) {
        let match: LyricProviderMatch | null
        try {
          budgetGuard()
          match = await provider.lookup({ ...term }, budgetGuard)
          budgetGuard()
        } catch (error) {
          // Only expected lyric failures trigger fallback; cancellation and bugs propagate.
          if (!isLyricAppError(error)) throw error
          if (this.clock() >= deadline) {
            return { status: 'error', source, errorCode: 'LYRIC_TIMEOUT' }
          }
          failure = { source, errorCode: error.code }
          break
        }
        if (!match) continue
        const result = this.toResult(source, match)
        if (result) return result
        // A malformed match is an upstream failure for this provider, not a no-result.
        failure = { source, errorCode: 'LYRIC_PARSE_FAILED' }
        break
      }
    }

    if (failure) {
      return { status: 'error', source: failure.source, errorCode: failure.errorCode }
    }
    return { status: 'not_found', source: null }
  }

  private toResult(
    source: LyricProviderSource,
    match: LyricProviderMatch
  ): LyricEngineResult | null {
    const providerTrackId =
      typeof match.providerTrackId === 'string' && match.providerTrackId
        ? match.providerTrackId
        : null
    if (match.status === 'instrumental') {
      return { status: 'instrumental', source, providerTrackId }
    }
    if (match.status !== 'matched') return null
    const lrcText = normalizeLyricBlock(match.lrcText)
    if (!lrcText) return null
    return {
      status: 'matched',
      source,
      providerTrackId,
      lrcText,
      translatedLrcText: normalizeLyricBlock(match.translatedLrcText)
    }
  }

  private resolveProvider(source: LyricProviderSource): LyricProvider {
    const injected = this.injectedProviders[source]
    if (injected) return injected
    const cached = this.lazyProviders.get(source)
    if (cached) return cached
    const created = this.createProvider(source)
    this.lazyProviders.set(source, created)
    return created
  }

  private createProvider(source: LyricProviderSource): LyricProvider {
    switch (source) {
      case 'lrclib':
        return new LrclibProvider(this.providerOptions)
      case 'netease':
        return new NeteaseProvider(this.providerOptions)
      case 'qqmusic':
        return new QqmusicProvider(this.providerOptions)
      default: {
        const unexpected: never = source
        throw new Error(`Unsupported lyric provider: ${String(unexpected)}`)
      }
    }
  }
}

export function createLyricEngine(options: LyricEngineOptions = {}): LyricEngine {
  return new LyricEngine(options)
}
