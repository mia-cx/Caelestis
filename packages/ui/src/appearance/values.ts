import * as m from '@caelestis/i18n/messages'
import { PALETTE_SIZE, TRANSPARENT_INDEX, WPLACE_PALETTE } from '@caelestis/shared'
import {
  type MarkerGeometry,
  type MarkerShape,
  markerSymmetry,
  polygonBox,
  rotationLimit,
} from './marker-shape.js'
import type {
  AppearanceNumberKey,
  AppearancePresetModel,
  AppearanceSliderModel,
  MarkerNumberKey,
} from './model.js'

export * from './marker-shape.js'

/** Every kind of marker Caelestis draws, in the order Appearance lists them (docs/marker-styles.md). */
export const MARKER_KINDS = ['template', 'mismatch', 'target', 'overflow'] as const
export type MarkerKind = (typeof MARKER_KINDS)[number]

export const MARKER_SHAPES: readonly MarkerShape[] = ['polygon', 'star', 'cross', 'sprite']

/**
 * What a length is measured in. An art pixel is one canvas pixel, so a marker measured in them
 * grows as the map zooms in; a screen pixel is one CSS pixel, the same size at any zoom.
 */
export type MarkerUnit = 'art' | 'screen'

/**
 * How one kind of marker looks. Every kind takes the same style; docs/marker-styles.md lists the
 * controls, their order and their ranges.
 *
 * The shape's lengths, its corners and its offset are in `unit`; the outline is in `outlineUnit`.
 * The marker's centre sits on its pixel's centre and turns about it; the offset then moves it along
 * its own turned axes. A template marker is clipped to its own pixel.
 */
export interface MarkerStyle extends MarkerGeometry {
  readonly unit: MarkerUnit
  /**
   * A sprite's image, already greyscale and averaging 50% grey, as a PNG data URL at most
   * `SPRITE_SIZE` pixels on its longest side. Null is the built-in sparkle.
   */
  readonly sprite: string | null
  readonly offsetX: number
  readonly offsetY: number
  readonly opacity: number
  /** A contrast outline below the fill, `outlineThickness` outside the shape's edge. */
  readonly outline: boolean
  readonly outlineUnit: MarkerUnit
  readonly outlineThickness: number
  /**
   * `#rrggbb`. Not a palette colour: a marker must never read as a pixel. The template marker
   * ignores it and draws each pixel in its template colour.
   */
  readonly colour: string
}

/** The longest side a sprite is kept at: an SVG is drawn at it, a larger PNG shrinks to it. */
export const SPRITE_SIZE = 128

/** The appearance field that holds one kind's style. */
export type MarkerField = `${MarkerKind}Marker`

export const markerField = <Kind extends MarkerKind>(kind: Kind): `${Kind}Marker` => `${kind}Marker`

/** How one overlay is drawn: a style per marker kind, and the settings that stay with one kind. */
export interface Appearance {
  readonly templateMarker: MarkerStyle
  readonly mismatchMarker: MarkerStyle
  readonly targetMarker: MarkerStyle
  readonly overflowMarker: MarkerStyle
  /** Palette indices hidden for this overlay specifically. */
  readonly hiddenColours: readonly number[]
  /**
   * Mark every pixel the canvas disagrees with.
   *
   * Only pixels this overlay is actually drawing can disagree: a filtered colour is one the user has
   * said to stop showing, and a transparent pixel isn't part of the template, so neither can be wrong.
   */
  readonly markMismatch: boolean
  /**
   * Count "nothing placed here yet" as a disagreement.
   *
   * Off by default, and separate for a reason: on a template being worked through, everything unbuilt
   * is unpainted, so folding it in marks the entire remainder and buries the handful of pixels that
   * are actually *wrong*. Finding those is the reason this feature exists.
   */
  readonly markUnpainted: boolean
  /**
   * How much of a template may still be unpainted before the above stops applying.
   *
   * A fraction of the pixels the template asserts a colour for. Turning the switch on over a template
   * nobody has started is a marker on every pixel of it, which says nothing; the same switch on a
   * template with eleven pixels left is exactly the map of what is left to do. So the switch means
   * "mark the remainder once there is little enough of it to be a to-do list", and this is where
   * little enough falls.
   */
  readonly unpaintedLimit: number
  /** Mark every overlay pixel that asks for Wplace's currently selected paint colour: the target marker. */
  readonly markSelectedColour: boolean
  /** Mark drafts outside every template or on pixels that are already correct, while painting. */
  readonly markOverflow: boolean
  /**
   * Whether mismatch markers you cannot act on right now are drawn differently from the ones you can.
   *
   * A switch of its own rather than a value that happens to mean "off", so it can be switched off
   * while keeping the fade and colour it uses.
   */
  readonly dimOthers: boolean
  /**
   * How strongly to fade a mismatch marker whose colour is not the one in your hand, 0..1.
   *
   * Only means anything while follow-the-selection is on, which is the state where "could I fix
   * this right now" has an answer.
   */
  readonly otherOpacity: number
  /**
   * A second colour for those same markers, or null to keep one colour throughout.
   *
   * Fading and recolouring are separate switches because they answer differently under load: a fade
   * says "later", a second colour says "not this pass" while staying findable on dense artwork where
   * a faded marker disappears entirely.
   */
  readonly otherColour: string | null
}

