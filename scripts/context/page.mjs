/**
 * The in-page half of translation-context capture. The capture build's message module calls
 * `installContextCapture` with the catalog's keys, which puts `snap` on `globalThis.caelestisContext`.
 *
 * `snap(name, clip?)` strips every message marker from the page, measures where each message shows,
 * asks the capture driver (through the `contextShot` CDP binding) to screenshot the page or the
 * `clip` element, and then puts the markers back, so a later snap of a changed page still finds
 * text the page did not re-render. It also hands the driver a static render of the page with the
 * markers still in (render.mjs).
 *
 * `click(element, button?)` and `press(key)` send trusted input through the `contextInput` binding,
 * for controls that ignore synthetic events, such as context menus.
 */
import { decodeMarkers, MAY_HOLD_MARKERS, openMarker, pairMarkers } from './markers.mjs'
import { renderPage } from './render.mjs'

/** Form controls whose current value shows as text without a text node. */
const VALUE_CONTROLS = 'input:not([type=hidden]), textarea'

const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()))

/** Whether `inner` is `outer` or inside it, across shadow roots. */
const composedContains = (outer, inner) => {
  for (let node = inner; node; node = node.parentNode ?? node.host) if (node === outer) return true
  return false
}

/** The deepest element at a point, through open shadow roots. */
const deepElementAt = (x, y) => {
  let hit = document.elementFromPoint(x, y)
  while (hit?.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(x, y)
    if (inner === null || inner === hit) break
    hit = inner
  }
  return hit
}

/**
 * Whether something at the box's middle row is `element`, inside it, or holds it. Hit testing skips
 * `pointer-events: none`, so an element that opts out of it is taken as shown.
 */
const unobstructed = (element, box) => {
  if (getComputedStyle(element).pointerEvents === 'none') return true
  const y = box.y + box.height / 2
  return [0.5, 0.25, 0.75].some((share) => {
    const hit = deepElementAt(box.x + box.width * share, y)
    return hit !== null && (composedContains(element, hit) || composedContains(hit, element))
  })
}

const union = (rects) => {
  const shown = rects.filter((rect) => rect.width > 0 && rect.height > 0)
  if (shown.length === 0) return null
  const left = Math.min(...shown.map((rect) => rect.left))
  const top = Math.min(...shown.map((rect) => rect.top))
  const right = Math.max(...shown.map((rect) => rect.right))
  const bottom = Math.max(...shown.map((rect) => rect.bottom))
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/** The closed dropdown that draws `node`'s option itself, if `node` is in one. */
const closedSelect = (node) => {
  const option = node.parentElement?.closest('option')
  const select = option?.closest('select')
  if (option && select && select.size <= 1 && !select.multiple && !select.matches(':open'))
    return { option, select }
  return null
}

/** The element that shows text starting at `start`: a closed dropdown for its chosen option. */
const spanElement = (start) => closedSelect(start.node)?.select ?? start.node.parentElement

/** Where a message spanning text from `start` to `end` shows, in viewport CSS pixels. */
const spanBox = (start, end) => {
  // A closed dropdown draws its chosen option itself; the option's text has no box of its own.
  const closed = closedSelect(start.node)
  if (closed) return closed.option.selected ? union([closed.select.getBoundingClientRect()]) : null
  const range = document.createRange()
  if (start.node.getRootNode() === end.node.getRootNode()) {
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)
    return union([...range.getClientRects()])
  }
  // A message whose ends sit in different shadow trees: measure each end's own text.
  range.setStart(start.node, start.offset)
  range.setEnd(start.node, start.node.data.length)
  const head = [...range.getClientRects()]
  range.setStart(end.node, 0)
  range.setEnd(end.node, end.offset)
  return union([...head, ...range.getClientRects()])
}

/**
 * Strips every marker from the page and measures each message it can see. Returns the clip and the
 * messages' boxes in viewport CSS pixels, and `restore`, which puts the markers back.
 */
