import { notifyListeners, type Stop } from './listeners.js'

/**
 * Wplace's control labels and messages in the reader's language.
 *
 * Wplace translates its UI with Paraglide into twelve locales, so a control found by its English
 * `aria-label` disappears for everyone reading another language (#624). Wplace's locale module
 * exports a getter for the active message catalog; `wplace-modules.ts` hands it over once the map
 * exists. Until then, or if the module cannot be found, the English labels stand in.
 */
const ENGLISH = {
  undo: 'Undo',
  redo: 'Redo',
  close: 'Close',
  cancel: 'Cancel',
  eraser: 'Eraser',
  color_picker: 'Color Picker',
  paint: 'Paint',
  paint_pixel: 'Paint pixel',
  territory_shade_swap: 'Swap shade',
  alliance_hq_canvas: 'Headquarters canvas',
  alliance_asset_canvas: 'Alliance asset canvas',
  territory_not_adjacent: "You can only paint next to your team's territory.",
  territory_enemy_home: "That's another team's home zone. Only they can paint there.",
  territory_stay_in_arena: 'Event paint stays inside the arena.',
  no_more_charges: 'No more charges',
  christmas_album_rules_tier_common: 'Common',
  christmas_album_rules_tier_rare: 'Rare',
  christmas_album_rules_tier_epic: 'Epic',
  christmas_album_rules_tier_legendary: 'Legendary',
} as const

export type WplaceLabel = keyof typeof ENGLISH

export type Catalog = () => Readonly<Record<string, unknown>>

let catalog: Catalog | null = null
const listeners = new Set<() => void>()

/** Run `listener` when Wplace's catalog arrives, which can be well after the page is up. */
export const onWplaceCatalog = (listener: () => void): Stop => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Wplace's text for any `key` in the language it is currently showing, if it has one. */
export const wplaceMessage = (key: string): string | undefined => {
  const translated = catalog?.()[key]
  return typeof translated === 'string' ? translated : undefined
}

/** Wplace's text for `key`, or its English label while Wplace's language can't be read. */
export const wplaceLabel = (key: WplaceLabel): string => wplaceMessage(key) ?? ENGLISH[key]

/** Whether the element's `aria-label` or `title` is Wplace's `key` label. */
export const hasWplaceLabel = (element: Element, key: WplaceLabel): boolean => {
  const label = wplaceLabel(key)
  return element.getAttribute('aria-label') === label || element.getAttribute('title') === label
}

/** The first `selector` match under `root` labelled with Wplace's `key` label. */
export const findWplaceLabelled = <E extends Element = HTMLButtonElement>(
  root: ParentNode,
  selector: string,
  key: WplaceLabel,
): E | null =>
  [...root.querySelectorAll<E>(selector)].find((element) => hasWplaceLabel(element, key)) ?? null

/** Read labels from this getter for Wplace's active catalog; null falls back to English. */
export const useWplaceCatalog = (read: Catalog | null): void => {
  catalog = read
  notifyListeners(listeners, 'Wplace catalog listener failed')
}