/**
 * The most of a template that may be unpainted and still be marked.
 *
 * Not a setting. Past a fifth of a template the marks stop being a to-do list and become the shape
 * of the template redrawn in crosshairs, and every value beyond this one is that with more of it.
 */
export const UNPAINTED_LIMIT_MAX = 0.2

/** A small square in each pixel, in art pixels, as Wplace's small pixel style draws it. */
const TEMPLATE_MARKER: MarkerStyle = {
  shape: 'polygon',
  unit: 'art',
  sides: 4,
  splitSize: false,
  size: 0.6,
  width: 0.6,
  height: 0.6,
  points: 5,
  outerRadius: 0.4,
  innerRadius: 0.2,
  arms: 4,
  length: 0.6,
  thickness: 0.1,
  outerRounding: 0,
  innerRounding: 0,
  sprite: null,
  rotation: 0,
  offsetX: 0,
  offsetY: 0,
  opacity: 0.85,
  outline: true,
  outlineUnit: 'art',
  outlineThickness: 0.05,
  colour: '#ffffff',
}

/** A "+" 12 screen pixels across with 2px arms, the same size at every zoom. */
const POINT_MARKER: MarkerStyle = {
  ...TEMPLATE_MARKER,
  shape: 'cross',
  unit: 'screen',
  size: 12,
  width: 12,
  height: 12,
  outerRadius: 7,
  innerRadius: 3,
  length: 12,
  thickness: 2,
  opacity: 1,
  outline: false,
  outlineUnit: 'screen',
  outlineThickness: 1,
  colour: '#ff00ff',
}

export const DEFAULT_APPEARANCE: Appearance = {
  templateMarker: TEMPLATE_MARKER,
  // Magenta, deliberately not a palette colour: nothing wplace can paint should be mistaken for a
  // marker.
  mismatchMarker: POINT_MARKER,
  // Cyan stays distinct from both mismatch magenta and the paint palette in grayscale by shape and
  // placement, while remaining easy to find against Wplace's pale and dark map regions.
  targetMarker: { ...POINT_MARKER, colour: '#00e5ff' },
  // An "x", so a wasted draft never reads as a "+" asking for paint.
  overflowMarker: { ...POINT_MARKER, rotation: 45, colour: '#ff3b30' },
  hiddenColours: [],
  markMismatch: false,
  markUnpainted: false,
  unpaintedLimit: 0.05,
  markSelectedColour: false,
  markOverflow: true,
  dimOthers: true,
  // Other colours' markers stay at full strength in a second colour, so they read as "not this
  // pass" without disappearing on dense artwork.
  otherOpacity: 1,
  otherColour: '#ffff00',
}

/** One editable value: a setting that stays with one kind, or one control of one kind's style. */
export type AppearanceSetting =
  Exclude<keyof Appearance, MarkerField> | `${MarkerKind}.${keyof MarkerStyle}`

export type AppearanceSettingValue<Setting extends AppearanceSetting> =
  Setting extends `${MarkerKind}.${infer Key extends keyof MarkerStyle}`
    ? MarkerStyle[Key]
    : Setting extends keyof Appearance
      ? Appearance[Setting]
      : never

