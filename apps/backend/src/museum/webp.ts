/**
 * Lossless WebP (VP8L, RFC 9649), which the museum's archive stores each tile's keyframes in.
 * Neither Workers nor Node can decode WebP themselves. This reads the simple file format libwebp
 * writes for a lossless image, checks every length, and refuses anything else.
 */

const SIGNATURE = 0x2f
const MAX_CACHE_BITS = 11
/** The most prefix-code groups libwebp writes. Each costs kilobytes of tables. */
const MAX_GROUPS = 2_600
const LITERALS = 256
const LENGTH_CODES = 24
const DISTANCE_CODES = 40
const OPAQUE_BLACK = 0xff000000

const damaged = (): Error => new Error('Archive image is damaged.')

/** The stream's bits, least significant first. Past the end it reads zeros; `check` refuses that. */
class Bits {
  private position = 0
  constructor(private readonly bytes: Uint8Array) {}

  /** At least 25 bits from the current position, without moving past them. */
  peek(): number {
    const at = this.position >>> 3
    const { bytes } = this
    return (
      ((bytes[at] as number) |
        ((bytes[at + 1] as number) << 8) |
        ((bytes[at + 2] as number) << 16) |
        ((bytes[at + 3] as number) << 24)) >>>
      (this.position & 7)
    )
  }

  skip(count: number): void {
    this.position += count
  }

  /** Read up to 24 bits. */
  read(count: number): number {
    const value = this.peek() & ((1 << count) - 1)
    this.position += count
    return value
  }

  check(): void {
    if (this.position > this.bytes.length * 8) throw damaged()
  }
}

const MAX_CODE_LENGTH = 15
/** Codes up to this long resolve in one lookup; the rare longer ones are read bit by bit. */
const ROOT_BITS = 8
const SYMBOL_BITS = 12
const SYMBOL_MASK = (1 << SYMBOL_BITS) - 1

/** One prefix code. */
class PrefixCode {
  /** By the next `ROOT_BITS` bits: code length and symbol, or zero for a longer code. */
  private readonly root = new Uint16Array(1 << ROOT_BITS)
  private readonly counts = new Uint16Array(MAX_CODE_LENGTH + 1)
  private readonly symbols: Uint16Array
  /** The only symbol of a code that has one; reading it takes no bits. */
  private readonly single: number | null

  /** Build the canonical code from each symbol's code length, zero for unused symbols. */
  constructor(lengths: Uint8Array) {
    const { counts, root } = this
    let used = 0
    for (const length of lengths) {
      if (length === 0) continue
      counts[length] = (counts[length] as number) + 1
      used++
    }
    if (used === 0) throw damaged()
    const offsets = new Uint16Array(MAX_CODE_LENGTH + 2)
    let space = 0
    for (let length = 1; length <= MAX_CODE_LENGTH; length++) {
      const count = counts[length] as number
      offsets[length + 1] = (offsets[length] as number) + count
      space += count << (MAX_CODE_LENGTH - length)
    }
    this.symbols = new Uint16Array(used)
    for (const [symbol, length] of lengths.entries()) {
      if (length === 0) continue
      const at = offsets[length] as number
      this.symbols[at] = symbol
      offsets[length] = at + 1
    }
    this.single = used === 1 ? (this.symbols[0] as number) : null
    if (this.single !== null) return
    if (space !== 1 << MAX_CODE_LENGTH) throw damaged()
    let code = 0
    let index = 0
    for (let length = 1; length <= ROOT_BITS; length++) {
      for (let n = counts[length] as number; n > 0; n--) {
        // Codes are defined from their first bit down, but the stream holds that bit lowest.
        let reversed = 0
        for (let bit = 0; bit < length; bit++) reversed |= ((code >> bit) & 1) << (length - 1 - bit)
        const entry = (length << SYMBOL_BITS) | (this.symbols[index++] as number)
        for (let at = reversed; at < root.length; at += 1 << length) root[at] = entry
        code++
      }
      code <<= 1
    }
  }

