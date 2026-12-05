import { FIELD, GALAXY_CENTRE, SPRITES, TINTS, type Tint } from './world.js'

/**
 * Deep space: the universe around the home field, described by a seeded handful of numbers and
 * never stored. Galaxies are density formulas (expected stars per cell, by population), nebulae
 * are intensity fields dithered into Wplace palette ramps, and a sparse background of stars runs
 * everywhere outside the home field at the home field's own density, so the seam never shows.
 *
 * Every view reads the same description. Close up, a chunk's stars are generated on demand,
 * deterministically from the chunk's seed and the density there. Far out, a tile pixel takes its
 * stars' expected count and colour straight from the formulas, with Poisson grain so a galaxy
 * sparkles as box-filtered stars do, without generating a single star. Background stars are cheap
 * enough to enumerate at every level, so they hold still as levels change.
 */

/** Cells per chunk side, and pixels per tile side. */
export const CHUNK = 128
/** Chunks sample galaxy density on a grid of this many cells a side. */
const SUB = 16
/** Tile levels up to this one box-filter generated stars; coarser ones use the formulas. */
const EXACT_LEVELS = 3

const SIDE = 2 ** 18
/** The square the sky camera stays inside, in cells: the home field sits off its centre. */
export const UNIVERSE = {
  x: GALAXY_CENTRE.x - 150_000,
  y: GALAXY_CENTRE.y - 112_000,
  w: SIDE,
  h: SIDE,
}

/** Background stars per cell: the home field's foreground, 9000 small stars over its square. */
const BACKGROUND = 9000 / (FIELD.w * FIELD.h)

// ---- Seeded randomness ----

const mix = (value: number) => {
  let h = Math.imul(value ^ (value >>> 16), 0x7feb352d)
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b)
  return h ^ (h >>> 16)
}
/** A well-mixed 32-bit hash of three integers. */
const hash = (a: number, b: number, c: number) => mix(mix(mix(c) + a) + b) >>> 0
const unit = (h: number) => h / 4294967296
/** A fixed random number in [0, 1) for integer point (x, y) and a stream `seed`. */
export const noiseAt = (x: number, y: number, seed: number): number => unit(hash(x, y, seed))

/** A seeded uniform source (mulberry32). */
function rng(seed: number) {
  let state = seed | 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A Poisson draw by inversion from two uniforms; a normal approximation for large means. */
function poisson(mean: number, u: number, v: number): number {
  if (mean <= 0) return 0
  if (mean > 30) {
    const gauss = Math.sqrt(-2 * Math.log(Math.max(u, 1e-12))) * Math.cos(2 * Math.PI * v)
    return Math.max(0, Math.round(mean + Math.sqrt(mean) * gauss))
  }
  let n = 0
  let p = Math.exp(-mean)
  let total = p
  while (u > total && n < 100) {
    n++
    p *= mean / n
    total += p
  }
  return n
}

/** Smooth value noise in [0, 1], one lattice point per unit. */
function noise(x: number, y: number, seed: number): number {
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const fx = x - x0
  const fy = y - y0
  const sx = fx * fx * (3 - 2 * fx)
  const sy = fy * fy * (3 - 2 * fy)
  const a = unit(hash(x0, y0, seed))
  const b = unit(hash(x0 + 1, y0, seed))
  const c = unit(hash(x0, y0 + 1, seed))
  const d = unit(hash(x0 + 1, y0 + 1, seed))
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy
}

/** Octaves of value noise, each twice as fine and half as strong, in [0, 1]. */
function fbm(x: number, y: number, seed: number, octaves: number): number {
  let sum = 0
  let amplitude = 0.5
  for (let octave = 0; octave < octaves; octave++) {
    sum += amplitude * noise(x, y, seed + octave)
    x *= 2
    y *= 2
    amplitude /= 2
  }
  // The amplitudes summed to 1 - 2 × the next one.
  return sum / (1 - 2 * amplitude)
}

const smoothstep = (from: number, to: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)))
  return t * t * (3 - 2 * t)
}

// ---- Colours and star populations ----

const rgbCache = new Map<string, readonly [number, number, number]>()
/** A `#RRGGBB` colour's channels. */
export function rgbOf(hex: string): readonly [number, number, number] {
  const cached = rgbCache.get(hex)
  if (cached) return cached
  const channel = (at: number) => Number.parseInt(hex.slice(at, at + 2), 16)
  const rgb = [channel(1), channel(3), channel(5)] as const
  rgbCache.set(hex, rgb)
  return rgb
}

/** The home galaxy's tints and a few more, all Wplace colours. */
const DEEP_TINTS = {
  ...TINTS,
  // Beige, Orange, Light Yellow, Gold.
  amber: { G: '#F8B277', O: '#FF7F27', W: '#FFFABC', B: '#F6AA09' },
  // Orange, Dark Orange, Light Beige, Gold.
  ember: { G: '#FF7F27', O: '#E45C1A', W: '#FFC5A5', B: '#F6AA09' },
  // Cyan, Teal, White, Light Teal.
  cyan: { G: '#60F7F2', O: '#10AEA6', W: '#FFFFFF', B: '#13E1BE' },
  // Light Purple, Purple, White, Light Indigo.
  violet: { G: '#E09FF9', O: '#AA38B9', W: '#FFFFFF', B: '#99B1FB' },
} satisfies Record<string, Tint>
type TintName = keyof typeof DEEP_TINTS

