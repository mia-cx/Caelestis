// Glyphs neither icon family has, drawn on each family's own 24 unit grid in 2 unit strokes.
// Everything else comes from Iconify: look there before you draw one here.
import type { IconData } from './icons-material.js'

const glyph = (path: string): IconData => ({ body: `<path fill="currentColor" d="${path}"/>` })

// The marker family: brackets around one canvas pixel, with what is marked about it inside.
/** The brackets of Material's `frame-exclamation`, which is the family's mismatch glyph. */
const BRACKETS =
  'M6 23H3q-.825 0-1.412-.587T1 21v-3h2v3h3zm12 0v-2h3v-3h2v3q0 .825-.587 1.413T21 23zM1 6V3q0-.825.588-1.412T3 1h3v2H3v3zm20 0V3h-3V1h3q.825 0 1.413.588T23 3v3z'
/** The brackets of Pixelarticons' `ai-scan`. */
const PIXEL_BRACKETS =
  'M4 2h4v2H4zm0 18h4v2H4zM16 2h4v2h-4zm0 18h4v2h-4zM2 4h2v4H2zm0 12h2v4H2zM20 4h2v4h-2zm0 12h2v4h-2z'

/** A drop of paint: the colour selected in Wplace. */
export const selectedColour = glyph(
  `${BRACKETS}M12 5q5 4.6 5 8.7q0 2.2-1.45 3.75T12 19t-3.55-1.55T7 13.7Q7 9.6 12 5z`,
)
export const pixelSelectedColour = glyph(`${PIXEL_BRACKETS}M11 5h2v2h2v4h2v5h-2v2H9v-2H7v-5h2V7h2z`)

export const pixelMismatchMarkers = glyph(`${PIXEL_BRACKETS}M11 5h2v8h-2zm0 10h2v2h-2z`)

/** The "+" a target marker draws on the map. */
const PLUS = 'M11 6h2v5h5v2h-5v5h-2v-5H6v-2h5z'
export const targetMarkers = glyph(BRACKETS + PLUS)
export const pixelTargetMarkers = glyph(PIXEL_BRACKETS + PLUS)

/** The "×" an overflow marker draws on the map, outside the brackets. */
export const overflowMarkers = glyph(
  'M1 6V3q0-.825.588-1.412T3 1h3v2H3v3zM15 6V3h-3V1h3q.825 0 1.413.588T17 3v3zM6 17H3q-.825 0-1.412-.587T1 15v-3h2v3h3zM13.4 23L12 21.6l4.1-4.1L12 13.4l1.4-1.4l4.1 4.1l4.1-4.1l1.4 1.4l-4.1 4.1l4.1 4.1l-1.4 1.4l-4.1-4.1z',
)
export const pixelOverflowMarkers = glyph(
  'M4 2h4v2H4zM2 4h2v4H2zM12 2h4v2h-4zM16 4h2v4h-2zM2 12h2v4H2zM4 16h4v2H4zM12 12h2v2h-2zM20 12h2v2h-2zM14 14h2v2h-2zM18 14h2v2h-2zM16 16h2v2h-2zM14 18h2v2h-2zM18 18h2v2h-2zM12 20h2v2h-2zM20 20h2v2h-2z',
)

/** Four pixels: the four marker toggles together. */
export const markerGroup = glyph(`${BRACKETS}M6 6h5v5H6zm7 0h5v5h-5zM6 13h5v5H6zm7 0h5v5h-5z`)
export const pixelMarkerGroup = glyph(
  `${PIXEL_BRACKETS}M7 7h4v4H7zm6 0h4v4h-4zM7 13h4v4H7zm6 0h4v4h-4z`,
)

/** Material's `history`, which Pixelarticons lacks. */
export const pixelArchive = glyph(
  'M2 4h2v6H2zM4 8h4v2H4zM4 6h2v2H4zM6 4h2v2H6zM8 2h8v2H8zM16 4h2v2h-2zM18 6h2v2h-2zM20 8h2v8h-2zM18 16h2v2h-2zM16 18h2v2h-2zM8 20h8v2H8zM6 18h2v2H6zM4 16h2v2H4zM2 14h2v2H2zM11 7h2v6h-2zM13 13h2v2h-2z',
)

/** Pixelarticons' `map-pin` with a person in it. */
export const pixelPresence = glyph(
  'M7 2h10v2H7zM5 4h2v2H5zM17 4h2v2h-2zM3 6h2v8H3zM19 6h2v8h-2zM5 14h2v3H5zM17 14h2v3h-2zM7 17h2v2H7zM15 17h2v2h-2zM9 19h2v2H9zM13 19h2v2h-2zM11 21h2v2h-2zM10 6h4v4h-4zM8 12h8v2H8z',
)

/** Pixelarticons' `user-plus` with a heart for its plus. */
export const pixelFriends = glyph(
  'M9 2h6v2H9zM9 10h6v2H9zM15 4h2v6h-2zM7 4h2v6H7zM8 14h3v2H8zM6 16h2v2H6zM4 18h2v4H4zM15 13h2v2h2v-2h2v2h2v4h-2v2h-2v2h-2v-2h-2v-2h-2v-4h2z',
)

/** A ruler. Pixelarticons' `scale` is two arrows, for resizing. */
export const pixelMeasure = glyph(
  'M2 6h20v2H2zM2 16h20v2H2zM2 8h2v8H2zM20 8h2v8h-2zM7 8h2v4H7zM11 8h2v4h-2zM15 8h2v4h-2z',
)
