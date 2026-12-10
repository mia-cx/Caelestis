/**
 * A deliberately small PNG codec.
 *
 * It exists because template ingest runs in a Worker, where there is no canvas and no native image
 * library — `sharp` and friends are Node addons. The alternative was a general-purpose pure-JS
 * decoder; this handles only what this system produces and consumes, and **rejects everything else
 * loudly**.
 *
 * That narrowness is the point rather than a shortcut. Uploads are admin-only and rare, so a narrow
 * input surface costs an operator one clear error message and removes a large class of parser bug
 * from a path that writes to permanent storage.
 *
 * Supported on the way in: non-interlaced 8-bit greyscale, RGB, greyscale+alpha and RGBA, and
 * indexed at 1, 2, 4 or 8 bits. Wplace serves sparse canvas tiles at the low indexed depths.
 * Rejected: 16-bit, sub-byte greyscale, interlaced, and anything whose header does not parse.
 *
 * Out: 8-bit indexed with a transparent entry at index 63.
 *
 * Deflate comes from the platform (`CompressionStream`), which both workerd and Node provide, so
 * there is no bundled zlib.
 */

import { PALETTE_RGB, PALETTE_SIZE, TRANSPARENT_INDEX } from './palette.js'

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/** Bytes per pixel for each supported colour type, indexed by the type's own code. */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }

const INDEXED = 3

/** Bit depths below 8 that an indexed PNG may pack its palette indices at. */
const PACKED_INDEX_DEPTHS = new Set([1, 2, 4])

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value >>> 0
  }
  return table
})()

/** The CRC-32 that PNG chunks and ZIP entries both carry. */
export const crc32 = (bytes: Uint8Array): number => {
  let crc = 0xffffffff
  for (const byte of bytes) {
    // biome-ignore lint/style/noNonNullAssertion: the index is masked to a byte
    crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

/**
 * Inflate IDAT into its declared image buffer, refusing more than the header says the image needs.
 *
 * Reading the whole stream and checking afterwards is what makes a decompression bomb work: a 1x1
 * header can carry an IDAT that inflates to gigabytes, and the Worker is gone long before the size
 * check runs. Counting as it arrives costs nothing and bounds the allocation by the dimensions.
 *
 * The IDAT chunks go to the stream as they are, and the output lands in place: no concatenated copy
 * of either. A platform decompression failure becomes a `PngError` too: it is a malformed upload,
 * and the route's 400 depends on telling that apart from an internal fault.
 */
const inflateExact = async (idat: readonly Uint8Array[], expected: number): Promise<Uint8Array> => {
  let out: Uint8Array
  try {
    out = new Uint8Array(expected)
  } catch {
    throw new PngError('image dimensions cannot be allocated by this runtime')
  }
  // 'deflate' is the zlib-wrapped form, which is what PNG's IDAT carries.
  const stream = new Blob([...idat] as BlobPart[])
    .stream()
    .pipeThrough(new DecompressionStream('deflate'))
  const reader = stream.getReader()
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (total + value.length > expected) {
        throw new PngError('IDAT inflates to more than its dimensions allow')
      }
      out.set(value, total)
      total += value.length
    }
  } catch (cause) {
    await reader.cancel().catch(() => {})
    if (cause instanceof PngError) throw cause
    throw new PngError('IDAT is not a valid zlib stream')
  }
  if (total !== expected) {
    throw new PngError(`IDAT inflates to ${total} bytes, expected ${expected}`)
  }
  return out
}

const deflate = async (bytes: Uint8Array, signal?: AbortSignal): Promise<Uint8Array> => {
  signal?.throwIfAborted()
  const stream = new Blob([bytes as BlobPart])
    .stream()
    .pipeThrough(new CompressionStream('deflate'))
  const reader = stream.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  const abort = (): void => {
    void reader.cancel(signal?.reason).catch(() => {})
  }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      signal?.throwIfAborted()
      parts.push(value)
      total += value.length
    }
  } finally {
    signal?.removeEventListener('abort', abort)
  }
  signal?.throwIfAborted()
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/** An image decoded to straight RGBA, one byte per channel. */
export interface RgbaImage {
  readonly width: number
  readonly height: number
  /** `width * height * 4` bytes. */
  readonly pixels: Uint8Array
}