interface Sprite {
  readonly w: number
  readonly h: number
  readonly cells: readonly { readonly dx: number; readonly dy: number; readonly colour: string }[]
}

function spriteOf(name: string, tint: Tint): Sprite {
  const rows = SPRITES[name] ?? []
  return {
    w: rows[0]?.length ?? 0,
    h: rows.length,
    cells: rows.flatMap((row, dy) =>
      [...row].flatMap((key, dx) => {
        const colour = tint[key]
        return colour ? [{ dx, dy, colour }] : []
      }),
    ),
  }
}

/** The home galaxy's star sets: small stars, and the bright ones scattered among them. */
const SMALL = ['plus', 'plus', 'dot', 'dot', 'twinkle']
const BRIGHT = ['sparkle', 'twinkle', 'plus']

/** Stars of one tint: small ones, and `share` of them bright. */
interface Population {
  readonly small: readonly Sprite[]
  readonly bright: readonly Sprite[]
  readonly share: number
}
const POPULATIONS: Population[] = []
const populationIds = new Map<string, number>()
function population(tint: TintName, share: number): number {
  const key = `${tint}:${share}`
  const known = populationIds.get(key)
  if (known !== undefined) return known
  const colours = DEEP_TINTS[tint]
  POPULATIONS.push({
    small: SMALL.map((name) => spriteOf(name, colours)),
    bright: BRIGHT.map((name) => spriteOf(name, colours)),
    share,
  })
  populationIds.set(key, POPULATIONS.length - 1)
  return POPULATIONS.length - 1
}
const pick = (pop: Population, rand: () => number): Sprite | undefined => {
  const list = rand() < pop.share ? pop.bright : pop.small
  return list[Math.floor(rand() * list.length)]
}

/** The home field's foreground tints, for the background everywhere else. */
const BACKGROUND_POPULATIONS = [population('pale', 0), population('gold', 0), population('blue', 0)]

/**
 * What one star of each population adds on average, counting only the colours shown: its cells,
 * and the sums of their channels.
 */
interface PopulationStats {
  readonly cells: Float64Array
  readonly r: Float64Array
  readonly g: Float64Array
  readonly b: Float64Array
}
function populationStats(visible: (colour: string) => boolean): PopulationStats {
  const count = POPULATIONS.length
  const stats = {
    cells: new Float64Array(count),
    r: new Float64Array(count),
    g: new Float64Array(count),
    b: new Float64Array(count),
  }
  POPULATIONS.forEach((pop, index) => {
    const tally = (sprites: readonly Sprite[], chance: number) => {
      for (const sprite of sprites) {
        for (const { colour } of sprite.cells) {
          if (!visible(colour)) continue
          const [r, g, b] = rgbOf(colour)
          const weight = chance / sprites.length
          stats.cells[index] = (stats.cells[index] ?? 0) + weight
          stats.r[index] = (stats.r[index] ?? 0) + r * weight
          stats.g[index] = (stats.g[index] ?? 0) + g * weight
          stats.b[index] = (stats.b[index] ?? 0) + b * weight
        }
      }
    }
    tally(pop.small, 1 - pop.share)
    tally(pop.bright, pop.share)
  })
  return stats
}

// ---- Galaxies ----

type Kind = 'spiral' | 'barred' | 'elliptical' | 'irregular'

/** A gaussian clump in a galaxy's own frame, in radii. */
interface Clump {
  readonly u: number
  readonly v: number
  readonly size: number
  readonly weight: number
}

export interface Galaxy {
  readonly kind: Kind
  readonly x: number
  readonly y: number
  readonly radius: number
  /** Axis ratio of the tilted disc, and the turn of its long axis. */
  readonly q: number
  readonly cos: number
  readonly sin: number
  /** Scales every density. */
  readonly bright: number
  readonly arms: number
  /** How tightly the arms wind: turns of angle per e-fold of radius. */
  readonly wind: number
  readonly phase: number
  readonly seed: number
  /**
   * Population ids by role: the bulge or body, two arm tints, star-forming knots, the thin disc.
   * Each galaxy's styles pick its own.
   */
  readonly populations: readonly number[]
  /** Irregulars only: the body's clumps and the knots of new stars. */
  readonly clumps: readonly Clump[]
  readonly knots: readonly Clump[]
}

/** The roles a galaxy's stars play, indexing `Galaxy.populations` and `roles`. */
const CORE = 0
const ARM_A = 1
const ARM_B = 2
const KNOT = 3
const DISC = 4
const ROLES = 5
/** Expected stars per cell by role, at the point `galaxyDensity` last looked at. */
const roles = new Float64Array(ROLES)

