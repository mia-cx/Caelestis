/**
 * Wplace's painting economy: levels, charges, flags and droplets.
 *
 * The level formula is in no client code; it reproduces a live `/me` reading to the last digit
 * (1,080,239 pixels → level 916.5015599211556). The other rules are Wplace's own words in its
 * client: "+2 max. charge/level", "You gain 1 droplet per pixel painted and 500 Droplets per
 * level", and a flag's "when painting in regions where you own the corresponding flag, you recover
 * 10% of the charges spent".
 */

const LEVEL_SCALE_PIXELS = 30
const LEVEL_EXPONENT = 0.65
/** Absorbs floating-point error in the inverse, so a whole threshold doesn't round up a pixel. */
const THRESHOLD_EPSILON = 1e-6

/** How long one charge takes to come back: `/me` reports `charges.cooldownMs` as this. */
export const CHARGE_COOLDOWN_MS = 30_000
/** Max charges each level adds. */
export const MAX_CHARGES_PER_LEVEL = 2
export const DROPLETS_PER_LEVEL = 500
export const DROPLETS_PER_PIXEL = 1
/** The share of charges spent in a region that its flag gives back. */
export const FLAG_RECOVERY = 0.1
/** Wplace paints any template pixel at least this opaque. */
export const WPLACE_OPAQUE_ALPHA = 16

/** The fractional level `pixels` painted reach. */
export const levelAt = (pixels: number): number =>
  1 + (Math.max(0, pixels) / LEVEL_SCALE_PIXELS) ** LEVEL_EXPONENT

/** The fewest pixels painted that reach `level`. */
export const pixelsForLevel = (level: number): number =>
  Math.max(
    0,
    Math.ceil(
      LEVEL_SCALE_PIXELS * Math.max(0, level - 1) ** (1 / LEVEL_EXPONENT) - THRESHOLD_EPSILON,
    ),
  )

/**
 * Pixels one charge paints. A flag gives back a tenth of every charge, and the charges it gives
 * back paint too, so one charge goes 1 / 0.9 pixels.
 */
export const pixelsPerCharge = (flag: boolean): number => (flag ? 1 / (1 - FLAG_RECOVERY) : 1)
