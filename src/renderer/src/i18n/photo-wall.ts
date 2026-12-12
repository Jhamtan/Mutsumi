/** Renderer copy for the photo wall, including wallpaper export instructions. */
const en = {
  title: 'Photo wall',
  subtitle: 'Upload photos to build a wall that keeps scrolling upward.',
  uploadPhotos: 'Upload photos',
  uploadPortrait: 'Upload character cutout',
  replacePortrait: 'Replace character cutout',
  removePortrait: 'Remove character cutout',
  portrait: 'Character cutout (foreground)',
  photos: 'Photos',
  minImages: 'Minimum photos',
  minImagesHint: 'The wall cannot be generated below this count',
  rounded: 'Rounded corners',
  roundedHint: 'Use rounded corners for thumbnails and the wall preview',
  save: 'Save',
  preview: 'Preview wall',
  fullscreen: 'Full screen',
  exit: 'Exit preview',
  clear: 'Clear photos',
  clearConfirm:
    'Clear all photos, including those that cannot load? This cannot be undone. The portrait is kept.',
  clearSuccess: 'Cleared',
  clearFail: 'Deletion failed; clearing was not confirmed. Please retry.',
  removePortraitConfirm:
    'Remove the portrait, including an old image that cannot load? This cannot be undone.',
  recoveryTitle: 'The photo wall could not fully load',
  recoveryHint:
    'Old data may exceed limits or be invalid. Retry first; if it still fails, confirm clearing all photos to recover uploads. The portrait is kept. If loading still fails, remove or replace the portrait.',
  retry: 'Retry loading',
  batchLimitHint:
    'Selected files and processed images must each total at most 25 MiB per batch. Upload more photos in separate batches.',
  batchTooLarge:
    'This batch exceeds 25 MiB. No photos were uploaded. Select fewer files and upload in separate batches.',
  deletePhoto: 'Delete',
  deletePhotoSuccess: 'Deleted',
  notEnough: 'Not enough photos (need {min}), keep uploading',
  photoCount: '{count} uploaded',
  addedWithSkipped: '{added} uploaded, {skipped} duplicate(s) skipped',
  allDuplicates: 'All selected images already exist, nothing added',
  empty: 'No photos yet',
  emptyHint: 'Click "Upload photos" to start. At least {min} are required.',
  loadFail: 'Failed to load. Please try again later',
  uploadFail: 'Upload failed. Please try again later',
  tooMany: 'Photo limit reached',
  imageTooLarge: 'Image too large',
  minRange: 'Minimum must be between {min} and {max}',
  roleTip:
    'Choose vertical artwork featuring one character, preferably a transparent PNG/WebP with the background removed. It stays at the bottom in front of the photos. Avoid 16:9 wallpapers or pictures with large backgrounds, which obscure the wall.',
  portraitFormatHint:
    'PNG, JPEG, GIF and WebP are supported, up to 20MiB and 32 megapixels per frame. Backgrounds are not removed automatically; JPEG white backgrounds remain visible. Display width is limited to half of the screen, including exported wallpapers.',
  portraitTooLarge:
    'Character cutouts are limited to 20MiB. Resize the file; the ordinary photo size setting does not apply to cutouts.',
  settingsTitle: 'Photo wall settings',
  settingsHint: 'Photo size, capacity, minimum count and corner settings',
  singleImageLimit: 'Ordinary photo size limit',
  singleImageSettingHint:
    '1–10MiB, 5MiB by default. Originals within the limit are preserved; larger files are compressed to JPEG if possible. Lowering this limit does not change or delete saved photos.',
  singleImageHint:
    'Current limit: {size}MiB per ordinary photo. The gallery and in-app preview use smaller display copies; export uses the saved originals.',
  totalImageLimit: 'Wall / wallpaper image capacity',
  totalImageSettingHint:
    '64–512MiB, 64MiB by default. Counts the file bytes of all photos and the character cutout, not compressed ZIP size. Cannot be reduced below current usage.',
  capacityUsage: '{used} MiB used / {limit} MiB limit',
  capacityPerformanceHint:
    'Settings are per account. Up to 200 photos; each upload batch is still limited to 25MiB. Pixel, frame and processing-time protections remain. Leave enough free disk space for export; ZIP size is not RAM or VRAM usage.',
  saveCapacity: 'Save capacity settings',
  capacitySaved: 'Capacity settings saved',
  capacitySaveFail: 'Could not save capacity settings. Please retry.',
  capacityRange: 'Enter whole MiB values: 1–10 per photo and 64–512 in total.',
  capacityBelowUsage:
    'Capacity cannot be lower than current usage. Increase the limit or remove unwanted photos yourself.',
  capacityExceeded:
    'The current photo wall capacity would be exceeded. Increase it in photo wall settings and retry.',
  singleImageTooLarge:
    'The image exceeds {size}MiB. Reduce its size or change the ordinary photo limit.',
  imageFormatHint:
    'Image content could not be recognized. Use a valid PNG, JPEG, GIF or WebP; renaming an extension does not convert the file.',
  imagePixelLimit: 'The image resolution is too high. Reduce it to 16 megapixels per frame.',
  portraitPixelLimit: 'The portrait resolution is too high. Reduce it to 32 megapixels per frame.',
  compressionFailed:
    'The image could not be compressed within the limit. Resize it or increase the photo limit.',
  export: 'Export wallpaper',
  exporting: 'Exporting…',
  exportSuccess: 'Wallpaper exported',
  exportTitle: 'Export as web wallpaper',
  exportHow:
    'Extract the archive, then in the Wallpaper Engine editor click "Create Wallpaper" and drop the extracted index.html file into it.',
  exportProps:
    'To let users adjust the wallpaper, add a combo property in "Change Project settings": "Scroll speed" (key: speed).',
  exportDocs: 'Open the official docs',
  exportFail: 'Export failed. Please try again later'
}

