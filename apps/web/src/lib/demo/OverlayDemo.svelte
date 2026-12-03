<script lang="ts">
  import { cubicOut } from 'svelte/easing'
  import { Tween } from 'svelte/motion'
  import { SvelteMap } from 'svelte/reactivity'
  import { ARTWORK_HEIGHT, ARTWORK_WIDTH, CELLS, type Cell, cellKey } from './artwork.js'
  import { PRESETS, type PixelStyle, presetOf, SLIDERS, type SliderKey } from './appearance.js'
  import { cellAt, drawFrame, type View, zoomAround } from './render.js'

  const MIN_ZOOM = 2
  const MAX_ZOOM = 48
  const BUTTON_ZOOM = 1.5
  /** How far a mouse moves before a press pans instead of painting. */
  const DRAG_THRESHOLD = 4
  /** Share of the canvas the artwork fills at the starting zoom. */
  const FIT = 0.75
  /** How long a pixel style preset takes to morph into the next. */
  const STYLE_MS = 240

  const TEMPLATE = new Map(CELLS.map((cell) => [cellKey(cell), cell]))

  let style = $state<PixelStyle>(PRESETS[0].style)
  const shown = new Tween<PixelStyle>(PRESETS[0].style, { duration: STYLE_MS, easing: cubicOut })
  let markMismatch = $state(true)
  /** What is painted now: each template pixel's colour, or null where nobody painted. */
  const painted = new SvelteMap(CELLS.map((cell) => [cellKey(cell), cell.painted]))
  let chosenView = $state<View>()
  let width = $state(0)
  let canvas = $state<HTMLCanvasElement>()
  let panning = $state(false)
  /** Bumped when the colour scheme flips, so the map colour is read again. */
  let scheme = $state(0)

  const height = $derived(Math.round(width * 0.8))
  const fitted = $derived(
    Math.floor(Math.min((width * FIT) / ARTWORK_WIDTH, (height * FIT) / ARTWORK_HEIGHT)),
  )
  const view = $derived<View>(chosenView ?? { cellSize: Math.max(MIN_ZOOM, fitted), panX: 0, panY: 0 })
  const cells = $derived<Cell[]>(
    CELLS.map((cell) => ({ ...cell, painted: painted.get(cellKey(cell)) ?? null })),
  )
  const activePreset = $derived(presetOf(style))

  const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches
  const fill = (value: number, min: number, max: number) => `${((value - min) / (max - min)) * 100}%`

  function choosePreset(next: PixelStyle) {
    style = next
    shown.set(next, { duration: reducedMotion() ? 0 : STYLE_MS })
  }

  function setSlider(key: SliderKey, value: number) {
    style = { ...style, [key]: value }
    shown.set(style, { duration: 0 })
  }

  function zoomTo(cellSize: number, point = { x: width / 2, y: height / 2 }) {
    const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, cellSize))
    chosenView = zoomAround(view, clamped, point, width, height)
  }

  /** Paint a template pixel its own colour, or erase it back to the map. */
  function brush(point: { x: number; y: number }, erase: boolean) {
    const key = cellAt(view, point, width, height)
    const cell = TEMPLATE.get(key)
    if (cell) painted.set(key, erase ? null : cell.colour)
  }

  $effect(() => {
    const dark = matchMedia('(prefers-color-scheme: dark)')
    const changed = () => scheme++
    dark.addEventListener('change', changed)
    return () => dark.removeEventListener('change', changed)
  })

  // Wplace's controls: the wheel and pinches zoom, a drag pans, a click or Space paints, and the
  // right button erases. A plain tap on a touch screen paints; one finger still scrolls the page.
  $effect(() => {
    if (!canvas) return
    const target = canvas
    const local = (event: { clientX: number; clientY: number }) => {
      const rect = target.getBoundingClientRect()
      return { x: event.clientX - rect.left, y: event.clientY - rect.top }
    }

    let hover: { x: number; y: number } | undefined
    let spaceHeld = false
    let erasing = false
    let press: { x: number; y: number; panX: number; panY: number; moved: boolean } | undefined
    const touches = new Map<number, { x: number; y: number }>()
    let pinch: { distance: number; cellSize: number } | undefined
    const spread = () => {
      const [a, b] = [...touches.values()]
      return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0
    }

    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      // Trackpad pinches arrive as small ctrlKey wheel deltas, mouse wheels as large plain ones.
      const rate = event.ctrlKey ? 0.01 : 0.0015
      zoomTo(view.cellSize * Math.exp(-event.deltaY * rate), local(event))
    }

    const down = (event: PointerEvent) => {
      const point = local(event)
      if (event.pointerType === 'touch') {
        touches.set(event.pointerId, point)
        if (touches.size === 2) {
          press = undefined
          pinch = { distance: spread(), cellSize: view.cellSize }
          return
        }
      }
      if (event.button === 2) {
        erasing = true
        brush(point, true)
      } else if (event.button === 0) {
        press = { ...point, panX: view.panX, panY: view.panY, moved: false }
      }
      target.setPointerCapture(event.pointerId)
    }

    const move = (event: PointerEvent) => {
      const point = local(event)
      hover = point
      if (touches.has(event.pointerId)) touches.set(event.pointerId, point)
      if (pinch && pinch.distance > 0) {
        zoomTo((pinch.cellSize * spread()) / pinch.distance)
        return
      }
      if (erasing) brush(point, true)
      else if (spaceHeld) brush(point, false)
      if (!press) return
      const dx = point.x - press.x
      const dy = point.y - press.y
      if (!press.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
      press.moved = true
      panning = true
      chosenView = { cellSize: view.cellSize, panX: press.panX + dx, panY: press.panY + dy }
    }

    const up = (event: PointerEvent) => {
      if (press && !press.moved && event.button === 0) brush(local(event), false)
      touches.delete(event.pointerId)
      if (touches.size < 2) pinch = undefined
      press = undefined
      erasing = false
      panning = false
    }

    const cancel = (event: PointerEvent) => {
      touches.delete(event.pointerId)
      pinch = undefined
      press = undefined
      erasing = false
      panning = false
    }

    const leave = () => (hover = undefined)
    const keydown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || !hover) return
      event.preventDefault()
      spaceHeld = true
      brush(hover, false)
    }
    const keyup = (event: KeyboardEvent) => {
      if (event.code === 'Space') spaceHeld = false
    }
    const menu = (event: Event) => event.preventDefault()

    target.addEventListener('wheel', wheel, { passive: false })
    target.addEventListener('pointerdown', down)
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', up)
    target.addEventListener('pointercancel', cancel)
    target.addEventListener('pointerleave', leave)
    target.addEventListener('contextmenu', menu)
    window.addEventListener('keydown', keydown)
    window.addEventListener('keyup', keyup)
    return () => {
      target.removeEventListener('wheel', wheel)
      target.removeEventListener('pointerdown', down)
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', up)
      target.removeEventListener('pointercancel', cancel)
      target.removeEventListener('pointerleave', leave)
      target.removeEventListener('contextmenu', menu)
      window.removeEventListener('keydown', keydown)
      window.removeEventListener('keyup', keyup)
    }
  })

  $effect(() => {
    if (!canvas || width === 0) return
    scheme
    const ratio = devicePixelRatio
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.scale(ratio, ratio)
    drawFrame(ctx, {
      width,
      height,
      view,
      cells,
      style: shown.current,
      markMismatch,
      mapColour: getComputedStyle(canvas).color,
    })
  })
