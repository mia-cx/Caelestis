import { PALETTE_SIZE, TRANSPARENT_INDEX, WPLACE_PALETTE } from '@caelestis/shared'
import {
  type Appearance,
  type AppearanceNumberKey,
  DEFAULT_APPEARANCE,
  MARKER_KINDS,
  MARKER_SHAPES,
  type MarkerField,
  type MarkerNumberKey,
  type MarkerStyle,
  type MarkerUnit,
  markerField,
  markerLimits,
  markerSymmetry,
  rotationLimit,
  SPRITE_SIZE,
  UNPAINTED_LIMIT_MAX,
  withSetting,
} from '@caelestis/ui/elements'

/**
 * How one overlay is stored and read back. The appearance itself, its defaults, presets and
 * slider ranges live in @caelestis/ui (appearance/values.ts), shared with the product site.
 */
export {
  type Appearance,
  type AppearanceSetting,
  type AppearanceSettingValue,
  appearanceSliders,
  DEFAULT_APPEARANCE,
  kindSliderLabel,
  MARKER_KINDS,
  MARKER_LABELS,
  type MarkerKind,
  type MarkerStyle,
  type MarkerUnit,
  markerField,
  markerReset,
  markerSetting,
  markerSettingOf,
  PIXEL_STYLE_PRESETS,
  type PixelStylePresetId,
  pixelStylePresetOf,
  settingValue,
  UNPAINTED_LIMIT_MAX,
  withMarkerUnit,
  withPixelStylePreset,
  withSetting,
} from '@caelestis/ui/elements'

/**
 * The three things a template can have opinions about, separately.
 *
 * With one switch for all of them, wanting a template's own marker colour would mean taking
 * ownership of its shape and its colour filter as well, out of reach of the global sliders.
 * Splitting them lets an overlay follow the defaults for everything it has no opinion about.
 */
export type AppearanceGroup = 'pixels' | 'colours' | 'markers'

export const APPEARANCE_GROUPS: readonly AppearanceGroup[] = ['pixels', 'colours', 'markers']

/** Which fields each group owns, so composing one from two sources is not a list of field names. */
export const GROUP_FIELDS: Record<AppearanceGroup, readonly (keyof Appearance)[]> = {
  pixels: ['templateMarker'],
  colours: ['hiddenColours'],
  markers: [
    'mismatchMarker',
    'targetMarker',
    'overflowMarker',
    'markMismatch',
    'markUnpainted',
    'unpaintedLimit',
    'markSelectedColour',
    'markOverflow',
    'dimOthers',
    'otherOpacity',
    'otherColour',
  ],
}

interface Range {
  readonly min: number
  readonly max: number
}

const KIND_RANGES: Record<AppearanceNumberKey, Range> = {
  unpaintedLimit: { min: 0, max: UNPAINTED_LIMIT_MAX },
  otherOpacity: { min: 0, max: 1 },
}

/** Every number control of a style, in the order they are read: counts before the rotation. */
const MARKER_NUMBER_KEYS = [
  'sides',
  'points',
  'arms',
  'size',
  'width',
  'height',
  'outerRadius',
  'innerRadius',
  'length',
  'thickness',
  'outerRounding',
  'innerRounding',
  'rotation',
  'offsetX',
  'offsetY',
  'opacity',
  'outlineThickness',
] as const satisfies readonly MarkerNumberKey[]

const UNITS: readonly MarkerUnit[] = ['art', 'screen']

/**
 * The largest stored sprite: a 128 × 128 PNG of noise, base64-encoded. Anything bigger was not
 * written by Caelestis.
 */
const MAX_SPRITE_URL = 4 * 1024 * SPRITE_SIZE

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** `value` clamped into `range`, or `fallback` (clamped too) when it is not a finite number. */
const clamped = (value: unknown, fallback: number, { min, max }: Range): number =>
  Math.min(
    max,
    Math.max(min, typeof value === 'number' && Number.isFinite(value) ? value : fallback),
  )

/** A stored sprite, or null for the built-in sparkle. */
const sprite = (raw: unknown): string | null =>
  typeof raw === 'string' &&
  raw.startsWith('data:image/png;base64,') &&
  raw.length <= MAX_SPRITE_URL
    ? raw
    : null

