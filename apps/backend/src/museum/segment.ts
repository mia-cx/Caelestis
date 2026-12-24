import { PALETTE_RGB, TILE_SIZE, TRANSPARENT_INDEX } from '@caelestis/shared'
import { decodeLosslessWebp } from './webp.js'
import { inflateFrame } from './zstd.js'

/**
 * One segment of a tile's history: a keyframe, then every change after it. The format is the
 * museum's own (tools/wplace-archive/docs/format-3.md).
 */

const MAGIC = 'WPTS'
const VERSION = 3
/** Tiles store a palette index per pixel; coarser levels store colours. */
const TILE_SAMPLE_BYTES = 1
const HEADER_BYTES = 10
const TILE_PIXELS = TILE_SIZE * TILE_SIZE
/** The writer closes a segment at 16 tiles' worth of changes; one last change may follow. */
const MAX_EVENT_BYTES = 18 * TILE_PIXELS

const OPAQUE = 0xff000000
/** Our index for each colour a keyframe can hold, as 0xAARRGGBB. */
const INDEX_BY_COLOUR: ReadonlyMap<number, number> = new Map([
  [0, TRANSPARENT_INDEX],
  ...PALETTE_RGB.map(
    ([red, green, blue], index) =>
      [(OPAQUE | (red << 16) | (green << 8) | blue) >>> 0, index] as const,
  ),
])

/** Our index for each of an archive's palette entries: its first is transparent, whatever its colour. */
export type ArchivePalette = readonly (number | undefined)[]

export const archivePalette = (
  colours: readonly (readonly [red: number, green: number, blue: number, alpha: number])[],
): ArchivePalette =>
  colours.map(([red, green, blue, alpha], entry) =>
    entry === 0
      ? TRANSPARENT_INDEX
      : INDEX_BY_COLOUR.get(((alpha << 24) | (red << 16) | (green << 8) | blue) >>> 0),
  )

const decodeKeyframe = (webp: Uint8Array): Uint8Array => {
  const colours = decodeLosslessWebp(webp, TILE_SIZE)
  const pixels = new Uint8Array(TILE_PIXELS)
  // Neighbouring pixels are mostly the same colour.
  let last = 0
  let index = TRANSPARENT_INDEX
  for (let at = 0; at < pixels.length; at++) {
    const colour = colours[at] as number
    if (colour !== last) {
      const found = INDEX_BY_COLOUR.get(colour)
      if (found === undefined) throw new Error('Archive tile contains unknown colours.')
      last = colour
      index = found
    }
    pixels[at] = index
  }
  return pixels
}

/** Reads the numbers of one decompressed frame of events. */
class Reader {
  at = 0
  constructor(private readonly bytes: Uint8Array) {}

  get done(): boolean {
    return this.at === this.bytes.length
  }

  varint(): number {
    let value = 0
    for (let scale = 1; scale <= Number.MAX_SAFE_INTEGER; scale *= 128) {
      const byte = this.bytes[this.at++]
      if (byte === undefined) break
      value += (byte & 0x7f) * scale
      if (byte < 0x80) {
        if (!Number.isSafeInteger(value)) break
        return value
      }
    }
    throw new Error('Archive tile history is damaged.')
  }

  take(length: number): Uint8Array {
    const start = this.at
    this.at += length
    if (this.at > this.bytes.length) throw new Error('Archive tile history is damaged.')
    return this.bytes.subarray(start, this.at)
  }
}

interface Frame {
  readonly events: Uint8Array
  /** Where the first event starts, after the frame's own numbers. */
  readonly start: number
  readonly count: number
}

/** A segment opened at its keyframe. `at` moves it to any later moment, or back. */
export class TileSegment {
  /** The memory it holds, for the cache that keeps it. */
  readonly bytes: number
  private readonly keyframe: Uint8Array
  private readonly pixels: Uint8Array
  private readonly frames: readonly Frame[]
  private readonly startMs: number
  /** The time of the last event applied, or the keyframe's. */
  private appliedMs = 0
  private frame = 0
  private reader: Reader | null = null
  private eventsLeft = 0
  /** The time of the event `reader` stands at, or null after the last. */
  private nextMs: number | null = null

  constructor(
    file: Uint8Array,
    private readonly palette: ArchivePalette,
  ) {
    const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
    if (
      file.length <= HEADER_BYTES ||
      String.fromCharCode(...file.subarray(0, MAGIC.length)) !== MAGIC ||
      file[4] !== VERSION ||
      file[5] !== TILE_SAMPLE_BYTES
    )
      throw new Error('Unsupported archive tile history.')
    const eventsAt = HEADER_BYTES + view.getUint32(6, true)
    if (eventsAt >= file.length) throw new Error('Truncated archive tile history.')
    const frames: Frame[] = []
    let startMs = 0
    let inflated = 0
    for (let offset = eventsAt; offset < file.length; ) {
      const { content, end } = inflateFrame(file, offset, MAX_EVENT_BYTES - inflated)
      const reader = new Reader(content)
      if (frames.length === 0) startMs = reader.varint()
      const count = reader.varint()
      frames.push({ events: content, start: reader.at, count })
      inflated += content.length
      offset = end
    }
    this.frames = frames
    this.startMs = startMs
    this.keyframe = decodeKeyframe(file.subarray(HEADER_BYTES, eventsAt))
    this.pixels = new Uint8Array(TILE_PIXELS)
    this.bytes = 2 * TILE_PIXELS + inflated
    this.rewind()
  }

  /**
   * The tile after every change up to and including `ms`, as our palette indices. The array is
   * reused by the next call. Damaged history throws and leaves the segment unusable.
   */
  at(ms: number): Uint8Array {
    if (ms < this.appliedMs) this.rewind()
    while (this.nextMs !== null && this.nextMs <= ms) this.applyNext(this.nextMs)
    return this.pixels
  }

  private rewind(): void {
    this.pixels.set(this.keyframe)
    this.frame = -1
    this.reader = null
    this.eventsLeft = 0
    this.appliedMs = this.startMs
    this.advance()
  }

  /** Stand at the next event, in this frame or a later one. */
  private advance(): void {
    while (this.eventsLeft === 0) {
      if (this.reader !== null && !this.reader.done)
        throw new Error('Archive tile history is damaged.')
      const frame = this.frames[++this.frame]
      if (frame === undefined) {
        this.nextMs = null
        return
      }
      this.reader = new Reader(frame.events)
      this.reader.at = frame.start
      this.eventsLeft = frame.count
    }
    this.nextMs = this.appliedMs + (this.reader?.varint() ?? 0)
  }

  /** Apply the event `reader` stands at: runs of new pixels, each after a gap from the last. */
  private applyNext(ms: number): void {
    const { reader, palette, pixels } = this
    if (reader === null) return
    let at = 0
    for (let runs = reader.varint(); runs > 0; runs--) {
      at += reader.varint()
      const run = reader.take(reader.varint())
      if (run.length === 0 || at + run.length > pixels.length)
        throw new Error('Archive tile history is damaged.')
      for (const entry of run) {
        const index = palette[entry]
        if (index === undefined) throw new Error('Archive tile contains unknown colours.')
        pixels[at++] = index
      }
    }
    this.appliedMs = ms
    this.eventsLeft--
    this.advance()
  }
}