  read(bits: Bits): number {
    if (this.single !== null) return this.single
    const next = bits.peek()
    const entry = this.root[next & ((1 << ROOT_BITS) - 1)] as number
    if (entry !== 0) {
      bits.skip(entry >> SYMBOL_BITS)
      return entry & SYMBOL_MASK
    }
    let code = 0
    let first = 0
    let index = 0
    for (let length = 1; length <= MAX_CODE_LENGTH; length++) {
      code |= (next >> (length - 1)) & 1
      const count = this.counts[length] as number
      if (code - count < first) {
        bits.skip(length)
        return this.symbols[index + code - first] as number
      }
      index += count
      first = (first + count) << 1
      code <<= 1
    }
    throw damaged()
  }
}

const CODE_LENGTH_ORDER = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]

const readPrefixCode = (bits: Bits, alphabet: number): PrefixCode => {
  const lengths = new Uint8Array(alphabet)
  if (bits.read(1) === 1) {
    const two = bits.read(1) === 1
    const first = bits.read(bits.read(1) === 1 ? 8 : 1)
    const second = two ? bits.read(8) : first
    if (first >= alphabet || second >= alphabet) throw damaged()
    lengths[first] = 1
    lengths[second] = 1
    return new PrefixCode(lengths)
  }
  const codeLengths = new Uint8Array(CODE_LENGTH_ORDER.length)
  const count = bits.read(4) + 4
  for (const symbol of CODE_LENGTH_ORDER.slice(0, count)) codeLengths[symbol] = bits.read(3)
  const code = new PrefixCode(codeLengths)
  let left = alphabet
  if (bits.read(1) === 1) {
    left = 2 + bits.read(2 + 2 * bits.read(3))
    if (left > alphabet) throw damaged()
  }
  let previous = 8
  for (let symbol = 0; symbol < alphabet && left > 0; left--) {
    const length = code.read(bits)
    if (length < 16) {
      lengths[symbol++] = length
      if (length !== 0) previous = length
      continue
    }
    const repeat =
      length === 16 ? 3 + bits.read(2) : length === 17 ? 3 + bits.read(3) : 11 + bits.read(7)
    if (symbol + repeat > alphabet) throw damaged()
    if (length === 16) lengths.fill(previous, symbol, symbol + repeat)
    symbol += repeat
  }
  return new PrefixCode(lengths)
}

/** The codes one block of pixels reads with. */
interface Group {
  /** Green, a copy's length, or a colour-cache slot. */
  readonly green: PrefixCode
  readonly red: PrefixCode
  readonly blue: PrefixCode
  readonly alpha: PrefixCode
  readonly distance: PrefixCode
}

const readGroup = (bits: Bits, cacheSize: number): Group => ({
  green: readPrefixCode(bits, LITERALS + LENGTH_CODES + cacheSize),
  red: readPrefixCode(bits, LITERALS),
  blue: readPrefixCode(bits, LITERALS),
  alpha: readPrefixCode(bits, LITERALS),
  distance: readPrefixCode(bits, DISTANCE_CODES),
})

/** A copy's length, or its distance code, from its prefix symbol. */
const readCopyNumber = (bits: Bits, symbol: number): number => {
  if (symbol < 4) return symbol + 1
  const extra = (symbol - 2) >> 1
  return ((2 + (symbol & 1)) << extra) + bits.read(extra) + 1
}

/** Distance codes 1 to 120 name nearby pixels: columns left, then rows up. */
// biome-ignore format: a table of pairs
const NEARBY = [
  0, 1, 1, 0, 1, 1, -1, 1, 0, 2, 2, 0, 1, 2, -1, 2, 2, 1, -2, 1, 2, 2, -2, 2, 0, 3, 3, 0, 1, 3,
  -1, 3, 3, 1, -3, 1, 2, 3, -2, 3, 3, 2, -3, 2, 0, 4, 4, 0, 1, 4, -1, 4, 4, 1, -4, 1, 3, 3, -3, 3,
  2, 4, -2, 4, 4, 2, -4, 2, 0, 5, 3, 4, -3, 4, 4, 3, -4, 3, 5, 0, 1, 5, -1, 5, 5, 1, -5, 1, 2, 5,
  -2, 5, 5, 2, -5, 2, 4, 4, -4, 4, 3, 5, -3, 5, 5, 3, -5, 3, 0, 6, 6, 0, 1, 6, -1, 6, 6, 1, -6, 1,
  2, 6, -2, 6, 6, 2, -6, 2, 4, 5, -4, 5, 5, 4, -5, 4, 3, 6, -3, 6, 6, 3, -6, 3, 0, 7, 7, 0, 1, 7,
  -1, 7, 5, 5, -5, 5, 7, 1, -7, 1, 4, 6, -4, 6, 6, 4, -6, 4, 2, 7, -2, 7, 7, 2, -7, 2, 3, 7, -3, 7,
  7, 3, -7, 3, 5, 6, -5, 6, 6, 5, -6, 5, 8, 0, 4, 7, -4, 7, 7, 4, -7, 4, 8, 1, 8, 2, 6, 6, -6, 6,
  8, 3, 5, 7, -5, 7, 7, 5, -7, 5, 8, 4, 6, 7, -6, 7, 7, 6, -7, 6, 8, 5, 7, 7, -7, 7, 8, 6, 8, 7,
]
const NEARBY_CODES = NEARBY.length / 2

