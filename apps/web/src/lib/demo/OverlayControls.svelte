<script lang="ts">
  import { PRESETS, type PixelStyle, presetOf, SLIDERS, type SliderKey } from './appearance.js'

  /**
   * The overlay settings beside the homepage canvas: the extension's pixel style presets, sliders
   * and mismatch marker switch, plus zoom. `shown` is the style on screen, mid-morph included.
   */
  let {
    idPrefix,
    style,
    shown,
    markMismatch = $bindable(),
    onPreset,
    onSlider,
    onZoom,
  }: {
    /** Keeps label ids unique when the controls render in more than one place. */
    idPrefix: string
    style: PixelStyle
    shown: PixelStyle
    markMismatch: boolean
    onPreset: (style: PixelStyle) => void
    onSlider: (key: SliderKey, value: number) => void
    onZoom: (factor: number) => void
  } = $props()

  const ZOOM_STEP = 1.5
  const activePreset = $derived(presetOf(style))
  const fill = (value: number, min: number, max: number) => `${((value - min) / (max - min)) * 100}%`
</script>

<div class="grid gap-4">
  <div class="flex items-center justify-between gap-4">
    <span>Zoom</span>
    <div class="flex gap-2">
      <button type="button" class="pixel-button size-11 p-0 text-lg" aria-label="Zoom out" onclick={() => onZoom(1 / ZOOM_STEP)}>−</button>
      <button type="button" class="pixel-button size-11 p-0 text-lg" aria-label="Zoom in" onclick={() => onZoom(ZOOM_STEP)}>+</button>
    </div>
  </div>

  <fieldset class="grid gap-2">
    <legend class="mb-2">Pixel style</legend>
    <div class="flex flex-wrap gap-2">
      {#each PRESETS as preset (preset.id)}
        <button
          type="button"
          class="pixel-button"
          aria-pressed={activePreset === preset.id}
          onclick={() => onPreset(preset.style)}
        >
          {preset.label}
        </button>
      {/each}
    </div>
  </fieldset>

  {#each SLIDERS as slider (slider.key)}
    <div class="grid grid-cols-[6rem_1fr_3.5rem] items-center gap-x-3">
      <label for="{idPrefix}-{slider.key}">{slider.label}</label>
      <input
        id="{idPrefix}-{slider.key}"
        type="range"
        class="pixel-slider"
        min={slider.min}
        max={slider.max}
        step={slider.step}
        value={shown[slider.key]}
        style:--fill={fill(shown[slider.key], slider.min, slider.max)}
        oninput={(event) => onSlider(slider.key, event.currentTarget.valueAsNumber)}
        aria-valuetext={slider.format(style[slider.key])}
      />
      <span class="text-right text-muted tabular-nums">{slider.format(shown[slider.key])}</span>
    </div>
  {/each}

  <label class="flex min-h-11 items-center justify-between gap-4">
    Mark mismatched pixels
    <input type="checkbox" role="switch" class="pixel-switch" bind:checked={markMismatch} />
  </label>
</div>
