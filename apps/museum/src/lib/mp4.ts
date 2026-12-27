/**
 * Encodes an exported timelapse as an MP4, with the browser's own video encoder. The player
 * hands over each distinct frame with how long it lasts (`exportArea` in player.ts), so the
 * video has a frame per change rather than a fixed rate.
 */

/** Each codec at level 5.1, which holds 4096 × 2304, as the player plans an MP4 (plan.rs):
 * H.264 High, H.265 Main and AV1 Main. */
const CODECS = { avc: 'avc1.640033', hevc: 'hvc1.1.6.L153.B0', av1: 'av01.0.13M.08' }
export type Codec = keyof typeof CODECS
export type VideoQuality = 'low' | 'medium' | 'high' | 'very-high'
/** Frames waiting for the encoder at once; each takes 4 bytes a pixel. */
const MAX_WAITING = 2

/** Video halves its colour planes, so a frame's sides are even. */
const even = (side: number) => side + (side % 2)

/** Whether this browser encodes `codec` at `width` × `height`. */
export async function encodesMp4(codec: Codec, width: number, height: number): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined' || typeof OffscreenCanvas === 'undefined') return false
  const size = { width: even(width), height: even(height) }
  try {
    return !!(await VideoEncoder.isConfigSupported({ codec: CODECS[codec], ...size })).supported
  } catch {
    return false
  }
}

/** The codecs this browser encodes, at a size any encoder takes; the most widely played first. */
export async function videoCodecs(): Promise<Codec[]> {
  const codecs = Object.keys(CODECS) as Codec[]
  const encodes = await Promise.all(codecs.map((codec) => encodesMp4(codec, 640, 360)))
  return codecs.filter((_, i) => encodes[i])
}

export type Mp4 = {
  /** Takes the next frame: RGBA, when it starts and how long it lasts, in milliseconds, and
   * whether to encode it whole rather than from the one before; the encoder decides if unsaid. */
  add: (rgba: Uint8Array, starts: number, lasts: number, whole?: boolean) => void
  /** Whether it has room for another frame. */
  ready: () => boolean
  /** Why a frame failed to encode, if one did. */
  failure: () => unknown
  /** The file, once every frame is in; rejects with why a frame failed. */
  finish: () => Promise<Uint8Array>
  /** Stops encoding, for an export that ended early. */
  cancel: () => Promise<void>
}

/** An MP4 of `width` × `height` frames over `background`, which shows through unpainted
 * canvas: a video has no transparency. `onError` hears once that a frame failed, `onFrame` when
 * each starts, in seconds, and the bytes it took. */
export async function createMp4(
  width: number,
  height: number,
  background: string,
  { codec, quality }: { codec: Codec; quality: VideoQuality },
  onError: () => void,
  onFrame?: (starts: number, bytes: number) => void,
): Promise<Mp4> {
  const { BufferTarget, CanvasSource, Mp4OutputFormat, Output, Quality } = await import(
    'mediabunny'
  )
  const image = new OffscreenCanvas(width, height)
  const frame = new OffscreenCanvas(even(width), even(height))
  const [pixels, drawn] = [image.getContext('2d'), frame.getContext('2d', { alpha: false })]
  if (!pixels || !drawn) throw new Error('This browser can’t draw a video this large.')
  const target = new BufferTarget()
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target })
  const source = new CanvasSource(frame, {
    codec,
    quality: new Quality(quality),
    onEncodedPacket: (packet) => onFrame?.(packet.timestamp, packet.byteLength),
  })
  output.addVideoTrack(source)

  let waiting = 0
  let failure: { reason: unknown } | undefined
  let work = output.start()
  const encode = async (rgba: Uint8Array, starts: number, lasts: number, whole?: boolean) => {
    const bytes = new Uint8ClampedArray(rgba.buffer as ArrayBuffer, rgba.byteOffset, rgba.length)
    pixels.putImageData(new ImageData(bytes, width, height), 0, 0)
    drawn.fillStyle = background
    drawn.fillRect(0, 0, frame.width, frame.height)
    drawn.drawImage(image, 0, 0)
    // Past an odd side, repeat the last row or column as drawn.
    if (frame.height > height)
      drawn.drawImage(frame, 0, height - 1, frame.width, 1, 0, height, frame.width, 1)
    if (frame.width > width)
      drawn.drawImage(frame, width - 1, 0, 1, frame.height, width, 0, 1, frame.height)
    await source.add(starts / 1000, lasts / 1000, { keyFrame: whole })
  }
  return {
    add(rgba, starts, lasts, whole) {
      waiting++
      work = work
        .then(() => (failure ? undefined : encode(rgba, starts, lasts, whole)))
        .catch((reason) => {
          if (failure) return
          failure = { reason }
          onError()
        })
        .finally(() => waiting--)
    },
    ready: () => !failure && waiting < MAX_WAITING,
    failure: () => failure?.reason,
    async finish() {
      await work
      if (failure) throw failure.reason
      await output.finalize()
      if (!target.buffer) throw new Error('The video came out empty.')
      return new Uint8Array(target.buffer)
    },
    async cancel() {
      await work.catch(() => {})
      await output.cancel()
    },
  }
}

/** What an MP4 is encoded as, and what `createMp4` draws it over. */
export type Mp4Settings = {
  width: number
  height: number
  background: string
  codec: Codec
  quality: VideoQuality
  fps: number
}

/** Encodes the frames the player picks to measure an MP4 by (`measureFile` in player.ts), as
 * `createMp4` would encode them all; `finish` resolves to about its size in bytes. */
export async function measureMp4({ width, height, background, fps, ...choice }: Mp4Settings) {
  const lasts = 1000 / fps
  const counts: number[] = []
  let bytes = 0
  const mp4 = await createMp4(
    width,
    height,
    background,
    choice,
    () => {},
    (starts, took) => {
      bytes += took * counts[Math.round(starts * fps)]
    },
  )
  return {
    /** Takes a frame whose bytes count for `count` frames. */
    add(rgba: Uint8Array, whole: boolean, count: number) {
      mp4.add(rgba, (counts.push(count) - 1) * lasts, lasts, whole)
    },
    // A frame that failed makes `finish` say so, so the rest needn't wait for it.
    ready: () => mp4.failure() !== undefined || mp4.ready(),
    async finish() {
      await mp4.finish()
      return bytes
    },
  }
}