const readDistance = (bits: Bits, code: PrefixCode, width: number): number => {
  const number = readCopyNumber(bits, code.read(bits))
  if (number > NEARBY_CODES) return number - NEARBY_CODES
  const at = (number - 1) * 2
  return Math.max(1, (NEARBY[at] as number) + (NEARBY[at + 1] as number) * width)
}

/** The blocks of `1 << bits` pixels a length splits into. */
const blocks = (length: number, bits: number): number => (length + (1 << bits) - 1) >> bits

/**
 * One entropy-coded ARGB image. Only the main image has a map of which block of pixels reads with
 * which group of codes; palettes and transform data use one group throughout.
 */
const readImage = (bits: Bits, width: number, height: number, main: boolean): Uint32Array => {
  const cacheBits = bits.read(1) === 1 ? bits.read(4) : 0
  if (cacheBits > MAX_CACHE_BITS) throw damaged()
  let blockBits = 0
  let blocksAcross = 0
  let blockGroups: Uint32Array | null = null
  let groupCount = 1
  if (main && bits.read(1) === 1) {
    blockBits = bits.read(3) + 2
    blocksAcross = blocks(width, blockBits)
    blockGroups = readImage(bits, blocksAcross, blocks(height, blockBits), false)
    for (const [i, pixel] of blockGroups.entries()) {
      const group = (pixel >>> 8) & 0xffff
      blockGroups[i] = group
      groupCount = Math.max(groupCount, group + 1)
    }
    if (groupCount > MAX_GROUPS) throw damaged()
  }
  const cache = new Uint32Array(cacheBits === 0 ? 0 : 1 << cacheBits)
  const groups = Array.from({ length: groupCount }, () => readGroup(bits, cache.length))
  const pixels = new Uint32Array(width * height)
  const blockMask = blockGroups === null ? -1 : (1 << blockBits) - 1
  let group = groups[0] as Group
  let column = 0
  let row = 0
  let cached = 0
  for (let at = 0; at < pixels.length; ) {
    if (blockGroups !== null && (column & blockMask) === 0)
      group = groups[
        blockGroups[(row >> blockBits) * blocksAcross + (column >> blockBits)] as number
      ] as Group
    const symbol = group.green.read(bits)
    if (symbol >= LITERALS && symbol < LITERALS + LENGTH_CODES) {
      const length = readCopyNumber(bits, symbol - LITERALS)
      const distance = readDistance(bits, group.distance, width)
      if (distance > at || length > pixels.length - at) throw damaged()
      for (const end = at + length; at < end; at++) pixels[at] = pixels[at - distance] as number
      column += length
      while (column >= width) {
        column -= width
        row++
      }
      // A copy can end inside another block.
      if (blockGroups !== null && at < pixels.length)
        group = groups[
          blockGroups[(row >> blockBits) * blocksAcross + (column >> blockBits)] as number
        ] as Group
      continue
    }
    if (symbol < LITERALS) {
      const red = group.red.read(bits)
      const blue = group.blue.read(bits)
      const alpha = group.alpha.read(bits)
      pixels[at] = (alpha << 24) | (red << 16) | (symbol << 8) | blue
    } else {
      // The cache holds every earlier pixel; filling it only when read saves hashing the rest.
      for (; cached < at; cached++) {
        const pixel = pixels[cached] as number
        cache[Math.imul(0x1e35a7bd, pixel) >>> (32 - cacheBits)] = pixel
      }
      pixels[at] = cache[symbol - LITERALS - LENGTH_CODES] as number
    }
    at++
    column++
    if (column === width) {
      column = 0
      row++
    }
  }
  bits.check()
  return pixels
}

