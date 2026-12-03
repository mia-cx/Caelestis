import { PALETTE_SIZE, TRANSPARENT_INDEX, WPLACE_PALETTE } from '@caelestis/shared'
import { type Appearance, DEFAULT_APPEARANCE, UNPAINTED_LIMIT_MAX } from '@caelestis/ui/elements'

/**
 * How one overlay is stored and read back. The appearance itself, its defaults, presets and
 * slider ranges live in @caelestis/ui (appearance/values.ts), shared with the product site.
 */
export {
  APPEARANCE_CONTROLS,
  type Appearance,
  appearanceSliders,
  DEFAULT_APPEARANCE,
  PIXEL_STYLE_PRESETS,
  type PixelStyle,
  type PixelStylePresetId,
  pixelStylePresetOf,
  pixelStylePresetPatch,
  UNPAINTED_LIMIT_MAX,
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
  pixels: [
    'size',
    'radius',
    'translateX',
    'translateY',
    'rotation',
    'opacity',
    'contrastOutline',
    'contrastOutlineSize',
  ],
  colours: ['hiddenColours'],
  markers: [
    'markMismatch',
    'markUnpainted',
    'unpaintedLimit',
    'markerColour',
    'markerSize',
    'markerThickness',
    'markSelectedColour',
    'selectedMarkerColour',
    'selectedMarkerSize',
    'selectedMarkerThickness',
    'dimOthers',
    'otherOpacity',
    'otherColour',
  ],
}

type NumericField = {
  [Key in keyof Appearance]: Appearance[Key] extends number ? Key : never
}[keyof Appearance]

/** The valid range of every numeric field. Stored values are clamped into it; edits must fall in it. */
export const APPEARANCE_RANGES: Record<
  NumericField,
  { readonly min: number; readonly max: number }
> = {
  size: { min: 0.05, max: 2 },
  radius: { min: 0, max: 1 },
  translateX: { min: -1, max: 1 },
  translateY: { min: -1, max: 1 },
  rotation: { min: 0, max: 360 },
  opacity: { min: 0.05, max: 1 },
  contrastOutlineSize: { min: 0.25, max: 2 },
  unpaintedLimit: { min: 0, max: UNPAINTED_LIMIT_MAX },
  markerSize: { min: 3, max: 33 },
  markerThickness: { min: 1, max: 8 },
  selectedMarkerSize: { min: 3, max: 33 },
  selectedMarkerThickness: { min: 1, max: 8 },
  otherOpacity: { min: 0, max: 1 },
}

/**
 * A stored appearance, made safe to use.
 *
 * Anything persisted before a field existed simply lacks it, and `undefined` propagates straight
 * through the arithmetic into `NaN` — which reads back as `NaN%` in the UI and silently poisons
 * every transform in the renderer. Numbers are also clamped, because a stored value from an older
 * range is worse than no value at all.
 *
 * Returns null for an appearance that says nothing, so the overlay falls back to the global default
 * rather than to a half-populated object.
 */
