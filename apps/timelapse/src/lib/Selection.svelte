<script lang="ts">
  import { canvasAt, type MapSize, type Rect, screenRect, spanning } from './export.ts'
  import { CANVAS_PIXELS, cssPerPixel, type Place } from './geo.ts'

  type Props = {
    /** What the map shows, and its drawing area in CSS pixels. */
    place: Place
    size: MapSize
    /** The selection, in canvas pixels. */
    rect: Rect
    onChange: (rect: Rect) => void
    /** Whether a pointer press on `target` at height `y` lands on the map. */
    isMap: (target: EventTarget | null, y: number) => boolean
  }

  let { place, size, rect, onChange, isMap }: Props = $props()

  /** A press that moves less than this, in CSS pixels, is a click and draws nothing. */
  const DRAG_SLOP = 4
  /** Keyboard steps: a screen pixel's worth of canvas, or ten with Shift. */
  const BIG_STEP = 10
  const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const
  type Handle = (typeof HANDLES)[number]
  const ARROWS: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  }

  const box = $derived(screenRect(place, rect, size))
  const width = $derived(rect.x[1] - rect.x[0])
  const height = $derived(rect.y[1] - rect.y[0])

  type Drag =
    | { kind: 'draw'; from: [number, number]; start: [number, number]; drawing: boolean }
    | { kind: 'move'; offset: [number, number] }
    | { kind: 'resize'; handle: Handle }
  let drag: Drag | undefined

  function at(event: PointerEvent): [number, number] {
    return canvasAt(place, event.clientX, event.clientY, size)
  }

  /** `rect` moved to start at column `x` and row `y`, kept on the canvas. */
  function moved(x: number, y: number): Rect {
    const left = Math.max(0, Math.min(CANVAS_PIXELS - width, Math.round(x)))
    const top = Math.max(0, Math.min(CANVAS_PIXELS - height, Math.round(y)))
    return { x: [left, left + width], y: [top, top + height] }
  }

  /** `rect` with the edges `handle` holds at canvas position `p`, at least a pixel across. */
  function resized(handle: Handle, [px, py]: [number, number]): Rect {
    let [x0, x1, y0, y1] = [rect.x[0], rect.x[1], rect.y[0], rect.y[1]]
    if (handle.includes('w')) x0 = Math.round(px)
    if (handle.includes('e')) x1 = Math.round(px)
    if (handle.includes('n')) y0 = Math.round(py)
    if (handle.includes('s')) y1 = Math.round(py)
    const axis = (a: number, b: number): [number, number] => {
      const [low, high] = [Math.max(0, Math.min(a, b)), Math.min(CANVAS_PIXELS, Math.max(a, b))]
      return high > low ? [low, high] : [low, low + 1]
    }
    return { x: axis(x0, x1), y: axis(y0, y1) }
  }

  function startMove(event: PointerEvent) {
    if (event.button !== 0) return
    event.stopPropagation()
    const [x, y] = at(event)
    drag = { kind: 'move', offset: [x - rect.x[0], y - rect.y[0]] }
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  }

  function startResize(event: PointerEvent, handle: Handle) {
    if (event.button !== 0) return
    event.stopPropagation()
    drag = { kind: 'resize', handle }
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  }

  function onPointerMove(event: PointerEvent) {
    if (!drag) return
    const p = at(event)
    if (drag.kind === 'move') onChange(moved(p[0] - drag.offset[0], p[1] - drag.offset[1]))
    else if (drag.kind === 'resize') onChange(resized(drag.handle, p))
  }

  function endDrag() {
    drag = undefined
  }

  // Drawing starts on the map itself; these listen as events capture, since the player
  // stops the map's events from bubbling, and keep the drag from panning the map.
  function onWindowDown(event: PointerEvent) {
    if (event.button !== 0 || !isMap(event.target, event.clientY)) return
    event.stopPropagation()
    event.preventDefault()
    drag = { kind: 'draw', from: at(event), start: [event.clientX, event.clientY], drawing: false }
  }

  function onWindowMove(event: PointerEvent) {
    if (drag?.kind !== 'draw') return
    event.stopPropagation()
    const moved = Math.hypot(event.clientX - drag.start[0], event.clientY - drag.start[1])
    drag.drawing ||= moved > DRAG_SLOP
    if (drag.drawing) onChange(spanning(drag.from, at(event)))
  }

  function onWindowUp(event: PointerEvent) {
    if (drag?.kind !== 'draw') return
    event.stopPropagation()
    drag = undefined
  }

  /** Arrow keys move the selection; with Ctrl or ⌘ they move its right or bottom edge. */
  function onKeydown(event: KeyboardEvent) {
    const arrow = ARROWS[event.key]
    if (!arrow) return
    event.preventDefault()
    event.stopPropagation()
    const step = Math.max(1, Math.round(1 / cssPerPixel(place.zoom))) * (event.shiftKey ? BIG_STEP : 1)
    const [dx, dy] = [arrow[0] * step, arrow[1] * step]
    if (event.ctrlKey || event.metaKey) onChange(resized('se', [rect.x[1] + dx, rect.y[1] + dy]))
    else onChange(moved(rect.x[0] + dx, rect.y[0] + dy))
  }
