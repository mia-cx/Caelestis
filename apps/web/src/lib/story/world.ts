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

const SPRITES: Record<string, readonly string[]> = {
  sparkle: ['...G...', '...G...', '..GOG..', 'GGOWOGG', '..GOG..', '...G...', '...G...'],
  plus: ['.G.', 'GWG', '.G.'],
  twinkle: ['..B..', '.BWB.', 'BWWWB', '.BWB.', '..B..'],
  dot: ['O'],
}
const SPRITE_COLOURS: Record<string, string> = { G: GOLD, O: ORANGE, W: WHITE, B: BLUE }

/** A tiny seeded random source, so the sky is the same on every visit. */
function random(seed: number) {
  let state = seed
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296
    return state / 4294967296
  }
}

function sprite(name: string, left: number, top: number): Cell[] {
  const rows = SPRITES[name] ?? []
  return rows.flatMap((row, y) =>
    [...row].flatMap((key, x) => {
      const colour = SPRITE_COLOURS[key]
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

/** Stars across a field about 260 × 150 cells around the moon. */
function stars(): Cell[] {
  const next = random(7)
  const names = ['sparkle', 'plus', 'plus', 'twinkle', 'dot', 'dot', 'dot']
  const cells: Cell[] = []
  for (let n = 0; n < 90; n++) {
    const x = Math.round(next() * 260 - 124)
    const y = Math.round(next() * 150 - 67)
    // Keep the moon's neighbourhood and the claims clear, so each reads on its own up close.
    if (Math.abs(x - 6) < 22 && Math.abs(y - 8) < 18) continue
    if (x > 40 && x < 94 && y > -44 && y < -2) continue
    const name = names[Math.floor(next() * names.length)] ?? 'dot'
    cells.push(...sprite(name, x, y))
  }
  return cells
}

/**
 * The galaxy the moon lives in: the moon sits in an outer arm, so zooming out from it reveals the
 * arms, then the bulge, then the whole spiral. Thousands of one-cell stars fill a square field
 * around it, which the sky camera never looks past, so the screen is never empty at the edges.
 */
export const GALAXY_CENTRE = { x: -420, y: 180 }
const FIELD_HALF = 1500
/** The square the sky fills, in cells. */
export const FIELD = {
  x: GALAXY_CENTRE.x - FIELD_HALF,
  y: GALAXY_CENTRE.y - FIELD_HALF,
  w: FIELD_HALF * 2,
  h: FIELD_HALF * 2,
}

/** Arm stars are blue and indigo, the bulge gold and orange, and pink dots mark star-forming knots. */
const ARM = [BLUE, '#7DC7FF', '#99B1FB', WHITE, BLUE, '#7DC7FF']
const BULGE = [GOLD, ORANGE, '#F9DD3B', GOLD, WHITE]
const KNOTS = ['#EC1F80', '#E09FF9', '#F38DA9']
const DUST = ['#99B1FB', WHITE, '#B5AEF1', '#7A71C4']

/** Areas kept clear so their templates read on their own up close: the moon, the claims, the studio. */
const CLEAR = [
  { x: -16, y: -10, w: 45, h: 36 },
  { x: 40, y: -44, w: 54, h: 42 },
  { x: 360, y: -140, w: 280, h: 320 },
]
const clear = (x: number, y: number) =>
  CLEAR.some((box) => x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h)

function galaxy(): Cell[] {
  const next = random(23)
  const gauss = () => Math.sqrt(-2 * Math.log(next() || 1e-9)) * Math.cos(2 * Math.PI * next())
  const pick = (colours: readonly string[]) => colours[Math.floor(next() * colours.length)] ?? WHITE
  const cells = new Map<string, Cell>()
  const put = (x: number, y: number, colour: string) => {
    const cx = Math.round(x)
    const cy = Math.round(y)
    if (clear(cx, cy)) return
    cells.set(`${cx},${cy}`, { x: cx, y: cy, colour, painted: colour })
  }
  // A tilted disc: squash the galaxy's own y, then turn it.
  const TILT = 0.62
  const TURN = -0.45
  const place = (r: number, theta: number, colour: string) => {
    const gx = Math.cos(theta) * r
    const gy = Math.sin(theta) * r * TILT
    put(
      GALAXY_CENTRE.x + gx * Math.cos(TURN) - gy * Math.sin(TURN),
      GALAXY_CENTRE.y + gx * Math.sin(TURN) + gy * Math.cos(TURN),
      colour,
    )
  }
  // Two arms winding out from the bulge.
  for (let n = 0; n < 16000; n++) {
    const along = next() ** 0.85
    const r = 110 + along * 1200
    const theta = along * 3.4 * Math.PI + (n % 2) * Math.PI + gauss() * (0.05 + 18 / r)
    const knot = next() < 0.03
    place(r + gauss() * (10 + r * 0.05), theta, knot ? pick(KNOTS) : pick(ARM))
  }
  // The bulge.
  for (let n = 0; n < 6000; n++) {
    place(Math.abs(gauss()) * 120, next() * Math.PI * 2, pick(BULGE))
  }
  // The disc between the arms, thinning outwards.
  for (let n = 0; n < 5000; n++) {
    place(1300 * Math.sqrt(next()) ** 1.4, next() * Math.PI * 2, pick(DUST))
  }
  // Foreground stars across the whole field.
  for (let n = 0; n < 7000; n++) {
    put(FIELD.x + next() * FIELD.w, FIELD.y + next() * FIELD.h, pick(DUST))
  }
  return [...cells.values()]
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

export const MOON_CENTRE = { x: 6.5, y: 8 }
/** The moon as the visitor finds it: a few pixels missing, a few painted wrong. */
export const MOON_CELLS: readonly Cell[] = MOON
/** The sky, one cell per key: the galaxy, then the nearby stars and the claims drawn over it. */
export const STAR_CELLS: readonly Cell[] = [
  ...new Map(
    [
      ...weather(galaxy(), 13, 0.02),
      ...weather(stars(), 11, 0.3),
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
