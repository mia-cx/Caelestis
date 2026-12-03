/**
 * The homepage demo's artwork: the Caelestis moon in Wplace colours (brand/logo/Caelestis64.png,
 * one art pixel per cell), and the canvas as painters left it, with a few pixels still unpainted
 * and a few painted the wrong colour.
 */

/** Wplace palette colours the moon uses (packages/shared/src/palette.ts). */
const COLOURS = {
  A: '#333941', // Dark Slate
  B: '#787878', // Gray
  C: '#D2D2D2', // Light Gray
  D: '#3C3C3C', // Dark Gray
  E: '#AAAAAA', // Medium Gray
  F: '#FFFFFF', // White
} as const

type ColourKey = keyof typeof COLOURS

const ROWS = [
  '.....AAAAA...',
  '...AABCCCCDD.',
  '..ABEEEEFCFFD',
  '.ABEEEECDDDDD',
  '.ACCFFCD.....',
  'ABFFCCD......',
  'ACCCCD.......',
  'AEECFD.......',
  'AECFFD.......',
  'ACCCCD.......',
  'ACCCFCD......',
  '.ACCFFCA.....',
  '.AFCCCFCAAAAD',
  '..AEFCEFFCEBD',
  '...DDCEEECDD.',
  '.....DDDDD...',
]

export const ARTWORK_WIDTH = ROWS[0]?.length ?? 0
export const ARTWORK_HEIGHT = ROWS.length

export interface Cell {
  readonly x: number
  readonly y: number
  /** The template's colour. */
  readonly colour: string
  /** What is painted on the canvas now, or null where nobody has painted yet. */
  readonly painted: string | null
}

const isColourKey = (key: string): key is ColourKey => key in COLOURS

/** Cells painters have not reached yet: the lower tip of the moon. */
const UNPAINTED = new Set(['9,12', '10,12', '11,12', '10,13', '11,13', '9,14', '10,14'])

/** Cells painted the wrong colour, with the colour they hold. */
const WRONG = new Map([
  ['4,2', COLOURS.B],
  ['9,3', '#000000'], // Black
  ['2,7', COLOURS.F],
  ['3,10', COLOURS.E],
  ['6,13', COLOURS.C],
])

/** A cell's map key, `"x,y"`. */
export const cellKey = (cell: { x: number; y: number }): string => `${cell.x},${cell.y}`

/** Every pixel of the template, with the canvas state under it at the start. */
export const CELLS: readonly Cell[] = ROWS.flatMap((row, y) =>
  [...row].flatMap((key, x) => {
    if (!isColourKey(key)) return []
    const at = `${x},${y}`
    const colour = COLOURS[key]
    const painted = UNPAINTED.has(at) ? null : (WRONG.get(at) ?? colour)
    return [{ x, y, colour, painted }]
  }),
)