/** A galaxy's expected stars per cell at world point (x, y), by role into `roles`; false if none. */
function galaxyDensity(g: Galaxy, x: number, y: number): boolean {
  const dx = x - g.x
  const dy = y - g.y
  const u = (dx * g.cos + dy * g.sin) / g.radius
  const v = (dy * g.cos - dx * g.sin) / (g.radius * g.q)
  const r2 = u * u + v * v
  if (r2 >= 1) return false
  roles.fill(0)
  // Everything fades to nothing at the rim, so no galaxy has an edge.
  const rim = 1 - r2
  const b = g.bright * rim * rim
  if (g.kind === 'elliptical') {
    // A smooth de Vaucouleurs-like falloff.
    const glow = b * 0.009 * Math.exp(-5.5 * r2 ** 0.35)
    roles[CORE] = glow * 0.65
    roles[ARM_A] = glow * 0.35
    return true
  }
  if (g.kind === 'irregular') {
    let body = 0
    for (const clump of g.clumps) {
      const du = u - clump.u
      const dv = v - clump.v
      body += clump.weight * Math.exp(-(du * du + dv * dv) / (clump.size * clump.size))
    }
    const patchy = 0.4 + noise(x / 260, y / 260, g.seed)
    roles[ARM_A] = b * 0.0018 * body * patchy
    roles[ARM_B] = b * 0.0008 * body * patchy
    roles[DISC] = b * 8e-5
    let knots = 0
    for (const knot of g.knots) {
      const du = u - knot.u
      const dv = v - knot.v
      knots += knot.weight * Math.exp(-(du * du + dv * dv) / (knot.size * knot.size))
    }
    roles[KNOT] = b * 0.01 * knots
    return true
  }
  const barred = g.kind === 'barred'
  const r = Math.sqrt(r2)
  roles[CORE] =
    b * 0.01 * Math.exp(-r2 * 100) +
    (barred ? b * 0.005 * Math.exp(-(u * u) / 0.09 - (v * v) / 0.0049) : 0)
  roles[DISC] = b * 1.2e-4 * Math.exp(-r / 0.35)
  // Logarithmic arms, from the bulge or the bar's ends.
  const start = barred ? 0.3 : 0.12
  if (r < start * 0.6) return true
  const c =
    0.5 + 0.5 * Math.cos(g.arms * (Math.atan2(v, u) - g.wind * Math.log(r / start)) - g.phase)
  const c2 = c * c
  const arm =
    b * 0.003 * Math.exp(-r / 0.45) * smoothstep(start * 0.6, start * 1.4, r) * c2 * c2 * c2
  roles[ARM_A] = arm * 0.6
  roles[ARM_B] = arm * 0.4
  // Knots only matter on an arm; skip their noise between arms.
  if (arm < 1e-6) return true
  const knot = noise(x / 140, y / 140, g.seed) - 0.6
  if (knot > 0) roles[KNOT] = arm * knot * 1.5
  return true
}

// ---- Nebulae ----

export interface Nebula {
  readonly x: number
  readonly y: number
  readonly radius: number
  readonly q: number
  readonly cos: number
  readonly sin: number
  readonly seed: number
  /** Palette colours from faint to bright. */
  readonly ramp: readonly string[]
}

/** Wplace palette ramps, faint to bright: rose, magenta, teal, sea and violet. */
const RAMPS = [
  ['#780C99', '#AA38B9', '#EC1F80', '#F38DA9'],
  ['#4D31B8', '#CB007A', '#EC1F80', '#E09FF9'],
  ['#0C816E', '#10AEA6', '#13E1BE', '#BBFAF2'],
  ['#28509E', '#0F799F', '#10AEA6', '#60F7F2'],
  ['#4A4284', '#6B50F6', '#99B1FB', '#E09FF9'],
]

/** Samples a side of a nebula's cloud grid. */
const GRID = 64
const grids = new Map<Nebula, Float32Array>()
/**
 * A nebula's billows: domain-warped noise, sampled once on a grid over its box when first drawn
 * and kept. Finer wisps are added per cell in `intensity`.
 */
function cloudGrid(n: Nebula): Float32Array {
  const known = grids.get(n)
  if (known) return known
  const grid = new Float32Array(GRID * GRID)
  const scale = n.radius / 2.5
  const step = (2 * n.radius) / (GRID - 1)
  for (let j = 0; j < GRID; j++) {
    for (let i = 0; i < GRID; i++) {
      const x = (n.x - n.radius + i * step) / scale
      const y = (n.y - n.radius + j * step) / scale
      const wx = fbm(x + 5.2, y + 1.3, n.seed + 10, 2)
      const wy = fbm(x + 1.7, y + 9.2, n.seed + 20, 2)
      grid[j * GRID + i] = fbm(x + 1.6 * wx, y + 1.6 * wy, n.seed, 4)
    }
  }
  grids.set(n, grid)
  return grid
}

