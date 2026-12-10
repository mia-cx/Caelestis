import { type LayoutRect, MENU_DOCKS, type MenuDockId } from '@caelestis/shared'

/** On each of our profile menu docks: which one it is. */
export const MENU_SPOT = 'data-caelestis-menu-dock'

/** Where a menu dock goes: into `parent`, before `before`, or at its end. */
export interface MenuSpot {
  readonly parent: Element
  readonly before: Element | null
}

/** A button row with this icon, by the start of its path, which no other icon there shares. */
const withIcon = (path: string): string => `:scope > button:has(path[d^="${path}"])`
/** Support's icon, which Refund's link shares. */
const SUPPORT_ICON = 'M18 22H6V20H18V22Z'
/** Patch notes' and Purchases' icon. Only Patch notes makes room for its NEW badge. */
const DOCUMENT_ICON = 'M19 22H5v-2h14v2Z'

/**
 * Where each menu dock goes in Wplace's open menu: before the part or row it's named for, or at
 * the end. Parts are found by structure and button rows by their link or icon, ours skipped, so
 * the docks hold their places whatever language Wplace speaks, whichever rows it draws, and
 * however often it redraws the menu. A dock whose part isn't drawn, as Install App off phones,
 * has no spot.
 */
export const menuSpots = (menu: Element): Record<MenuDockId, MenuSpot | null> => {
  const divider = menu.querySelector(':scope > .divider')
  const section = menu.querySelector(':scope > .divider ~ section')
  // The badges are the row just above the divider, under the header.
  let badges = divider?.previousElementSibling
  while (badges?.hasAttribute(MENU_SPOT)) badges = badges.previousElementSibling
  const at = (parent: Element | null, el: Element | null | undefined): MenuSpot | null =>
    parent === null || el == null || !el.checkVisibility() ? null : { parent, before: el }
  const row = (selector: string) => section?.querySelector(selector)
  return {
    'menu-top': at(menu, menu.querySelector(':scope > section')),
    'menu-badges': at(menu, badges?.tagName === 'DIV' ? badges : null),
    'menu-heading': at(menu, divider),
    'menu-install': at(section, row(withIcon('M19 21H5v-2h14v2Z'))),
    'menu-support': at(section, row(withIcon(SUPPORT_ICON))),
    'menu-patch-notes': at(section, row(`${withIcon(DOCUMENT_ICON)}.relative`)),
    'menu-purchases': at(section, row(`${withIcon(DOCUMENT_ICON)}:not(.relative)`)),
    'menu-refund': at(section, row(':scope > a[href="/terms/return"]')),
    'menu-logout': at(section, row(withIcon('M18 22H6v-2h12v2Z'))),
    menu: { parent: menu, before: null },
  }
}

/**
 * What each menu dock holds while the menu shows `spots`: its own items, with those of a dock
 * that has no spot at the end. While the menu is closed (`spots` null), each keeps its own.
 */
export const menuDockLists = <T>(
  items: (dock: MenuDockId) => T[],
  spots: Record<MenuDockId, MenuSpot | null> | null,
): Map<MenuDockId, T[]> => {
  const lists = new Map<MenuDockId, T[]>()
  const fallen: T[] = []
  for (const dock of MENU_DOCKS) {
    if (spots !== null && spots[dock] === null) fallen.push(...items(dock))
    else lists.set(dock, items(dock))
  }
  lists.set('menu', [...(lists.get('menu') ?? []), ...fallen])
  return lists
}

/**
 * What of `rect`, a dock or an item in the open menu, shows through `menu`, the menu's rect, which
 * scrolls while editing: `rect` cut to the menu, or null when it's scrolled out of view.
 */
export const shownInMenu = (rect: LayoutRect, menu: LayoutRect): LayoutRect | null => {
  const x = Math.max(rect.x, menu.x)
  const y = Math.max(rect.y, menu.y)
  const w = Math.min(rect.x + rect.w, menu.x + menu.w) - x
  const h = Math.min(rect.y + rect.h, menu.y + menu.h) - y
  return w <= 0 || h <= 0 ? null : { x, y, w, h }
}
