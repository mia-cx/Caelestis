/**
 * The app's two looks, day and night (DESIGN.md), and the viewer's choice between them. Auto
 * follows the system's `prefers-color-scheme`. The page's colour tokens resolve through CSS
 * `color-scheme`, the street map and the player through the theme this resolves to.
 */

/** A look the page, the street map and the player draw in. */
export type Theme = 'day' | 'night'
/** What the viewer picked: a look, or the system's. */
export type ThemeChoice = Theme | 'auto'

/**
 * How long a change of theme fades, in milliseconds: MapLibre's default style transition, so
 * the page's colours, the player's and the street map's change together. All three ease in
 * and out along the same cubic curve.
 */
export const THEME_FADE_MS = 300

/** The browser storage key for the choice; app.html reads it too, before the page paints. */
const KEY = 'timelapse-theme'

/** The viewer's stored choice; Auto when there is none or storage is unavailable. */
export function storedTheme(): ThemeChoice {
  try {
    const stored = localStorage.getItem(KEY)
    if (stored === 'day' || stored === 'night') return stored
  } catch {}
  return 'auto'
}

/** Remembers `choice` in this browser, if storage allows; Auto forgets the choice. */
export function storeTheme(choice: ThemeChoice) {
  try {
    if (choice === 'auto') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, choice)
  } catch {}
}

/**
 * How the controls are drawn, in either theme: Wplace's pixel interface, as the Caelestis
 * extension and site draw it (the default), or the classic rounded one. The page sets it as
 * `data-caelestis-style` on its root, the attribute `@caelestis/ui`'s pixel roles key on.
 */
export type UiStyle = 'pixel' | 'classic'

/** The browser storage key for the style; app.html reads it too, before the page paints. */
const STYLE_KEY = 'timelapse-style'

/** The viewer's stored style; pixel when there is none or storage is unavailable. */
export function storedStyle(): UiStyle {
  try {
    if (localStorage.getItem(STYLE_KEY) === 'classic') return 'classic'
  } catch {}
  return 'pixel'
}

/** Remembers `style` in this browser, if storage allows; pixel, the default, forgets it. */
export function storeStyle(style: UiStyle) {
  try {
    if (style === 'pixel') localStorage.removeItem(STYLE_KEY)
    else localStorage.setItem(STYLE_KEY, style)
  } catch {}
}
