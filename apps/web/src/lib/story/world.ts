import { type PresenceColour, presenceColour } from '@caelestis/shared'
import { type Cell, cellKey, CELLS as MOON } from '../demo/artwork.js'

/**
 * The homepage canvas: a stretch of the Wplace map. The Caelestis moon sits at the origin for the
 * visitor to paint, star templates scatter around it, and friends paint in claims nearby. Every
 * template here is original art; the stars are drawn below.
 */

/** Wplace colours (packages/shared/src/palette.ts), picked to read on light and dark map alike. */
const GOLD = '#F6AA09'
const ORANGE = '#FF7F27'
const BLUE = '#4093E4'
const WHITE = '#FFFFFF'

/** Pixels a griefer leaves behind: colours that never belong to a star. */
const GRIEF = ['#ED1C24', '#13E67B', '#0EB968', '#87FF5E']

export const SPRITES: Record<string, readonly string[]> = {
  sparkle: ['...G...', '...G...', '..GOG..', 'GGOWOGG', '..GOG..', '...G...', '...G...'],
  plus: ['.G.', 'GWG', '.G.'],
  twinkle: ['..B..', '.BWB.', 'BWWWB', '.BWB.', '..B..'],
  dot: ['O'],
}
/** A sprite's letters, in Wplace colours: gold stars by default, recoloured for the galaxy's regions. */
export type Tint = Readonly<Record<string, string>>
const SPRITE_COLOURS: Tint = { G: GOLD, O: ORANGE, W: WHITE, B: BLUE }

/** A tiny seeded random source, so the sky is the same on every visit. */
function random(seed: number) {
  let state = seed
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296
    return state / 4294967296
  }
}

function sprite(name: string, left: number, top: number, tint: Tint = SPRITE_COLOURS): Cell[] {
  const rows = SPRITES[name] ?? []
  return rows.flatMap((row, y) =>
    [...row].flatMap((key, x) => {
      const colour = tint[key]
      return colour ? [{ x: left + x, y: top + y, colour, painted: colour }] : []
    }),
  )
}

/** Where the friends chapter looks: a stretch of sky with work left. */
export const ALLIANCE_CENTRE = { x: 68, y: -24 }

export interface Painter {
  readonly name: string
  /** The colour Wplace and Caelestis give this painter, from their Wplace user id. */
  readonly colour: PresenceColour['rgb']
  /** Their claim, in cells: where their viewport locks in. */
  readonly claim: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
}

const painter = (name: string, wplaceUserId: number, claim: Painter['claim']): Painter => ({
  name,
  colour: presenceColour(wplaceUserId).rgb,
  claim,
})

// Ids picked for pink, violet and emerald, which stand apart from the stars' gold and blue.
export const PAINTERS: readonly Painter[] = [
  painter('patch', 4_810_020, { x: 46, y: -38, w: 20, h: 14 }),
  painter('lune', 4_810_017, { x: 70, y: -40, w: 20, h: 16 }),
  painter('vega', 4_810_012, { x: 56, y: -20, w: 22, h: 14 }),
]

/** A few stars around the moon, no denser than the arm it lies in, so the hero has a sky. */
function stars(): Cell[] {
  const next = random(7)
  const names = ['sparkle', 'plus', 'plus', 'twinkle', 'dot', 'dot', 'dot']
  const cells: Cell[] = []
  for (let n = 0; n < 60; n++) {
    // A rough normal spread: the sum of three uniform draws.
    const spread = () => next() + next() + next() - 1.5
    const x = Math.round(6 + spread() * 120)
    const y = Math.round(8 + spread() * 70)
    // Keep the moon's neighbourhood and the claims clear, so each reads on its own up close.
    // A sprite is up to 7 cells from its top-left corner; keep it two cells off the moon.
    if (x > -10 && x < 16 && y > -10 && y < 19) continue
    if (x > 40 && x < 94 && y > -44 && y < -2) continue
    const name = names[Math.floor(next() * names.length)] ?? 'dot'
    cells.push(...sprite(name, x, y))
  }
  return cells
}

/**
 * The galaxy the moon lives in, built from the same star templates as the moon's sky, so a star is
 * the same size wherever it is. The moon sits in an outer arm: zooming out from it reveals the
 * arms, then the bulge, then the whole spiral, thousands of cells across. Stars fill a square
 * field around it, which the sky camera never looks past, so the screen is never empty at the
 * edges.
 */
export const GALAXY_CENTRE = { x: -4300, y: 2100 }
/** Where the studio's planet starts, in the clearing kept for it. */
export const STUDIO_CENTRE = { x: 500, y: 20 }
const GALAXY_RADIUS = 6200
/** Where the arms start turning, chosen so one arm runs through the moon. */
const ARM_PHASE = 1.482
const FIELD_HALF = 8000
/** The square the home galaxy's stars fill, in cells; deep space (`universe.ts`) lies around it. */
export const FIELD = {
  x: GALAXY_CENTRE.x - FIELD_HALF,
  y: GALAXY_CENTRE.y - FIELD_HALF,
  w: FIELD_HALF * 2,
  h: FIELD_HALF * 2,
}

/** Arm stars are blue and indigo, the bulge gold, and pink knots mark where stars are forming. */
export const TINTS = {
  gold: SPRITE_COLOURS,
  blue: { G: '#7DC7FF', O: BLUE, W: WHITE, B: BLUE },
  indigo: { G: '#99B1FB', O: '#6B50F6', W: WHITE, B: '#99B1FB' },
  knot: { G: '#F38DA9', O: '#EC1F80', W: WHITE, B: '#E09FF9' },
  pale: { G: '#B5AEF1', O: '#99B1FB', W: WHITE, B: '#7DC7FF' },
} satisfies Record<string, Tint>