/**
 * How strongly a nebula glows at a world point, from 0 to 1. `cells` is how many cells a side the
 * caller averages over: wisps smaller than that average out, so they are skipped.
 */
function intensity(n: Nebula, x: number, y: number, cells = 1): number {
  const dx = x - n.x
  const dy = y - n.y
  const u = (dx * n.cos + dy * n.sin) / n.radius
  const v = (dy * n.cos - dx * n.sin) / (n.radius * n.q)
  const r2 = u * u + v * v
  if (r2 >= 1) return 0
  const grid = cloudGrid(n)
  const gx = Math.min(GRID - 1.001, Math.max(0, ((dx + n.radius) / (2 * n.radius)) * (GRID - 1)))
  const gy = Math.min(GRID - 1.001, Math.max(0, ((dy + n.radius) / (2 * n.radius)) * (GRID - 1)))
  const i = Math.floor(gx)
  const j = Math.floor(gy)
  const fx = gx - i
  const fy = gy - j
  const at = j * GRID + i
  const a = grid[at] ?? 0
  const b = grid[at + 1] ?? 0
  const c = grid[at + GRID] ?? 0
  const d = grid[at + GRID + 1] ?? 0
  const cloud = a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy
  const rim = 1 - r2
  const wisps = cells < 32 ? noise(x / 90, y / 90, n.seed + 30) - 0.5 : 0
  const grain = cells < 4 ? noise(x / 16, y / 16, n.seed + 40) - 0.5 : 0
  return Math.min(1, Math.max(0, 2.1 * rim * rim * cloud - 0.5 + 0.25 * wisps + 0.1 * grain))
}

/** The share of cells a nebula fills at full glow: even its core stays dithered, never flat. */
const COVER = 0.8

/** An 8×8 ordered dither, thresholds 0 to 63. */
const BAYER = [
  0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28,
  52, 20, 62, 30, 54, 22, 3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7,
  39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
]
const threshold = (x: number, y: number) => ((BAYER[(y & 7) * 8 + (x & 7)] ?? 0) + 0.5) / 64

/**
 * A nebula's cell at (x, y), or nothing: ordered dithering makes the share of cells present
 * follow the intensity, and picks between the two ramp colours around it.
 */
function nebulaColour(n: Nebula, x: number, y: number): string | undefined {
  const glow = intensity(n, x, y)
  if (COVER * glow <= threshold(x, y)) return undefined
  const along = glow * (n.ramp.length - 1)
  const low = Math.floor(along)
  return n.ramp[Math.min(n.ramp.length - 1, low + (along - low > threshold(x + 3, y + 5) ? 1 : 0))]
}

// ---- The layout ----

/** The seed everything in deep space grows from. */
const SEED = 2026

interface Box {
  readonly x: number
  readonly y: number
  readonly radius: number
}

const SPIRAL_LOOKS: readonly (readonly [TintName, TintName, TintName])[] = [
  ['gold', 'blue', 'indigo'],
  ['amber', 'cyan', 'blue'],
  ['gold', 'violet', 'indigo'],
  ['ember', 'pale', 'blue'],
  ['amber', 'blue', 'cyan'],
]
const ELLIPTICAL_LOOKS: readonly (readonly [TintName, TintName])[] = [
  ['amber', 'ember'],
  ['gold', 'amber'],
  ['ember', 'gold'],
]