</script>

<div class="panel flex flex-col">
  <div class="relative" bind:clientWidth={width}>
    <div
      role="img"
      aria-label="The Caelestis moon as a template over the Wplace map. Magenta crosshairs mark the pixels painted the wrong colour."
    >
      <canvas
        bind:this={canvas}
        style:width="{width}px"
        style:height="{height}px"
        class="block touch-pan-y text-[var(--map)] {panning ? 'cursor-grabbing' : 'cursor-crosshair'}"
      ></canvas>
    </div>
    <div class="absolute top-3 left-3 flex flex-col gap-2">
      <button
        type="button"
        class="pixel-button size-11 p-0 text-lg"
        aria-label="Zoom in"
        disabled={view.cellSize >= MAX_ZOOM}
        onclick={() => zoomTo(view.cellSize * BUTTON_ZOOM)}>+</button
      >
      <button
        type="button"
        class="pixel-button size-11 p-0 text-lg"
        aria-label="Zoom out"
        disabled={view.cellSize <= MIN_ZOOM}
        onclick={() => zoomTo(view.cellSize / BUTTON_ZOOM)}>−</button
      >
    </div>
  </div>

  <div class="grid gap-4 p-4 sm:p-6">
    <fieldset class="flex flex-wrap items-center gap-x-4 gap-y-2">
      <legend class="float-left w-28">Pixel style</legend>
      <div class="flex flex-wrap gap-2">
        {#each PRESETS as preset (preset.id)}
          <button
            type="button"
            class="pixel-button"
            aria-pressed={activePreset === preset.id}
            onclick={() => choosePreset(preset.style)}
          >
            {preset.label}
          </button>
        {/each}
      </div>
    </fieldset>

    {#each SLIDERS as slider (slider.key)}
      <div class="grid grid-cols-[7rem_1fr_3.5rem] items-center gap-x-4">
        <label for="demo-{slider.key}">{slider.label}</label>
        <input
          id="demo-{slider.key}"
          type="range"
          class="pixel-slider"
          min={slider.min}
          max={slider.max}
          step={slider.step}
          value={shown.current[slider.key]}
          style:--fill={fill(shown.current[slider.key], slider.min, slider.max)}
          oninput={(event) => setSlider(slider.key, event.currentTarget.valueAsNumber)}
          aria-valuetext={slider.format(style[slider.key])}
        />
        <span class="text-right text-muted tabular-nums">{slider.format(shown.current[slider.key])}</span>
      </div>
    {/each}

    <label class="flex min-h-11 items-center justify-between gap-4">
      Mark mismatched pixels
      <input type="checkbox" role="switch" class="pixel-switch" bind:checked={markMismatch} />
    </label>
  </div>
</div>
