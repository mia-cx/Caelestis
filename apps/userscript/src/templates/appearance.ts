import { PALETTE_SIZE, TRANSPARENT_INDEX, WPLACE_PALETTE } from '@caelestis/shared'
import {
  type Appearance,
  type AppearanceNumberKey,
  DEFAULT_APPEARANCE,
  MARKER_KINDS,
  type MarkerNumberKey,
  type MarkerShape,
  type MarkerStyle,
  markerField,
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
  markerField,
  markerSetting,
  markerSettingOf,
  PIXEL_STYLE_PRESETS,
  type PixelStylePresetId,
  pixelStylePresetOf,
  settingValue,
  UNPAINTED_LIMIT_MAX,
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

const MARKER_SHAPES: readonly MarkerShape[] = ['polygon', 'cross', 'star']

/**
 * The valid range of every marker control. Stored values are clamped into it; edits must fall in it.
 * Size and offset are in canvas pixels while a style scales with zoom, in CSS pixels otherwise.
 */
const markerRange = (key: MarkerNumberKey, scaleWithZoom: boolean): Range => {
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
    // Wider than its slider: an older 3px cross with 8px arms is 267% of its size, and still has to
    // read back as drawn.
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

const KIND_RANGES: Record<AppearanceNumberKey, Range> = {
  unpaintedLimit: { min: 0, max: UNPAINTED_LIMIT_MAX },
  otherOpacity: { min: 0, max: 1 },
}

const MARKER_NUMBER_KEYS = [
  'sides',
  'points',
  'innerRadius',
  'thickness',
  'width',
  'height',
  'rounding',
  'rotation',
  'offsetX',
  'offsetY',
  'opacity',
  'outlineThickness',
] as const satisfies readonly MarkerNumberKey[]

/** The point-marker ranges before marker styles: sizes and arm widths in whole CSS pixels. */
const FLAT_POINT_SIZE: Range = { min: 3, max: 33 }
const FLAT_POINT_THICKNESS: Range = { min: 1, max: 8 }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** `value` clamped into `range`, or `fallback` (clamped too) when it is not a finite number. */
const clamped = (value: unknown, fallback: number, { min, max }: Range): number =>
  Math.min(
    max,
    Math.max(min, typeof value === 'number' && Number.isFinite(value) ? value : fallback),
  )

/** A stored marker style, made safe to use: every control present, typed, and in range. */
const normaliseStyle = (raw: Record<string, unknown>, fallback: MarkerStyle): MarkerStyle => {
  const scaleWithZoom =
    typeof raw.scaleWithZoom === 'boolean' ? raw.scaleWithZoom : fallback.scaleWithZoom
  const splitSize = typeof raw.splitSize === 'boolean' ? raw.splitSize : fallback.splitSize
  const number = (key: MarkerNumberKey): number =>
    clamped(raw[key], fallback[key], markerRange(key, scaleWithZoom))
  const width = number('width')
  return {
    shape: MARKER_SHAPES.find((shape) => shape === raw.shape) ?? fallback.shape,
    sides: Math.round(number('sides')),
    points: Math.round(number('points')),
    innerRadius: number('innerRadius'),
    thickness: number('thickness'),
    width,
    height: splitSize ? number('height') : width,
    splitSize,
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
 * The template marker of a record from before marker styles, whose stamp lived in flat fields.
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

type Stamp = Pick<MarkerStyle, 'width' | 'rounding' | 'offsetX' | 'offsetY' | 'rotation'>

/** The stamp a pre-deformable `shape`/`anchor` record drew, in today's controls. */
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
      const { width, rounding, offsetX, offsetY, rotation } = DEFAULT_APPEARANCE.templateMarker
      return { width, rounding, offsetX, offsetY, rotation }
    }
  }
}

/**
 * A "+" marker of a record from before marker styles: `markerSize`, `markerThickness` and
 * `markerColour` for mismatches, the same under `selectedMarker` for the target marker. Its arm
 * width was whole CSS pixels; a style keeps it as a fraction of the size.
 */
const flatPointMarker = (
  source: Record<string, unknown>,
  prefix: 'marker' | 'selectedMarker',
  fallback: MarkerStyle,
): Record<string, unknown> => {
  const size = clamped(source[`${prefix}Size`], fallback.width, FLAT_POINT_SIZE)
  const thickness = clamped(
    source[`${prefix}Thickness`],
    fallback.thickness * fallback.width,
    FLAT_POINT_THICKNESS,
  )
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
 * Records written before marker styles keep the stamp and crosses in flat fields; they read back
 * as the same styles, so they draw exactly as they did.
 *
 * Returns null for an appearance that says nothing, so the overlay falls back to the global default
 * rather than to a half-populated object.
 */
export const normaliseAppearance = (raw: unknown): Appearance | null => {
  if (!isRecord(raw)) return null
  const style = (
    field: keyof Pick<
      Appearance,
      'templateMarker' | 'mismatchMarker' | 'targetMarker' | 'overflowMarker'
    >,
    flat: () => Record<string, unknown>,
  ): MarkerStyle => {
    const stored = raw[field]
    return normaliseStyle(isRecord(stored) ? stored : flat(), DEFAULT_APPEARANCE[field])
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
      flatPointMarker(raw, 'marker', DEFAULT_APPEARANCE.mismatchMarker),
    ),
    targetMarker: style('targetMarker', () =>
      flatPointMarker(raw, 'selectedMarker', DEFAULT_APPEARANCE.targetMarker),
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
  const scaleWithZoom = value.scaleWithZoom
  if (typeof scaleWithZoom !== 'boolean') return false
  return (
    MARKER_SHAPES.some((shape) => shape === value.shape) &&
    MARKER_NUMBER_KEYS.every((key) => {
      const field = value[key]
      const { min, max } = markerRange(key, scaleWithZoom)
      return typeof field === 'number' && Number.isFinite(field) && field >= min && field <= max
    }) &&
    typeof value.splitSize === 'boolean' &&
    typeof value.outline === 'boolean' &&
    colour(value.colour) !== null
  )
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
 * Whether this template marker is just the source pixels, untouched.
 *
 * Opacity is excluded on purpose: it is its own uniform at draw time, so it never forces the
 * stamp's distance field.
 */
export const isPlain = (style: MarkerStyle): boolean =>
  style.width >= 1 &&
  style.rounding === 0 &&
  style.offsetX === 0 &&
  style.offsetY === 0 &&
  style.rotation === 0

/**
 * Whether a template pixel of this index should be left unpainted by the overlay.
 *
 * Index 63 is not "transparent" in a template — it is **wildcard**: this pixel may be anything.
 * wplace does let you paint 63, so it is a real colour on their palette, but a template that stored
 * it as a requirement would be demanding the canvas be *erased* there, which is a different and much
 * stronger claim than the one templates make. So the overlay draws nothing over a wildcard, leaving
 * whatever is underneath visible and correct.
 *
 * Progress must read it the same way when it is built: a wildcard matches whatever is already on
 * the canvas and can never be counted wrong.
 */
export const isColourHidden = (appearance: Appearance, index: number): boolean =>
  index === TRANSPARENT_INDEX || appearance.hiddenColours.includes(index)

/**
 * Every index a template can *require*, in palette order.
 *
 * Excludes the wildcard, which is why this is not simply the palette: a wildcard is a statement
 * about not caring, so it is never something to filter, count, or offer a switch for.
 */
export const drawableIndices = (): readonly number[] =>
  Array.from({ length: PALETTE_SIZE }, (_, index) => index).filter(
    (index) => index !== TRANSPARENT_INDEX,
  )
