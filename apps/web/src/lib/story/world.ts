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
const GRIEF = ['#ED1C24', '#13E67B', '#AA38B9', '#CB007A']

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