/** A PNG already encoded in wplace's canonical palette-index representation. */
export interface IndexedImage {
  readonly width: number
  readonly height: number
  readonly indices: Uint8Array
}

export class PngError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PngError'
  }
}

const IHDR_END = 24

/** Dimensions from the fixed IHDR header, without decoding. Any PNG variant is accepted. */
export const pngSize = (bytes: Uint8Array): { width: number; height: number } => {
  if (
    bytes.length < IHDR_END ||
    SIGNATURE.some((expected, index) => bytes[index] !== expected) ||
    String.fromCharCode(...bytes.subarray(12, 16)) !== 'IHDR'
  )
    throw new PngError('not a PNG')
  const view = new DataView(bytes.buffer, bytes.byteOffset, IHDR_END)
  return { width: view.getUint32(16), height: view.getUint32(20) }
}

interface ParsedPng {
  readonly width: number
  readonly height: number
  readonly colourType: number
  /** Bits per sample: 8, or 1, 2 or 4 for indexed images. */
  readonly depth: number
  readonly palette: Uint8Array | null
  readonly alphas: Uint8Array | null
  readonly idat: readonly Uint8Array[]
}

const parsePng = (bytes: Uint8Array): ParsedPng => {
  for (const [index, expected] of SIGNATURE.entries()) {
    if (bytes[index] !== expected) throw new PngError('not a PNG')
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = SIGNATURE.length
  let header: { width: number; height: number; colourType: number; depth: number } | null = null
  let palette: Uint8Array | null = null
  let alphas: Uint8Array | null = null
  const idat: Uint8Array[] = []
  let ended = false

  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset)
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8))
    const dataAt = offset + 8
    const end = dataAt + length + 4
    if (end > bytes.length) throw new PngError(`truncated ${type} chunk`)
    const data = bytes.subarray(dataAt, dataAt + length)
    // PNG requires exactly one IHDR, first. pngSize reads that first chunk without parsing, so a
    // second header would let a file pass a size check with one size and decode as another.
    if ((type === 'IHDR') !== (dataAt === SIGNATURE.length + 8)) {
      throw new PngError('IHDR must be the first chunk and appear once')
    }
    offset = end

    if (type === 'IHDR') {
      if (length !== 13) throw new PngError('IHDR must be 13 bytes')
      const depth = data[8] ?? 0
      const colourType = data[9] ?? 0
      if (CHANNELS[colourType] === undefined) {
        throw new PngError(`unsupported colour type ${colourType}`)
      }
      if (depth !== 8 && !(colourType === INDEXED && PACKED_INDEX_DEPTHS.has(depth))) {
        throw new PngError(`unsupported bit depth ${depth} for colour type ${colourType}`)
      }
      if (data[12] !== 0) throw new PngError('interlaced PNGs are not accepted')
      header = {
        width: view.getUint32(dataAt),
        height: view.getUint32(dataAt + 4),
        colourType,
        depth,
      }
    } else if (type === 'PLTE') palette = data
    else if (type === 'tRNS') alphas = data
    else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') {
      if (length !== 0) throw new PngError('IEND must be empty')
      ended = true
      break
    }
  }

  if (header === null) throw new PngError('missing IHDR')
  if (idat.length === 0) throw new PngError('missing IDAT')
  if (!ended) throw new PngError('missing IEND')
  if (header.width === 0 || header.height === 0) throw new PngError('image has no pixels')
  return { ...header, palette, alphas, idat }
}

/**
 * Undo the per-scanline filter, compacting scanlines over their own filter bytes.
 *
 * Filters are defined over the *reconstructed* bytes of the previous scanline, so this has to run in
 * order and cannot be parallelised. `stride` is the scanline length in bytes. `bpp` is the byte
 * distance to the pixel on the left: the channel count at 8 bits, and 1 for packed indices.
 */
