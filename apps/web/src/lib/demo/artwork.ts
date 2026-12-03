/**
 * The homepage demo's artwork: a 16 × 16 strawberry in Wplace colours, and the canvas as painters
 * left it, with a few pixels still unpainted and a few painted the wrong colour.
 */

/** Wplace palette colours the strawberry uses (packages/shared/src/palette.ts). */
const COLOURS = {
  G: '#0EB968', // Dark Green
  g: '#13E67B', // Green
  d: '#600018', // Deep Red
  R: '#ED1C24', // Red
  Y: '#F9DD3B', // Yellow
  L: '#F38DA9', // Light Pink
} as const

type ColourKey = keyof typeof COLOURS

const ROWS = [
  '.......GG.......',
  '....GG.Gg.GG....',
  '...GggGggGggG...',
  '..dddGGggGGddd..',
  '.dRRRdGGGGdRRRd.',
  '.dRYRRRddRRRYRd.',
  'dRLRRRYRRRYRRRRd',
  'dLYRRRRRRRRRRYRd',
  'dRRRRYRRRYRRRRRd',
  '.dRRRRRRRRRRRRd.',
  '.dRYRRRYRRRYRRd.',
  '..dRRRRRRRRRRd..',
  '..dRRYRRRYRRRd..',
  '...dRRRRRRRRd...',
  '....ddRRRRdd....',
  '......dddd......',
]

export const ARTWORK_SIZE = ROWS.length

export interface Cell {
  readonly x: number
  readonly y: number
  /** The template's colour. */
  readonly colour: string
  /** What is painted on the canvas now, or null where nobody has painted yet. */
  readonly painted: string | null
}

const isColourKey = (key: string): key is ColourKey => key in COLOURS

/** Cells painters have not reached yet. */
const UNPAINTED = new Set(['13,4', '12,9', '13,9', '11,10', '12,11', '10,13', '9,14'])

/** Cells painted the wrong colour, with the colour they hold. */
const WRONG = new Map([
  ['8,2', COLOURS.G],
  ['6,6', COLOURS.R],
  ['4,8', '#EC1F80'], // Pink
  ['2,10', COLOURS.L],
  ['9,12', '#A50E1E'], // Dark Red
])

/** Every pixel of the template, with the canvas state under it. */
export const CELLS: readonly Cell[] = ROWS.flatMap((row, y) =>
  [...row].flatMap((key, x) => {
    if (!isColourKey(key)) return []
    const at = `${x},${y}`
    const colour = COLOURS[key]
    const painted = UNPAINTED.has(at) ? null : (WRONG.get(at) ?? colour)
    return [{ x, y, colour, painted }]
  }),
)