/** The setting for one control of one kind's style: `template.size`. */
export const markerSetting = <Key extends keyof MarkerStyle>(
  kind: MarkerKind,
  key: Key,
): `${MarkerKind}.${Key}` => `${kind}.${key}`

/** The kind and control a marker setting names, or null for a setting that stays with one kind. */
export const markerSettingOf = (
  setting: AppearanceSetting,
): { readonly kind: MarkerKind; readonly key: keyof MarkerStyle } | null => {
  const [kind, key] = setting.split('.')
  return key === undefined ? null : { kind: kind as MarkerKind, key: key as keyof MarkerStyle }
}

/** The lengths measured in a style's `unit`: the shape's, its corners and its offset. */
export const MARKER_LENGTHS = [
  'size',
  'width',
  'height',
  'length',
  'outerRadius',
  'innerRadius',
  'thickness',
  'outerRounding',
  'innerRounding',
  'offsetX',
  'offsetY',
] as const satisfies readonly MarkerNumberKey[]

/** Every length of a style: the shape's in `unit`, and the outline's in `outlineUnit`. */
export type MarkerLengthKey = (typeof MARKER_LENGTHS)[number] | 'outlineThickness'

/** A number control's range and the step its slider moves in. */
export interface MarkerLimits {
  readonly min: number
  readonly max: number
  readonly step: number
}

type LengthScale = 'size' | 'radius' | 'thickness' | 'rounding' | 'offset' | 'outline'

const limits = (min: number, max: number, step: number): MarkerLimits => ({ min, max, step })

/** Each length's range in art pixels and in screen pixels (docs/marker-styles.md, Units). */
const LENGTH_LIMITS: Record<LengthScale, Record<MarkerUnit, MarkerLimits>> = {
  size: { art: limits(0.05, 2, 0.05), screen: limits(2, 64, 1) },
  radius: { art: limits(0.025, 1, 0.025), screen: limits(1, 32, 0.5) },
  thickness: { art: limits(0.01, 1, 0.01), screen: limits(0.5, 24, 0.5) },
  rounding: { art: limits(0, 1, 0.01), screen: limits(0, 32, 0.5) },
  offset: { art: limits(-1, 1, 0.05), screen: limits(-32, 32, 1) },
  outline: { art: limits(0.01, 0.5, 0.01), screen: limits(0.5, 8, 0.5) },
}

const SCALE_OF: Record<MarkerLengthKey, LengthScale> = {
  size: 'size',
  width: 'size',
  height: 'size',
  length: 'size',
  outerRadius: 'radius',
  innerRadius: 'radius',
  thickness: 'thickness',
  outerRounding: 'rounding',
  innerRounding: 'rounding',
  offsetX: 'offset',
  offsetY: 'offset',
  outlineThickness: 'outline',
}

const isLength = (key: MarkerNumberKey): key is MarkerLengthKey => key in SCALE_OF

/** The unit a length is measured in. */
export const unitOf = (style: MarkerStyle, key: MarkerLengthKey): MarkerUnit =>
  key === 'outlineThickness' ? style.outlineUnit : style.unit

/**
 * The range of one number control of `style`. Lengths depend on their unit, and rotation on the
 * shape's symmetry: it runs from minus to plus half of it.
 */
export const markerLimits = (style: MarkerStyle, key: MarkerNumberKey): MarkerLimits => {
  switch (key) {
    case 'sides':
    case 'points':
      return limits(3, 12, 1)
    case 'arms':
      return limits(2, 8, 1)
    case 'rotation': {
      const turn = rotationLimit(style)
      return limits(-turn, turn, 1)
    }
    case 'opacity':
      return limits(0.05, 1, 0.01)
    default:
      return LENGTH_LIMITS[SCALE_OF[key]][unitOf(style, key)]
  }
}

const clampTo = ({ min, max }: MarkerLimits, value: number): number =>
  Math.min(max, Math.max(min, value))

/**
 * The rotation `next` keeps when its shape or count changes from `previous`: the same place along
 * the slider, so +45° on a square becomes +60° on a triangle.
 */