const unfilterInPlace = (
  raw: Uint8Array,
  stride: number,
  height: number,
  bpp: number,
): Uint8Array => {
  let previous = new Uint8Array(stride)
  let line = new Uint8Array(stride)
  let source = 0
  for (let row = 0; row < height; row += 1) {
    const filter = raw[source]
    source += 1
    for (let index = 0; index < stride; index += 1) {
      const value = raw[source + index] ?? 0
      const left = index >= bpp ? (line[index - bpp] ?? 0) : 0
      const up = previous[index] ?? 0
      const upLeft = index >= bpp ? (previous[index - bpp] ?? 0) : 0
      let reconstructed: number
      switch (filter) {
        case 0:
          reconstructed = value
          break
        case 1:
          reconstructed = value + left
          break
        case 2:
          reconstructed = value + up
          break
        case 3:
          reconstructed = value + ((left + up) >> 1)
          break
        case 4: {
          // Paeth: pick whichever neighbour the linear predictor lands closest to.
          const estimate = left + up - upLeft
          const dLeft = Math.abs(estimate - left)
          const dUp = Math.abs(estimate - up)
          const dUpLeft = Math.abs(estimate - upLeft)
          reconstructed =
            value + (dLeft <= dUp && dLeft <= dUpLeft ? left : dUp <= dUpLeft ? up : upLeft)
          break
        }
        default:
          throw new PngError(`unsupported scanline filter ${filter}`)
      }
      line[index] = reconstructed & 0xff
    }
    raw.set(line, row * stride)
    source += stride
    const wasPrevious = previous
    previous = line
    line = wasPrevious
  }
  return raw.subarray(0, stride * height)
}

/**
 * Spread indices packed at `depth` bits, most significant first with each row padded to a whole
 * byte, out to one byte per pixel.
 */
const unpackIndices = (
  packed: Uint8Array,
  width: number,
  height: number,
  depth: number,
): Uint8Array => {
  const stride = Math.ceil((width * depth) / 8)
  const mask = (1 << depth) - 1
  const indices = new Uint8Array(width * height)
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width; column += 1) {
      const bit = column * depth
      const byte = packed[row * stride + (bit >> 3)] ?? 0
      indices[row * width + column] = (byte >> (8 - depth - (bit & 7))) & mask
    }
  }
  return indices
}

/** Decode a PNG to straight (non-premultiplied) RGBA. */
export const decodePng = async (bytes: Uint8Array): Promise<RgbaImage> => {
  const { width, height, colourType, depth, palette, alphas, idat } = parsePng(bytes)

  // biome-ignore lint/style/noNonNullAssertion: colourType was checked against CHANNELS above
  const channels = CHANNELS[colourType]!
  const stride = Math.ceil((width * channels * depth) / 8)
  // A filter byte per row, then the row. PNG says IDAT inflates to exactly this, so a shorter buffer
  // is truncated and a longer one is lying — and short used to be zero-filled silently, turning a
  // one-pixel image into that pixel plus a black one.
  const expected = (stride + 1) * height
  const unfiltered = unfilterInPlace(
    await inflateExact(idat, expected),
    stride,
    height,
    depth === 8 ? channels : 1,
  )
  const raw = depth === 8 ? unfiltered : unpackIndices(unfiltered, width, height, depth)

  // tRNS on a greyscale or RGB image names one sample as fully transparent, and ignoring it forced
  // every pixel opaque — so a template with a transparent background was quantised and stored as
  // painted pixels, permanently, from a file that was never malformed. The chunk is 16-bit
  // big-endian per sample even at bit depth 8, where only the low byte can matter.
  const greyTransparent =
    colourType === 0 && alphas != null && alphas.length >= 2 ? (alphas[1] ?? null) : null
  const rgbTransparent =
    colourType === 2 && alphas != null && alphas.length >= 6
      ? ([alphas[1] ?? 0, alphas[3] ?? 0, alphas[5] ?? 0] as const)
      : null

  const pixels = new Uint8Array(width * height * 4)
  for (let index = 0; index < width * height; index += 1) {
    const source = index * channels
    const target = index * 4
    switch (colourType) {
      case 0:
      case 4: {
        const grey = raw[source] ?? 0
        pixels[target] = grey
        pixels[target + 1] = grey
        pixels[target + 2] = grey
        pixels[target + 3] =
          colourType === 4 ? (raw[source + 1] ?? 255) : grey === greyTransparent ? 0 : 255
        break
      }
      case 2:
      case 6: {
        const red = raw[source] ?? 0
        const green = raw[source + 1] ?? 0
        const blue = raw[source + 2] ?? 0
        pixels[target] = red
        pixels[target + 1] = green
        pixels[target + 2] = blue
        pixels[target + 3] =
          colourType === 6
            ? (raw[source + 3] ?? 255)
            : rgbTransparent !== null &&
                red === rgbTransparent[0] &&
                green === rgbTransparent[1] &&
                blue === rgbTransparent[2]
              ? 0
              : 255
        break
      }
      case 3: {
        if (palette === null) throw new PngError('indexed PNG without a PLTE chunk')
        const entry = (raw[source] ?? 0) * 3
        if (entry + 3 > palette.length) throw new PngError('palette index out of range')
        pixels[target] = palette[entry] ?? 0
        pixels[target + 1] = palette[entry + 1] ?? 0
        pixels[target + 2] = palette[entry + 2] ?? 0
        // tRNS on an indexed image is a per-entry alpha table, defaulting to opaque past its end.
        pixels[target + 3] = alphas?.[raw[source] ?? 0] ?? 255
        break
      }
      default:
        throw new PngError(`unsupported colour type ${colourType}`)
    }
  }

  return { width, height, pixels }
}

