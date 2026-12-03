import { TRANSPARENT_INDEX, WPLACE_PALETTE } from '@caelestis/shared'

/**
 * The template studio chapter's picture: a smooth dusk sky with a rising moon, drawn in code, and
 * the same picture ordered-dithered to a handful of Wplace colours, one of the studio's patterns.
 */

export const DITHER_WIDTH = 48
export const DITHER_HEIGHT = 28
/** Where the picture sits on the story's canvas, in cells. */
export const DITHER_ORIGIN = { x: 150, y: -10 }

type Rgb = [number, number, number]

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
]

const rgbOf = (hex: string): Rgb => [
  Number.parseInt(hex.slice(1, 3), 16),
  Number.parseInt(hex.slice(3, 5), 16),
  Number.parseInt(hex.slice(5, 7), 16),
]

/**
 * The dusk, top to horizon, through Wplace colours, so the dither blends neighbours on the ramp
 * instead of reaching for an unrelated grey. A studio user gets the same by limiting the palette.
 */
const RAMP = ['#4A4284', '#7A71C4', '#AA38B9', '#F38DA9', '#FAB6A4', '#F8B277'] // Dark Slate Blue … Beige
const GLOW = rgbOf('#FFFABC') // Light Yellow
const MOON = { x: 34, y: 17, radius: 5 }

function sky(t: number): Rgb {
  const position = t * (RAMP.length - 1)
  const index = Math.min(RAMP.length - 2, Math.floor(position))
  return mix(rgbOf(RAMP[index] ?? '#000000'), rgbOf(RAMP[index + 1] ?? '#000000'), position - index)
}

function smooth(x: number, y: number): Rgb {
  const base = sky(y / (DITHER_HEIGHT - 1))
  const distance = Math.hypot(x - MOON.x, (y - MOON.y) * 1.1)
  if (distance <= MOON.radius) return GLOW
  const halo = Math.max(0, 1 - (distance - MOON.radius) / 9)
  return mix(base, GLOW, halo * halo * 0.6)
}

/** The ramp, the glow and white: the picture's limited palette. */
const ALLOWED = new Set([...RAMP, '#FFFABC', '#FFFFFF'])
const PALETTE = WPLACE_PALETTE.filter(
  (colour) => colour.index !== TRANSPARENT_INDEX && ALLOWED.has(colour.hex),
)

/** A 4 × 4 Bayer matrix: ordered dithering gives the even, crosshatched look of pixel art. */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]
/** How far the threshold pushes a channel either way, in 0 to 255. */
const SPREAD = 72

function nearest(rgb: Rgb) {
  let best = PALETTE[0]
  let bestDistance = Number.POSITIVE_INFINITY
  for (const colour of PALETTE) {
    const d =
      (rgb[0] - colour.rgb[0]) ** 2 + (rgb[1] - colour.rgb[1]) ** 2 + (rgb[2] - colour.rgb[2]) ** 2
    if (d < bestDistance) {
      bestDistance = d
      best = colour
    }
  }
  return best
}

const css = ([r, g, b]: readonly number[]) =>
  `rgb(${Math.round(r ?? 0)} ${Math.round(g ?? 0)} ${Math.round(b ?? 0)})`

/** Both versions of the picture, row-major, as CSS colours. */
export function picture(): { smooth: string[]; dithered: string[] } {
  const source = Array.from({ length: DITHER_WIDTH * DITHER_HEIGHT }, (_, i) =>
    smooth(i % DITHER_WIDTH, Math.floor(i / DITHER_WIDTH)),
  )
  const dithered = source.map((rgb, i) => {
    const threshold = (BAYER[(((i / DITHER_WIDTH) % 4) | 0) * 4 + (i % 4)] ?? 0) / 16 - 0.5
    const pushed: Rgb = [
      rgb[0] + threshold * SPREAD,
      rgb[1] + threshold * SPREAD,
      rgb[2] + threshold * SPREAD,
    ]
    return nearest(pushed)?.hex ?? '#000000'
  })
  return { smooth: source.map(css), dithered }
}