/** Add two pixels channel by channel, each wrapping at 256. */
const add = (a: number, b: number): number =>
  (((a & 0xff00ff00) + (b & 0xff00ff00)) & 0xff00ff00) |
  (((a & 0x00ff00ff) + (b & 0x00ff00ff)) & 0x00ff00ff)

const average = (a: number, b: number): number => (((a ^ b) & 0xfefefefe) >>> 1) + (a & b)

const CHANNEL_SHIFTS = [0, 8, 16, 24] as const
const clampByte = (value: number): number => Math.max(0, Math.min(255, value))

/** Combine three pixels channel by channel, clamping each result to a byte. */
const perChannel = (
  a: number,
  b: number,
  c: number,
  combine: (a: number, b: number, c: number) => number,
): number => {
  let pixel = 0
  for (const shift of CHANNEL_SHIFTS)
    pixel |=
      clampByte(combine((a >>> shift) & 0xff, (b >>> shift) & 0xff, (c >>> shift) & 0xff)) << shift
  return pixel
}

/** Whichever of `left` and `top` lies nearer to `left + top - topLeft`. */
const select = (left: number, top: number, topLeft: number): number => {
  let fromLeft = 0
  let fromTop = 0
  for (const shift of CHANNEL_SHIFTS) {
    const corner = (topLeft >>> shift) & 0xff
    fromLeft += Math.abs(((top >>> shift) & 0xff) - corner)
    fromTop += Math.abs(((left >>> shift) & 0xff) - corner)
  }
  return fromLeft < fromTop ? left : top
}

/** The specification's fourteen predictors of a pixel from those before it. */
const predict = (mode: number, l: number, t: number, tr: number, tl: number): number => {
  switch (mode) {
    case 1:
      return l
    case 2:
      return t
    case 3:
      return tr
    case 4:
      return tl
    case 5:
      return average(average(l, tr), t)
    case 6:
      return average(l, tl)
    case 7:
      return average(l, t)
    case 8:
      return average(tl, t)
    case 9:
      return average(t, tr)
    case 10:
      return average(average(l, tl), average(t, tr))
    case 11:
      return select(l, t, tl)
    case 12:
      return perChannel(l, t, tl, (a, b, c) => a + b - c)
    case 13:
      return perChannel(average(l, t), tl, 0, (a, b) => a + Math.trunc((a - b) / 2))
    default:
      return OPAQUE_BLACK
  }
}

/** Undoes one of the encoder's transforms, returning the image before it. */
type Undo = (pixels: Uint32Array) => Uint32Array

const readPredictor = (bits: Bits, width: number, height: number): Undo => {
  const blockBits = bits.read(3) + 2
  const across = blocks(width, blockBits)
  const modes = readImage(bits, across, blocks(height, blockBits), false)
  return (pixels) => {
    for (let at = 0, y = 0; y < height; y++)
      for (let x = 0; x < width; x++, at++) {
        const left = x === 0 ? 0 : (pixels[at - 1] as number)
        const predicted =
          y === 0
            ? x === 0
              ? OPAQUE_BLACK
              : left
            : x === 0
              ? (pixels[at - width] as number)
              : predict(
                  ((modes[(y >> blockBits) * across + (x >> blockBits)] as number) >>> 8) & 0xf,
                  left,
                  pixels[at - width] as number,
                  // Past a row's end this is the next row's first pixel, as the format defines.
                  pixels[at - width + 1] as number,
                  pixels[at - width - 1] as number,
                )
        pixels[at] = add(pixels[at] as number, predicted)
      }
    return pixels
  }
}

const signed = (byte: number): number => (byte << 24) >> 24

