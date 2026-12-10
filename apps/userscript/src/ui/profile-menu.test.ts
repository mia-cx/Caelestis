// @vitest-environment happy-dom
import type { MenuDockId } from '@caelestis/shared'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { menuDockLists, menuSpots, shownInMenu } from './profile-menu.js'

/** Wplace's open profile menu, as it draws in Chromium, with its rows' icons cut to their start. */
const MENU = `
  <button class="btn btn-ghost btn-circle btn-sm absolute top-2 right-2">✕</button>
  <section class="flex"><div class="relative mr-4"></div><div>patch #5592323</div></section>
  <div class="mt-3 flex items-center gap-2"></div>
  <div class="divider my-1 opacity-30"></div>
  <section class="flex w-full max-w-full flex-col gap-1.5">
    <div class="mb-1 flex items-center justify-between"><h3>Menu</h3></div>
    <button class="btn w-full"><svg><path d="M18 22H6V20H18V22ZM6 20H4V18H6V20Z"></path></svg>Support</button>
    <button class="btn relative w-full"><svg><path d="M19 22H5v-2h14v2ZM5 4h2v2H5v14H3V2h2v2Z"></path></svg>Patch notes</button>
    <button class="btn w-full"><svg><path d="M19 22H5v-2h14v2ZM5 4h2v2H5v14H3V2h2v2Z"></path></svg>Purchases</button>
    <button class="btn w-full"><svg><path d="M18 22H6v-2h12v2ZM6 20H4V4h2v16Z"></path></svg>Logout</button>
  </section>`

// happy-dom has no layout; everything it holds counts as drawn.
const checkVisibility = Element.prototype.checkVisibility
beforeEach(() => {
  Element.prototype.checkVisibility = () => true
})
afterEach(() => {
  Element.prototype.checkVisibility = checkVisibility
  document.body.replaceChildren()
})

it('keeps each menu dock at its own row when Wplace leaves rows out, and the rest at the end', () => {
  const menu = document.body.appendChild(document.createElement('div'))
  menu.innerHTML = MENU
  const spots = menuSpots(menu)
  const rows = [...menu.querySelectorAll('section:last-child > button')]
  const label = (dock: MenuDockId) => spots[dock]?.before?.textContent

  expect(spots['menu-badges']?.before).toBe(menu.querySelector('.mt-3'))
  expect(label('menu-support')).toBe('Support')
  expect(label('menu-patch-notes')).toBe('Patch notes')
  expect(label('menu-purchases')).toBe('Purchases')
  expect(spots['menu-logout']).toEqual({ parent: rows[0]?.parentElement, before: rows[3] })
  expect(spots['menu-install']).toBeNull()
  expect(spots['menu-refund']).toBeNull()

  const lists = menuDockLists((dock) => [`${dock} item`], spots)
  expect(lists.get('menu-logout')).toEqual(['menu-logout item'])
  expect(lists.has('menu-refund')).toBe(false)
  expect(lists.get('menu')).toEqual(['menu item', 'menu-install item', 'menu-refund item'])
})

it('offers only the part of a menu dock scrolled into view, and nothing of one scrolled out', () => {
  // The menu ends at the screen's edge and scrolls: it shows y 60 to 460.
  const menu = { x: 1000, y: 60, w: 300, h: 400 }

  // Scrolled up past the menu's top, over the map above it.
  expect(shownInMenu({ x: 1012, y: 20, w: 276, h: 32 }, menu)).toBeNull()
  // Half under the menu's bottom edge.
  expect(shownInMenu({ x: 1012, y: 440, w: 276, h: 40 }, menu)).toEqual({
    x: 1012,
    y: 440,
    w: 276,
    h: 20,
  })
  // Fully in view.
  const shown = { x: 1012, y: 200, w: 276, h: 40 }
  expect(shownInMenu(shown, menu)).toEqual(shown)
})
