<script lang="ts">
  import { ARTWORK_SIZE } from './artwork.js'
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
  const MAX_ZOOM = 40
  /** Share of the canvas the artwork fills at the starting zoom. */
  const FIT = 0.8

  let style = $state<PixelStyle>(PRESETS[0].style)
  let markMismatch = $state(true)
  let markUnpainted = $state(false)
  let zoom = $state<number | undefined>(undefined)
  let width = $state(0)
  let canvas = $state<HTMLCanvasElement>()
  /** Bumped when the colour scheme flips, so the map colour is read again. */
  let scheme = $state(0)

  const height = $derived(Math.round(width * 0.8))
  const cellSize = $derived(
    zoom ?? Math.max(MIN_ZOOM, Math.floor((Math.min(width, height) * FIT) / ARTWORK_SIZE)),
  )
  const activePreset = $derived(presetOf(style))

  const percent = (value: number) => `${Math.round(value * 100)}%`
  const setSlider = (key: SliderKey, value: number) => (style = { ...style, [key]: value })
  const zoomBy = (factor: number) =>
    (zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(cellSize * factor))))

  $effect(() => {
    const dark = matchMedia('(prefers-color-scheme: dark)')
    const changed = () => scheme++
    dark.addEventListener('change', changed)
    return () => dark.removeEventListener('change', changed)
  })

  // Trackpad pinches arrive as wheel events with ctrlKey; a plain wheel keeps scrolling the page.
  $effect(() => {
    if (!canvas) return
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      zoomBy(event.deltaY < 0 ? 1.15 : 1 / 1.15)
    }
    canvas.addEventListener('wheel', wheel, { passive: false })
    return () => canvas?.removeEventListener('wheel', wheel)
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
  <div
    bind:clientWidth={width}
    role="img"
    aria-label="A strawberry template over the Wplace map. Magenta crosshairs mark the pixels painted the wrong colour."
  >
    <canvas
      bind:this={canvas}
      style:width="{width}px"
      style:height="{height}px"
      class="block text-[var(--map)]"
    ></canvas>
  </div>

  <div class="grid gap-4 p-4 sm:p-6">
    <div class="grid grid-cols-[7rem_1fr_3.5rem] items-center gap-x-4">
      <label for="demo-zoom">Zoom</label>
      <input
        id="demo-zoom"
        type="range"
        min={MIN_ZOOM}
        max={MAX_ZOOM}
        step="1"
        value={cellSize}
        oninput={(event) => (zoom = event.currentTarget.valueAsNumber)}
        aria-valuetext="{cellSize} screen pixels per Wplace pixel"
        class="accent-[var(--accent)]"
      />
      <span class="text-right text-muted tabular-nums">{cellSize}×</span>
    </div>

    <fieldset class="flex flex-wrap items-center gap-x-4 gap-y-2">
      <legend class="float-left w-28">Pixel style</legend>
      <div class="flex flex-wrap gap-2">
        {#each PRESETS as preset (preset.id)}
          <button
            type="button"
            aria-pressed={activePreset === preset.id}
            onclick={() => (style = preset.style)}
            class="min-h-11 px-3 [clip-path:var(--pixel-btn-outer)] {activePreset === preset.id
              ? 'bg-accent text-on-accent'
              : 'bg-paper hover:bg-rule'}"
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
          min={slider.min}
          max={slider.max}
          step={SLIDER_STEP}
          value={style[slider.key]}
          oninput={(event) => setSlider(slider.key, event.currentTarget.valueAsNumber)}
          aria-valuetext={percent(style[slider.key])}
          class="accent-[var(--accent)]"
        />
        <span class="text-right text-muted tabular-nums">{percent(style[slider.key])}</span>
      </div>
    {/each}

    <div class="grid">
      <label class="flex min-h-11 items-center gap-3">
        <input type="checkbox" bind:checked={markMismatch} class="size-5 accent-[var(--accent)]" />
        Mark mismatched pixels
      </label>
      <label class="flex min-h-11 items-center gap-3" class:text-muted={!markMismatch}>
        <input
          type="checkbox"
          bind:checked={markUnpainted}
          disabled={!markMismatch}
          class="size-5 accent-[var(--accent)]"
        />
        Include unpainted pixels
      </label>
    </div>
  </div>
</div>