const readCrossColour = (bits: Bits, width: number, height: number): Undo => {
  const blockBits = bits.read(3) + 2
  const across = blocks(width, blockBits)
  const factors = readImage(bits, across, blocks(height, blockBits), false)
  return (pixels) => {
    for (let at = 0, y = 0; y < height; y++)
      for (let x = 0; x < width; x++, at++) {
        const factor = factors[(y >> blockBits) * across + (x >> blockBits)] as number
        const pixel = pixels[at] as number
        const green = signed(pixel >>> 8)
        const red = ((pixel >>> 16) + ((signed(factor) * green) >> 5)) & 0xff
        const blue =
          (pixel +
            ((signed(factor >>> 8) * green) >> 5) +
            ((signed(factor >>> 16) * signed(red)) >> 5)) &
          0xff
        pixels[at] = (pixel & 0xff00ff00) | (red << 16) | blue
      }
    return pixels
  }
}

const addGreen: Undo = (pixels) => {
  for (let at = 0; at < pixels.length; at++) {
    const pixel = pixels[at] as number
    const green = (pixel >>> 8) & 0xff
    pixels[at] = add(pixel, (green << 16) | green)
  }
  return pixels
}

/** A palette of 16 colours or fewer packs several pixels into one, so its image is narrower. */
const readPalette = (
  bits: Bits,
  width: number,
  height: number,
): { readonly undo: Undo; readonly width: number } => {
  const size = bits.read(8) + 1
  const palette = readImage(bits, size, 1, false)
  for (let i = 1; i < size; i++) palette[i] = add(palette[i] as number, palette[i - 1] as number)
  const packBits = size <= 2 ? 3 : size <= 4 ? 2 : size <= 16 ? 1 : 0
  const packedWidth = blocks(width, packBits)
  const indexBits = 8 >> packBits
  return {
    width: packedWidth,
    undo: (packed) => {
      const pixels = new Uint32Array(width * height)
      for (let at = 0, y = 0; y < height; y++)
        for (let x = 0; x < width; x++, at++) {
          const green = (packed[y * packedWidth + (x >> packBits)] as number) >>> 8
          const shift = (x & ((1 << packBits) - 1)) * indexBits
          // An index past the palette's end is transparent black.
          pixels[at] = palette[(green >>> shift) & ((1 << indexBits) - 1)] ?? 0
        }
      return pixels
    },
  }
}

const TRANSFORMS = { predictor: 0, crossColour: 1, addGreen: 2, palette: 3 } as const

/** Decode a lossless WebP file of exactly `side` × `side` pixels to 0xAARRGGBB numbers. */
export const decodeLosslessWebp = (file: Uint8Array, side: number): Uint32Array => {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
  const tag = (offset: number): string => String.fromCharCode(...file.subarray(offset, offset + 4))
  const HEADER_BYTES = 20
  if (
    file.length < HEADER_BYTES ||
    tag(0) !== 'RIFF' ||
    tag(8) !== 'WEBP' ||
    tag(12) !== 'VP8L' ||
    HEADER_BYTES + view.getUint32(16, true) > file.length
  )
    throw new Error('Archive image is not lossless WebP.')
  const bits = new Bits(file.subarray(HEADER_BYTES, HEADER_BYTES + view.getUint32(16, true)))
  if (bits.read(8) !== SIGNATURE) throw damaged()
  if (bits.read(14) + 1 !== side || bits.read(14) + 1 !== side)
    throw new Error(`Archive image must be ${side}×${side} pixels.`)
  const hasAlpha = bits.read(1) === 1
  if (bits.read(3) !== 0) throw damaged()
  let width = side
  const undos: Undo[] = []
  const seen = new Set<number>()
  while (bits.read(1) === 1) {
    const kind = bits.read(2)
    if (seen.has(kind)) throw damaged()
    seen.add(kind)
    if (kind === TRANSFORMS.predictor) undos.push(readPredictor(bits, width, side))
    else if (kind === TRANSFORMS.crossColour) undos.push(readCrossColour(bits, width, side))
    else if (kind === TRANSFORMS.addGreen) undos.push(addGreen)
    else {
      const palette = readPalette(bits, width, side)
      undos.push(palette.undo)
      width = palette.width
    }
  }
  let pixels = readImage(bits, width, side, true)
  for (const undo of undos.reverse()) pixels = undo(pixels)
  if (!hasAlpha)
    for (let at = 0; at < pixels.length; at++) pixels[at] = (pixels[at] as number) | OPAQUE_BLACK
  return pixels
}
