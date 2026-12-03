import type { PixelStyle } from '../demo/appearance.js'
import { PRESETS } from '../demo/appearance.js'
import { DITHER_HEIGHT, DITHER_ORIGIN, DITHER_WIDTH } from './dither.js'
import { ALLIANCE_CENTRE, MOON_CENTRE } from './world.js'

/**
 * Where the story's camera looks and how the overlay is styled, as a function of scroll progress
 * `p`: chapter index plus how far through that chapter the reader is. 0 hero, 1 pixel styles,
 * 2 markers, 3 alliance, 4 template studio.
 */

export interface Camera {
  readonly x: number
  readonly y: number
  /** CSS pixels per cell; fractional while moving, whole when drawn. */
  readonly cellSize: number
}

const smoothstep = (t: number) => t * t * (3 - 2 * t)
const clamp01 = (t: number) => Math.min(1, Math.max(0, t))
const lerp = (a: number, b: number, t: number) => a + (b - a) * t

/** Camera stops, each held around the middle of its chapter. Sizes fit the canvas. */
function stops(width: number, height: number): { at: number; camera: Camera }[] {
  const moon = Math.min((width * 0.6) / 13, (height * 0.6) / 16)
  return [
    { at: 0.2, camera: { ...MOON_CENTRE, cellSize: moon } },
    { at: 1.8, camera: { ...MOON_CENTRE, cellSize: moon } },
    { at: 2.55, camera: { ...MOON_CENTRE, cellSize: 2 } },
    { at: 3.5, camera: { ...ALLIANCE_CENTRE, cellSize: Math.min(width / 50, height / 38) } },
    {
      at: 4.5,
      camera: {
        x: DITHER_ORIGIN.x + DITHER_WIDTH / 2,
        y: DITHER_ORIGIN.y + DITHER_HEIGHT / 2,
        cellSize: Math.min((width * 0.9) / DITHER_WIDTH, (height * 0.7) / DITHER_HEIGHT),
      },
    },
  ]
}

/** The camera at progress `p`. Zoom eases in log space so a far zoom-out feels even. */
export function cameraAt(p: number, width: number, height: number): Camera {
  const keys = stops(width, height)
  const first = keys[0]
  if (!first) return { x: 0, y: 0, cellSize: 8 }
  let from = first
  for (const key of keys) {
    if (key.at > p) {
      const t = smoothstep(clamp01((p - from.at) / (key.at - from.at)))
      return {
        x: lerp(from.camera.x, key.camera.x, t),
        y: lerp(from.camera.y, key.camera.y, t),
        cellSize: Math.exp(lerp(Math.log(from.camera.cellSize), Math.log(key.camera.cellSize), t)),
      }
    }
    from = key
  }
  return from.camera
}

const [SMALL, FULL, CORNER] = PRESETS.map((preset) => preset.style)

function mixStyle(a: PixelStyle, b: PixelStyle, t: number): PixelStyle {
  const e = smoothstep(clamp01(t))
  return {
    size: lerp(a.size, b.size, e),
    radius: lerp(a.radius, b.radius, e),
    translateX: lerp(a.translateX, b.translateX, e),
    translateY: lerp(a.translateY, b.translateY, e),
    rotation: lerp(a.rotation, b.rotation, e),
    opacity: lerp(a.opacity, b.opacity, e),
  }
}

/** The pixel style chapter walks small, full, corner, and the zoom-out settles back on small. */
export function styleAt(p: number): PixelStyle {
  if (!SMALL || !FULL || !CORNER) throw new Error('Pixel style presets are missing')
  if (p < 1.15) return SMALL
  if (p < 1.5) return mixStyle(SMALL, FULL, (p - 1.15) / 0.3)
  if (p < 2.05) return mixStyle(FULL, CORNER, (p - 1.55) / 0.3)
  return mixStyle(CORNER, SMALL, (p - 2.05) / 0.3)
}

/** How much of the studio picture has turned into palette pixels, left to right. */
export const ditherAt = (p: number): number => clamp01((p - 4.15) / 0.55)

/** Each chapter's settled state: full pixels for styles, the far view, the finished dither. */
const SETTLED = [0.2, 1.5, 2.6, 3.5, 4.9]

/** Under reduced motion each chapter shows its settled state, with nothing in between. */
export const settled = (p: number): number =>
  SETTLED[Math.min(SETTLED.length - 1, Math.max(0, Math.floor(p)))] ?? 0