/** Areas kept clear so their templates read on their own up close: the moon, the claims, the studio. */
const CLEAR = [
  { x: -5, y: -5, w: 24, h: 27 },
  { x: 40, y: -44, w: 54, h: 42 },
  { x: 360, y: -140, w: 280, h: 320 },
]
const clear = (x: number, y: number) =>
  CLEAR.some((box) => x >= box.x - 7 && x < box.x + box.w && y >= box.y - 7 && y < box.y + box.h)

function galaxy(): Cell[] {
  const next = random(23)
  const gauss = () => Math.sqrt(-2 * Math.log(next() || 1e-9)) * Math.cos(2 * Math.PI * next())
  const one = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T
  const cells: Cell[] = []
  const star = (x: number, y: number, names: readonly string[], tint: Tint) => {
    const left = Math.round(x)
    const top = Math.round(y)
    if (!clear(left, top)) cells.push(...sprite(one(names), left, top, tint))
  }
  // A tilted disc: squash the galaxy's own y, then turn it.
  const TILT = 0.62
  const TURN = -0.45
  const place = (r: number, theta: number, names: readonly string[], tint: Tint) => {
    const gx = Math.cos(theta) * r
    const gy = Math.sin(theta) * r * TILT
    star(
      GALAXY_CENTRE.x + gx * Math.cos(TURN) - gy * Math.sin(TURN),
      GALAXY_CENTRE.y + gx * Math.sin(TURN) + gy * Math.cos(TURN),
      names,
      tint,
    )
  }
  const SMALL = ['plus', 'plus', 'dot', 'dot', 'twinkle']
  const BRIGHT = ['sparkle', 'twinkle', 'plus']
  // Two arms winding out from the bulge.
  for (let n = 0; n < 22000; n++) {
    const along = next() ** 0.85
    const r = 700 + along * (GALAXY_RADIUS - 700)
    const theta = ARM_PHASE + along * 3.4 * Math.PI + (n % 2) * Math.PI + gauss() * (0.05 + 110 / r)
    const knot = next() < 0.04
    const tint = knot ? TINTS.knot : next() < 0.6 ? TINTS.blue : TINTS.indigo
    place(r + gauss() * (60 + r * 0.05), theta, next() < 0.15 ? BRIGHT : SMALL, tint)
  }
  // The bulge.
  for (let n = 0; n < 9000; n++) {
    place(Math.abs(gauss()) * 750, next() * Math.PI * 2, next() < 0.1 ? BRIGHT : SMALL, TINTS.gold)
  }
  // The disc between the arms, thinning outwards.
  for (let n = 0; n < 6000; n++) {
    place(GALAXY_RADIUS * Math.sqrt(next()) ** 1.4, next() * Math.PI * 2, SMALL, TINTS.pale)
  }
  // Foreground stars across the whole field.
  for (let n = 0; n < 9000; n++) {
    star(
      FIELD.x + next() * FIELD.w,
      FIELD.y + next() * FIELD.h,
      SMALL,
      one([TINTS.pale, TINTS.gold, TINTS.blue]),
    )
  }
  return cells
}

/** A small constellation inside every claim, so each friend has work in reach. */
const claimed = (): Cell[] =>
  PAINTERS.flatMap(({ claim }) => [
    ...sprite('sparkle', claim.x + 3, claim.y + 3),
    ...sprite('twinkle', claim.x + 12, claim.y + 5),
    ...sprite('plus', claim.x + 6, claim.y + 10),
  ])

/**
 * Damage a share of cells: some unpainted, some griefed. A seeded source keeps it identical per
 * visit, which keeps the zoomed-out view's markers in the same places.
 */
function weather(cells: Cell[], seed: number, share: number): Cell[] {
  const next = random(seed)
  return cells.map((cell) => {
    const roll = next()
    if (roll > share) return cell
    if (roll > share / 2) return { ...cell, painted: null }
    return { ...cell, painted: GRIEF[Math.floor(next() * GRIEF.length)] ?? GRIEF[0] ?? null }
  })
}

/**
 * The three stars just below and right of the moon, left unpainted, so the first stars the visitor
 * sees show what an overlay looks like over pixels nobody has placed yet.
 */
const UNPAINTED_BY_MOON = { x: 10, y: 11, w: 15, h: 11 }
const unpaint = (cells: Cell[], { x, y, w, h }: typeof UNPAINTED_BY_MOON): Cell[] =>
  cells.map((cell) =>
    cell.x >= x && cell.x < x + w && cell.y >= y && cell.y < y + h
      ? { ...cell, painted: null }
      : cell,
  )

export const MOON_CENTRE = { x: 6.5, y: 8 }
/** The moon as the visitor finds it: a few pixels missing, a few painted wrong. */
export const MOON_CELLS: readonly Cell[] = MOON
/** The sky, one cell per key: the galaxy, then the nearby stars and the claims drawn over it. */
export const STAR_CELLS: readonly Cell[] = [
  ...new Map(
    [
      ...weather(galaxy(), 13, 0.005),
      ...unpaint(weather(stars(), 11, 0.08), UNPAINTED_BY_MOON),
      ...weather(claimed(), 5, 0.5),
    ].map((cell) => [cellKey(cell), cell]),
  ).values(),
]

/** Star cells inside a claim that still need work, in the order a painter reaches them. */
export function workIn(claim: Painter['claim'], cells: readonly Cell[]): Cell[] {
  return cells
    .filter(
      (cell) =>
        cell.painted !== cell.colour &&
        cell.x >= claim.x &&
        cell.x < claim.x + claim.w &&
        cell.y >= claim.y &&
        cell.y < claim.y + claim.h,
    )
    .sort((a, b) => a.y - b.y || a.x - b.x)
}

export { cellKey }
