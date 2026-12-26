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
/** Charges to paint at once for the flag to give one back: it rounds each refund down. */
export const FLAG_BATCH = Math.round(1 / FLAG_RECOVERY)
/** Max charges of a level-1 account that has never painted. */
export const STARTING_MAX_CHARGES = 60
/** The store's packs: droplets each costs and charges each adds. */
export const PAINT_CHARGES_PACK = { droplets: 500, charges: 30 } as const
export const MAX_CHARGES_PACK = { droplets: 500, charges: 5 } as const
export const FLAG_DROPLETS = 20_000
/**
 * The droplet packs Wplace sells for money, bonus droplets included, at their regular prices in US
 * cents: products 10 to 60 of the client's store and `/store/offers`.
 */
export const DROPLET_PACKS = [
  { droplets: 25_000, cents: 500 },
  { droplets: 78_750, cents: 1_500 },
  { droplets: 165_000, cents: 3_000 },
  { droplets: 287_500, cents: 5_000 },
  { droplets: 450_000, cents: 7_500 },
  { droplets: 625_000, cents: 10_000 },
] as const
/**
 * Wplace has two price lists: Brazil pays in reais, each dollar price times this ($5 is R$20), and
 * every other country pays the dollar price.
 */
export const BRAZIL_PRICE_MULTIPLIER = 4
const ALL_PERCENT = 100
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
 * Pixels one charge paints. Painted FLAG_BATCH at a time, a flag gives back a tenth of every
 * charge, and the charges it gives back paint too, so one charge goes 1 / 0.9 pixels.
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
/** Charges count in tenths, the flag's refund, so whole charges stay exact. */
const TENTHS = 10
const tenthsPerPixel = (flag: boolean): number =>
  flag ? Math.round((1 - FLAG_RECOVERY) * TENTHS) : TENTHS

/**
 * The charges one painter waits for while painting `pixels` more, from `painted` already painted.
 * They start with no droplets or saved charges, spend droplets by `spend` as soon as they can
 * afford the next buy, and paint bought charges at once, so those only shorten the wait. Painted
 * where they own the flag, or where they buy it, a pixel takes 0.9 of a charge. `maxCharges` is
 * what they hold now, by default what their level gives with none bought. A plan that spends
 * steps through every level up, so it takes about a millisecond per 10,000 levels.
 */
export const chargesToWait = (pixels: number, start: Start & { spend: DropletSpend }): number => {
  if (start.spend === 'none') return (pixels * tenthsPerPixel(start.flag)) / TENTHS
  const tenths =
    start.spend === 'optimal'
      ? Math.min(wait(pixels, start, PLANS.charges), wait(pixels, start, FLAG_FIRST))
      : wait(pixels, start, PLANS[start.spend])
  return tenths / TENTHS
}

type DropletPack = (typeof DROPLET_PACKS)[number]
/** Every droplet pack holds a whole number of these, so the search counts in them. */
const DROPLET_STEP = 1_250
/**
 * The largest pack sells droplets cheapest, so all but the last few packs of a big buy are the
 * largest; the search picks the rest.
 */
const SEARCHED_LARGEST_PACKS = 8

/**
 * The cheapest droplet packs that hold at least `droplets`: how many of each `DROPLET_PACKS`. Of
 * equally cheap choices it takes the fewest packs, each a checkout of its own.
 */
const cheapestDropletPacks = (droplets: number): { packs: number[]; cents: number } => {
  const largest = DROPLET_PACKS.reduce((most, pack) =>
    pack.droplets > most.droplets ? pack : most,
  )
  const bulk = Math.max(0, Math.ceil(droplets / largest.droplets) - SEARCHED_LARGEST_PACKS)
  const steps = Math.ceil((droplets - bulk * largest.droplets) / DROPLET_STEP)
  // best[s]: the cheapest packs for at least s steps of droplets, their count, and the last one.
  const best: { cents: number; count: number; pack?: DropletPack }[] = [{ cents: 0, count: 0 }]
  for (let step = 1; step <= steps; step++) {
    const options = DROPLET_PACKS.map((pack) => {
      const before = best[Math.max(0, step - pack.droplets / DROPLET_STEP)]
      return { cents: (before?.cents ?? 0) + pack.cents, count: (before?.count ?? 0) + 1, pack }
    })
    best.push(
      options.reduce((cheapest, option) =>
        option.cents < cheapest.cents ||
        (option.cents === cheapest.cents && option.count < cheapest.count)
          ? option
          : cheapest,
      ),
    )
  }
  const counts = new Map<DropletPack, number>([[largest, bulk]])
  let step = steps
  for (let pack = best[step]?.pack; pack !== undefined; pack = best[step]?.pack) {
    counts.set(pack, (counts.get(pack) ?? 0) + 1)
    step -= pack.droplets / DROPLET_STEP
  }
  return {
    packs: DROPLET_PACKS.map((pack) => counts.get(pack) ?? 0),
    cents: (best[steps]?.cents ?? 0) + bulk * largest.cents,
  }
}

/**
 * The least money that paints `pixels`, buying `boughtPercent` (a whole 0 to 100) of the charges
 * past the painter's `maxCharges` and waiting for the rest. Waiting fills `maxCharges` for free, so
 * buying 100 paints everything at once. Bought charges come in paint charge packs, with
 * the `droplets` the painter holds spent first. `packs` counts each of `DROPLET_PACKS` to buy,
 * `cents` is their dollar price, and `waitMs` is the time the charges not bought take to refill.
 */
export const paintAtOnce = (
  pixels: number,
  held: { readonly maxCharges: number; readonly droplets: number },
  boughtPercent = ALL_PERCENT,
) => {
  const past = Math.max(0, pixels - held.maxCharges)
  // Whole numbers throughout, so an exact share never rounds up to an extra pack.
  const chargePacks = Math.ceil((past * boughtPercent) / (ALL_PERCENT * PAINT_CHARGES_PACK.charges))
  const droplets = Math.max(0, chargePacks * PAINT_CHARGES_PACK.droplets - held.droplets)
  const waitMs = Math.max(0, past - chargePacks * PAINT_CHARGES_PACK.charges) * CHARGE_COOLDOWN_MS
  return { chargePacks, droplets, waitMs, ...cheapestDropletPacks(droplets) }
}

/** The max charges a level gives an account that has bought none. */
export const maxChargesAt = (level: number): number =>
  STARTING_MAX_CHARGES + MAX_CHARGES_PER_LEVEL * (Math.floor(level) - 1)

interface Start {
  readonly painted: number
  readonly flag: boolean
  readonly maxCharges?: number | undefined
}

/** The wait, in tenths of a charge. */
const wait = (pixels: number, start: Start, plan: Plan): number => {
  const packTenths = PAINT_CHARGES_PACK.charges * TENTHS
  const { painted } = start
  const end = painted + pixels
  let total = painted
  let level = Math.floor(levelAt(painted))
  let nextLevel = pixelsForLevel(level + 1)
  let maxCharges = start.maxCharges ?? maxChargesAt(level)
  let flag = start.flag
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
    const pixelTenths = tenthsPerPixel(flag)
    const run = Math.min(
      end - total,
      nextLevel - total,
      next === 'charges' ? Infinity : PRICES[next] - droplets,
    )
    const packs =
      next === 'charges'
        ? Math.floor((droplets + (run - 1) * DROPLETS_PER_PIXEL) / PRICES.charges)
        : 0
    if (packs > 0) {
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