const unit = (raw: unknown, fallback: MarkerUnit): MarkerUnit =>
  UNITS.find((one) => one === raw) ?? fallback

/** A stored marker style, made safe to use: every control present, typed, and in range. */
const normaliseStyle = (raw: Record<string, unknown>, fallback: MarkerStyle): MarkerStyle => {
  // The units, shape and counts first: every other range depends on them.
  let style: MarkerStyle = {
    ...fallback,
    shape: MARKER_SHAPES.find((shape) => shape === raw.shape) ?? fallback.shape,
    unit: unit(raw.unit, fallback.unit),
    outlineUnit: unit(raw.outlineUnit, fallback.outlineUnit),
    splitSize: typeof raw.splitSize === 'boolean' ? raw.splitSize : fallback.splitSize,
    sprite: raw.sprite === undefined ? fallback.sprite : sprite(raw.sprite),
    outline: typeof raw.outline === 'boolean' ? raw.outline : fallback.outline,
    colour: colour(raw.colour) ?? fallback.colour,
  }
  for (const key of MARKER_NUMBER_KEYS) {
    const value = clamped(raw[key], fallback[key], markerLimits(style, key))
    const whole = key === 'sides' || key === 'points' || key === 'arms' || key === 'rotation'
    style = { ...style, [key]: whole ? Math.round(value) : value }
  }
  return style.splitSize ? style : { ...style, width: style.size, height: style.size }
}

/**
 * The first marker style model, from before units and per-shape lengths: lengths in canvas pixels
 * while `scaleWithZoom` was on and CSS pixels while it was off, a cross's arm width and a star's
 * inner radius as fractions of the size, rounding as a fraction of half the shape, and an outline
 * scale an eighth of which was its width in canvas pixels.
 */
interface FirstStyle {
  readonly shape: 'polygon' | 'cross' | 'star'
  readonly sides: number
  readonly points: number
  readonly innerRadius: number
  readonly thickness: number
  readonly width: number
  readonly height: number
  readonly splitSize: boolean
  readonly rounding: number
  readonly rotation: number
  readonly offsetX: number
  readonly offsetY: number
  readonly opacity: number
  readonly scaleWithZoom: boolean
  readonly outline: boolean
  readonly outlineThickness: number
  readonly colour: string
}

type FirstNumberKey = {
  [Key in keyof FirstStyle]: FirstStyle[Key] extends number ? Key : never
}[keyof FirstStyle]

const FIRST_POINT: FirstStyle = {
  shape: 'cross',
  sides: 4,
  points: 5,
  innerRadius: 0.5,
  thickness: 2 / 12,
  width: 12,
  height: 12,
  splitSize: false,
  rounding: 0,
  rotation: 0,
  offsetX: 0,
  offsetY: 0,
  opacity: 1,
  scaleWithZoom: false,
  outline: false,
  outlineThickness: 0.4,
  colour: '#ff00ff',
}

/** The first model's defaults, which a record of it falls back to for anything it lacks. */
const FIRST_DEFAULTS: Record<MarkerField, FirstStyle> = {
  templateMarker: {
    ...FIRST_POINT,
    shape: 'polygon',
    thickness: 0.2,
    width: 0.6,
    height: 0.6,
    opacity: 0.85,
    scaleWithZoom: true,
    outline: true,
    colour: '#ffffff',
  },
  mismatchMarker: FIRST_POINT,
  targetMarker: { ...FIRST_POINT, colour: '#00e5ff' },
  overflowMarker: { ...FIRST_POINT, rotation: 45, colour: '#ff3b30' },
}

const FIRST_SHAPES: readonly FirstStyle['shape'][] = ['polygon', 'cross', 'star']