function layout(): { galaxies: Galaxy[]; nebulae: Nebula[] } {
  const rand = rng(SEED)
  const one = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)] as T
  const between = (low: number, high: number) => low + rand() * (high - low)
  const placed: Box[] = []
  /** A free spot for something of `radius`, clear of the home field and everything placed. */
  const spot = (radius: number, gap: number): Box | undefined => {
    for (let attempt = 0; attempt < 500; attempt++) {
      const x = Math.round(UNIVERSE.x + radius + rand() * (UNIVERSE.w - 2 * radius))
      const y = Math.round(UNIVERSE.y + radius + rand() * (UNIVERSE.h - 2 * radius))
      const margin = radius + gap
      if (
        x > FIELD.x - margin &&
        x < FIELD.x + FIELD.w + margin &&
        y > FIELD.y - margin &&
        y < FIELD.y + FIELD.h + margin
      ) {
        continue
      }
      if (placed.some((box) => Math.hypot(box.x - x, box.y - y) < box.radius + radius + gap)) {
        continue
      }
      const box = { x, y, radius }
      placed.push(box)
      return box
    }
    return undefined
  }
  const orient = () => {
    const turn = rand() * Math.PI
    return { cos: Math.cos(turn), sin: Math.sin(turn) }
  }
  const clumps = (count: number, reach: number, low: number, high: number): Clump[] =>
    Array.from({ length: count }, () => {
      const angle = rand() * Math.PI * 2
      const distance = Math.sqrt(rand()) * reach
      return {
        u: Math.cos(angle) * distance,
        v: Math.sin(angle) * distance,
        size: between(low, high),
        weight: between(0.5, 1),
      }
    })

  const galaxy = (kind: Kind, radius: number, gap: number): Galaxy | undefined => {
    const box = spot(radius, gap)
    if (!box) return undefined
    const seed = Math.floor(rand() * 1e9)
    const base = {
      kind,
      ...box,
      ...orient(),
      bright: between(0.75, 1.3),
      seed,
      arms: 2,
      wind: 0,
      phase: 0,
      clumps: [] as Clump[],
      knots: [] as Clump[],
    }
    const knot = population('knot', 0.2)
    if (kind === 'elliptical') {
      const [core, outer] = one(ELLIPTICAL_LOOKS)
      const glow = population(outer, 0)
      return {
        ...base,
        q: between(0.55, 1),
        populations: [population(core, 0.1), glow, glow, knot, glow],
      }
    }
    if (kind === 'irregular') {
      return {
        ...base,
        q: between(0.6, 1),
        clumps: clumps(Math.floor(between(5, 9)), 0.5, 0.15, 0.35),
        knots: clumps(Math.floor(between(3, 8)), 0.6, 0.03, 0.07),
        populations: [
          population('blue', 0.15),
          population(one(['blue', 'cyan'] as const), 0.15),
          population('pale', 0.1),
          knot,
          population('pale', 0),
        ],
      }
    }
    const [core, a, b] = one(SPIRAL_LOOKS)
    return {
      ...base,
      q: between(0.35, 1),
      arms: kind === 'barred' ? 2 : one([2, 2, 2, 3, 4]),
      wind: kind === 'barred' ? between(1.2, 3) : between(1.6, 4.8),
      phase: kind === 'barred' ? 0 : rand() * Math.PI * 2,
      populations: [
        population(core, 0.1),
        population(a, 0.15),
        population(b, 0.15),
        knot,
        population('pale', 0),
      ],
    }
  }

  const galaxies: Galaxy[] = []
  const nebulae: Nebula[] = []
  const add = (made: Galaxy | undefined) => {
    if (made) galaxies.push(made)
  }
  // The large ones first, while there is room for them.
  const LARGE: readonly (readonly [Kind, number])[] = [
    ['elliptical', 12000],
    ['spiral', 11000],
    ['barred', 9500],
    ['spiral', 8500],
    ['elliptical', 8000],
    ['spiral', 7000],
    ['barred', 6500],
    ['spiral', 6000],
    ['irregular', 5000],
    ['spiral', 5000],
    ['elliptical', 5000],
    ['barred', 4500],
    ['irregular', 4000],
    ['spiral', 4000],
    ['elliptical', 3500],
    ['irregular', 3000],
    ['spiral', 3000],
    ['spiral', 2500],
  ]
  for (const [kind, radius] of LARGE) add(galaxy(kind, radius, 4000))
  for (const radius of [9000, 7500, 6500, 5500, 5000, 4200, 3600, 3000, 2600, 2200, 1800, 1500]) {
    const box = spot(radius, 2000)
    if (!box) continue
    nebulae.push({
      ...box,
      ...orient(),
      q: between(0.45, 1),
      seed: Math.floor(rand() * 1e9),
      ramp: one(RAMPS),
    })
  }
  // Distant ones: smudges a few pixels across when the whole universe shows.
  const KINDS: readonly Kind[] = [
    'spiral',
    'spiral',
    'barred',
    'elliptical',
    'elliptical',
    'irregular',
  ]
  for (let n = 0; n < 110; n++) add(galaxy(one(KINDS), Math.round(between(500, 1800)), 800))
  return { galaxies, nebulae }
}

const layoutResult = layout()
/** Every galaxy beyond the home field, the large ones first. */
export const GALAXIES: readonly Galaxy[] = layoutResult.galaxies
export const NEBULAE: readonly Nebula[] = layoutResult.nebulae

/** Decimal places the description keeps: far finer than any pixel, far coarser than rounding error. */
const DESCRIPTION_PLACES = 6

/**
 * Everything that defines deep space, for the sky's version. The build writes tiles under the
 * version Node computes and the page asks for them under the one the browser computes, and the two
 * engines' `Math.cos` and the like can differ in the last digit, so numbers are rounded first.
 */
export const UNIVERSE_DESCRIPTION: string = JSON.stringify(
  [
    UNIVERSE,
    BACKGROUND,
    EXACT_LEVELS,
    GALAXIES,
    NEBULAE,
    POPULATIONS.map(({ small, bright, share }) => [small, bright, share]),
  ],
  (_, value: unknown) =>
    typeof value === 'number' ? Number(value.toFixed(DESCRIPTION_PLACES)) : value,
)

const overlaps = (box: Box, left: number, top: number, right: number, bottom: number) =>
  box.x + box.radius > left &&
  box.x - box.radius < right &&
  box.y + box.radius > top &&
  box.y - box.radius < bottom

const insideField = (left: number, top: number, right: number, bottom: number) =>
  left >= FIELD.x && right <= FIELD.x + FIELD.w && top >= FIELD.y && bottom <= FIELD.y + FIELD.h

