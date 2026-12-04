/**
 * Paging through the homepage's slides (`[data-slide]`): one wheel gesture or arrow key moves
 * exactly one slide. CSS scroll snapping holds the slides in place for touch and scrollbars; this
 * makes a wheel tick a whole page, which snapping alone leaves to the browser. A handler that
 * already used the wheel or key (the map's zoom) keeps it, a menu or list under the pointer
 * scrolls itself, anything marked `data-wheel-own` never pages, and a focused field, list, menu
 * or slider keeps its keys.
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

/**
 * What scrolls under the wheel other than the page: a menu, a list, a panel. The path is
 * composed, so it reaches into the extension's shadow DOM, where its menus live.
 */
const scroller = (event: WheelEvent): Element | undefined =>
  event.composedPath().find((node): node is Element => {
    if (!(node instanceof Element) || node === document.documentElement || node === document.body)
      return false
    const { overflowY } = getComputedStyle(node)
    return (overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight
  })

/**
 * Whether the wheel is over an open select's list. A customisable select (`appearance:
 * base-select`) draws its list in a picker the path cannot see into, so its options, or the select
 * itself while open, stand in for it, and the browser scrolls it.
 */
const overOpenSelect = (event: WheelEvent): boolean =>
  event.composedPath().some((node) => {
    if (node instanceof HTMLOptionElement) return true
    if (!(node instanceof HTMLSelectElement)) return false
    try {
      return node.matches(':open')
    } catch {
      // Without `:open`, a select's list is the system's own and never reaches the page.
      return false
    }
  })

/** Keys that belong to whatever has focus: fields, lists, menus and sliders, in any shadow root. */
const ownKeys = (event: KeyboardEvent): boolean =>
  event
    .composedPath()
    .some(
      (node) =>
        node instanceof Element &&
        node.matches(
          'input, select, textarea, [contenteditable], [role="listbox"], [role="menu"], [role="slider"], [role="option"], [role="combobox"]',
        ),
    )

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
    // From the keyboard, focus moves with the slide, so Tab carries on from there. The wheel
    // leaves focus where it was.
    if (event instanceof KeyboardEvent) {
      if (!target.hasAttribute('tabindex')) target.tabIndex = -1
      target.focus({ preventScroll: true })
    }
  }

  const wheel = (event: WheelEvent) => {
    if (event.defaultPrevented || event.ctrlKey || event.deltaY === 0) return
    if (overOpenSelect(event)) return
    // Over a menu, the wheel scrolls the menu, and at its end it stops there rather than paging.
    const inner = scroller(event)
    if (inner) {
      const more =
        event.deltaY > 0
          ? inner.scrollTop + inner.clientHeight < inner.scrollHeight - 1
          : inner.scrollTop > 0
      if (!more) event.preventDefault()
      return
    }
    // Menus and panels keep the wheel: it scrolls them where it can and pages nothing.
    if (
      event
        .composedPath()
        .some((node) => node instanceof Element && node.hasAttribute('data-wheel-own'))
    ) {
      event.preventDefault()
      return
    }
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
    if (!ownKeys(event)) go(direction, event)
  }

  window.addEventListener('wheel', wheel, { passive: false })
  window.addEventListener('keydown', key)
  return () => {
    window.removeEventListener('wheel', wheel)
    window.removeEventListener('keydown', key)
  }
}