const zh: typeof en = {
  title: '照片墙',
  subtitle: '上传照片，生成一张不断向上滚动的照片墙。',
  uploadPhotos: '上传照片',
  uploadPortrait: '上传人物立绘',
  replacePortrait: '更换人物立绘',
  removePortrait: '移除人物立绘',
  portrait: '人物立绘（前景叠加）',
  photos: '照片',
  minImages: '最少上传数量',
  minImagesHint: '照片不足该数量时无法生成照片墙',
  rounded: '圆角边框',
  roundedHint: '缩略图与照片墙预览的图片使用圆角边框',
  save: '保存',
  preview: '预览照片墙',
  fullscreen: '全屏预览',
  exit: '退出预览',
  clear: '清空照片',
  clearConfirm: '确定清空全部照片吗？包括无法加载的照片，删除后无法恢复。人物图片会保留。',
  clearSuccess: '已清空',
  clearFail: '删除失败，未确认清空，请重试',
  removePortraitConfirm: '确定移除人物图片吗？包括无法加载的旧图片，删除后无法恢复。',
  recoveryTitle: '照片墙未能完整加载',
  recoveryHint:
    '旧数据可能已超限或损坏。可先重试；仍失败时，可确认清空全部照片以恢复上传。人物图片会保留，如仍无法加载，请移除或更换人物图片。',
  retry: '重新加载',
  batchLimitHint: '每次选择的文件总大小及处理后图片总大小均不超过 25 MiB；较多照片请分多次上传。',
  batchTooLarge: '本批次超过 25 MiB，未上传任何照片。请减少所选文件，分多次上传。',
  deletePhoto: '删除',
  deletePhotoSuccess: '已删除',
  notEnough: '照片不足 {min} 张，请继续上传',
  photoCount: '已上传 {count} 张',
  addedWithSkipped: '已上传 {added} 张，跳过 {skipped} 张已存在的图片',
  allDuplicates: '所选图片均已存在，未重复上传',
  empty: '还没有照片',
  emptyHint: '点击「上传照片」开始，至少上传 {min} 张。',
  loadFail: '加载失败，请稍后重试',
  uploadFail: '上传失败，请稍后重试',
  tooMany: '照片数量已达上限',
  imageTooLarge: '图片过大',
  minRange: '最少上传数量需在 {min} 到 {max} 之间',
  roleTip:
    '请选择以单个人物为主体的竖向立绘，优先使用已去除背景的透明PNG/WebP。立绘固定在底部、叠加于照片前方；不要使用16:9横向壁纸或带大面积背景的整幅图片，否则会遮挡照片。',
  portraitFormatHint:
    '立绘支持PNG、JPEG、GIF、WebP，单图最多20MiB、每帧最多3200万像素；不会自动抠图。JPEG没有透明通道，白色背景也会保留。显示宽度最多占屏幕一半，导出同样生效。',
  portraitTooLarge: '人物立绘单图最多20MiB，请缩小文件后重试；普通照片大小设置不适用于立绘。',
  settingsTitle: '照片墙设置',
  settingsHint: '单图大小、总容量、最少数量与圆角等设置',
  singleImageLimit: '普通照片单图大小上限',
  singleImageSettingHint:
    '可设置1–10MiB，默认5MiB。限额内保留原图，超限时尝试压缩为JPEG；调小此值不会修改或删除已保存照片。',
  singleImageHint:
    '当前普通照片单图上限{size}MiB；照片墙列表和应用内预览使用小尺寸显示副本，壁纸导出使用已保存原图。',
  totalImageLimit: '照片墙 / 壁纸图片总容量',
  totalImageSettingHint:
    '可设置64–512MiB，默认64MiB。按全部普通照片与人物立绘的文件字节合计，不是ZIP压缩后大小；调低时不能低于当前已用容量。',
  capacityUsage: '已用 {used} MiB / 上限 {limit} MiB',
  capacityPerformanceHint:
    '容量设置仅限当前账号。照片最多200张，每批仍最多25MiB；图片像素、帧数和处理时限仍有保护。导出大壁纸时请留足磁盘空间，压缩包大小不等于运行时内存或显存占用。',
  saveCapacity: '保存容量设置',
  capacitySaved: '容量设置已保存',
  capacitySaveFail: '容量设置保存失败，请重试',
  capacityRange: '普通单图上限需为1–10MiB，总容量需为64–512MiB，请输入整数。',
  capacityBelowUsage: '总容量不能低于已用空间，请先提高上限或自行删除不需要的照片。',
  capacityExceeded: '超过当前照片墙总容量，请在照片墙设置中提高上限后重试。',
  singleImageTooLarge: '图片超过{size}MiB上限，请减少文件大小或调整普通照片单图设置。',
  imageFormatHint:
    '无法识别图片内容，请使用有效的PNG、JPEG、GIF或WebP文件；仅修改文件后缀不能转换格式。',
  imagePixelLimit: '图片分辨率过高，请缩小到每帧1600万像素以内后重试。',
  portraitPixelLimit: '人物立绘分辨率过高，请缩小到每帧 3200 万像素以内后重试。',
  compressionFailed: '图片压缩后仍无法满足单图上限，请自行缩小图片或提高单图上限。',
  export: '导出壁纸',
  exporting: '导出中…',
  exportSuccess: '壁纸已导出',
  exportTitle: '导出为网页壁纸',
  exportHow:
    '解压压缩包后，在 Wallpaper Engine 编辑器点击「Create Wallpaper」，把解压出的 index.html 文件拖入即可创建网页壁纸。',
  exportProps:
    '如需让使用者调节壁纸，可在编辑器的「Change Project settings」中添加一个 combo 属性：「滚动速度」(key: speed)。',
  exportDocs: '查看官方文档',
  exportFail: '导出失败，请稍后重试'
}

export const photoWallMessages = { en, zh }
