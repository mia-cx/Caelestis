/**
 * A night version of a light MapLibre style. OpenFreeMap's colour styles (Liberty, Bright)
 * have no dark version, so the street map derives one when it loads them: every paint
 * colour keeps its hue and chroma in OKLab and takes a new lightness by its role.
 *
 * - Areas (land, water, parks, buildings) darken but keep their order: land lands on the
 *   night background's lightness, and water and parks, darker than land by day, stay
 *   darker at night.
 * - Lines and icons (roads, rivers, casings, boundaries) stay lighter than the land, in the
 *   same order, so a road still shows inside its darker casing.
 * - Text turns light, and its halo dark like the land it sits on.
 *
 * Images no colour reaches only dim: the relief imagery at low zooms, which reads the same
 * way round at night, and pattern fills.
 */

import type { StyleSpecification } from 'maplibre-gl'

/** OKLab lightness of the night theme's `background` (DESIGN.md), where land lands. */
const NIGHT_LAND = 0.2
/** OKLab lightness of the land in OpenFreeMap's light styles (`#f8f4f0`). */
const DAY_LAND = 0.97
/** How much of the day's lightness difference to land an area keeps at night. */
const AREA_SPREAD = 0.6
/** The darkest an area gets, so the darkest fills still show their hue. */
const AREA_FLOOR = 0.08
/** Lines and icons at night: this, plus this much of their day lightness. */
const LINE_BASE = 0.1
const LINE_SCALE = 0.35
/** The relief imagery's brightest at night. */
const RELIEF_BRIGHTNESS = 0.3
/** How opaque a pattern fill is at night. */
const PATTERN_OPACITY = 0.15

type Role = 'area' | 'line' | 'text'
/** A colour as OKLab lightness, a, b, and alpha. */
type Lab = { l: number; a: number; b: number; alpha: number }

/** The role a colour paint property plays, by its name. */
function role(property: string): Role | undefined {
  if (!property.endsWith('-color')) return undefined
  if (property === 'text-color') return 'text'
  if (property === 'text-halo-color' || property === 'icon-halo-color') return 'area'
  if (
    property.startsWith('line-') ||
    property.startsWith('icon-') ||
    property.startsWith('circle-')
  )
    return 'line'
  if (property === 'fill-outline-color') return 'line'
  return 'area'
}

/** The lightness `l` (by day) takes at night in `role`. */
function nightLightness(l: number, role: Role): number {
  switch (role) {
    case 'area':
      return Math.max(AREA_FLOOR, NIGHT_LAND - AREA_SPREAD * (DAY_LAND - l))
    case 'line':
      return LINE_BASE + LINE_SCALE * l
    case 'text':
      return 1 - 0.8 * l
  }
}

/** `style` as it should look at night. */
export function darken(style: StyleSpecification): StyleSpecification {
  const layers = style.layers.map((layer) => {
    if (!('paint' in layer) || !layer.paint) return layer
    if (layer.type === 'raster') {
      return { ...layer, paint: { ...layer.paint, 'raster-brightness-max': RELIEF_BRIGHTNESS } }
    }
    const paint: Record<string, unknown> = Object.fromEntries(
      Object.entries(layer.paint).map(([property, value]) => {
        const as = role(property)
        return [property, as ? mapColours(value, as) : value]
      }),
    )
    // Pattern fills are sprite images, light by day, that no colour reaches: dimmed instead.
    if ('fill-pattern' in paint) paint['fill-opacity'] = PATTERN_OPACITY
    return { ...layer, paint }
  })
  return { ...style, layers } as StyleSpecification
}

/** `value` (a colour, or an expression holding colours) with each colour at night. */
function mapColours(value: unknown, as: Role): unknown {
  if (typeof value === 'string') {
    const lab = parse(value)
    if (!lab) return value
    return format({ ...lab, l: nightLightness(lab.l, as) })
  }
  if (Array.isArray(value)) return value.map((item) => mapColours(item, as))
  return value
}

/** A CSS colour as OKLab: `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb[a]()` or `hsl[a]()`. Anything
 * else, such as an expression's operator, isn't a colour. */
export function parse(text: string): Lab | undefined {
  const rgba = parseRgba(text.trim())
  return rgba && toLab(rgba)
}

function parseRgba(text: string): [number, number, number, number] | undefined {
  const hex = /^#([0-9a-f]{3,8})$/i.exec(text)?.[1]
  if (hex) {
    const full = hex.length <= 4 ? [...hex].map((c) => c + c).join('') : hex
    if (full.length !== 6 && full.length !== 8) return undefined
    const [r, g, b, a = 255] = (full.match(/../g) ?? []).map((pair) => Number.parseInt(pair, 16))
    return [r / 255, g / 255, b / 255, a / 255]
  }
  const call = /^(rgba?|hsla?)\(([^)]*)\)$/i.exec(text)
  if (!call) return undefined
  const parts = call[2].split(/[\s,/]+/).filter(Boolean)
  const number = (part: string | undefined, scale: number) =>
    part === undefined
      ? undefined
      : part.endsWith('%')
        ? Number.parseFloat(part) / 100
        : Number.parseFloat(part) / scale
  const alpha = number(parts[3], 1) ?? 1
  if (call[1].toLowerCase().startsWith('rgb')) {
    const [r, g, b] = parts.slice(0, 3).map((part) => number(part, 255) ?? Number.NaN)
    return [r, g, b].some(Number.isNaN) ? undefined : [r, g, b, alpha]
  }
  const [h, s, l] = [Number.parseFloat(parts[0]), number(parts[1], 100), number(parts[2], 100)]
  if (Number.isNaN(h) || s === undefined || l === undefined) return undefined
  // HSL to RGB, as CSS Color 4 defines it.
  const k = (n: number) => (n + h / 30) % 12
  const chroma = s * Math.min(l, 1 - l)
  const channel = (n: number) => l - chroma * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))
  return [channel(0), channel(8), channel(4), alpha]
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const toGamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)

/** sRGB to OKLab (Björn Ottosson's matrices). */
function toLab([r8, g8, b8, alpha]: [number, number, number, number]): Lab {
  const [r, g, b] = [r8, g8, b8].map(toLinear)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    alpha,
  }
}

/** OKLab to sRGB, or undefined outside the sRGB gamut. */
function toRgb({ l: L, a, b }: Lab): [number, number, number] | undefined {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
  return rgb.every((c) => c >= -1e-4 && c <= 1 + 1e-4)
    ? (rgb.map(toGamma) as [number, number, number])
    : undefined
}

/** `lab` as `rgba()`, its chroma reduced until it fits in sRGB, keeping its hue. */
function format(lab: Lab): string {
  let shown = lab
  let rgb = toRgb(shown)
  for (let step = 0; !rgb && step < 40; step++) {
    shown = { ...shown, a: shown.a * 0.9, b: shown.b * 0.9 }
    rgb = toRgb(shown)
  }
  const [r, g, b] = (rgb ?? [lab.l, lab.l, lab.l]).map((c) =>
    Math.round(Math.min(1, Math.max(0, c)) * 255),
  )
  return `rgba(${r},${g},${b},${+lab.alpha.toFixed(3)})`
}
