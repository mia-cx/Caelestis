<script lang="ts">
  import { ARTWORK_HEIGHT, ARTWORK_WIDTH } from './artwork.js'
  import {
    PRESETS,
    type PixelStyle,
    presetOf,
    SLIDER_STEP,
    SLIDERS,
    type SliderKey,
  } from './appearance.js'
  import { drawFrame } from './render.js'

  const MIN_ZOOM = 2
  const MAX_ZOOM = 48
  const ZOOM_STEP = 1.5
  /** Share of the canvas the artwork fills at the starting zoom. */
  const FIT = 0.75

  let style = $state<PixelStyle>(PRESETS[0].style)
  let markMismatch = $state(true)
  let markUnpainted = $state(false)
  let zoom = $state<number | undefined>(undefined)
  let width = $state(0)
  let canvas = $state<HTMLCanvasElement>()
  /** Bumped when the colour scheme flips, so the map colour is read again. */
  let scheme = $state(0)

  const height = $derived(Math.round(width * 0.8))
  const fitted = $derived(
    Math.floor(Math.min((width * FIT) / ARTWORK_WIDTH, (height * FIT) / ARTWORK_HEIGHT)),
  )
  const cellSize = $derived(zoom ?? Math.max(MIN_ZOOM, fitted))
  const activePreset = $derived(presetOf(style))

  const percent = (value: number) => `${Math.round(value * 100)}%`
  const fill = (value: number, min: number, max: number) => `${((value - min) / (max - min)) * 100}%`
  const setSlider = (key: SliderKey, value: number) => (style = { ...style, [key]: value })
  const zoomTo = (size: number) => (zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, size)))
  const zoomBy = (factor: number) => zoomTo(Math.round(cellSize * factor))

  $effect(() => {
    const dark = matchMedia('(prefers-color-scheme: dark)')
    const changed = () => scheme++
    dark.addEventListener('change', changed)
    return () => dark.removeEventListener('change', changed)
  })

  // Trackpad pinches arrive as wheel events with ctrlKey; a plain wheel keeps scrolling the page.
  // Two fingers pinch on touch screens, while one finger still scrolls.
  $effect(() => {
    if (!canvas) return
    const target = canvas
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      zoomBy(event.deltaY < 0 ? 1.15 : 1 / 1.15)
    }
    const touches = new Map<number, { x: number; y: number }>()
    let pinch: { distance: number; size: number } | undefined
    const spread = () => {
      const [a, b] = [...touches.values()]
      return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0
    }
    const down = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') return
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (touches.size === 2) pinch = { distance: spread(), size: cellSize }
    }
    const move = (event: PointerEvent) => {
      if (!touches.has(event.pointerId)) return
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (pinch && pinch.distance > 0) zoomTo(Math.round((pinch.size * spread()) / pinch.distance))
    }
    const up = (event: PointerEvent) => {
      touches.delete(event.pointerId)
      pinch = undefined
    }
    target.addEventListener('wheel', wheel, { passive: false })
    target.addEventListener('pointerdown', down)
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', up)
    target.addEventListener('pointercancel', up)
    return () => {
      target.removeEventListener('wheel', wheel)
      target.removeEventListener('pointerdown', down)
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', up)
      target.removeEventListener('pointercancel', up)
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
      cellSize,
      style,
      markMismatch,
      markUnpainted,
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
        class="block touch-pan-x touch-pan-y text-[var(--map)]"
      ></canvas>
    </div>
    <div class="absolute top-3 left-3 flex flex-col gap-2">
      <button
        type="button"
        class="pixel-button size-11 p-0 text-lg"
        aria-label="Zoom in"
        disabled={cellSize >= MAX_ZOOM}
        onclick={() => zoomBy(ZOOM_STEP)}>+</button
      >
      <button
        type="button"
        class="pixel-button size-11 p-0 text-lg"
        aria-label="Zoom out"
        disabled={cellSize <= MIN_ZOOM}
        onclick={() => zoomBy(1 / ZOOM_STEP)}>−</button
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
            onclick={() => (style = preset.style)}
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
          step={SLIDER_STEP}
          value={style[slider.key]}
          style:--fill={fill(style[slider.key], slider.min, slider.max)}
          oninput={(event) => setSlider(slider.key, event.currentTarget.valueAsNumber)}
          aria-valuetext={percent(style[slider.key])}
        />
        <span class="text-right text-muted tabular-nums">{percent(style[slider.key])}</span>
      </div>
    {/each}

    <div class="grid">
      <label class="flex min-h-11 items-center justify-between gap-4">
        Mark mismatched pixels
        <input type="checkbox" role="switch" class="pixel-switch" bind:checked={markMismatch} />
      </label>
      <label class="flex min-h-11 items-center justify-between gap-4" class:text-muted={!markMismatch}>
        Include unpainted pixels
        <input
          type="checkbox"
          role="switch"
          class="pixel-switch"
          bind:checked={markUnpainted}
          disabled={!markMismatch}
        />
      </label>
    </div>
  </div>
</div>