const keptRotation = (previous: MarkerStyle, next: MarkerStyle): number =>
  clampTo(
    markerLimits(next, 'rotation'),
    Math.round((previous.rotation / markerSymmetry(previous)) * markerSymmetry(next)),
  )

/**
 * `style` with one control changed. A new shape or count keeps the rotation's place along its
 * slider; Size sets width and height too; separating width and height starts them at the
 * polygon's own proportions, so nothing jumps.
 */
export const withMarkerValue = <Key extends keyof MarkerStyle>(
  style: MarkerStyle,
  key: Key,
  value: MarkerStyle[Key],
): MarkerStyle => {
  const next: MarkerStyle = { ...style, [key]: value }
  switch (key) {
    case 'shape':
    case 'sides':
    case 'points':
    case 'arms':
      return { ...next, rotation: keptRotation(style, next) }
    case 'size':
      return { ...next, width: next.size, height: next.size }
    case 'splitSize': {
      if (!next.splitSize) return { ...next, size: Math.max(style.width, style.height) }
      const [width, height] = polygonBox(style.sides)
      const longest = Math.max(width, height)
      return {
        ...next,
        width: (style.size * width) / longest,
        height: (style.size * height) / longest,
      }
    }
    default:
      return next
  }
}

/**
 * `style` measured in another unit, every length that unit covers converted at `screenPerArt`
 * screen pixels per art pixel, so the marker looks the same at that zoom. A length the new unit
 * cannot reach stops at its range.
 */
export const withMarkerUnit = (
  style: MarkerStyle,
  field: 'unit' | 'outlineUnit',
  unit: MarkerUnit,
  screenPerArt: number,
): MarkerStyle => {
  if (style[field] === unit) return style
  const next: MarkerStyle = { ...style, [field]: unit }
  const by = unit === 'art' ? 1 / screenPerArt : screenPerArt
  const keys: readonly MarkerLengthKey[] = field === 'unit' ? MARKER_LENGTHS : ['outlineThickness']
  const converted: Partial<Record<MarkerLengthKey, number>> = {}
  for (const key of keys) converted[key] = clampTo(markerLimits(next, key), style[key] * by)
  return { ...next, ...converted }
}

/**
 * The default `key` resets to on `style`, read in the style's current unit: a length whose unit
 * differs from the default's converts at `screenPerArt`.
 */
export const markerDefault = (
  style: MarkerStyle,
  fallback: MarkerStyle,
  key: MarkerNumberKey,
  screenPerArt: number,
): number => {
  const value = fallback[key]
  const range = markerLimits(style, key)
  if (!isLength(key) || unitOf(style, key) === unitOf(fallback, key)) return clampTo(range, value)
  return clampTo(range, value * (unitOf(style, key) === 'art' ? 1 / screenPerArt : screenPerArt))
}

export const settingValue = <Setting extends AppearanceSetting>(
  appearance: Appearance,
  setting: Setting,
): AppearanceSettingValue<Setting> => {
  const marker = markerSettingOf(setting)
  const value =
    marker === null
      ? appearance[setting as keyof Appearance]
      : appearance[markerField(marker.kind)][marker.key]
  return value as AppearanceSettingValue<Setting>
}

export const withSetting = <Setting extends AppearanceSetting>(
  appearance: Appearance,
  setting: Setting,
  value: AppearanceSettingValue<Setting>,
): Appearance => {
  const marker = markerSettingOf(setting)
  if (marker === null) return { ...appearance, [setting]: value }
  const field = markerField(marker.kind)
  return {
    ...appearance,
    [field]: withMarkerValue(
      appearance[field],
      marker.key,
      value as MarkerStyle[typeof marker.key],
    ),
  }
}

export type PixelStylePresetId = 'small' | 'full' | 'corner' | 'diamond'
export type PixelStyle = Pick<
  MarkerStyle,
  'size' | 'outerRounding' | 'offsetX' | 'offsetY' | 'rotation' | 'opacity'
>

/**
 * Wplace's three pixel-style shortcuts and Caelestis's diamond, expressed through the template
 * marker's controls in art pixels.
 *
 * They are shortcuts rather than modes: choosing one sets the controls and the contrast outline,
 * and moving any control afterward simply leaves the preset. Stamps that leave most of their cell
 * open (small, diamond) get the outline; stamps that cover it (full, corner) need none.
 */