/** The first model's ranges, which its stored values are clamped into before converting. */
const firstRange = (key: FirstNumberKey, scaleWithZoom: boolean): Range => {
  switch (key) {
    case 'width':
    case 'height':
      return scaleWithZoom ? { min: 0.05, max: 2 } : { min: 1, max: 64 }
    case 'offsetX':
    case 'offsetY':
      return scaleWithZoom ? { min: -1, max: 1 } : { min: -32, max: 32 }
    case 'sides':
      return { min: 3, max: 12 }
    case 'points':
      return { min: 4, max: 12 }
    case 'innerRadius':
      return { min: 0.1, max: 0.9 }
    // An older 3px cross with 8px arms is 267% of its size, and still has to read back as drawn.
    case 'thickness':
      return { min: 0.01, max: 3 }
    case 'rounding':
      return { min: 0, max: 1 }
    case 'rotation':
      return { min: 0, max: 360 }
    case 'opacity':
      return { min: 0.05, max: 1 }
    case 'outlineThickness':
      return { min: 0.25, max: 2 }
  }
}

/** A stored first-model style, every field present and in its old range. */
const readFirstStyle = (raw: Record<string, unknown>, fallback: FirstStyle): FirstStyle => {
  const scaleWithZoom =
    typeof raw.scaleWithZoom === 'boolean' ? raw.scaleWithZoom : fallback.scaleWithZoom
  const number = (key: FirstNumberKey): number =>
    clamped(raw[key], fallback[key], firstRange(key, scaleWithZoom))
  return {
    shape: FIRST_SHAPES.find((shape) => shape === raw.shape) ?? fallback.shape,
    sides: Math.round(number('sides')),
    points: Math.round(number('points')),
    innerRadius: number('innerRadius'),
    thickness: number('thickness'),
    width: number('width'),
    height: number('height'),
    splitSize: typeof raw.splitSize === 'boolean' ? raw.splitSize : fallback.splitSize,
    rounding: number('rounding'),
    rotation: number('rotation'),
    offsetX: number('offsetX'),
    offsetY: number('offsetY'),
    opacity: number('opacity'),
    scaleWithZoom,
    outline: typeof raw.outline === 'boolean' ? raw.outline : fallback.outline,
    outlineThickness: number('outlineThickness'),
    colour: colour(raw.colour) ?? fallback.colour,
  }
}

/**
 * The same look as a first-model style, in today's controls.
 *
 * The first model's renderer drew a rounded square for the template marker and a "+" for the
 * others, so its lengths map onto those shapes: the square's size and corner radius, the cross's
 * length and arm width. A cross whose arms were wider than it was long drew a filled square, which
 * is what a cross whose thickness equals its length draws. A rotation the shape repeats within
 * folds back into its range, and the offset turns with it, so the marker stays where it was.
 */
const fromFirstStyle = (first: FirstStyle, fallback: MarkerStyle): MarkerStyle => {
  const unit: MarkerUnit = first.scaleWithZoom ? 'art' : 'screen'
  const shaped = {
    ...fallback,
    shape: first.shape,
    sides: first.sides,
    arms: 4,
    points: first.points,
  }
  const symmetry = markerSymmetry(shaped)
  const turn = rotationLimit(shaped)
  const rotation =
    first.rotation > turn
      ? first.rotation - symmetry * Math.round(first.rotation / symmetry)
      : first.rotation
  const folded = ((first.rotation - rotation) * Math.PI) / 180
  const cos = Math.cos(folded)
  const sin = Math.sin(folded)
  const rounding = (first.rounding * first.width) / 2
  // Only the drawn shape's lengths: the others keep their defaults for whenever it changes.
  const lengths = {
    polygon: {
      splitSize: first.splitSize,
      size: first.width,
      width: first.width,
      height: first.height,
      outerRounding: rounding,
    },
    cross: { length: first.width, thickness: Math.min(first.thickness * first.width, first.width) },
    star: {
      outerRadius: first.width / 2,
      innerRadius: (first.innerRadius * first.width) / 2,
      outerRounding: rounding,
    },
  }[first.shape]
  return normaliseStyle(
    {
      ...shaped,
      unit,
      ...lengths,
      rotation,
      offsetX: first.offsetX * cos - first.offsetY * sin,
      offsetY: first.offsetX * sin + first.offsetY * cos,
      opacity: first.opacity,
      outline: first.outline,
      // Only a marker in canvas pixels ever drew its outline, at an eighth of the stored scale.
      ...(unit === 'art'
        ? { outlineUnit: 'art', outlineThickness: first.outlineThickness / 8 }
        : {}),
      colour: first.colour,
    },
    fallback,
  )
}