</script>

<svelte:window
  onpointerdowncapture={onWindowDown}
  onpointermovecapture={onWindowMove}
  onpointerupcapture={onWindowUp}
  onpointercancelcapture={onWindowUp}
/>

<div class="layer" style:width={`${size.width}px`} style:height={`${size.height}px`}>
  <!-- A focusable group the pointer and arrow keys move and resize: no native control does. -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_no_noninteractive_tabindex -->
  <div
    class="selection"
    role="group"
    aria-roledescription="selection"
    tabindex="0"
    aria-label={`Selection, ${width} by ${height} pixels`}
    aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Control+ArrowRight Control+ArrowDown"
    title="Drag to move. Arrow keys move it; with Ctrl or ⌘ they resize it."
    style:left={`${box.left}px`}
    style:top={`${box.top}px`}
    style:width={`${box.width}px`}
    style:height={`${box.height}px`}
    onpointerdown={startMove}
    onpointermove={onPointerMove}
    onpointerup={endDrag}
    onpointercancel={endDrag}
    onkeydown={onKeydown}
  >
    <span class="size" class:inside={box.top < 24}>{width.toLocaleString()} × {height.toLocaleString()}</span>
    {#each HANDLES as handle (handle)}
      <span
        class={`handle ${handle}`}
        aria-hidden="true"
        onpointerdown={(event) => startResize(event, handle)}
        onpointermove={onPointerMove}
        onpointerup={endDrag}
        onpointercancel={endDrag}
      ></span>
    {/each}
  </div>
</div>

<style>
  /* The map's drawing area: what dims outside the selection stops at the control bar. */
  .layer {
    position: fixed;
    top: 0;
    left: 0;
    overflow: hidden;
    pointer-events: none;
  }
  .selection {
    position: absolute;
    box-sizing: border-box;
    border: 1px solid var(--text);
    box-shadow: 0 0 0 100vmax color-mix(in srgb, var(--background) 55%, transparent);
    cursor: move;
    pointer-events: auto;
    touch-action: none;
    outline: none;
  }
  .selection:focus-visible {
    border-color: var(--accent);
    box-shadow:
      0 0 0 1px var(--accent),
      0 0 0 100vmax color-mix(in srgb, var(--background) 55%, transparent);
  }
  .size {
    position: absolute;
    bottom: calc(100% + 4px);
    left: -1px;
    padding: 1px 6px;
    border-radius: min(4px, var(--radius));
    background: var(--surface-glass);
    color: var(--text);
    font: var(--size-small) / 1.4 var(--mono);
    white-space: nowrap;
  }
  .size.inside {
    top: 4px;
    bottom: auto;
    left: 4px;
  }
  /* 24 px to hit, a 10 px square to see. */
  .handle {
    position: absolute;
    width: 24px;
    height: 24px;
    margin: -12px 0 0 -12px;
    touch-action: none;
  }
  .handle::after {
    content: '';
    position: absolute;
    inset: 7px;
    border: 1px solid var(--background);
    background: var(--text);
  }
  .nw, .n, .ne { top: 0; }
  .w, .e { top: 50%; }
  .sw, .s, .se { top: 100%; }
  .nw, .w, .sw { left: 0; }
  .n, .s { left: 50%; }
  .ne, .e, .se { left: 100%; }
  .nw, .se { cursor: nwse-resize; }
  .ne, .sw { cursor: nesw-resize; }
  .n, .s { cursor: ns-resize; }
  .e, .w { cursor: ew-resize; }
</style>
