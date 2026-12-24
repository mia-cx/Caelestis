/**
 * Wplace's Christmas Album event, 24 to 31 December 2026. It draws its interface in an open shadow
 * root on a child of the body, so page selectors and stylesheets don't reach into it.
 */
export const eventRoot = (): ShadowRoot | null =>
  document.getElementById('christmas-album')?.shadowRoot ?? null

/**
 * The event's map controls, as selectors within `eventRoot`. Wplace shows the row while the
 * painter's own village is on screen, the village button while it isn't, and keeps the other hidden.
 */
export const EVENT_ROW = '#nav'
export const EVENT_CONTROLS = {
  album: `${EVENT_ROW} > button:has(#open-albums)`,
  packs: '#open-packs',
  challenges: `${EVENT_ROW} > button:has(#open-wagers)`,
  help: '#help',
  village: '#home',
} as const

/** Where a painter without a village picks its place, in the same spot as the controls. */
export const EVENT_PLACE_PICKER = '#choose'
