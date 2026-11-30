import { type Point, type PresencePeer, rectContains } from '@caelestis/shared'
import type { CaelestisElement, PainterMenuIntent } from '@caelestis/ui/elements'
import { CLICK_SLOP_PX, isMapPress, mapPointAt } from '../map-pointer.js'
import { canBanPainter } from '../presence-client.js'
import { presenceCss } from '../presence-colour.js'
import { displayedRect, presenceScene, type SceneItem } from '../presence-scene.js'
import { banRow, flyToPainter } from './presence-actions.js'
import { applyWplaceTheme } from './theme.js'

/**
 * An administrator's right-click on the map: over other painters' viewports or drafts, it lists
 * every painter there that this tab can ban, each with Fly to and Ban from server. Anywhere else,
 * and for everyone who administers no server that sees them, Wplace keeps its own right-click.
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

let element: PainterMenuElement | null = null
let opened = 0
/** Where the secondary button went down, so a right-drag that rotated the map opens nothing. */
let pressedAt: { readonly x: number; readonly y: number } | null = null

const close = (): void => {
  if (element !== null) element.model = undefined
}

const act = (intent: PainterMenuIntent): void => {
  close()
  if (intent.type === 'fly') flyToPainter(intent.key)
  else if (intent.type === 'ban') banRow(intent.key)
}

const menuElement = (): PainterMenuElement => {
  if (element?.isConnected === true) return element
  element = document.createElement('caelestis-painter-menu')
  applyWplaceTheme(element)
  element.addEventListener('caelestis-painter-menu-intent', (event) => act(event.detail))
  document.body.append(element)
  return element
}

const dragged = (event: MouseEvent): boolean =>
  pressedAt !== null &&
  Math.hypot(event.clientX - pressedAt.x, event.clientY - pressedAt.y) > CLICK_SLOP_PX

const openAt = (event: MouseEvent): void => {
  if (!isMapPress(event.target) || dragged(event)) return
  const at = mapPointAt(event.clientX, event.clientY)
  if (at === null) return
  const painters = moderatablePaintersAt(presenceScene(), at, canBanPainter)
  if (painters.length === 0) return
  event.preventDefault()
  event.stopPropagation()
  opened += 1
  menuElement().model = {
    id: `painters-${opened}`,
    x: event.clientX,
    y: event.clientY,
    painters: painters.map(({ sessionId, painter }) => ({
      key: sessionId,
      name: painter.displayName,
      userId: painter.wplaceUserId,
      colour: presenceCss(painter.wplaceUserId),
    })),
  }
}

/** Listen for right-clicks on the map. Install once. */
export const installPainterMenu = (): void => {
  window.addEventListener(
    'pointerdown',
    (event) => {
      if (event.button === 2) pressedAt = { x: event.clientX, y: event.clientY }
    },
    true,
  )
  window.addEventListener('contextmenu', openAt, true)
}