const touchesField = (left: number, top: number, right: number, bottom: number) =>
  right > FIELD.x && left < FIELD.x + FIELD.w && bottom > FIELD.y && top < FIELD.y + FIELD.h

// ---- Stars, cell by cell ----

type Emit = (x: number, y: number, colour: string) => void

/** Place a star in its chunk, shifted in whole if it would spill out; none touch the home field. */
function place(sprite: Sprite, x: number, y: number, chunkX: number, chunkY: number, emit: Emit) {
  const left = Math.min(x, chunkX + CHUNK - sprite.w)
  const top = Math.min(y, chunkY + CHUNK - sprite.h)
  if (touchesField(left, top, left + sprite.w, top + sprite.h)) return
  for (const { dx, dy, colour } of sprite.cells) emit(left + dx, top + dy, colour)
}

const BACKGROUND_STREAM = 0xb4c6
const GALAXY_STREAM = 0x6a1a

/** The chance a chunk has no background star at all: most chunks stop at one hash. */
const NO_BACKGROUND = Math.exp(-BACKGROUND * CHUNK * CHUNK)

/** The background stars of one chunk. */
function backgroundStars(cx: number, cy: number, emit: Emit) {
  const x0 = cx * CHUNK
  const y0 = cy * CHUNK
  const u = unit(hash(cx, cy, BACKGROUND_STREAM))
  if (u <= NO_BACKGROUND || insideField(x0, y0, x0 + CHUNK, y0 + CHUNK)) return
  const count = poisson(BACKGROUND * CHUNK * CHUNK, u, 0)
  const rand = rng(hash(cy, cx, BACKGROUND_STREAM))
  for (let n = 0; n < count; n++) {
    const pop = POPULATIONS[BACKGROUND_POPULATIONS[Math.floor(rand() * 3)] ?? 0]
    const sprite = pop && pick(pop, rand)
    const x = x0 + Math.floor(rand() * CHUNK)
    const y = y0 + Math.floor(rand() * CHUNK)
    if (sprite) place(sprite, x, y, x0, y0, emit)
  }
}

/** Expected stars per cell by population at one sub-square, and the populations present there. */
const expected = new Float64Array(POPULATIONS.length)
const touched: number[] = []

/** The galaxies' stars in one chunk, drawn from their density on a grid of sub-squares. */
function galaxyStars(cx: number, cy: number, candidates: readonly Galaxy[], emit: Emit) {
  const x0 = cx * CHUNK
  const y0 = cy * CHUNK
  const here = candidates.filter((g) => overlaps(g, x0, y0, x0 + CHUNK, y0 + CHUNK))
  if (here.length === 0) return
  const rand = rng(hash(cx, cy, GALAXY_STREAM))
  for (let sy = 0; sy < CHUNK; sy += SUB) {
    for (let sx = 0; sx < CHUNK; sx += SUB) {
      for (const g of here) {
        if (!galaxyDensity(g, x0 + sx + SUB / 2, y0 + sy + SUB / 2)) continue
        for (let role = 0; role < ROLES; role++) {
          const perCell = roles[role] ?? 0
          const pop = g.populations[role] ?? 0
          if (perCell <= 0) continue
          if ((expected[pop] ?? 0) === 0) touched.push(pop)
          expected[pop] = (expected[pop] ?? 0) + perCell
        }
      }
      for (const pop of touched) {
        const count = poisson((expected[pop] ?? 0) * SUB * SUB, rand(), rand())
        expected[pop] = 0
        const stars = POPULATIONS[pop]
        if (!stars) continue
        for (let n = 0; n < count; n++) {
          const sprite = pick(stars, rand)
          const x = x0 + sx + Math.floor(rand() * SUB)
          const y = y0 + sy + Math.floor(rand() * SUB)
          if (sprite) place(sprite, x, y, x0, y0, emit)
        }
      }
      touched.length = 0
    }
  }
}

/** Every deep star in chunk (cx, cy), the same on every call: background, then galaxies. */
export function deepStars(cx: number, cy: number, emit: Emit): void {
  backgroundStars(cx, cy, emit)
  galaxyStars(cx, cy, GALAXIES, emit)
}

// ---- Tiles ----

/** Where a tile's pixels go: cells, or whole pixels' expected sums, each with its weight. */
export interface Sink {
  /** One cell, `weight` its share of its pixel's brightness. */
  cell(x: number, y: number, colour: string, weight: number): void
  /** Pixel `index` of the tile: `weight` in all, and each channel's sum weighted alike. */
  pixel(index: number, weight: number, r: number, g: number, b: number): void
}

/** Whether a world rect holds any nebula, so a tile of nebulae there is worth building. */
export const nebulaeIn = (left: number, top: number, right: number, bottom: number): boolean =>
  NEBULAE.some((n) => overlaps(n, left, top, right, bottom))

