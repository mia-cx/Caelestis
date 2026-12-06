import { PALETTE_SIZE, TRANSPARENT_INDEX, WPLACE_PALETTE } from '@caelestis/shared'
import type {
  AppearanceNumberKey,
  AppearancePresetModel,
  AppearanceSliderModel,
  MarkerNumberKey,
} from './model.js'

/** Every kind of marker Caelestis draws, in the order Appearance lists them (docs/marker-styles.md). */
export const MARKER_KINDS = ['template', 'mismatch', 'target', 'overflow'] as const
export type MarkerKind = (typeof MARKER_KINDS)[number]

export type MarkerShape = 'polygon' | 'cross' | 'star'

/**
 * How one kind of marker looks. Every kind takes the same style; docs/marker-styles.md lists the
 * controls and their order.
 *
 * Lengths are in canvas pixels while `scaleWithZoom` is on, so the marker grows as the map zooms
 * in, and in CSS pixels while it is off, so it stays one size at any zoom.
 *
 * The template marker deforms a square per pixel: offset, then rotate, both about the cell's
 * centre, so rotating an offset stamp swings it around rather than sliding it sideways. Each stamp
 * is clipped to its own cell, so a stamp past 100% is *cropped* rather than drawn larger, and the
 * crop is the shape: a square turned 45° only reaches the corners past √2, and 200% covers the cell
 * from any angle, which is what makes clean half-cell triangles and corner wedges reachable.
 */
export interface MarkerStyle {
  readonly shape: MarkerShape
  /** Polygon corners, 3..12. */
  readonly sides: number
  /** Star points, 4..12. */
  readonly points: number
  /** A star's inner radius as a fraction of its outer one. */
  readonly innerRadius: number
  /** A cross's arm width as a fraction of its size, so it keeps its weight as the size changes. */
  readonly thickness: number
  readonly width: number
  /** Equal to `width` unless `splitSize` is on. */
  readonly height: number
  readonly splitSize: boolean
  /** Corner rounding as a fraction of half the shape: 0 is sharp, 1 is fully round. */
  readonly rounding: number
  /** Degrees. 45 turns a square into a diamond. */
  readonly rotation: number
  /** Applied before rotation, in the same unit as the size. */
  readonly offsetX: number
  readonly offsetY: number
  readonly opacity: number
  readonly scaleWithZoom: boolean
  /** A contrasting silhouette below Wplace's painted art. */
  readonly outline: boolean
  /** Outline scale, mapped to a fraction of each canvas pixel. */
  readonly outlineThickness: number
  /**
   * `#rrggbb`. Not a palette colour: a marker must never read as a pixel. The template marker
   * ignores it and draws each pixel in its template colour.
   */
  readonly colour: string
}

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
   * said to stop showing, and the wildcard index asserts no colour at all, so neither can be wrong.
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