/**
 * Decode the indexed PNG emitted by {@link encodeIndexedPng} without expanding it to RGBA.
 *
 * Local templates already carry canonical wplace indices. Expanding those bytes to four-channel
 * pixels and immediately quantising them back again multiplies peak memory by four and made an
 * unrelated decoder allocation guard into a template-size policy. A non-canonical PNG returns null
 * so callers can use the general RGBA decoder instead.
 */
export const decodeWplaceIndexedPng = async (bytes: Uint8Array): Promise<IndexedImage | null> => {
  const parsed = parsePng(bytes)
  if (parsed.colourType !== INDEXED || parsed.depth !== 8) return null
  const { palette, alphas, width, height } = parsed
  if (palette === null || palette.length !== PALETTE_SIZE * 3) return null
  if (alphas === null || alphas.length !== PALETTE_SIZE) return null

  for (let index = 0; index < PALETTE_SIZE; index += 1) {
    const expected = PALETTE_RGB[index]
    const offset = index * 3
    if (
      (palette[offset] ?? 0) !== (expected?.[0] ?? 0) ||
      (palette[offset + 1] ?? 0) !== (expected?.[1] ?? 0) ||
      (palette[offset + 2] ?? 0) !== (expected?.[2] ?? 0) ||
      (alphas[index] ?? 255) !== (index === TRANSPARENT_INDEX ? 0 : 255)
    ) {
      return null
    }
  }

  const expected = (width + 1) * height
  const inflated = await inflateExact(parsed.idat, expected)
  const indices = unfilterInPlace(inflated, width, height, 1)
  if (indices.some((index) => index >= PALETTE_SIZE)) {
    throw new PngError('palette index out of range')
  }
  return { width, height, indices }
}

const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  for (const [index, character] of [...type].entries()) out[4 + index] = character.charCodeAt(0)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}

/**
 * Encode wplace palette indices as an indexed PNG.
 *
 * **The full 64-entry palette is written every time**, even for an image using three colours. The
 * PLTE costs 192 bytes and buys the thing that matters: a byte in the stored chunk *is* wplace's
 * palette index, with no per-image mapping to carry alongside it or to get wrong later. A subset
 * palette would make the same index mean different colours in different chunks.
 *
 * Transparent is index 63, wplace's own convention, so `tRNS` has to be a 64-byte table — opaque for
 * every real colour and zero for the last. Storing it anywhere else would mean translating on every
 * read.
 *
 * Scanlines are written with filter 0. Filtering helps photographic data and does nothing useful for
 * palette indices, where neighbouring bytes are unrelated small integers — deflate does the work.
 */
export const encodeIndexedPng = async (
  width: number,
  height: number,
  indices: Uint8Array,
  signal?: AbortSignal,
  palette: Palette = PALETTE_RGB,
): Promise<Uint8Array> => {
  signal?.throwIfAborted()
  checkIndexed(width, height, indices, palette)
  const raw = new Uint8Array((width + 1) * height)
  for (let row = 0; row < height; row += 1) {
    raw[row * (width + 1)] = 0
    raw.set(indices.subarray(row * width, (row + 1) * width), row * (width + 1) + 1)
    if (signal !== undefined && row % 512 === 511) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      signal.throwIfAborted()
    }
  }
  const idat = await deflate(raw, signal)
  signal?.throwIfAborted()
  return indexedPngFile(width, height, palette, idat)
}

