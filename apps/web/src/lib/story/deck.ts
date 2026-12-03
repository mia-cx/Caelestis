/**
 * Paging through the homepage's slides (`[data-slide]`): one wheel gesture or arrow key moves
 * exactly one slide. CSS scroll snapping holds the slides in place for touch and scrollbars; this
 * makes a wheel tick a whole page, which snapping alone leaves to the browser. A handler that
 * already used the wheel or key (the sky's zoom, a slider's arrows) keeps it.
 */

/** A wheel gesture ends once its events stop for this long; trackpad inertia keeps them coming. */
const QUIET_MS = 160
/** Wheel events this soon after a move belong to it, while the page is still scrolling. */
const SETTLE_MS = 600

const STEPS: Record<string, 1 | -1> = {
  ArrowDown: 1,
  ArrowRight: 1,
  PageDown: 1,
  ArrowUp: -1,
  ArrowLeft: -1,
  PageUp: -1,
}

/**
 * The slide one step away: the first below the top of the screen, or the last above it. None
 * going down while a slide taller than the screen still runs past its bottom, so it scrolls.
 */
function neighbour(direction: 1 | -1): HTMLElement | undefined {
  const slides = [...document.querySelectorAll<HTMLElement>('[data-slide]')]
  const boxes = slides.map((slide) => slide.getBoundingClientRect())
  if (direction < 0) return slides.findLast((_, index) => (boxes[index]?.top ?? 0) < -1)
  const overflowing = boxes.some((box) => box.top <= 1 && box.bottom > innerHeight + 1)
  return overflowing ? undefined : slides.find((_, index) => (boxes[index]?.top ?? 0) > 1)
}

/** Start paging on `window`; returns the cleanup. */
export function attachDeck(window: Window): () => void {
  let lastWheel = 0
  let movedAt = 0

  const go = (direction: 1 | -1, event: Event) => {
    const target = neighbour(direction)
    // Past the last slide the page scrolls on to the footer.
    if (!target) return
    event.preventDefault()
    movedAt = performance.now()
    target.scrollIntoView()
  }

  const wheel = (event: WheelEvent) => {
    if (event.defaultPrevented || event.ctrlKey || event.deltaY === 0) return
    const now = performance.now()
    const busy = now - lastWheel < QUIET_MS || now - movedAt < SETTLE_MS
    lastWheel = now
    if (busy) {
      if (neighbour(Math.sign(event.deltaY) as 1 | -1)) event.preventDefault()
      return
    }
    go(event.deltaY > 0 ? 1 : -1, event)
  }

  const key = (event: KeyboardEvent) => {
    const direction = STEPS[event.key]
    if (!direction || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey)
      return
    const field =
      event.target instanceof Element &&
      event.target.closest('input, select, textarea, [contenteditable]')
    if (!field) go(direction, event)
  }

  window.addEventListener('wheel', wheel, { passive: false })
  window.addEventListener('keydown', key)
  return () => {
    window.removeEventListener('wheel', wheel)
    window.removeEventListener('keydown', key)
  }
}
