import { type Cell, cellKey, CELLS as MOON } from '../demo/artwork.js'

/**
 * The homepage story's canvas: a night sky painted on Wplace. The Caelestis moon sits at the
 * origin, star templates scatter around it, and painters work through what is left. Every
 * template here is original art; the stars are drawn below.
 */

/** The map under the paint: a night sky. */
export const SKY = '#1A1B3D'

/** Wplace colours (packages/shared/src/palette.ts). */
const YELLOW = '#F9DD3B'
const LIGHT_YELLOW = '#FFFABC'
const WHITE = '#FFFFFF'
const LIGHT_BLUE = '#99B1FB' // Light Indigo

/** Pixels a griefer leaves behind: colours that never belong to a star. */
const GRIEF = ['#ED1C24', '#13E67B', '#AA38B9', '#E45C1A']

const SPRITES: Record<string, readonly string[]> = {
  sparkle: ['...Y...', '...Y...', '..YLY..', 'YYLWLYY', '..YLY..', '...Y...', '...Y...'],
  plus: ['.Y.', 'YWY', '.Y.'],
  twinkle: ['..B..', '.BWB.', 'BWWWB', '.BWB.', '..B..'],
  dot: ['L'],
}
const SPRITE_COLOURS: Record<string, string> = {
  Y: YELLOW,
  L: LIGHT_YELLOW,
  W: WHITE,
  B: LIGHT_BLUE,
}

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

/** The moon starts clean; the hero's loop grieves and repairs it. */
export const MOON_CELLS: readonly Cell[] = MOON.map((cell) => ({ ...cell, painted: cell.colour }))
/** Where the alliance chapter looks: a stretch of sky with work left. */
export const ALLIANCE_CENTRE = { x: 68, y: -24 }

export interface Painter {
  readonly name: string
  readonly colour: string
  /** Their claim, in cells. */
  readonly claim: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
}

export const PAINTERS: readonly Painter[] = [
  { name: 'patch', colour: '#F38DA9', claim: { x: 46, y: -38, w: 20, h: 14 } },
  { name: 'lune', colour: '#99B1FB', claim: { x: 70, y: -40, w: 20, h: 16 } },
  { name: 'vega', colour: '#87FF5E', claim: { x: 56, y: -20, w: 22, h: 14 } },
]

/** A small constellation inside every claim, so each painter has work in reach. */
const claimed = (): Cell[] =>
  PAINTERS.flatMap(({ claim }) => [
    ...sprite('sparkle', claim.x + 3, claim.y + 3),
    ...sprite('twinkle', claim.x + 12, claim.y + 5),
    ...sprite('plus', claim.x + 6, claim.y + 10),
  ])

export const STAR_CELLS: readonly Cell[] = [
  ...weather(stars(), 11, 0.3),
  ...weather(claimed(), 5, 0.5),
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
