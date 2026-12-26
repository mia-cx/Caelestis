/**
 * Links that open Download with its settings filled in, for the visitor to look over and start
 * themselves: `export=1` beside the keys an ordinary link has (permalink.ts), which keep their
 * meaning.
 *
 * - `crop=x0,y0,x1,y1` is the selection in canvas pixels, the last column and row excluded.
 * - `format` is `png` or `webp` for an image of `t`; `apng`, `gif`, `awebp` (an animated WebP) or
 *   `mp4` for a timelapse from `t` to `end`, or from `end` to `t` with `reverse=true`.
 * - A timelapse's pace is either `seconds`, its length before its pauses, or `multiplier`, times
 *   real time.
 * - `level` and `scale` are Detail and Enlarge as numbers: each output sample averages 2^`level`
 *   canvas pixels a side, and becomes `scale` pixels a side.
 * - `timestamp`, `street`, `greyscale`, `theme`, `fps`, `flash`, `loops`, `tight`, `codec` and
 *   `quality` are the settings of those names.
 */

import type { Format, Rect } from './export.ts'
import { CANVAS_PIXELS } from './geo.ts'
import type { Codec, VideoQuality } from './mp4.ts'
import { parseTime } from './permalink.ts'
import type { Theme } from './theme.ts'

/** What a link fills Download in with. Times are Unix milliseconds. */
export type ExportPreset = {
  rect: Rect
  level: number
  scale: number
  timestamp: boolean
  street: boolean
  greyscale: boolean
  theme: Theme
  kind: 'still' | 'timelapse'
  format: Format
  /** An image's moment. */
  at?: number
  /** A timelapse's range, `from` after `to` in a reversed one, and the rest of its settings. */
  from?: number
  to?: number
  timing?: 'seconds' | 'speed'
  seconds?: number
  speed?: number
  fps?: number
  flash?: boolean
  loops?: boolean
  tight?: boolean
  codec?: Codec
  quality?: VideoQuality
}

const NUMBER = /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i
const CROP = /^\d{1,7}(?:,\d{1,7}){3}$/
/** Past anything a file can hold, yet safe to hand the player, which says what it offers. */
const MAX_LEVEL = 30
const MAX_SCALE = 1024
const MAX_FPS = 240
const MAX_SECONDS = 86_400

/** The settings in a URL's query, or `undefined` when it asks for none or any can't be read:
 * then it's an ordinary link. */
export function parseExportLink(query: URLSearchParams): ExportPreset | undefined {
  if (query.get('export') !== '1') return undefined
  try {
    return readPreset(query)
  } catch (reason) {
    if (reason instanceof RangeError) return undefined
    throw reason
  }
}

/** Throws a `RangeError` for a value missing, given twice or out of range. */
function readPreset(query: URLSearchParams): ExportPreset {
  const invalid = (key: string) => new RangeError(`export link: ${key}`)
  const text = (key: string) => {
    const [value, ...others] = query.getAll(key)
    if (!value || others.length) throw invalid(key)
    return value
  }
  const oneOf = <const T extends string>(key: string, options: readonly T[]): T => {
    const value = text(key)
    const option = options.find((o) => o === value)
    if (option === undefined) throw invalid(key)
    return option
  }
  const flag = (key: string) => oneOf(key, ['true', 'false']) === 'true'
  const number = (key: string, min: number, max: number) => {
    const written = text(key)
    const value = NUMBER.test(written) ? Number(written) : Number.NaN
    if (!(value >= min && value <= max)) throw invalid(key)
    return value
  }
  const whole = (key: string, min: number, max: number) => {
    const value = number(key, min, max)
    if (!Number.isInteger(value)) throw invalid(key)
    return value
  }
  const time = (key: string) => {
    const t = parseTime(text(key))
    // The player counts from 1970.
    if (t === undefined || t < 0) throw invalid(key)
    return t
  }
  const crop = (): Rect => {
    const written = text('crop')
    const [x0, y0, x1, y1] = written.split(',').map(Number)
    if (!CROP.test(written) || x0 >= x1 || y0 >= y1 || Math.max(x1, y1) > CANVAS_PIXELS) {
      throw invalid('crop')
    }
    return { x: [x0, x1], y: [y0, y1] }
  }

  const format = oneOf('format', ['png', 'webp', 'apng', 'gif', 'awebp', 'mp4'])
  const settings = {
    rect: crop(),
    format,
    level: whole('level', 0, MAX_LEVEL),
    scale: whole('scale', 1, MAX_SCALE),
    timestamp: flag('timestamp'),
    street: flag('street'),
    greyscale: flag('greyscale'),
    theme: oneOf('theme', ['day', 'night']),
  }
  const t = time('t')
  if (format === 'png' || format === 'webp') return { ...settings, kind: 'still', at: t }

  const end = time('end')
  if (end < t) throw invalid('end')
  if (query.has('seconds') === query.has('multiplier')) throw invalid('seconds')
  const [from, to] = query.has('reverse') && flag('reverse') ? [end, t] : [t, end]
  return {
    ...settings,
    kind: 'timelapse',
    from,
    to,
    ...(query.has('seconds')
      ? { timing: 'seconds', seconds: number('seconds', 0.1, MAX_SECONDS) }
      : { timing: 'speed', speed: number('multiplier', 1, Number.MAX_SAFE_INTEGER) }),
    fps: whole('fps', 1, MAX_FPS),
    flash: flag('flash'),
    ...(format === 'mp4'
      ? {
          codec: oneOf('codec', ['avc', 'hevc', 'av1']),
          quality: oneOf('quality', ['low', 'medium', 'high', 'very-high']),
        }
      : { loops: flag('loops') }),
    ...(format === 'awebp' && { tight: flag('tight') }),
  }
}
