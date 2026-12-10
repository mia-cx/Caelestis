import { type Point, type PresencePeer, rectContains } from '@caelestis/shared'
import type { CaelestisElement, PainterMenuIntent } from '@caelestis/ui/elements'
import { listenerScope, type Stop } from '../listeners.js'
import { CLICK_SLOP_PX, isMapPress, mapPointAt } from '../map-pointer.js'
import { banScopes, canBanPainter } from '../presence-client.js'
import { presenceCss } from '../presence-colour.js'
import { displayedRect, presenceScene, type SceneItem } from '../presence-scene.js'
import { banRow, flyToPainter } from './presence-actions.js'
import { applyWplaceTheme } from './theme.js'

/**
 * An administrator's right-click on the map: over other painters' viewports or drafts, it lists
 * every painter there that this tab can ban, each with Fly to, Ban from event on an event server,
 * and Ban from server. Anywhere else, during a right-drag, and for everyone who administers no
 * server that sees them, Wplace keeps its own right-click.
 */

type PainterMenuElement = CaelestisElement<'caelestis-painter-menu'>

/**
 * The painters whose drawn viewport or draft covers canvas point `at` and whom `canModerate`
 * allows, each once, by name.
 */
export const moderatablePaintersAt = (
  scene: readonly SceneItem[],
  at: Point,
  canModerate: (sessionId: string) => boolean,
): PresencePeer[] => {
  const found = new Map<string, PresencePeer>()
  for (const item of scene) {
    if (item.source.kind !== 'peer' || !rectContains(displayedRect(item), at)) continue
    const { peer } = item.source
    if (!found.has(peer.sessionId) && canModerate(peer.sessionId)) found.set(peer.sessionId, peer)
  }
  return [...found.values()].sort((left, right) =>
    left.painter.displayName.localeCompare(right.painter.displayName),
  )
}

/**
 * One secondary-button gesture, so a right-drag that rotates the map opens nothing. Browsers fire
 * `contextmenu` at the press (Linux, macOS) or at the release (Windows); either way the menu opens
 * only once the button is up and the pointer never moved past `CLICK_SLOP_PX` in between.
 */
export const secondaryGesture = () => {
  let pressedAt: { readonly x: number; readonly y: number } | null = null
  let moved = false
  let released = true
  /** The menu a `contextmenu` during the press asked for, opened on release. */
  let owed: (() => void) | null = null
  return {
    press(x: number, y: number): void {
      pressedAt = { x, y }
      moved = false
      released = false
      owed = null
    },
    move(x: number, y: number): void {
      if (pressedAt === null || released || moved) return
      moved = Math.hypot(x - pressedAt.x, y - pressedAt.y) > CLICK_SLOP_PX
      if (moved) owed = null
    },
    release(): void {
      if (released) return
      released = true
      const open = owed
      owed = null
      open?.()
    },
    cancel(): void {
      pressedAt = null
      released = true
      owed = null
    },
    /**
     * A `contextmenu` arrived: whether it is a click, not a drag, so the caller takes it over.
     * `open` runs now when the button is already up, or else on its release.
     */
    menu(open: () => void): boolean {
      const click = !moved
      if (!released) {
        if (click) owed = open
        return click
      }
      // The gesture is over: a later keyboard menu, or a press this listener never saw, has none.
      pressedAt = null
      moved = false
      if (click) open()
      return click
    },
  }
}

let element: PainterMenuElement | null = null
let opened = 0
const gesture = secondaryGesture()

const close = (): void => {
  if (element !== null) element.model = undefined
}

const act = (intent: PainterMenuIntent): void => {
  close()
  if (intent.type === 'fly') flyToPainter(intent.key)
  else if (intent.type === 'ban') banRow(intent.key, intent.scope)
}

const menuElement = (): PainterMenuElement => {
  if (element?.isConnected === true) return element
  element = document.createElement('caelestis-painter-menu')
  applyWplaceTheme(element)
  element.addEventListener('caelestis-painter-menu-intent', (event) => act(event.detail))
  document.body.append(element)
  return element
}

const openAt = (event: MouseEvent): void => {
  if (!isMapPress(event.target)) return
  const { clientX: x, clientY: y } = event
  const at = mapPointAt(x, y)
  if (at === null) return
  const painters = moderatablePaintersAt(presenceScene(), at, canBanPainter)
  if (painters.length === 0) return
  const show = () => {
    opened += 1
    menuElement().model = {
      id: `painters-${opened}`,
      x,
      y,
      painters: painters.map(({ sessionId, painter }) => ({
        key: sessionId,
        name: painter.displayName,
        userId: painter.wplaceUserId,
        colour: presenceCss(painter.wplaceUserId),
        banScopes: banScopes(sessionId),
      })),
    }
  }
  if (!gesture.menu(show)) return
  event.preventDefault()
  event.stopPropagation()
}

/** Listen for right-clicks on the map. Returns how to stop. */
export const startPainterMenu = (): Stop => {
  const options = { capture: true }
  const page = listenerScope(window)
  page.addEventListener(
    'pointerdown',
    (event) => {
      if (event.button === 2) gesture.press(event.clientX, event.clientY)
    },
    options,
  )
  page.addEventListener(
    'pointermove',
    (event) => gesture.move(event.clientX, event.clientY),
    options,
  )
  page.addEventListener(
    'pointerup',
    (event) => {
      if (event.button === 2) gesture.release()
    },
    options,
  )
  page.addEventListener('pointercancel', () => gesture.cancel(), options)
  page.addEventListener('contextmenu', openAt, options)
  return () => {
    page.stop()
    gesture.cancel()
    element?.remove()
    element = null
  }
}
