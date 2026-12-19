import * as m from '@caelestis/i18n/messages'
import { isRecord } from '@caelestis/shared'
import { drawIcon } from '@caelestis/ui/elements'
import { type Friend, friendById, friendFrom, onFriendsChange, saveFriend } from '../friends.js'
import { type Stop, stopAll } from '../listeners.js'
import { observePageRequests, type RequestRoute } from '../page-requests.js'
import { BACKEND_ORIGIN } from '../wplace-raster.js'
import { closeFriendsMenuWithin, openFriendForm } from './friends-menu.js'
import { onWplaceLayoutChange } from './wplace-rail.js'

/**
 * A friend's tags and note in Wplace's pixel card, with a button to add or edit them.
 *
 * Wplace fetches the pixel when a painter clicks it, and the answer names who painted it. This
 * reads that answer as Wplace receives it, so it costs no request of its own. The row goes after
 * the card's own content, and only while the card shows the painter that answer named.
 */

const ROW_ID = 'caelestis-friend-card'
const STYLE_ID = 'caelestis-friend-card-style'
const PIXEL_PATH = /^\/s\d+\/pixel\/\d+\/\d+$/
/** The card Wplace opens on a pixel, and the part that names its painter. */
const CARD_SURFACE = '.game-selected-panel .game-panel-surface'
const CARD_CONTENT = '.selected-pixel'

const STYLE = `
#${ROW_ID} { display: grid; gap: 0.25rem; padding: 0 0.75rem 0.5rem; font-size: 0.875rem; line-height: 1.25rem; }
#${ROW_ID} [data-row] { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem; }
#${ROW_ID} [data-tag] { padding: 0 0.5rem; border: 1px solid color-mix(in oklab, currentColor 20%, transparent); border-radius: 999px; background: color-mix(in oklab, currentColor 8%, transparent); font-size: 0.75rem; font-weight: 500; }
[data-game-ui]:not([data-standard-ui]) #${ROW_ID} [data-tag] { border-radius: 0; }
#${ROW_ID} [data-note] { margin: 0; opacity: 0.7; white-space: pre-line; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
#${ROW_ID} button { margin-inline-start: auto; }
#${ROW_ID} svg { width: 1rem; height: 1rem; }
`

/** Who painted the pixel Wplace last fetched, or null for one nobody painted. */
let painter: Friend | null = null

/** The painter in a pixel answer, keeping a saved friend's name and alliance current. */
const takePainter = (body: unknown): void => {
  const by = isRecord(body) && isRecord(body.paintedBy) ? body.paintedBy : null
  painter = by === null ? null : friendFrom(by)
  const saved = painter === null ? undefined : friendById(painter.id)
  if (painter === null || saved === undefined) return
  const { name, allianceId, allianceName, equippedFlag } = painter
  if (
    saved.name !== name ||
    saved.allianceId !== allianceId ||
    saved.allianceName !== allianceName ||
    saved.equippedFlag !== equippedFlag
  )
    saveFriend({ ...saved, name, allianceId, allianceName, equippedFlag })
}

const pixelRoute: RequestRoute = (request) => {
  if (request.url.origin !== BACKEND_ORIGIN || !PIXEL_PATH.test(request.url.pathname)) return
  if (!request.isGet()) return
  return {
    response: (response) => {
      if (response.ok)
        void response
          .clone()
          .json()
          .then((body) => {
            takePainter(body)
            renderCard()
          })
          .catch(() => undefined)
      return response
    },
  }
}

/** Whether the card on screen names `id`, as Wplace writes it: `#` and the number. */
const cardShows = (content: Element, id: number): boolean =>
  [...content.querySelectorAll('span')].some((span) => span.textContent?.trim() === `#${id}`)

const element = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Record<string, string> = {},
  text = '',
): HTMLElementTagNameMap[K] => {
  const made = document.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) made.setAttribute(name, value)
  made.textContent = text
  return made
}

const actionButton = (who: Friend, saved: boolean): HTMLButtonElement => {
  const button = element('button', { type: 'button', class: 'btn btn-xs gap-1' })
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  drawIcon(icon, saved ? 'rename' : 'addFriend')
  button.append(icon, saved ? m.friends_edit() : m.friends_add())
  button.addEventListener('click', () => openFriendForm(button, who))
  return button
}

/** The row for `who`: their tags and note if they are a friend, and the button either way. */
const rowFor = (who: Friend): HTMLElement => {
  const saved = friendById(who.id)
  const row = element('div', { id: ROW_ID })
  const line = element('div', { 'data-row': '' })
  for (const tag of saved?.tags ?? []) line.append(element('span', { 'data-tag': '' }, tag))
  line.append(actionButton(saved ?? who, saved !== undefined))
  row.append(line)
  if (saved !== undefined && saved.note !== '')
    row.append(element('p', { 'data-note': '' }, saved.note))
  return row
}

/** Take the row off the card, with the menu if it hangs from the row's button. */
const leave = (row: Element): void => {
  closeFriendsMenuWithin(row)
  row.remove()
}

/** What the row last drew, so an unchanged card is left alone. */
let drawn = ''

export const renderCard = (): void => {
  const surface = document.querySelector(CARD_SURFACE)
  const content = surface?.querySelector(CARD_CONTENT)
  const existing = document.getElementById(ROW_ID)
  const who = painter !== null && content != null && cardShows(content, painter.id) ? painter : null
  if (surface == null || who === null) {
    if (existing !== null) leave(existing)
    drawn = ''
    return
  }
  const signature = JSON.stringify([who.id, friendById(who.id) ?? null])
  // Wplace may add its own content after ours; the row stays last.
  if (existing !== null && signature === drawn && existing === surface.lastElementChild) return
  if (existing !== null) leave(existing)
  surface.append(rowFor(who))
  drawn = signature
}

/** Show friends in the pixel card while the feature runs. */
export const startFriendCard = (): Stop => {
  const style = element('style', { id: STYLE_ID }, STYLE)
  document.head.append(style)
  return stopAll(
    observePageRequests(pixelRoute),
    onWplaceLayoutChange(renderCard),
    onFriendsChange(() => {
      drawn = ''
      renderCard()
    }),
    () => {
      document.getElementById(ROW_ID)?.remove()
      style.remove()
      painter = null
      drawn = ''
    },
  )
}