/**
 * The template marker of a record from before marker styles, whose stamp lived in flat fields, in
 * the first model's controls.
 *
 * A record from before the deformable pixel carries `shape`, and its `size` was ignored whenever
 * that shape was `full`, which is what every template got by default. Reading those numbers now
 * would draw every upgraded overlay at a third of its size, so a legacy record keeps its position
 * and opacity and takes the current defaults for the stamp the old model never used.
 */
const flatTemplateMarker = (source: Record<string, unknown>): Record<string, unknown> => {
  const stamp = 'shape' in source ? legacyStamp(source) : null
  const width = stamp?.width ?? source.size
  return {
    width,
    height: width,
    rounding: stamp?.rounding ?? source.radius,
    offsetX: stamp?.offsetX ?? source.translateX,
    offsetY: stamp?.offsetY ?? source.translateY,
    rotation: stamp?.rotation ?? source.rotation,
    opacity: source.opacity,
    // The outline shipped enabled before it became configurable, so a record without the field
    // keeps it rather than silently opting upgraded users out.
    outline: source.contrastOutline !== false,
    outlineThickness: source.contrastOutlineSize,
  }
}

type Stamp = Pick<FirstStyle, 'width' | 'rounding' | 'offsetX' | 'offsetY' | 'rotation'>

/** The stamp a pre-deformable `shape`/`anchor` record drew, in the first model's controls. */
const legacyStamp = (source: Record<string, unknown>): Stamp => {
  const size = clamped(source.size, 1 / 3, { min: 0.05, max: 1 })
  const anchor =
    typeof source.anchor === 'string' &&
    ['tl', 't', 'tr', 'l', 'c', 'r', 'bl', 'b', 'br'].includes(source.anchor)
      ? source.anchor
      : 'c'
  const free = 1 - size
  const centre = {
    x: anchor.includes('l') ? -free / 2 : anchor.includes('r') ? free / 2 : 0,
    y: anchor.startsWith('t') ? -free / 2 : anchor.startsWith('b') ? free / 2 : 0,
  }
  switch (source.shape) {
    case 'square':
    case 'circle':
      return {
        width: size,
        rounding: source.shape === 'circle' ? 1 : 0,
        offsetX: centre.x,
        offsetY: centre.y,
        rotation: 0,
      }
    case 'triangle':
      // The old right triangle is one quadrant of a diamond centred on its right-angle corner.
      // Translation happens before rotation in the new model, so rotate that corner back into the
      // stamp's axes before storing it. Top-left (the old wplace preset) is an exact match; other
      // anchors retain its scale and placement as closely as this model can.
      return {
        width: Math.min(2, size * Math.SQRT2),
        rounding: 0,
        offsetX: (centre.x + centre.y - size) / Math.SQRT2,
        offsetY: (-centre.x + centre.y) / Math.SQRT2,
        rotation: 45,
      }
    default: {
      const { width, rounding, offsetX, offsetY, rotation } = FIRST_DEFAULTS.templateMarker
      return { width, rounding, offsetX, offsetY, rotation }
    }
  }
}

/**
 * A "+" marker of a record from before marker styles, in the first model's controls:
 * `markerSize`, `markerThickness` and `markerColour` for mismatches, the same under
 * `selectedMarker` for the target marker. Its arm width was whole CSS pixels.
 */
const flatPointMarker = (
  source: Record<string, unknown>,
  prefix: 'marker' | 'selectedMarker',
  fallback: FirstStyle,
): Record<string, unknown> => {
  const size = clamped(source[`${prefix}Size`], fallback.width, { min: 3, max: 33 })
  const thickness = clamped(source[`${prefix}Thickness`], fallback.thickness * fallback.width, {
    min: 1,
    max: 8,
  })
  return {
    width: size,
    height: size,
    thickness: thickness / size,
    colour: source[`${prefix}Colour`],
  }
}