/** A nebula's cells in a rect, exactly. */
function nebulaCells(
  n: Nebula,
  left: number,
  top: number,
  right: number,
  bottom: number,
  sink: Sink,
) {
  const x1 = Math.min(right, Math.ceil(n.x + n.radius))
  const y1 = Math.min(bottom, Math.ceil(n.y + n.radius))
  for (let y = Math.max(top, Math.floor(n.y - n.radius)); y < y1; y++) {
    for (let x = Math.max(left, Math.floor(n.x - n.radius)); x < x1; x++) {
      const colour = nebulaColour(n, x, y)
      if (colour) sink.cell(x, y, colour, 1)
    }
  }
}

/** The nebulae's cells in level-0 tile (tx, ty), each weighing a whole pixel. */
export function nebulaTile(tx: number, ty: number, sink: Sink): void {
  const left = tx * CHUNK
  const top = ty * CHUNK
  for (const n of NEBULAE) {
    if (overlaps(n, left, top, left + CHUNK, top + CHUNK)) {
      nebulaCells(n, left, top, left + CHUNK, top + CHUNK, sink)
    }
  }
}

/** The range of a tile's pixels a box covers, at `per` cells a pixel. */
function pixelRange(box: Box, left: number, top: number, per: number) {
  return {
    x0: Math.max(0, Math.floor((box.x - box.radius - left) / per)),
    y0: Math.max(0, Math.floor((box.y - box.radius - top) / per)),
    x1: Math.min(CHUNK - 1, Math.floor((box.x + box.radius - left) / per)),
    y1: Math.min(CHUNK - 1, Math.floor((box.y + box.radius - top) / per)),
  }
}

const lam = new Float64Array(CHUNK * CHUNK)
const cells = new Float64Array(CHUNK * CHUNK)
const reds = new Float64Array(CHUNK * CHUNK)
const greens = new Float64Array(CHUNK * CHUNK)
const blues = new Float64Array(CHUNK * CHUNK)
const GRAIN_STREAM = 0x97a1
/** Up to this many stars in a far pixel are sized one by one; beyond, they fill it regardless. */
const SIZED_STARS = 8
/**
 * Star sizes relative to the mean, as a galaxy's mix of small and bright stars draws them, laid out
 * so a uniform pick from the table draws a size with its true chance.
 */
const STAR_SIZES = (() => {
  const BRIGHT_SHARE = 0.12
  const sizes = [
    ...SMALL.map((name) => [
      spriteOf(name, DEEP_TINTS.gold).cells.length,
      (1 - BRIGHT_SHARE) / SMALL.length,
    ]),
    ...BRIGHT.map((name) => [
      spriteOf(name, DEEP_TINTS.gold).cells.length,
      BRIGHT_SHARE / BRIGHT.length,
    ]),
  ] as const
  const mean = sizes.reduce((sum, [cells, chance]) => sum + cells * chance, 0)
  const SLOTS = 100
  return sizes.flatMap(([cells, chance]) => Array(Math.round(chance * SLOTS)).fill(cells / mean))
})()

/**
 * Galaxies far out: each pixel's expected stars from the formulas, then a Poisson draw seeded by
 * the pixel, so a galaxy sparkles as box-filtered stars do without generating any.
 */
function galaxyGlow(
  level: number,
  tx: number,
  ty: number,
  galaxies: readonly Galaxy[],
  stats: PopulationStats,
  starWeight: number,
  sink: Sink,
) {
  const per = 1 << level
  const left = tx * CHUNK * per
  const top = ty * CHUNK * per
  lam.fill(0)
  cells.fill(0)
  reds.fill(0)
  greens.fill(0)
  blues.fill(0)
  // What one star of each of a galaxy's roles adds, in the colours shown.
  const role = new Float64Array(ROLES * 4)
  for (const g of galaxies) {
    for (let at = 0; at < ROLES; at++) {
      const pop = g.populations[at] ?? 0
      role[at * 4] = stats.cells[pop] ?? 0
      role[at * 4 + 1] = stats.r[pop] ?? 0
      role[at * 4 + 2] = stats.g[pop] ?? 0
      role[at * 4 + 3] = stats.b[pop] ?? 0
    }
    const { x0, y0, x1, y1 } = pixelRange(g, left, top, per)
    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        if (!galaxyDensity(g, left + (px + 0.5) * per, top + (py + 0.5) * per)) continue
        const index = py * CHUNK + px
        let total = 0
        let count = 0
        let r = 0
        let gr = 0
        let b = 0
        for (let at = 0; at < ROLES; at++) {
          const perCell = roles[at] ?? 0
          total += perCell
          count += perCell * (role[at * 4] ?? 0)
          r += perCell * (role[at * 4 + 1] ?? 0)
          gr += perCell * (role[at * 4 + 2] ?? 0)
          b += perCell * (role[at * 4 + 3] ?? 0)
        }
        lam[index] = (lam[index] ?? 0) + total
        cells[index] = (cells[index] ?? 0) + count
        reds[index] = (reds[index] ?? 0) + r
        greens[index] = (greens[index] ?? 0) + gr
        blues[index] = (blues[index] ?? 0) + b
      }
    }
  }
  const area = per * per
  const gx = tx * CHUNK
  const gy = ty * CHUNK
  for (let at = 0; at < lam.length; at++) {
    const perCell = lam[at] ?? 0
    if (perCell <= 0) continue
    const px = at % CHUNK
    const py = (at - px) / CHUNK
    const mean = perCell * area
    const u = unit(hash(gx + px, gy + py, GRAIN_STREAM + level))
    const v = mean > 30 ? unit(hash(gy + py, gx + px, GRAIN_STREAM - level)) : 0
    const stars = poisson(mean, u, v)
    if (stars === 0) continue
    // A few stars in a pixel each take their own size, as sprites do: a dot glows faintly where a
    // sparkle fills the pixel, so averaging their sizes would light the pixel too brightly.
    let size = stars
    if (stars <= SIZED_STARS) {
      size = 0
      for (let star = 0; star < stars; star++) {
        const pick = unit(hash(gx + px, gy + py, GRAIN_STREAM + 97 * (star + 1) + level))
        size += STAR_SIZES[Math.floor(pick * STAR_SIZES.length)] ?? 1
      }
    }
    const scale = (starWeight * size) / perCell
    sink.pixel(
      at,
      (cells[at] ?? 0) * scale,
      (reds[at] ?? 0) * scale,
      (greens[at] ?? 0) * scale,
      (blues[at] ?? 0) * scale,
    )
  }
}