export const PIXEL_STYLE_PRESETS: ReadonlyArray<{
  readonly id: PixelStylePresetId
  readonly label: string
  readonly values: PixelStyle
  readonly outline: boolean
}> = [
  {
    id: 'small',
    get label() {
      return m.appearance_preset_small()
    },
    values: { size: 0.6, outerRounding: 0, offsetX: 0, offsetY: 0, rotation: 0, opacity: 1 },
    outline: true,
  },
  {
    id: 'full',
    get label() {
      return m.appearance_preset_full()
    },
    values: { size: 1, outerRounding: 0, offsetX: 0, offsetY: 0, rotation: 0, opacity: 0.6 },
    outline: false,
  },
  {
    id: 'corner',
    get label() {
      return m.appearance_preset_corner()
    },
    values: { size: 1.5, outerRounding: 0, offsetX: -0.75, offsetY: 0, rotation: 45, opacity: 1 },
    outline: false,
  },
  {
    // Rounded by a quarter of its side, as the first diamond was.
    id: 'diamond',
    get label() {
      return m.appearance_preset_diamond()
    },
    values: { size: 0.45, outerRounding: 0.1125, offsetX: 0, offsetY: 0, rotation: 45, opacity: 1 },
    outline: true,
  },
]

/** The template marker a preset makes of `style`: a square of the preset's values and outline. */
export const withPixelStylePreset = (
  style: MarkerStyle,
  preset: (typeof PIXEL_STYLE_PRESETS)[number],
): MarkerStyle => ({
  ...style,
  ...preset.values,
  shape: 'polygon',
  unit: 'art',
  sides: 4,
  splitSize: false,
  width: preset.values.size,
  height: preset.values.size,
  innerRounding: 0,
  outline: preset.outline,
  outlineUnit: 'art',
  outlineThickness: TEMPLATE_MARKER.outlineThickness,
})

export const pixelStylePresetOf = (style: MarkerStyle): PixelStylePresetId | null => {
  if (style.shape !== 'polygon' || style.sides !== 4 || style.splitSize || style.unit !== 'art')
    return null
  for (const preset of PIXEL_STYLE_PRESETS) {
    if (
      preset.values.size === style.size &&
      preset.values.outerRounding === style.outerRounding &&
      preset.values.offsetX === style.offsetX &&
      preset.values.offsetY === style.offsetY &&
      preset.values.rotation === style.rotation &&
      preset.values.opacity === style.opacity
    ) {
      return preset.id
    }
  }
  return null
}

/** What each marker control is called, in the editor and in a refusal. */
export const MARKER_LABELS: Record<keyof MarkerStyle, () => string> = {
  shape: m.appearance_marker_shape,
  unit: m.appearance_marker_unit,
  sides: m.appearance_marker_sides,
  splitSize: m.appearance_marker_split_size,
  size: m.appearance_marker_size,
  width: m.appearance_marker_width,
  height: m.appearance_marker_height,
  points: m.appearance_marker_points,
  outerRadius: m.appearance_marker_outer_radius,
  innerRadius: m.appearance_marker_inner_radius,
  arms: m.appearance_marker_arms,
  length: m.appearance_marker_length,
  thickness: m.appearance_marker_thickness,
  outerRounding: m.appearance_marker_outer_rounding,
  innerRounding: m.appearance_marker_inner_rounding,
  sprite: m.appearance_marker_sprite,
  rotation: m.appearance_marker_rotation,
  offsetX: m.appearance_marker_offset_x,
  offsetY: m.appearance_marker_offset_y,
  opacity: m.appearance_marker_opacity,
  outline: m.appearance_marker_outline,
  outlineUnit: m.appearance_marker_outline_unit,
  outlineThickness: m.appearance_marker_outline_thickness,
  colour: m.appearance_marker_colour,
}

/** A control's label on `style`: a polygon has only outer corners, so they are just Corners. */
export const markerLabel = (style: MarkerStyle, key: keyof MarkerStyle): string =>
  key === 'outerRounding' && style.shape === 'polygon'
    ? m.appearance_marker_corners()
    : MARKER_LABELS[key]()

