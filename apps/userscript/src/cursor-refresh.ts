import { onAllianceArtboardNavigated } from './alliance-navigation.js'
import { currentSurface } from './alliance-surface.js'
import { type MapLike, onMapAttached } from './map-handle.js'
import {
  forwardPaintMove,
  heldKeys,
  installHeldKeyTracker,
  isForwardedEvent,
  simulatedInputAllowed,
} from './simulated-input.js'
import { isPaintOpen } from './wplace-paint.js'

let observedMap: MapLike | null = null
/** The painter's last real mouse position over this window. */
let mouse: PointerEvent | null = null

/**
 * Move Wplace's paint target to where the still mouse now points by forwarding a move. On the world
 * map Wplace flags it as UntrustedPointer, so it waits for the `cursor-refresh` switch there; on an
 * alliance canvas the move is a `pointermove` on its frame, which nothing checks. While Space is
 * held nothing is forwarded, so a held gesture never paints where the camera landed.
 */
export const refreshPaintTarget = (root: Element, type: 'mousemove' | 'pointermove'): void => {
  if (!simulatedInputAllowed('cursor-refresh') || heldKeys().space) return
  if (mouse === null || !isPaintOpen() || !root.isConnected) return
  const target = document.elementFromPoint(mouse.clientX, mouse.clientY)
  if (target === null || !root.contains(target)) return
  forwardPaintMove(target, mouse, type)
}

const worldCameraSettled = (): void => {
  if (observedMap !== null && currentSurface().kind === 'world')
    refreshPaintTarget(observedMap.getCanvas(), 'mousemove')
}

/** Follow the current map across SPA replacements without retaining old map listeners. */
export const syncCursorRefreshMap = (map: MapLike | null): void => {
  if (map === observedMap) return
  observedMap?.off('moveend', worldCameraSettled)
  observedMap = map
  observedMap?.on('moveend', worldCameraSettled)
}

/**
 * Refresh Wplace's paint target when the camera settles under a still mouse: a world flight, jump or
 * pan, or an HQ artboard jump. Returns its teardown.
 */
export const installCursorRefresh = (): (() => void) => {
  installHeldKeyTracker()
  const remember = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse' && !isForwardedEvent(event)) mouse = event
  }
  const leave = (event: PointerEvent): void => {
    if (event.relatedTarget === null) mouse = null
  }
  const forget = (): void => {
    mouse = null
  }
  const visibility = (): void => {
    if (document.hidden) forget()
  }
  const pointers = ['pointerdown', 'pointermove', 'pointerup'] as const
  for (const type of pointers) window.addEventListener(type, remember, true)
  window.addEventListener('pointerout', leave, true)
  window.addEventListener('blur', forget)
  document.addEventListener('visibilitychange', visibility)
  const stopNavigation = onAllianceArtboardNavigated((active) => {
    requestAnimationFrame(() => refreshPaintTarget(active.frame, 'pointermove'))
  })
  const stopFollowingMap = onMapAttached(syncCursorRefreshMap)
  return () => {
    stopNavigation()
    stopFollowingMap()
    for (const type of pointers) window.removeEventListener(type, remember, true)
    window.removeEventListener('pointerout', leave, true)
    window.removeEventListener('blur', forget)
    document.removeEventListener('visibilitychange', visibility)
    syncCursorRefreshMap(null)
    forget()
  }
}