const collect = (keys, clipElement) => {
  const restores = []
  const marks = []
  const placed = []
  const strip = (value, write) => {
    const { clean, marks: found } = decodeMarkers(value)
    write(clean)
    restores.push(() => write(value))
    return found
  }
  const visit = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (!MAY_HOLD_MARKERS.test(node.data)) return
      for (const mark of strip(node.data, (text) => (node.data = text)))
        marks.push({ ...mark, node })
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      for (const child of node.childNodes) visit(child)
      return
    }
    for (const { name, value } of [...node.attributes]) {
      if (!MAY_HOLD_MARKERS.test(value)) continue
      for (const mark of strip(value, (text) => node.setAttribute(name, text)))
        if (mark.type === 'open') placed.push({ index: mark.index, element: node })
    }
    if (node.matches(VALUE_CONTROLS) && MAY_HOLD_MARKERS.test(node.value))
      for (const mark of strip(node.value, (text) => (node.value = text)))
        if (mark.type === 'open') placed.push({ index: mark.index, element: node })
    if (node.shadowRoot) visit(node.shadowRoot)
    for (const child of node.childNodes) visit(child)
  }
  visit(document)

  const box = clipElement?.getBoundingClientRect()
  // An element with no size of its own, such as a `display: contents` wrapper, shoots the viewport.
  const clip =
    box && box.width >= 1 && box.height >= 1
      ? box
      : { x: 0, y: 0, width: innerWidth, height: innerHeight }
  const messages = []
  const seen = new Set()
  const place = (index, element, box) => {
    if (box === null || !element.isConnected) return
    if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return
    if (!unobstructed(element, box)) return
    const message = { key: keys[index], ...box }
    // A control often names itself twice, in `title` and `aria-label`: one box is enough.
    const id = JSON.stringify(message)
    if (seen.has(id)) return
    seen.add(id)
    messages.push(message)
  }
  for (const { index, start, end } of pairMarkers(marks))
    place(index, spanElement(start), spanBox(start, end))
  for (const { index, element } of placed)
    place(index, element, union([element.getBoundingClientRect()]))
  return {
    clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height },
    messages,
    restore: () => {
      for (const restore of restores.reverse()) restore()
    },
  }
}

/**
 * Every element showing the message `key`, in document order and through shadow roots: elements
 * whose own text holds it, and elements with an attribute or value that does.
 */
const findAll = (keys, key) => {
  const index = keys.indexOf(key)
  if (index === -1) throw new Error(`No message is named ${key}`)
  const marker = openMarker(index)
  const found = []
  const visit = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.data.includes(marker) && node.parentElement) found.push(node.parentElement)
      return
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      const named =
        [...node.attributes].some(({ value }) => value.includes(marker)) ||
        (node.matches(VALUE_CONTROLS) && node.value.includes(marker))
      if (named) found.push(node)
      if (node.shadowRoot) visit(node.shadowRoot)
    }
    for (const child of node.childNodes) visit(child)
  }
  visit(document)
  return [...new Set(found)]
}

/** The keys of the messages `element` shows in its text and attributes, in order of appearance. */
const keysIn = (keys, element) => {
  const texts = [element.textContent ?? '']
  for (const node of [element, ...element.querySelectorAll('*')])
    for (const { value } of node.attributes) texts.push(value)
  return [
    ...new Set(
      texts.flatMap((text) =>
        decodeMarkers(text)
          .marks.filter((mark) => mark.type === 'open')
          .map((mark) => keys[mark.index]),
      ),
    ),
  ]
}

/** Lets entrances finish and fonts and images load, so the shot shows the surface at rest. */
const settle = async () => {
  await document.fonts.ready
  const images = [...document.images].filter((image) => !image.complete)
  await Promise.race([
    Promise.all(images.map((image) => image.decode().catch(() => undefined))),
    new Promise((resolve) => setTimeout(resolve, 3000)),
  ])
  await frame()
  for (const animation of document.getAnimations())
    try {
      animation.finish()
    } catch {
      // Infinite animations, such as spinners, cannot finish; they keep running.
    }
  await frame()
  await frame()
}

/** Installs `globalThis.caelestisContext` for the capture driver and surface scripts. */
export const installContextCapture = (keys) => {
  if (typeof document === 'undefined' || globalThis.caelestisContext) return
  let sequence = 0
  const pending = new Map()
  /** Calls the driver through `binding` and waits for its `done`. */
  const request = (binding, payload) => {
    const id = ++sequence
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      globalThis[binding](JSON.stringify({ id, ...payload }))
    })
  }
  globalThis.caelestisContext = {
    keys,
    settle,
    findAll: (key) => findAll(keys, key),
    keysIn: (element) => keysIn(keys, element),
    /** Screenshots the page, or the `clip` element, as the surface `name`. */
    async snap(name, clip) {
      await settle()
      // Walks the page with its markers in, before `collect` strips them.
      const rendering = renderPage()
      const shot = collect(keys, clip)
      try {
        // Best effort: a surface whose render fails still gets its screenshot.
        const render = await rendering.catch((error) => {
          console.warn(`[context] ${name}: no render (${error})`)
          return undefined
        })
        await request('contextShot', {
          name,
          clip: shot.clip,
          messages: shot.messages,
          render: render && { html: render.html, viewport: render.viewport, assets: render.assets },
        })
        render?.delivered()
      } finally {
        shot.restore()
      }
    },
    /** Clicks the middle of `element` with the real mouse. */
    async click(element, button = 'left') {
      const box = element.getBoundingClientRect()
      await request('contextInput', {
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
        button,
      })
      await settle()
    },
    /** Presses and releases `key`, such as `Escape`, on the real keyboard. */
    async press(key) {
      await request('contextInput', { key })
      await settle()
    },
    /** The driver's answer to a `contextShot` or `contextInput` call. */
    done(id, error) {
      const waiter = pending.get(id)
      pending.delete(id)
      if (error) waiter?.reject(new Error(error))
      else waiter?.resolve()
    },
  }
}