/** The number controls of a style's shape section, in order (docs/marker-styles.md). */
export const shapeControls = (style: MarkerStyle): readonly MarkerNumberKey[] => {
  switch (style.shape) {
    case 'polygon':
      return [
        'sides',
        ...(style.splitSize ? (['width', 'height'] as const) : (['size'] as const)),
        'outerRounding',
      ]
    case 'star':
      return ['points', 'outerRadius', 'innerRadius', 'outerRounding', 'innerRounding']
    case 'cross':
      return ['arms', 'length', 'thickness', 'outerRounding', 'innerRounding']
    case 'sprite':
      return ['size']
  }
}

/** Every number control of a style, in the order Appearance lists them. */
export const markerControls = (style: MarkerStyle): readonly MarkerNumberKey[] => [
  ...shapeControls(style),
  'opacity',
  'outlineThickness',
  'rotation',
  'offsetX',
  'offsetY',
]

/** The format a control's value reads in. */
const formatOf = (key: MarkerNumberKey): AppearanceSliderModel['format'] => {
  switch (key) {
    case 'sides':
    case 'points':
    case 'arms':
      return 'count'
    case 'rotation':
      return 'degrees'
    case 'opacity':
      return 'percent'
    default:
      return 'decimal-pixels'
  }
}

/** The settings that stay with the mismatch marker. */
const KIND_SLIDER_LIMITS: Record<
  AppearanceNumberKey,
  MarkerLimits & { readonly label: string; readonly format: AppearanceSliderModel['format'] }
> = {
  unpaintedLimit: {
    get label() {
      return m.appearance_unpainted_limit()
    },
    min: 0,
    max: UNPAINTED_LIMIT_MAX,
    step: 0.005,
    format: 'percent',
  },
  otherOpacity: {
    get label() {
      return m.appearance_other_opacity()
    },
    min: 0.05,
    max: 1,
    step: 0.05,
    format: 'percent',
  },
}

export const kindSliderLabel = (key: AppearanceNumberKey): string => KIND_SLIDER_LIMITS[key].label

/** The switch that turns a kind's markers on, or null for the template marker, which is always on. */
export const MARKER_SWITCHES = {
  template: null,
  mismatch: 'markMismatch',
  target: 'markSelectedColour',
  overflow: 'markOverflow',
} as const satisfies Record<MarkerKind, keyof Appearance | null>

/** Whether a kind's markers are drawn at all, so its controls are live. */
export const markerOn = (kind: MarkerKind, values: Appearance): boolean => {
  const key = MARKER_SWITCHES[kind]
  return key === null || values[key]
}

/** A kind's style and switch put back to `style` and `on`: what its group's reset changes. */
export const markerReset = (
  kind: MarkerKind,
  style: MarkerStyle,
  on: boolean,
): Partial<Appearance> => {
  const key = MARKER_SWITCHES[kind]
  return { [markerField(kind)]: style, ...(key === null ? {} : { [key]: on }) }
}

/** Whether every setting of a kind, its switch included, is at its default. */
export const isMarkerAtDefault = (
  values: Pick<Appearance, MarkerField | 'markMismatch' | 'markSelectedColour' | 'markOverflow'>,
  defaults: typeof values,
  kind: MarkerKind,
): boolean => {
  const style = values[markerField(kind)]
  const fallback = defaults[markerField(kind)]
  const key = MARKER_SWITCHES[kind]
  return (
    (key === null || values[key] === defaults[key]) &&
    (Object.keys(fallback) as (keyof MarkerStyle)[]).every(
      (field) => style[field] === fallback[field],
    )
  )
}

/**
 * The appearance editor's sliders for `values`, resetting to `defaults`. A length whose unit
 * differs from its default's resets to that default converted at `screenPerArt`.
 */
