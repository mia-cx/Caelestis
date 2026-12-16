import { type PaletteColour, WPLACE_PALETTE } from '@caelestis/shared'

/** The Wplace palettes `/tools/palettes/` offers, and the files it builds for each. */

export interface Palette {
  /** The file name before the extension. */
  readonly slug: string
  readonly name: string
  readonly colours: readonly PaletteColour[]
}

export interface PaletteFormat {
  readonly extension: string
  /** Apps that open the file, in the order people look for them. */
  readonly apps: string
  readonly encode: (palette: Palette) => string
}

export const PALETTES: readonly Palette[] = [
  { slug: 'wplace', name: 'Wplace, every colour', colours: WPLACE_PALETTE },
  {
    slug: 'wplace-free',
    name: 'Wplace, free colours',
    colours: WPLACE_PALETTE.filter(({ kind }) => kind === 'free'),
  },
]

const lines = (rows: readonly string[]): string => `${rows.join('\n')}\n`

export const PALETTE_FORMATS: readonly PaletteFormat[] = [
  {
    extension: 'gpl',
    apps: 'Aseprite, GIMP, Krita, Inkscape, Pixelorama',
    encode: ({ name, colours }) =>
      lines([
        'GIMP Palette',
        `Name: ${name}`,
        'Columns: 8',
        '#',
        ...colours.map(
          ({ name, rgb }) =>
            `${rgb.map((channel) => String(channel).padStart(3)).join(' ')}\t${name}`,
        ),
      ]),
  },
  {
    extension: 'hex',
    apps: 'Lospec, Aseprite',
    encode: ({ colours }) => lines(colours.map(({ hex }) => hex.slice(1))),
  },
]

export const paletteFile = (palette: Palette, format: PaletteFormat): string =>
  `${palette.slug}.${format.extension}`
