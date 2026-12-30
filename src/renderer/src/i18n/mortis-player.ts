/**
 * Translations for the persistent player bar.
 *
 * Player state is shared across both workspaces, so its copy lives apart from the page
 * translations and is keyed by the same backend state and mode identifiers.
 */
const en = {
  player: 'Music player',
  noTrack: 'Nothing selected',
  noTrackHint: 'Choose a track or preview to start listening.',
  unknownArtist: 'Unknown artist',
  rawTitle: 'Raw title',
  editMetadata: 'Edit metadata',
  local: 'Local',
  bilibili: 'Bilibili',
  preview: 'Preview',
  loadingPreview: 'Preparing preview…',
  exitPreview: 'Exit preview',
  play: 'Play',
  pause: 'Pause',
  previous: 'Previous track',
  next: 'Next track',
  mode: 'Playback mode',
  modes: {
    sequential: 'In order',
    'repeat-all': 'Repeat queue',
    'repeat-one': 'Repeat track',
    shuffle: 'Shuffle'
  },
  progress: 'Playback position',
  seekValue: '{current} of {total}',
  volume: 'Volume',
  mute: 'Mute',
  unmute: 'Unmute',
  favorite: 'Add to Favorites',
  unfavorite: 'Remove from Favorites',
  openSource: 'Open Bilibili source',
  queue: 'Playback queue',
  queueCount: '{count} tracks',
  emptyQueue: 'Your queue is empty.',
  queuedTrack: 'Track {number}',
  selectedTrack: 'Current track',
  mediaMissing: 'This audio file cannot be played. Check its storage location and try again.',
  previewExpired: 'This preview has expired. Open it again to keep listening.',
  previewUnavailable: 'This preview is unavailable. Try another video or try again later.',
  requestFailed: 'Could not complete the player action. Please try again.'
}

type PlayerMessages = typeof en

const zh: PlayerMessages = {
  player: '音乐播放器',
  noTrack: '未选择曲目',
  noTrackHint: '选择曲目或试听音频开始聆听。',
  unknownArtist: '未知艺术家',
  rawTitle: '原始标题',
  editMetadata: '编辑元数据',
  local: '本地',
  bilibili: '哔哩哔哩',
  preview: '试听',
  loadingPreview: '正在准备试听…',
  exitPreview: '退出试听',
  play: '播放',
  pause: '暂停',
  previous: '上一首',
  next: '下一首',
  mode: '播放模式',
  modes: {
    sequential: '顺序播放',
    'repeat-all': '队列循环',
    'repeat-one': '单曲循环',
    shuffle: '随机播放'
  },
  progress: '播放进度',
  seekValue: '{current}，共 {total}',
  volume: '音量',
  mute: '静音',
  unmute: '取消静音',
  favorite: '添加到我喜欢',
  unfavorite: '从我喜欢中移除',
  openSource: '打开哔哩哔哩源视频',
  queue: '播放队列',
  queueCount: '{count} 首曲目',
  emptyQueue: '播放队列为空。',
  queuedTrack: '曲目 {number}',
  selectedTrack: '当前曲目',
  mediaMissing: '无法播放此音频文件，请检查存储位置后重试。',
  previewExpired: '试听已过期，请重新打开试听。',
  previewUnavailable: '暂时无法试听，请尝试其他视频或稍后重试。',
  requestFailed: '播放器暂时无法完成操作，请重试。'
}

export const mortisPlayerMessages = { en, zh }
