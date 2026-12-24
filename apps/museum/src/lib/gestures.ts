/**
 * Panning and zooming an interactive embed. Scrolling past it stays the host page's: the wheel
 * zooms only with Ctrl or ⌘, as a trackpad's pinch arrives, and one finger scrolls while two move
 * and zoom the map. The player's camera limits apply here too, so a zoom at a limit doesn't drift.
 */

import type { MapSize } from './export.ts'
import { CANVAS_PIXELS, cssPerPixel, type Place, spotAt } from './geo.ts'

/** The widest a canvas pixel shows, in physical pixels (`MAX_ZOOM` in wpa-view's camera.rs). */
const WIDEST_PIXEL = 64
/** Zoom levels a CSS pixel of wheel scrolls: a mouse's notch is about 100, a pinch's step a few. */
const WHEEL_ZOOM = 0.0036
const PINCH_ZOOM = 0.0144
/** Wheel steps below this, in CSS pixels, come from a trackpad's pinch. */
const PINCH_STEP = 40
/** A line of a wheel that counts in lines, in CSS pixels. */
const WHEEL_LINE = 33
/** Zoom levels a key press or button zooms by. */
export const ZOOM_STEP = 0.5
/** CSS pixels an arrow key moves the map by. */
const KEY_PAN = 80

/** `place` after dragging the map by `dx`, `dy` CSS pixels. */
export const panned = (place: Place, dx: number, dy: number): Place => ({
  ...place,
  ...spotAt(place, -dx, -dy),
  zoom: place.zoom,
})

/** `place` zoomed by `levels`, keeping the spot `dx`, `dy` CSS pixels from the centre there. */
export function zoomed(
  place: Place,
  levels: number,
  { height }: MapSize,
  dpr: number,
  dx = 0,
  dy = 0,
): Place {
  const zoomFor = (scale: number) => Math.log2(scale / cssPerPixel(0))
  const zoom = Math.max(
    zoomFor(height / CANVAS_PIXELS),
    Math.min(zoomFor(WIDEST_PIXEL / dpr), place.zoom + levels),
  )
  return panned({ ...spotAt(place, dx, dy), zoom }, dx, dy)
}

/** Moves the map in `element`, which it fills, by the viewer's gestures until the returned
 * function is called. */
export function attachGestures(
  element: HTMLElement,
  view: () => Place | undefined,
  size: () => MapSize,
  move: (place: Place) => void,
): () => void {
  const pan = (dx: number, dy: number) => {
    const place = view()
    if (place && (dx || dy)) move(panned(place, dx, dy))
  }
  const zoom = (levels: number, x = size().width / 2, y = size().height / 2) => {
    const place = view()
    const { width, height } = size()
    if (place) move(zoomed(place, levels, size(), devicePixelRatio, x - width / 2, y - height / 2))
  }

  const wheel = (event: WheelEvent) => {
    if (!event.ctrlKey && !event.metaKey) return
    event.preventDefault()
    const delta = event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? WHEEL_LINE : 1)
    const rate = event.ctrlKey && Math.abs(delta) < PINCH_STEP ? PINCH_ZOOM : WHEEL_ZOOM
    zoom(-delta * rate, event.clientX, event.clientY)
  }

  let drag: { id: number; x: number; y: number } | undefined
  const down = (event: PointerEvent) => {
    if (event.pointerType === 'touch' || event.button !== 0) return
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY }
    element.setPointerCapture(event.pointerId)
  }
  const drags = (event: PointerEvent) => {
    if (drag?.id !== event.pointerId) return
    pan(event.clientX - drag.x, event.clientY - drag.y)
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY }
  }
  const up = (event: PointerEvent) => {
    if (drag?.id === event.pointerId) drag = undefined
  }

  /** Where two fingers' centre was and how far apart they were. */
  let pinch: { x: number; y: number; apart: number } | undefined
  const between = ([a, b]: TouchList) => ({
    x: (a.clientX + b.clientX) / 2,
    y: (a.clientY + b.clientY) / 2,
    apart: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
  })
  const touch = (event: TouchEvent) => {
    // A touch that can't be cancelled is already scrolling the page.
    if (event.touches.length !== 2 || !event.cancelable) {
      pinch = undefined
      return
    }
    // Both fingers are the map's; the browser would scroll or zoom the page with them.
    event.preventDefault()
    const now = between(event.touches)
    if (pinch && event.type === 'touchmove') {
      pan(now.x - pinch.x, now.y - pinch.y)
      zoom(Math.log2(now.apart / pinch.apart), now.x, now.y)
    }
    pinch = now
  }

  const key = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const moves: Record<string, () => void> = {
      ArrowLeft: () => pan(KEY_PAN, 0),
      ArrowRight: () => pan(-KEY_PAN, 0),
      ArrowUp: () => pan(0, KEY_PAN),
      ArrowDown: () => pan(0, -KEY_PAN),
      '+': () => zoom(ZOOM_STEP),
      '=': () => zoom(ZOOM_STEP),
      '-': () => zoom(-ZOOM_STEP),
    }
    if (!Object.hasOwn(moves, event.key)) return
    event.preventDefault()
    moves[event.key]()
  }

  const listening = new AbortController()
  const { signal } = listening
  element.addEventListener('wheel', wheel, { signal, passive: false })
  element.addEventListener('pointerdown', down, { signal })
  element.addEventListener('pointermove', drags, { signal })
  element.addEventListener('pointerup', up, { signal })
  element.addEventListener('pointercancel', up, { signal })
  for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const)
    element.addEventListener(type, touch, { signal, passive: false })
  element.addEventListener('keydown', key, { signal })
  return () => listening.abort()
}
