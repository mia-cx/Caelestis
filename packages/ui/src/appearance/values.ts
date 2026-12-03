import { PALETTE_SIZE, TRANSPARENT_INDEX, WPLACE_PALETTE } from '@caelestis/shared'
import type { AppearanceNumberKey, AppearancePresetModel, AppearanceSliderModel } from './model.js'

/**
 * How one overlay is drawn.
 *
 * Every pixel is a square, and the controls deform it. There is no shape *mode*, because a mode list
 * is just a handful of frozen points in this space with worse names — "Dot" is a full-radius stamp
 * at a small size, and "Corner" is a rotated stamp translated into a corner and clipped.
 *
 * Each stamp is clipped to its own cell, so translating or rotating past the edge cuts the stamp off
 * rather than bleeding into the neighbouring pixel. That clipping is what makes partial corners and
 * wedges reachable at all.
 *
 * Order matters: **translate, then rotate**, both about the cell's centre. The offset is therefore
 * measured along the stamp's own axes, so rotating a translated stamp swings it around rather than
 * sliding it sideways.
 *
 * None of this costs per-pixel CPU work. The fragment shader evaluates the stamp in cell space at
 * draw time, so the shape is independent of the pixel grid it sits on.
 */

export interface Appearance {
  /**
   * Stamp size as a fraction of the cell, 0..2.
   *
   * Above 1 is deliberate and useful rather than a mistake to clamp away. The stamp is clipped to
   * its cell, so an oversized one is not bigger — it is *cropped*, and the crop is the shape. A
   * square rotated 45 degrees only reaches the cell's corners once its side passes √2, so filling a
   * corner cleanly is impossible at 100% no matter where it is translated: the diagonal always cuts
   * short and leaves a notch. 2 covers the cell from any angle, which makes clean half-cell
   * triangles and corner wedges reachable.
   */
  readonly size: number
  /** Corner rounding as a fraction of half the stamp: 0 is a square, 1 is a circle. */
  readonly radius: number
  /** Offset in cell widths, -1..1, applied before rotation. */
  readonly translateX: number
  readonly translateY: number
  /** Rotation of each stamp in degrees. 45 turns squares into diamonds. */
  readonly rotation: number
  readonly opacity: number
  /** Whether template pixels receive a contrasting silhouette below Wplace's painted art. */
  readonly contrastOutline: boolean
  /** Underlay-outline thickness scale, mapped to a fraction of each canvas pixel. */
  readonly contrastOutlineSize: number
  /** Palette indices hidden for this overlay specifically. */
  readonly hiddenColours: readonly number[]
  /**
   * Mark every pixel the canvas disagrees with.
   *
   * Not called "enhance", which is what the scripts this borrows from call it and which says nothing
   * about what it does. It marks; the thing it draws is a marker.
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
   * A fraction of the pixels the template asserts a colour for, and the reason the switch above is
   * usable at all. Turning it on over a template nobody has started is a marker on every pixel of it,
   * which is a solid wall of crosshairs that says nothing — the answer is already visible, in that
   * none of it is built. The same switch on a template with eleven pixels left is exactly the map of
   * what is left to do.
   *
   * So the switch means "mark the remainder once there is little enough of it to be a to-do list",
   * and this is where little enough falls.
   */
  readonly unpaintedLimit: number
  /** The crosshair's colour, as hex. Not a palette colour: a marker must never read as a pixel. */
  readonly markerColour: string
  /** Its size in CSS pixels — the same size at every zoom, so this is the whole of it. */
  readonly markerSize: number
  /** Its line width in CSS pixels, the same at every zoom. */
  readonly markerThickness: number
  /** Mark every overlay pixel that asks for Wplace's currently selected paint colour. */
  readonly markSelectedColour: boolean
  /** The selected-colour crosshair's colour, kept separate from mismatch magenta. */
  readonly selectedMarkerColour: string
  /** Selected-colour crosshair size in CSS pixels. */
  readonly selectedMarkerSize: number
  /** Selected-colour crosshair line width in CSS pixels. */
  readonly selectedMarkerThickness: number
  /**
   * Whether markers you cannot act on right now are drawn differently from the ones you can.
   *
   * A switch of its own rather than a value that happens to mean "off", so it can be switched off
   * while keeping the fade and colour it uses.
   */
  readonly dimOthers: boolean
  /**
   * How strongly to fade a marker whose colour is not the one in your hand, 0..1.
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

export const DEFAULT_APPEARANCE: Appearance = {
  size: 0.6,
  radius: 0,
  translateX: 0,
  translateY: 0,
  rotation: 0,
  opacity: 0.85,
  contrastOutline: true,
  contrastOutlineSize: 0.4,
  hiddenColours: [],
  markMismatch: false,
  markUnpainted: false,
  unpaintedLimit: 0.05,
  // Magenta, deliberately not a palette colour: nothing wplace can paint should be mistaken for a
  // marker.
  markerColour: '#ff00ff',
  markerSize: 12,
  markerThickness: 2,
  markSelectedColour: false,
  // Cyan stays distinct from both mismatch magenta and the paint palette in grayscale by shape and
  // placement, while remaining easy to find against Wplace's pale and dark map regions.
  selectedMarkerColour: '#00e5ff',
  selectedMarkerSize: 12,
  selectedMarkerThickness: 2,
  dimOthers: true,
  // Other colours' markers stay at full strength in a second colour, so they read as "not this
  // pass" without disappearing on dense artwork.
  otherOpacity: 1,
  otherColour: '#ffff00',
}

export type PixelStylePresetId = 'small' | 'full' | 'corner' | 'diamond'
export type PixelStyle = Pick<
  Appearance,
  'size' | 'radius' | 'translateX' | 'translateY' | 'rotation' | 'opacity'
>

/**
 * Wplace's three pixel-style shortcuts and Caelestis's diamond, expressed through the deformable
 * stamp controls.
 *
 * They are shortcuts rather than modes: choosing one fills the six sliders and sets the contrast
 * outline, and moving any slider afterward simply leaves the preset. This keeps every shape
 * editable instead of hiding behaviour behind a lasting enum. Stamps that leave most of their cell
 * open (small, diamond) get the outline; stamps that cover it (full, corner) need none.
 */
export const PIXEL_STYLE_PRESETS: ReadonlyArray<{
  readonly id: PixelStylePresetId
  readonly label: string
  readonly values: PixelStyle
  readonly contrastOutline: boolean
}> = [
  {
    id: 'small',
    label: 'Small pixel',
    values: {
      size: 0.6,
      radius: 0,
      translateX: 0,
      translateY: 0,
      rotation: 0,
      opacity: 1,
    },
    contrastOutline: true,
  },
  {
    id: 'full',
    label: 'Full pixel',
    values: {
      size: 1,
      radius: 0,
      translateX: 0,
      translateY: 0,
      rotation: 0,
      opacity: 0.6,
    },
    contrastOutline: false,
  },
  {
    id: 'corner',
    label: 'Corner',
    values: {
      size: 1.5,
      radius: 0,
      translateX: -0.75,
      translateY: 0,
      rotation: 45,
      opacity: 1,
    },
    contrastOutline: false,
  },
  {
    id: 'diamond',
    label: 'Diamond',
    values: {
      size: 0.45,
      radius: 0.5,
      translateX: 0,
      translateY: 0,
      rotation: 45,
      opacity: 1,
    },
    contrastOutline: true,
  },
]

/** What choosing a preset sets: its six stamp values and its contrast outline. */
export const pixelStylePresetPatch = (
  preset: (typeof PIXEL_STYLE_PRESETS)[number],
): PixelStyle & Pick<Appearance, 'contrastOutline'> => ({
  ...preset.values,
  contrastOutline: preset.contrastOutline,
})

export const pixelStylePresetOf = (appearance: Appearance): PixelStylePresetId | null => {
  for (const preset of PIXEL_STYLE_PRESETS) {
    if (
      preset.values.size === appearance.size &&
      preset.values.radius === appearance.radius &&
      preset.values.translateX === appearance.translateX &&
      preset.values.translateY === appearance.translateY &&
      preset.values.rotation === appearance.rotation &&
      preset.values.opacity === appearance.opacity
    ) {
      return preset.id
    }
  }
  return null
}

/**
 * Every appearance slider: its group, limits and readout. Pixel sliders show in this order; the
 * appearance editor places the marker sliders under the switches they depend on.
 */
export const APPEARANCE_CONTROLS: ReadonlyArray<{
  key: AppearanceNumberKey
  group: 'pixels' | 'markers'
  label: string
  min: number
  max: number
  step: number
  format: AppearanceSliderModel['format']
}> = [
  {
    key: 'size',
    group: 'pixels',
    label: 'Size',
    min: 0.1,
    // Past 1 the stamp is cropped by its own cell rather than drawn larger, which is what makes a
    // filled corner or a clean half-cell triangle possible at all.
    max: 2,
    step: 0.05,
    format: 'percent',
  },
  {
    key: 'radius',
    group: 'pixels',
    label: 'Rounding',
    min: 0,
    max: 1,
    step: 0.05,
    format: 'percent',
  },
  {
    key: 'translateX',
    group: 'pixels',
    // A full cell each way, not half. Half only reaches the cell's edge, which with an oversized
    // stamp is nowhere near the end of the useful range — sliding a 200% stamp a whole cell is what
    // leaves a thin band or clears the cell entirely, and both are shapes worth having.
    label: 'Offset X',
    min: -1,
    max: 1,
    step: 0.05,
    format: 'percent',
  },
  {
    key: 'translateY',
    group: 'pixels',
    label: 'Offset Y',
    min: -1,
    max: 1,
    step: 0.05,
    format: 'percent',
  },
  {
    key: 'rotation',
    group: 'pixels',
    label: 'Rotation',
    min: 0,
    max: 90,
    step: 1,
    format: 'degrees',
  },
  {
    key: 'opacity',
    group: 'pixels',
    label: 'Opacity',
    min: 0.05,
    max: 1,
    step: 0.05,
    format: 'percent',
  },
  {
    key: 'contrastOutlineSize',
    group: 'pixels',
    label: 'Outline thickness',
    min: 0.25,
    max: 2,
    step: 0.05,
    format: 'decimal-pixels',
  },
  {
    key: 'markerSize',
    group: 'markers',
    label: 'Size',
    min: 3,
    max: 33,
    step: 1,
    format: 'pixels',
  },
  {
    key: 'markerThickness',
    group: 'markers',
    label: 'Thickness',
    min: 1,
    max: 8,
    step: 1,
    format: 'pixels',
  },
  {
    key: 'unpaintedLimit',
    group: 'markers',
    label: 'Only under',
    min: 0,
    max: UNPAINTED_LIMIT_MAX,
    step: 0.005,
    format: 'percent',
  },
  {
    key: 'otherOpacity',
    group: 'markers',
    label: 'Faded to',
    min: 0.05,
    max: 1,
    step: 0.05,
    format: 'percent',
  },
  {
    key: 'selectedMarkerSize',
    group: 'markers',
    label: 'Size',
    min: 3,
    max: 33,
    step: 1,
    format: 'pixels',
  },
  {
    key: 'selectedMarkerThickness',
    group: 'markers',
    label: 'Thickness',
    min: 1,
    max: 8,
    step: 1,
    format: 'pixels',
  },
]

/** A slider is inert while the switch it refines is off, or while the whole editor is. */
const sliderDisabled = (key: AppearanceNumberKey, values: Appearance): boolean => {
  switch (key) {
    case 'contrastOutlineSize':
      return !values.contrastOutline
    case 'markerSize':
    case 'markerThickness':
      return !values.markMismatch
    case 'unpaintedLimit':
      return !values.markMismatch || !values.markUnpainted
    case 'otherOpacity':
      return !values.markMismatch || !values.dimOthers
    case 'selectedMarkerSize':
    case 'selectedMarkerThickness':
      return !values.markSelectedColour
    default:
      return false
  }
}

/** The appearance editor's sliders for `values`, resetting to `defaults`. */
export const appearanceSliders = (
  values: Appearance,
  defaults: Appearance,
  disabled = false,
): AppearanceSliderModel[] =>
  APPEARANCE_CONTROLS.map(({ key, group, label, min, max, step, format }) => ({
    key,
    group,
    label,
    value: values[key],
    defaultValue: defaults[key],
    min,
    max,
    step,
    format,
    ...(disabled || sliderDisabled(key, values) ? { disabled: true } : {}),
  }))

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
  const activePixel = pixelStylePresetOf(values)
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