/** Deflate's limit on one stored block. */
const STORED_BLOCK_BYTES = 0xffff

/**
 * A zlib stream of stored deflate blocks: the bytes as they are, framed and checksummed. It costs
 * size, not time, and needs no `await`.
 */
const storedZlib = (bytes: Uint8Array): Uint8Array => {
  const blocks = Math.max(1, Math.ceil(bytes.length / STORED_BLOCK_BYTES))
  const out = new Uint8Array(2 + blocks * 5 + bytes.length + 4)
  // CMF/FLG: deflate with a 32K window, no preset dictionary, header check bits set.
  out[0] = 0x78
  out[1] = 0x01
  let cursor = 2
  for (let block = 0; block < blocks; block += 1) {
    const start = block * STORED_BLOCK_BYTES
    const length = Math.min(STORED_BLOCK_BYTES, bytes.length - start)
    out[cursor] = block === blocks - 1 ? 1 : 0
    out[cursor + 1] = length & 0xff
    out[cursor + 2] = length >>> 8
    out[cursor + 3] = ~length & 0xff
    out[cursor + 4] = (~length >>> 8) & 0xff
    out.set(bytes.subarray(start, start + length), cursor + 5)
    cursor += 5 + length
  }
  let low = 1
  let high = 0
  for (const byte of bytes) {
    low = (low + byte) % 65521
    high = (high + low) % 65521
  }
  new DataView(out.buffer).setUint32(cursor, ((high << 16) | low) >>> 0)
  return out
}

/**
 * {@link encodeIndexedPng} in the same task, uncompressed. For a caller that must hand the bytes over
 * before it returns, such as a response built inside a fetch hook.
 */
export const encodeIndexedPngNow = (
  width: number,
  height: number,
  indices: Uint8Array,
  palette: Palette = PALETTE_RGB,
): Uint8Array<ArrayBuffer> => {
  checkIndexed(width, height, indices, palette)
  const raw = new Uint8Array((width + 1) * height)
  for (let row = 0; row < height; row += 1) {
    raw.set(indices.subarray(row * width, (row + 1) * width), row * (width + 1) + 1)
  }
  return indexedPngFile(width, height, palette, storedZlib(raw))
}

type Palette = ReadonlyArray<readonly [number, number, number]>

const checkIndexed = (
  width: number,
  height: number,
  indices: Uint8Array,
  palette: Palette,
): void => {
  if (indices.length !== width * height) {
    throw new PngError(`expected ${width * height} indices, received ${indices.length}`)
  }
  if (palette.length > TRANSPARENT_INDEX) {
    throw new PngError(`palette exceeds ${TRANSPARENT_INDEX} opaque entries`)
  }
}

/** The PNG file around an indexed image's zlib-compressed scanlines. */
const indexedPngFile = (
  width: number,
  height: number,
  palette: Palette,
  idat: Uint8Array,
): Uint8Array<ArrayBuffer> => {
  const ihdr = new Uint8Array(13)
  const header = new DataView(ihdr.buffer)
  header.setUint32(0, width)
  header.setUint32(4, height)
  ihdr[8] = 8
  ihdr[9] = 3

  const plte = new Uint8Array(PALETTE_SIZE * 3)
  for (const [index, [red, green, blue]] of palette.entries()) {
    plte[index * 3] = red
    plte[index * 3 + 1] = green
    plte[index * 3 + 2] = blue
  }
  // Opaque for every real colour, zero for the transparent slot at the end.
  const trns = new Uint8Array(PALETTE_SIZE).fill(255)
  trns[TRANSPARENT_INDEX] = 0

  const parts = [
    new Uint8Array(SIGNATURE),
    chunk('IHDR', ihdr),
    chunk('PLTE', plte),
    chunk('tRNS', trns),
    chunk('IDAT', idat),
    chunk('IEND', new Uint8Array(0)),
  ]
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let cursor = 0
  for (const part of parts) {
    out.set(part, cursor)
    cursor += part.length
  }
  return out
}