/** A nebula far out: each pixel's expected coverage and ramp colours, as the dither averages. */
function nebulaGlow(
  n: Nebula,
  level: number,
  left: number,
  top: number,
  visible: (colour: string) => boolean,
  sink: Sink,
) {
  const per = 1 << level
  const area = per * per
  const last = n.ramp.length - 1
  const ramp = n.ramp.map((colour) => (visible(colour) ? rgbOf(colour) : undefined))
  const blend = (index: number, step: number, weight: number) => {
    const rgb = ramp[step]
    if (!rgb || weight <= 0) return
    sink.pixel(index, weight, rgb[0] * weight, rgb[1] * weight, rgb[2] * weight)
  }
  const { x0, y0, x1, y1 } = pixelRange(n, left, top, per)
  for (let py = y0; py <= y1; py++) {
    for (let px = x0; px <= x1; px++) {
      const glow = intensity(n, left + (px + 0.5) * per, top + (py + 0.5) * per, per)
      if (glow <= 0) continue
      const along = glow * last
      const low = Math.floor(along)
      const share = along - low
      const cover = area * COVER * glow
      blend(py * CHUNK + px, low, cover * (1 - share))
      blend(py * CHUNK + px, Math.min(last, low + 1), cover * share)
    }
  }
}

/**
 * Deep space's share of a tile at `level`: background stars always star by star; galaxies star by
 * star up to `EXACT_LEVELS` and from their formulas above; nebulae cell by cell at level 0 and
 * from their intensity above. Star cells weigh `starWeight`, nebula cells 1. It yields after
 * each step of a millisecond or so, so a tile can be built across frames; run it to the end to
 * build one at once.
 */
export function* deepTile(
  level: number,
  tx: number,
  ty: number,
  starWeight: number,
  visible: (colour: string) => boolean,
  sink: Sink,
): Generator<void, void> {
  const per = 1 << level
  const span = CHUNK * per
  const left = tx * span
  const top = ty * span
  const right = left + span
  const bottom = top + span
  if (insideField(left, top, right, bottom)) return
  const emit: Emit = (x, y, colour) => sink.cell(x, y, colour, starWeight)
  // Background chunks inside the universe; the camera never sees past it.
  const cx0 = Math.floor(Math.max(left, UNIVERSE.x) / CHUNK)
  const cy0 = Math.floor(Math.max(top, UNIVERSE.y) / CHUNK)
  const cx1 = Math.min(right, UNIVERSE.x + UNIVERSE.w) / CHUNK
  const cy1 = Math.min(bottom, UNIVERSE.y + UNIVERSE.h) / CHUNK
  for (let cy = cy0; cy < cy1; cy++) {
    for (let cx = cx0; cx < cx1; cx++) backgroundStars(cx, cy, emit)
    yield
  }
  const galaxies = GALAXIES.filter((g) => overlaps(g, left, top, right, bottom))
  if (galaxies.length > 0 && level <= EXACT_LEVELS) {
    for (let cy = top / CHUNK; cy < bottom / CHUNK; cy++) {
      for (let cx = left / CHUNK; cx < right / CHUNK; cx++) {
        galaxyStars(cx, cy, galaxies, emit)
        yield
      }
    }
  } else if (galaxies.length > 0) {
    // One step: it fills shared buffers, which another tile's build must not meet half full.
    galaxyGlow(level, tx, ty, galaxies, populationStats(visible), starWeight, sink)
    yield
  }
  for (const n of NEBULAE) {
    if (!overlaps(n, left, top, right, bottom)) continue
    if (level === 0) nebulaCells(n, left, top, right, bottom, sink)
    else nebulaGlow(n, level, left, top, visible, sink)
    yield
  }
}
