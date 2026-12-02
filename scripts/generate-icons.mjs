/**
 * Regenerates the platform icon assets in `build/` from `resources/icon.png`.
 *
 * Windows installers, the installed executable, uninstaller and every shell
 * shortcut read `build/icon.ico`, so that file must be a real multi-resolution
 * ICO (16/24/32/48/64/128/256) rather than a renamed PNG. This script builds the
 * ICO container by hand: uncompressed 32-bit DIB entries for the small sizes and
 * a PNG-compressed entry for 256x256 (the format Windows expects at that size).
 *
 * Usage: npm run icons
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const sourcePath = join(projectRoot, 'resources', 'icon.png')
const buildDir = join(projectRoot, 'build')

/** DIB (BMP) resolutions stored in the ICO. */
const DIB_SIZES = [16, 24, 32, 48, 64, 128]
/** Large resolution stored as PNG, which keeps the ICO small. */
const PNG_SIZE = 256
const LINUX_PNG_SIZE = 512

/**
 * Renders the source artwork at the requested square size and returns raw RGBA.
 */
async function renderRgba(source, size) {
  const { data } = await sharp(source)
    .resize(size, size, { fit: 'fill', kernel: 'lanczos3' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  return data
}

/**
 * Encodes raw top-down RGBA pixels as a 32-bit bottom-up DIB with an AND mask.
 * The ICO format requires the doubled height and the legacy transparency mask
 * even when the bitmap already carries an alpha channel.
 */
function encodeDib(rgba, size) {
  const headerSize = 40
  const pixelBytes = size * size * 4
  const maskRowBytes = Math.ceil(size / 32) * 4
  const maskBytes = maskRowBytes * size
  const dib = Buffer.alloc(headerSize + pixelBytes + maskBytes)

  dib.writeUInt32LE(headerSize, 0)
  dib.writeInt32LE(size, 4)
  // biHeight is doubled: the color bitmap is followed by the AND mask.
  dib.writeInt32LE(size * 2, 8)
  dib.writeUInt16LE(1, 12)
  dib.writeUInt16LE(32, 14)
  dib.writeUInt32LE(0, 16)
  dib.writeUInt32LE(pixelBytes + maskBytes, 20)
  dib.writeInt32LE(0, 24)
  dib.writeInt32LE(0, 28)
  dib.writeUInt32LE(0, 32)
  dib.writeUInt32LE(0, 36)

  // Rows are stored bottom-up and channels are ordered BGRA.
  for (let y = 0; y < size; y++) {
    const sourceRow = (size - 1 - y) * size * 4
    const targetRow = headerSize + y * size * 4
    for (let x = 0; x < size; x++) {
      const s = sourceRow + x * 4
      const t = targetRow + x * 4
      dib[t] = rgba[s + 2]
      dib[t + 1] = rgba[s + 1]
      dib[t + 2] = rgba[s]
      dib[t + 3] = rgba[s + 3]
    }
  }

  // AND mask: bit set means "fully transparent" for legacy consumers.
  const maskOffset = headerSize + pixelBytes
  for (let y = 0; y < size; y++) {
    const sourceRow = (size - 1 - y) * size * 4
    const rowOffset = maskOffset + y * maskRowBytes
    for (let x = 0; x < size; x++) {
      if (rgba[sourceRow + x * 4 + 3] === 0) {
        dib[rowOffset + (x >> 3)] |= 0x80 >> (x & 7)
      }
    }
  }

  return dib
}

/**
 * Assembles ICO entries (DIB or PNG payloads) into a single .ico container.
 */
function encodeIco(entries) {
  const headerSize = 6
  const directorySize = entries.length * 16
  let offset = headerSize + directorySize

  const header = Buffer.alloc(headerSize)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(entries.length, 4)

  const directory = Buffer.alloc(directorySize)
  entries.forEach((entry, index) => {
    const base = index * 16
    // 256 is encoded as 0 in the single-byte width/height fields.
    directory[base] = entry.size >= 256 ? 0 : entry.size
    directory[base + 1] = entry.size >= 256 ? 0 : entry.size
    directory[base + 2] = 0
    directory[base + 3] = 0
    directory.writeUInt16LE(1, base + 4)
    directory.writeUInt16LE(32, base + 6)
    directory.writeUInt32LE(entry.data.length, base + 8)
    directory.writeUInt32LE(offset, base + 12)
    offset += entry.data.length
  })

  return Buffer.concat([header, directory, ...entries.map((entry) => entry.data)])
}

/**
 * Builds an .icns container out of PNG payloads. macOS 10.7+ accepts PNG data
 * for every element type, which avoids a dependency on Apple's iconutil.
 */
const ICNS_ELEMENTS = [
  { type: 'icp4', size: 16 },
  { type: 'icp5', size: 32 },
  { type: 'icp6', size: 64 },
  { type: 'ic07', size: 128 },
  { type: 'ic08', size: 256 },
  { type: 'ic09', size: 512 },
  { type: 'ic10', size: 1024 }
]

function encodeIcns(elements) {
  const chunks = elements.map(({ type, data }) => {
    const chunk = Buffer.alloc(8 + data.length)
    chunk.write(type, 0, 4, 'ascii')
    chunk.writeUInt32BE(chunk.length, 4)
    data.copy(chunk, 8)
    return chunk
  })
  const total = 8 + chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const header = Buffer.alloc(8)
  header.write('icns', 0, 4, 'ascii')
  header.writeUInt32BE(total, 4)
  return Buffer.concat([header, ...chunks])
}

async function main() {
  const source = await readFile(sourcePath)
  await mkdir(buildDir, { recursive: true })

  const icoEntries = []
  for (const size of DIB_SIZES) {
    icoEntries.push({ size, data: encodeDib(await renderRgba(source, size), size) })
  }
  const largePng = await sharp(source)
    .resize(PNG_SIZE, PNG_SIZE, { kernel: 'lanczos3' })
    .png({
      compressionLevel: 9,
      palette: false
    })
    .toBuffer()
  icoEntries.push({ size: PNG_SIZE, data: largePng })

  const ico = encodeIco(icoEntries)
  await writeFile(join(buildDir, 'icon.ico'), ico)

  const linuxPng = await sharp(source)
    .resize(LINUX_PNG_SIZE, LINUX_PNG_SIZE, { kernel: 'lanczos3' })
    .png({ compressionLevel: 9 })
    .toBuffer()
  await writeFile(join(buildDir, 'icon.png'), linuxPng)

  const icnsElements = []
  for (const { type, size } of ICNS_ELEMENTS) {
    icnsElements.push({
      type,
      data: await sharp(source)
        .resize(size, size, { kernel: 'lanczos3' })
        .png({ compressionLevel: 9 })
        .toBuffer()
    })
  }
  await writeFile(join(buildDir, 'icon.icns'), encodeIcns(icnsElements))

  console.log(
    `icons: build/icon.ico (${DIB_SIZES.length + 1} sizes, ${(ico.length / 1024).toFixed(1)} KB), ` +
      `build/icon.png (${LINUX_PNG_SIZE}px), build/icon.icns (${ICNS_ELEMENTS.length} sizes)`
  )
}

main().catch((error) => {
  console.error('Failed to generate icons:', error)
  process.exitCode = 1
})