export const appearanceSliders = (
  values: Appearance,
  defaults: Appearance,
  screenPerArt: number,
  disabled = false,
): AppearanceSliderModel[] => [
  ...MARKER_KINDS.flatMap((kind) => {
    const style = values[markerField(kind)]
    const fallback = defaults[markerField(kind)]
    const off = disabled || !markerOn(kind, values)
    return markerControls(style).map(
      (key): AppearanceSliderModel => ({
        kind,
        key,
        label: markerLabel(style, key),
        ...markerLimits(style, key),
        format: formatOf(key),
        value: style[key],
        defaultValue: markerDefault(style, fallback, key, screenPerArt),
        ...(off ||
        (key === 'outlineThickness' && !style.outline) ||
        (key === 'innerRounding' && style.shape === 'cross' && style.arms <= 2)
          ? { disabled: true }
          : {}),
      }),
    )
  }),
  ...(['unpaintedLimit', 'otherOpacity'] as const).map(
    (key): AppearanceSliderModel => ({
      key,
      ...KIND_SLIDER_LIMITS[key],
      value: values[key],
      defaultValue: defaults[key],
      ...(disabled ||
      !values.markMismatch ||
      !(key === 'unpaintedLimit' ? values.markUnpainted : values.dimOthers)
        ? { disabled: true }
        : {}),
    }),
  ),
]

/** Named colour sets an overlay can show at once: all, free, premium, or the painter's own. */
export type ColourPresetId = 'all' | 'free' | 'premium' | 'owned'

export const COLOUR_PRESETS: readonly (readonly [ColourPresetId, () => string])[] = [
  ['all', m.appearance_colours_all],
  ['free', m.appearance_colours_free],
  ['premium', m.appearance_colours_premium],
  ['owned', m.appearance_colours_owned],
]

/**
 * The drawable palette indices a preset names, ascending. `owned` is the painter's premium
 * colours, or null while unknown, when Owned is just the free colours.
 */
export const presetColours = (
  preset: ColourPresetId,
  owned: ReadonlySet<number> | null,
): number[] => {
  const drawable = WPLACE_PALETTE.filter((colour) => colour.index !== TRANSPARENT_INDEX)
  switch (preset) {
    case 'all':
      return drawable.map((colour) => colour.index)
    case 'free':
      return drawable.filter((colour) => colour.kind === 'free').map((colour) => colour.index)
    case 'premium':
      return drawable.filter((colour) => colour.kind === 'premium').map((colour) => colour.index)
    case 'owned':
      return drawable
        .filter((colour) => colour.kind === 'free' || (owned?.has(colour.index) ?? false))
        .map((colour) => colour.index)
  }
}

/** The palette indices a preset hides: every drawable colour it does not name. */
export const hiddenForPreset = (
  preset: ColourPresetId,
  owned: ReadonlySet<number> | null,
): number[] => {
  const visible = new Set(presetColours(preset, owned))
  const hidden: number[] = []
  for (let index = 0; index < PALETTE_SIZE; index++) {
    if (index !== TRANSPARENT_INDEX && !visible.has(index)) hidden.push(index)
  }
  return hidden
}

const sameSet = (leftValues: readonly number[], rightValues: readonly number[]): boolean => {
  const left = new Set(leftValues)
  const right = new Set(rightValues)
  if (left.size !== right.size) return false
  for (const index of left) if (!right.has(index)) return false
  return true
}

/** The preset `hidden` matches, if any. Owned never matches while the owned colours are unknown. */
export const activeColourPreset = (
  hidden: readonly number[],
  owned: ReadonlySet<number> | null,
): ColourPresetId | null => {
  for (const [id] of COLOUR_PRESETS) {
    if (id === 'owned' && owned === null) continue
    if (sameSet(hidden, hiddenForPreset(id, owned))) return id
  }
  return null
}

/** The editor's pixel style and colour preset buttons for `values`. */
export const appearancePresets = (
  values: Appearance,
  owned: ReadonlySet<number> | null,
): { pixelPresets: AppearancePresetModel[]; colourPresets: AppearancePresetModel[] } => {
  const activePixel = pixelStylePresetOf(values.templateMarker)
  const activeColour = activeColourPreset(values.hiddenColours, owned)
  return {
    pixelPresets: PIXEL_STYLE_PRESETS.map(({ id, label }) => ({
      id,
      label,
      active: id === activePixel,
    })),
    colourPresets: COLOUR_PRESETS.map(([id, label]) => ({
      id,
      label: label(),
      active: id === activeColour,
      ...(id === 'owned' && owned === null ? { disabled: true } : {}),
    })),
  }
}