/**
 * A stored appearance, made safe to use.
 *
 * Anything persisted before a field existed simply lacks it, and `undefined` propagates straight
 * through the arithmetic into `NaN`, which reads back as `NaN%` in the UI and silently poisons
 * every transform in the renderer. Numbers are also clamped, because a stored value from an older
 * range is worse than no value at all.
 *
 * Three generations of record read back with the same look: flat fields from before marker
 * styles, the first marker style model (`scaleWithZoom`, lengths as fractions), and today's
 * (`unit`, lengths in pixels).
 *
 * Returns null for an appearance that says nothing, so the overlay falls back to the global default
 * rather than to a half-populated object.
 */
export const normaliseAppearance = (raw: unknown): Appearance | null => {
  if (!isRecord(raw)) return null
  const style = (field: MarkerField, flat: () => Record<string, unknown>): MarkerStyle => {
    const stored = raw[field]
    const fallback = DEFAULT_APPEARANCE[field]
    if (isRecord(stored) && 'unit' in stored) return normaliseStyle(stored, fallback)
    const first = readFirstStyle(isRecord(stored) ? stored : flat(), FIRST_DEFAULTS[field])
    return fromFirstStyle(first, fallback)
  }
  const number = (key: AppearanceNumberKey): number =>
    clamped(raw[key], DEFAULT_APPEARANCE[key], KIND_RANGES[key])
  const hidden = Array.isArray(raw.hiddenColours)
    ? [
        ...new Set(
          raw.hiddenColours.filter(
            (index): index is number =>
              Number.isSafeInteger(index) && index >= 0 && index < PALETTE_SIZE,
          ),
        ),
      ].slice(0, PALETTE_SIZE)
    : []
  return {
    templateMarker: style('templateMarker', () => flatTemplateMarker(raw)),
    mismatchMarker: style('mismatchMarker', () =>
      flatPointMarker(raw, 'marker', FIRST_DEFAULTS.mismatchMarker),
    ),
    targetMarker: style('targetMarker', () =>
      flatPointMarker(raw, 'selectedMarker', FIRST_DEFAULTS.targetMarker),
    ),
    overflowMarker: style('overflowMarker', () => ({})),
    hiddenColours: hidden,
    // A stored `onlySelectedColour` is dropped: the mode is one switch for the whole view, so there
    // is nothing per-overlay for it to mean.
    markMismatch: raw.markMismatch === true,
    markUnpainted: raw.markUnpainted === true,
    unpaintedLimit: number('unpaintedLimit'),
    markSelectedColour: raw.markSelectedColour === true,
    markOverflow: raw.markOverflow !== false,
    // Absent on anything stored before the switch existed, where the behaviour was always on.
    dimOthers: raw.dimOthers !== false,
    otherOpacity: number('otherOpacity'),
    otherColour: colour(raw.otherColour),
  }
}

/** Whether every control of a style is present, typed and in range. */
const isValidStyle = (value: unknown): boolean => {
  if (!isRecord(value)) return false
  if (
    !MARKER_SHAPES.some((shape) => shape === value.shape) ||
    !UNITS.some((one) => one === value.unit) ||
    !UNITS.some((one) => one === value.outlineUnit) ||
    typeof value.splitSize !== 'boolean' ||
    typeof value.outline !== 'boolean' ||
    colour(value.colour) === null ||
    (value.sprite !== null && sprite(value.sprite) === null)
  )
    return false
  const style = value as unknown as MarkerStyle
  return MARKER_NUMBER_KEYS.every((key) => {
    const field = value[key]
    const { min, max } = markerLimits(style, key)
    return typeof field === 'number' && Number.isFinite(field) && field >= min && field <= max
  })
}

/** Whether an edited appearance's marker styles and colour filter are all valid, so it may be saved. */
export const isValidAppearance = (value: unknown): value is Appearance => {
  if (!isRecord(value)) return false
  const { hiddenColours } = value
  return (
    MARKER_KINDS.every((kind) => isValidStyle(value[markerField(kind)])) &&
    Array.isArray(hiddenColours) &&
    hiddenColours.length <= WPLACE_PALETTE.length &&
    hiddenColours.every(
      (index) => Number.isSafeInteger(index) && index >= 0 && index < WPLACE_PALETTE.length,
    ) &&
    new Set(hiddenColours).size === hiddenColours.length
  )
}

