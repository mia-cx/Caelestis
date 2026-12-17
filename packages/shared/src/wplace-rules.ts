/**
 * Wplace's painting economy: levels, charges, flags and droplets.
 *
 * The level formula is in no client code; it reproduces a live `/me` reading to the last digit
 * (1,080,239 pixels → level 916.5015599211556). The other rules are Wplace's own words in its
 * client: "+2 max. charge/level", "You gain 1 droplet per pixel painted and 500 Droplets per
 * level", and a flag's "when painting in regions where you own the corresponding flag, you recover
 * 10% of the charges spent". The store prices are the client's store, and a level-1 account that
 * has never painted holds 60 charges at most.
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
/** Max charges of a level-1 account that has never painted. */
export const STARTING_MAX_CHARGES = 60
/** The store's packs: droplets each costs and charges each adds. */
export const PAINT_CHARGES_PACK = { droplets: 500, charges: 30 } as const
export const MAX_CHARGES_PACK = { droplets: 500, charges: 5 } as const
export const FLAG_DROPLETS = 20_000
/** A day of charges, 2,880: the max charges that hold a whole day away from Wplace. */
export const DAY_OF_CHARGES = (24 * 60 * 60 * 1000) / CHARGE_COOLDOWN_MS
/**
 * More pixels than one account paints in 100 years on the droplets it earns: painting every
 * charge with a flag and spending every earned droplet on paint charges takes 103 years for these.
 */
export const MOST_PIXELS_PAINTED = 130_000_000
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

/**
 * What a painter buys with the droplets they earn:
 * - `none`: nothing.
 * - `charges`: paint charges only.
 * - `realistic`: a flag if they don't own one, then max charges up to a day's worth, then paint charges.
 * - `optimal`: paint charges, after a flag if buying one first gets there sooner.
 */
export type DropletSpend = 'none' | 'charges' | 'realistic' | 'optimal'

/** What a spending painter buys before paint charges: a flag, then max charges up to a goal. */
interface Plan {
  readonly flag: boolean
  readonly maxCharges: number
}

const PLANS = {
  charges: { flag: false, maxCharges: 0 },
  realistic: { flag: true, maxCharges: DAY_OF_CHARGES },
} as const satisfies Record<Exclude<DropletSpend, 'none' | 'optimal'>, Plan>
const FLAG_FIRST: Plan = { flag: true, maxCharges: 0 }
const PRICES = {
  flag: FLAG_DROPLETS,
  maxCharges: MAX_CHARGES_PACK.droplets,
  charges: PAINT_CHARGES_PACK.droplets,
} as const
/** From here a level takes 549 pixels or more, far more charges than its droplets buy. */
const STEADY_LEVEL = 100
/** Charges count in tenths, the flag's refund, so whole charges stay exact. */
const TENTHS = 10
const tenthsPerPixel = (flag: boolean): number =>
  flag ? Math.round((1 - FLAG_RECOVERY) * TENTHS) : TENTHS

/**
 * The charges one painter waits for while painting `pixels` more, from `painted` already painted.
 * They start with no droplets or saved charges, spend droplets by `spend` as soon as they can
 * afford the next buy, and paint bought charges at once, so those only shorten the wait. Painted
 * where they own the flag, or where they buy it, a pixel takes 0.9 of a charge. Any job, up to
 * the whole map, takes well under a millisecond.
 */
export const chargesToWait = (
  pixels: number,
  { painted, flag, spend }: { painted: number; flag: boolean; spend: DropletSpend },
): number => {
  if (spend === 'none') return (pixels * tenthsPerPixel(flag)) / TENTHS
  const tenths =
    spend === 'optimal'
      ? Math.min(
          wait(pixels, painted, flag, PLANS.charges),
          wait(pixels, painted, flag, FLAG_FIRST),
        )
      : wait(pixels, painted, flag, PLANS[spend])
  return tenths / TENTHS
}

/** The wait, in tenths of a charge. */
const wait = (pixels: number, painted: number, ownsFlag: boolean, plan: Plan): number => {
  const packTenths = PAINT_CHARGES_PACK.charges * TENTHS
  const end = painted + pixels
  let total = painted
  let level = Math.floor(levelAt(painted))
  let nextLevel = pixelsForLevel(level + 1)
  let maxCharges = STARTING_MAX_CHARGES + MAX_CHARGES_PER_LEVEL * (level - 1)
  let flag = ownsFlag
  let droplets = 0
  let spent = 0
  let bought = 0
  let waited = 0
  while (total < end) {
    const next =
      plan.flag && !flag ? 'flag' : maxCharges < plan.maxCharges ? 'maxCharges' : 'charges'
    if (droplets >= PRICES[next]) {
      droplets -= PRICES[next]
      if (next === 'flag') flag = true
      else if (next === 'maxCharges') maxCharges += MAX_CHARGES_PACK.charges
      else bought += packTenths
      continue
    }
    // Paint to the next level up or the end, or, saving for a flag or max charges, to where the
    // droplets pay for it. Paint charges are bought along the run, each once its droplets are in,
    // after the pixel that earns them. A pixel waits for every charge spent so far, less those
    // bought before it, so the longest waits are the run's last pixel and the pixel before its
    // last pack: 500 pixels cost more than the 30 charges they buy.
    //
    // Only buying paint charges, from STEADY_LEVEL on, a run leaps whole levels to the level before
    // the end's. Each level there costs hundreds of charges more than it buys, so every pixel in the
    // leap waits less than the end of the level after it, which the walk still reaches exactly.
    const pixelTenths = tenthsPerPixel(flag)
    const leapTo =
      next === 'charges' && level >= STEADY_LEVEL ? Math.floor(levelAt(end)) - 1 : level
    const leap = leapTo > level + 1
    const run = leap
      ? pixelsForLevel(leapTo) - total
      : Math.min(
          end - total,
          nextLevel - total,
          next === 'charges' ? Infinity : PRICES[next] - droplets,
        )
    // Level ups before the run's last pixel, whose droplets that pixel's wait can use.
    const levelUps = leap ? leapTo - level - 1 : 0
    const packs =
      next === 'charges'
        ? Math.floor(
            (droplets + (run - 1) * DROPLETS_PER_PIXEL + levelUps * DROPLETS_PER_LEVEL) /
              PRICES.charges,
          )
        : 0
    if (leap) {
      level = leapTo - 1
      nextLevel = pixelsForLevel(leapTo)
      maxCharges += levelUps * MAX_CHARGES_PER_LEVEL
      droplets += levelUps * DROPLETS_PER_LEVEL
    } else if (packs > 0) {
      const lastPackPixel = (packs * PRICES.charges - droplets) / DROPLETS_PER_PIXEL
      const boughtBefore = bought + (packs - 1) * packTenths
      waited = Math.max(waited, spent + lastPackPixel * pixelTenths - boughtBefore)
    }
    spent += run * pixelTenths
    bought += packs * packTenths
    droplets += run * DROPLETS_PER_PIXEL - packs * PRICES.charges
    waited = Math.max(waited, spent - bought)
    total += run
    if (total === nextLevel) {
      level++
      nextLevel = pixelsForLevel(level + 1)
      maxCharges += MAX_CHARGES_PER_LEVEL
      droplets += DROPLETS_PER_LEVEL
    }
  }
  return waited
}
