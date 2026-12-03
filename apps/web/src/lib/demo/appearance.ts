/**
 * The demo's slice of the extension's overlay appearance: the same pixel style presets, slider
 * ranges and marker defaults as apps/userscript/src/templates/appearance.ts.
 */

export interface PixelStyle {
  /** Stamp width as a fraction of its cell. Past 1 the cell crops it. */
  readonly size: number
  /** Corner rounding as a fraction of half the stamp. */
  readonly radius: number
  /** Stamp offset in cells, inside the rotated frame. */
  readonly translateX: number
  readonly translateY: number
  /** Degrees. */
  readonly rotation: number
  readonly opacity: number
}

export type PresetId = 'small' | 'full' | 'corner'

export const PRESETS: readonly { id: PresetId; label: string; style: PixelStyle }[] = [
  {
    id: 'small',
    label: 'Small pixel',
    style: { size: 0.6, radius: 0, translateX: 0, translateY: 0, rotation: 0, opacity: 1 },
  },
  {
    id: 'full',
    label: 'Full pixel',
    style: { size: 1, radius: 0, translateX: 0, translateY: 0, rotation: 0, opacity: 0.6 },
  },
  {
    id: 'corner',
    label: 'Corner',
    style: { size: 1.5, radius: 0, translateX: -0.75, translateY: 0, rotation: 45, opacity: 1 },
  },
]

export const presetOf = (style: PixelStyle): PresetId | undefined =>
  PRESETS.find(({ style: preset }) =>
    (Object.keys(preset) as (keyof PixelStyle)[]).every((key) => preset[key] === style[key]),
  )?.id

export type SliderKey = 'size' | 'radius' | 'rotation' | 'opacity'

export interface Slider {
  readonly key: SliderKey
  readonly label: string
  readonly min: number
  readonly max: number
  readonly step: number
  readonly format: (value: number) => string
}

const percent = (value: number) => `${Math.round(value * 100)}%`
const degrees = (value: number) => `${Math.round(value)}°`

export const SLIDERS: readonly Slider[] = [
  { key: 'size', label: 'Size', min: 0.1, max: 2, step: 0.05, format: percent },
  { key: 'radius', label: 'Rounding', min: 0, max: 1, step: 0.05, format: percent },
  { key: 'rotation', label: 'Rotation', min: 0, max: 90, step: 1, format: degrees },
  { key: 'opacity', label: 'Opacity', min: 0, max: 1, step: 0.05, format: percent },
]

/** Wplace can never paint magenta, so nothing on the canvas reads as a marker. */
export const MARKER_COLOUR = '#ff00ff'
/** Arm length in CSS pixels, at every zoom. */
export const MARKER_SIZE = 9