/** Appearance groups an old stored overlay had changed away from its old defaults. */
export const legacyAppearanceGroups = (raw: unknown): readonly AppearanceGroup[] => {
  if (!isRecord(raw)) return []
  if (!('shape' in raw)) return APPEARANCE_GROUPS
  const groups: AppearanceGroup[] = []
  if (
    raw.shape !== 'full' ||
    (raw.size !== undefined && raw.size !== 1 / 3) ||
    (raw.anchor !== undefined && raw.anchor !== 'c') ||
    (raw.opacity !== undefined && raw.opacity !== 1)
  ) {
    groups.push('pixels')
  }
  if (Array.isArray(raw.hiddenColours) && raw.hiddenColours.length > 0) groups.push('colours')
  return groups
}

/** `appearance` with its template marker drawn at `opacity`, as Wplace's own opacity sets it. */
export const withTemplateOpacity = (appearance: Appearance, opacity: number): Appearance =>
  withSetting(appearance, 'template.opacity', opacity)

/**
 * The template studio's draft as its preview draws it: every pixel a full square at `opacity`,
 * every colour shown and no markers, whatever the overlay appearance says.
 */
export const studioPreviewAppearance = (opacity: number): Appearance => ({
  ...DEFAULT_APPEARANCE,
  templateMarker: {
    ...DEFAULT_APPEARANCE.templateMarker,
    shape: 'polygon',
    sides: 4,
    unit: 'art',
    splitSize: false,
    size: 1,
    width: 1,
    height: 1,
    outerRounding: 0,
    innerRounding: 0,
    rotation: 0,
    offsetX: 0,
    offsetY: 0,
    outline: false,
    opacity,
  },
  hiddenColours: [],
  markMismatch: false,
  markUnpainted: false,
  markSelectedColour: false,
  markOverflow: false,
})

/** A stored colour, or null. Anything that is not `#rrggbb` is not a colour we wrote. */
const colour = (raw: unknown): string | null =>
  typeof raw === 'string' && /^#[0-9a-f]{6}$/i.test(raw) ? raw.toLowerCase() : null

/** `#rrggbb` as the 0..1 triple the shaders want. */
export const toRgbUnit = (hex: string): [number, number, number] => [
  Number.parseInt(hex.slice(1, 3), 16) / 255,
  Number.parseInt(hex.slice(3, 5), 16) / 255,
  Number.parseInt(hex.slice(5, 7), 16) / 255,
]

/**
 * Whether this template marker is just the source pixels, untouched: a square in art pixels
 * covering its whole pixel, centred and unturned.
 *
 * Opacity is excluded on purpose: it is its own uniform at draw time, so it never forces the
 * stamp's shape.
 */
export const isPlain = (style: MarkerStyle): boolean =>
  style.shape === 'polygon' &&
  style.sides === 4 &&
  style.unit === 'art' &&
  (style.splitSize ? Math.min(style.width, style.height) : style.size) >= 1 &&
  style.outerRounding === 0 &&
  style.offsetX === 0 &&
  style.offsetY === 0 &&
  style.rotation === 0

/**
 * Whether a template pixel of this index should be left unpainted by the overlay.
 *
 * A transparent pixel (index 63) is not part of the template. Wplace does let you paint 63, so it
 * is a real colour on their palette, but a template's transparent pixel never asks the canvas to be
 * erased. So the overlay draws nothing there, and progress never counts it.
 */
export const isColourHidden = (appearance: Appearance, index: number): boolean =>
  index === TRANSPARENT_INDEX || appearance.hiddenColours.includes(index)

/**
 * Every index a template can *require*, in palette order.
 *
 * Excludes transparent, which is why this is not simply the palette: a transparent pixel is not
 * part of the template, so it is never something to filter, count, or offer a switch for.
 */
export const drawableIndices = (): readonly number[] =>
  Array.from({ length: PALETTE_SIZE }, (_, index) => index).filter(
    (index) => index !== TRANSPARENT_INDEX,
  )
