/**
 * Translations for the online lyrics panel and its player-bar entry point.
 *
 * Backend lyric errors are stable codes, so the panel maps them through the `errors`
 * dictionary and falls back to a generic sentence instead of showing raw provider text.
 */
const en = {
  title: 'Lyrics',
  open: 'Open lyrics',
  close: 'Close lyrics',
  lineCount: '{count} lines',
  plainHeading: 'Plain lyrics',
  retryAfter: 'Next automatic attempt after {time}',
  status: {
    matched: 'Matched',
    instrumental: 'Instrumental',
    not_found: 'Not found',
    error: 'Lookup failed',
    loading: 'Loading lyrics…',
    searching: 'Searching online…'
  },
  sources: {
    auto: 'Automatic',
    lrclib: 'LRCLIB',
    netease: 'NetEase Cloud Music',
    qqmusic: 'QQ Music',
    manual: 'Manual'
  },
  empty: {
    noTrack: 'Play a saved track to see its lyrics.',
    previewUnsupported: 'Lyrics are not available while previewing. Save the track first.',
    instrumental: 'Instrumental track, no lyrics.',
    notFound: 'No lyrics were found for this track yet.',
    notFoundHint:
      'The app will try again later. You can also search with other keywords or add lyrics manually.',
    loading: 'Loading lyrics…',
    error: 'Lyrics could not be loaded.',
    matchedEmpty: 'This lyric entry is empty.',
    errorHint: 'Try refreshing, searching with different keywords, or adding lyrics manually.'
  },
  errors: {
    LYRIC_TIMEOUT: 'The lyric lookup timed out. Try again later.',
    LYRIC_RATE_LIMITED: 'The lyric service is busy right now. Wait a moment and try again.',
    LYRIC_PARSE_FAILED: 'The downloaded lyrics could not be parsed.',
    LYRIC_UNAVAILABLE: 'The lyric service is unavailable. Try again later.',
    MUSIC_LYRIC_INVALID: 'Enter or import lyric text first.',
    generic: 'The lyric request failed. Try again later.'
  },
  search: {
    title: 'Find different lyrics',
    sourceLabel: 'Source',
    titleLabel: 'Song title',
    artistLabel: 'Artist',
    titlePlaceholder: 'Song title to search for',
    artistPlaceholder: 'Artist to search for',
    search: 'Search lyrics',
    searching: 'Searching…',
    searchFailed: 'Could not search for lyrics.',
    preservedHint: 'Your existing lyrics were kept.'
  },
  actions: {
    refresh: 'Refresh lyrics',
    markInstrumental: 'Mark as instrumental',
    manualToggle: 'Paste or import lyrics',
    manualClose: 'Hide manual editor'
  },
  manual: {
    title: 'Add lyrics manually',
    lrcLabel: 'LRC lyrics',
    translatedLabel: 'Translated lyrics',
    lrcPlaceholder: 'Paste LRC text here, for example [00:12.34]First line',
    translatedPlaceholder: 'Optional translated LRC text with the same timestamps',
    chooseFile: 'Import .lrc file',
    save: 'Save lyrics',
    saving: 'Saving…',
    saveFailed: 'Could not save the lyrics.',
    emptyLyric: 'Enter or import lyric text first.',
    saved: 'Lyrics saved.',
    fileTooLarge: 'The lyric file is too large. Choose a file up to 200 KB.',
    textTooLong: 'Lyrics text cannot exceed 100,000 characters.',
    readFailed: 'The lyric file could not be read.',
    unsyncedHint:
      'These lyrics have no timestamps, so they do not follow playback or support seeking.',
    clickToSeekHint: 'Click a line to jump to that point in the track.'
  }
}

type LyricsMessages = typeof en

const zh: LyricsMessages = {
  title: '歌词',
  open: '打开歌词',
  close: '关闭歌词',
  lineCount: '{count} 行',
  plainHeading: '纯文本歌词',
  retryAfter: '下次自动重试：{time}',
  status: {
    matched: '已匹配',
    instrumental: '纯音乐',
    not_found: '未找到',
    error: '匹配失败',
    loading: '正在加载歌词…',
    searching: '正在在线搜索…'
  },
  sources: {
    auto: '自动',
    lrclib: 'LRCLIB',
    netease: '网易云音乐',
    qqmusic: 'QQ 音乐',
    manual: '手动'
  },
  empty: {
    noTrack: '播放已保存的曲目后即可查看歌词。',
    previewUnsupported: '试听曲目暂不支持歌词，请先保存曲目。',
    instrumental: '纯音乐，无歌词。',
    notFound: '暂未找到这首曲目的歌词。',
    notFoundHint: '稍后会自动重试，也可以更换关键词搜索或手动添加歌词。',
    loading: '正在加载歌词…',
    error: '无法加载歌词。',
    matchedEmpty: '这条歌词记录是空的。',
    errorHint: '可以刷新重试、更换关键词搜索，或手动添加歌词。'
  },
  errors: {
    LYRIC_TIMEOUT: '歌词搜索超时，请稍后重试。',
    LYRIC_RATE_LIMITED: '歌词服务繁忙，请稍等片刻再试。',
    LYRIC_PARSE_FAILED: '下载的歌词无法解析。',
    LYRIC_UNAVAILABLE: '歌词服务暂时不可用，请稍后重试。',
    MUSIC_LYRIC_INVALID: '请先输入或导入歌词内容。',
    generic: '歌词请求失败，请稍后重试。'
  },
  search: {
    title: '查找其他歌词',
    sourceLabel: '来源',
    titleLabel: '歌名',
    artistLabel: '艺术家',
    titlePlaceholder: '用于搜索的歌名',
    artistPlaceholder: '用于搜索的艺术家',
    search: '搜索歌词',
    searching: '正在搜索…',
    searchFailed: '歌词搜索失败。',
    preservedHint: '已保留原有歌词。'
  },
  actions: {
    refresh: '刷新歌词',
    markInstrumental: '标记为纯音乐',
    manualToggle: '粘贴或导入歌词',
    manualClose: '收起手动编辑'
  },
  manual: {
    title: '手动添加歌词',
    lrcLabel: 'LRC 歌词',
    translatedLabel: '翻译歌词',
    lrcPlaceholder: '在此粘贴 LRC 文本，例如 [00:12.34]第一句歌词',
    translatedPlaceholder: '可选的翻译 LRC 文本，时间轴需与原文一致',
    chooseFile: '导入 .lrc 文件',
    save: '保存歌词',
    saving: '正在保存…',
    saveFailed: '歌词保存失败。',
    emptyLyric: '请先输入或导入歌词内容。',
    saved: '歌词已保存。',
    fileTooLarge: '歌词文件过大，请选择不超过 200 KB 的文件。',
    textTooLong: '歌词文本不能超过 100,000 个字符。',
    readFailed: '无法读取歌词文件。',
    unsyncedHint: '这些歌词没有时间轴，不会跟随播放进度，也不支持点击跳转。',
    clickToSeekHint: '点击任意一行可跳转到对应播放位置。'
  }
}

export const mortisLyricsMessages = { en, zh }