/** A "+" 12 CSS pixels across with 2px arms, the same size at every zoom. */
const POINT_MARKER: MarkerStyle = {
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

export const DEFAULT_APPEARANCE: Appearance = {
  templateMarker: {
    ...POINT_MARKER,
    shape: 'polygon',
    thickness: 0.2,
    width: 0.6,
    height: 0.6,
    opacity: 0.85,
    scaleWithZoom: true,
    outline: true,
    colour: '#ffffff',
  },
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
  | Exclude<keyof Appearance, MarkerField>
  | `${MarkerKind}.${keyof MarkerStyle}`

export type AppearanceSettingValue<Setting extends AppearanceSetting> =
  Setting extends `${MarkerKind}.${infer Key extends keyof MarkerStyle}`
    ? MarkerStyle[Key]
    : Setting extends keyof Appearance
      ? Appearance[Setting]
      : never

/** The setting for one control of one kind's style: `template.width`. */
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

/** `style` with one control changed. An unsplit size keeps its height equal to its width. */
export const withMarkerValue = <Key extends keyof MarkerStyle>(
  style: MarkerStyle,
  key: Key,
  value: MarkerStyle[Key],
): MarkerStyle => {
  const next = { ...style, [key]: value }
  return next.splitSize ? next : { ...next, height: next.width }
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
  'width' | 'rounding' | 'offsetX' | 'offsetY' | 'rotation' | 'opacity'
>

/**
 * Wplace's three pixel-style shortcuts and Caelestis's diamond, expressed through the template
 * marker's controls.
 *
 * They are shortcuts rather than modes: choosing one fills the sliders and sets the contrast
 * outline, and moving any slider afterward simply leaves the preset. Stamps that leave most of
 * their cell open (small, diamond) get the outline; stamps that cover it (full, corner) need none.
 */
export const PIXEL_STYLE_PRESETS: ReadonlyArray<{
  readonly id: PixelStylePresetId
  readonly label: string
  readonly values: PixelStyle
  readonly outline: boolean
}> = [
  {
    id: 'small',
    label: 'Small pixel',
    values: { width: 0.6, rounding: 0, offsetX: 0, offsetY: 0, rotation: 0, opacity: 1 },
    outline: true,
  },
  {
    id: 'full',
    label: 'Full pixel',
    values: { width: 1, rounding: 0, offsetX: 0, offsetY: 0, rotation: 0, opacity: 0.6 },
    outline: false,
  },
  {
    id: 'corner',
    label: 'Corner',
    values: { width: 1.5, rounding: 0, offsetX: -0.75, offsetY: 0, rotation: 45, opacity: 1 },
    outline: false,
  },
  {
    id: 'diamond',
    label: 'Diamond',
    values: { width: 0.45, rounding: 0.5, offsetX: 0, offsetY: 0, rotation: 45, opacity: 1 },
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
  sides: 4,
  height: preset.values.width,
  splitSize: false,
  scaleWithZoom: true,
  outline: preset.outline,
})

export const pixelStylePresetOf = (style: MarkerStyle): PixelStylePresetId | null => {
  if (style.shape !== 'polygon' || style.sides !== 4 || style.splitSize || !style.scaleWithZoom)
    return null
  for (const preset of PIXEL_STYLE_PRESETS) {
    if (
      preset.values.width === style.width &&
      preset.values.rounding === style.rounding &&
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
export const MARKER_LABELS: Record<keyof MarkerStyle, string> = {
  shape: 'Shape',
  sides: 'Sides',
  points: 'Points',
  innerRadius: 'Inner radius',
  thickness: 'Thickness',
  width: 'Size',
  height: 'Height',
  splitSize: 'Split size',
  rounding: 'Rounding',
  rotation: 'Rotation',
  offsetX: 'Offset X',
  offsetY: 'Offset Y',
  opacity: 'Opacity',
  scaleWithZoom: 'Scale with zoom',
  outline: 'Contrast outline',
  outlineThickness: 'Outline thickness',
  colour: 'Colour',
}

type SliderLimits = Pick<AppearanceSliderModel, 'min' | 'max' | 'step' | 'format'>

/** Size and offset read in canvas pixels while a style scales with zoom, in CSS pixels otherwise. */
const sizeLimits = ({ scaleWithZoom }: MarkerStyle): SliderLimits =>
  scaleWithZoom
    ? { min: 0.1, max: 2, step: 0.05, format: 'percent' }
    : { min: 3, max: 33, step: 1, format: 'pixels' }

// A full cell each way, not half. Half only reaches the cell's edge, which with an oversized stamp
// is nowhere near the end of the useful range: sliding a 200% stamp a whole cell is what leaves a
// thin band or clears the cell entirely, and both are shapes worth having.
const offsetLimits = ({ scaleWithZoom }: MarkerStyle): SliderLimits =>
  scaleWithZoom
    ? { min: -1, max: 1, step: 0.05, format: 'percent' }
    : { min: -16, max: 16, step: 1, format: 'pixels' }

const MARKER_SLIDER_LIMITS: Record<MarkerNumberKey, (style: MarkerStyle) => SliderLimits> = {
  width: sizeLimits,
  height: sizeLimits,
  offsetX: offsetLimits,
  offsetY: offsetLimits,
  sides: () => ({ min: 3, max: 12, step: 1, format: 'count' }),
  points: () => ({ min: 4, max: 12, step: 1, format: 'count' }),
  innerRadius: () => ({ min: 0.1, max: 0.9, step: 0.05, format: 'percent' }),
  thickness: () => ({ min: 0.05, max: 1, step: 0.01, format: 'percent' }),
  rounding: () => ({ min: 0, max: 1, step: 0.05, format: 'percent' }),
  rotation: () => ({ min: 0, max: 90, step: 1, format: 'degrees' }),
  opacity: () => ({ min: 0.05, max: 1, step: 0.05, format: 'percent' }),
  outlineThickness: () => ({ min: 0.25, max: 2, step: 0.05, format: 'decimal-pixels' }),
}

/**
 * The controls each kind's renderer draws today, so the editor never offers one that does nothing.
 * Shapes, split size and scale with zoom join when one shape renderer draws every kind.
 */
export const MARKER_SLIDERS: Record<MarkerKind, readonly MarkerNumberKey[]> = {
  template: ['width', 'rounding', 'rotation', 'offsetX', 'offsetY', 'opacity', 'outlineThickness'],
  mismatch: ['width', 'thickness'],
  target: ['width', 'thickness'],
  overflow: [],
}

/** The settings that stay with the mismatch marker. */
const KIND_SLIDER_LIMITS: Record<AppearanceNumberKey, SliderLimits & { readonly label: string }> = {
  unpaintedLimit: {
    label: 'Only under',
    min: 0,
    max: UNPAINTED_LIMIT_MAX,
    step: 0.005,
    format: 'percent',
  },
  otherOpacity: { label: 'Faded to', min: 0.05, max: 1, step: 0.05, format: 'percent' },
}

export const kindSliderLabel = (key: AppearanceNumberKey): string => KIND_SLIDER_LIMITS[key].label

/** Whether a kind's markers are drawn at all, so its controls are live. */
const markerOn = (kind: MarkerKind, values: Appearance): boolean => {
  switch (kind) {
    case 'template':
      return true
    case 'mismatch':
      return values.markMismatch
    case 'target':
      return values.markSelectedColour
    case 'overflow':
      return values.markOverflow
  }
}

/** The appearance editor's sliders for `values`, resetting to `defaults`. */
export const appearanceSliders = (
  values: Appearance,
  defaults: Appearance,
  disabled = false,
): AppearanceSliderModel[] => [
  ...MARKER_KINDS.flatMap((kind) => {
    const style = values[markerField(kind)]
    const fallback = defaults[markerField(kind)]
    const off = disabled || !markerOn(kind, values)
    return MARKER_SLIDERS[kind].map(
      (key): AppearanceSliderModel => ({
        kind,
        key,
        label: MARKER_LABELS[key],
        ...MARKER_SLIDER_LIMITS[key](style),
        value: style[key],
        defaultValue: fallback[key],
        ...(off || (key === 'outlineThickness' && !style.outline) ? { disabled: true } : {}),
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

export const COLOUR_PRESETS: readonly (readonly [ColourPresetId, string])[] = [
  ['all', 'All'],
  ['free', 'Free'],
  ['premium', 'Premium'],
  ['owned', 'Owned'],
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
      label,
      active: id === activeColour,
      ...(id === 'owned' && owned === null ? { disabled: true } : {}),
    })),
  }
}