export const normaliseAppearance = (raw: unknown): Appearance | null => {
  if (raw === null || typeof raw !== 'object') return null
  const source = raw as Record<string, unknown>
  // A record written before the deformable pixel carries `shape`, and its `size` was ignored whenever
  // that shape was `full` — which is what every template got by default. Reading those numbers now
  // would draw every upgraded overlay at a third of its size, so a legacy record keeps its position
  // and opacity and takes the current defaults for the stamp the old model never used.
  const legacy = 'shape' in source
  const clamped = (key: string, fallback: number, min: number, max: number): number => {
    const value = source[key]
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
    return Math.min(max, Math.max(min, value))
  }
  const number = (key: NumericField): number =>
    clamped(key, DEFAULT_APPEARANCE[key], APPEARANCE_RANGES[key].min, APPEARANCE_RANGES[key].max)
  const legacySize = clamped('size', 1 / 3, 0.05, 1)
  const legacyAnchor =
    typeof source.anchor === 'string' &&
    ['tl', 't', 'tr', 'l', 'c', 'r', 'bl', 'b', 'br'].includes(source.anchor)
      ? source.anchor
      : 'c'
  const anchoredCentre = (size: number): { x: number; y: number } => {
    const free = 1 - size
    return {
      x: legacyAnchor.includes('l') ? -free / 2 : legacyAnchor.includes('r') ? free / 2 : 0,
      y: legacyAnchor.startsWith('t') ? -free / 2 : legacyAnchor.startsWith('b') ? free / 2 : 0,
    }
  }
  const legacyShape =
    source.shape === 'square' || source.shape === 'circle' || source.shape === 'triangle'
      ? source.shape
      : 'full'
  const legacyCentre = anchoredCentre(legacySize)
  const legacyPixels =
    legacyShape === 'full'
      ? {
          size: DEFAULT_APPEARANCE.size,
          radius: DEFAULT_APPEARANCE.radius,
          translateX: DEFAULT_APPEARANCE.translateX,
          translateY: DEFAULT_APPEARANCE.translateY,
          rotation: DEFAULT_APPEARANCE.rotation,
        }
      : legacyShape === 'triangle'
        ? {
            // The old right triangle is one quadrant of a diamond centred on its right-angle
            // corner. Translation happens before rotation in the new model, so rotate that corner
            // back into the stamp's axes before storing it. Top-left (the old wplace preset) is an
            // exact match; other anchors retain its scale and placement as closely as this model can.
            size: Math.min(2, legacySize * Math.SQRT2),
            radius: 0,
            translateX: (legacyCentre.x + legacyCentre.y - legacySize) / Math.SQRT2,
            translateY: (-legacyCentre.x + legacyCentre.y) / Math.SQRT2,
            rotation: 45,
          }
        : {
            size: legacySize,
            radius: legacyShape === 'circle' ? 1 : 0,
            translateX: legacyCentre.x,
            translateY: legacyCentre.y,
            rotation: 0,
          }
  const hidden = Array.isArray(source.hiddenColours)
    ? [
        ...new Set(
          source.hiddenColours.filter(
            (index): index is number =>
              Number.isSafeInteger(index) && index >= 0 && index < PALETTE_SIZE,
          ),
        ),
      ].slice(0, PALETTE_SIZE)
    : []
  return {
    size: legacy ? legacyPixels.size : number('size'),
    radius: legacy ? legacyPixels.radius : number('radius'),
    translateX: legacy ? legacyPixels.translateX : number('translateX'),
    translateY: legacy ? legacyPixels.translateY : number('translateY'),
    rotation: legacy ? legacyPixels.rotation : number('rotation'),
    opacity: number('opacity'),
    // The treatment shipped enabled before it became configurable, so missing persisted fields
    // preserve that appearance instead of silently opting upgraded users out.
    contrastOutline: source.contrastOutline !== false,
    contrastOutlineSize: number('contrastOutlineSize'),
    hiddenColours: hidden,
    // A stored `onlySelectedColour` is dropped: the mode is one switch for the whole view, so there
    // is nothing per-overlay for it to mean.
    markMismatch: source.markMismatch === true,
    markUnpainted: source.markUnpainted === true,
    // Absent on anything stored before the switch existed, where the behaviour was always on.
    dimOthers: source.dimOthers !== false,
    unpaintedLimit: number('unpaintedLimit'),
    markerColour: colour(source.markerColour) ?? DEFAULT_APPEARANCE.markerColour,
    markerSize: number('markerSize'),
    markerThickness: number('markerThickness'),
    markSelectedColour: source.markSelectedColour === true,
    selectedMarkerColour:
      colour(source.selectedMarkerColour) ?? DEFAULT_APPEARANCE.selectedMarkerColour,
    selectedMarkerSize: number('selectedMarkerSize'),
    selectedMarkerThickness: number('selectedMarkerThickness'),
    otherOpacity: number('otherOpacity'),
    otherColour: colour(source.otherColour),
  }
}

const PIXEL_RANGE_FIELDS = [
  'size',
  'radius',
  'translateX',
  'translateY',
  'rotation',
  'opacity',
  'contrastOutlineSize',
] as const

/** Whether an edited appearance's pixels and colours fields are all in range, so it may be saved. */
export const isValidAppearance = (value: unknown): value is Appearance => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const fields = value as Record<string, unknown>
  const { contrastOutline, hiddenColours } = fields
  return (
    PIXEL_RANGE_FIELDS.every((key) => {
      const field = fields[key]
      const { min, max } = APPEARANCE_RANGES[key]
      return typeof field === 'number' && Number.isFinite(field) && field >= min && field <= max
    }) &&
    typeof contrastOutline === 'boolean' &&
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
  if (raw === null || typeof raw !== 'object') return []
  const source = raw as Record<string, unknown>
  if (!('shape' in source)) return APPEARANCE_GROUPS
  const groups: AppearanceGroup[] = []
  if (
    source.shape !== 'full' ||
    (source.size !== undefined && source.size !== 1 / 3) ||
    (source.anchor !== undefined && source.anchor !== 'c') ||
    (source.opacity !== undefined && source.opacity !== 1)
  ) {
    groups.push('pixels')
  }
  if (Array.isArray(source.hiddenColours) && source.hiddenColours.length > 0) groups.push('colours')
  return groups
}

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
 * Whether this appearance is just the source pixels, untouched.
 *
 * Opacity is excluded on purpose: it is its own uniform at draw time, so it never forces the
 * stamp's distance field.
 */
export const isPlain = (appearance: Appearance): boolean =>
  appearance.size >= 1 &&
  appearance.radius === 0 &&
  appearance.translateX === 0 &&
  appearance.translateY === 0 &&
  appearance.rotation === 0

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
