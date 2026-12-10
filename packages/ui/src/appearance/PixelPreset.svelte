<script lang="ts">
  import type { AppearancePresetModel } from './model.js'

  /** One pixel style preset as a square button with its shape drawn in it. */
  let { preset, onclick }: { preset: AppearancePresetModel; onclick: () => void } = $props()
</script>

<button
  class="pixel-preset caelestis-bevel"
  type="button"
  class:active={preset.active}
  disabled={preset.disabled}
  aria-pressed={preset.active}
  aria-label={preset.label}
  title={preset.label}
  {onclick}
>
  <span class={`preset-icon ${preset.id}`} aria-hidden="true"></span>
</button>

<style>
  .pixel-preset { --button-base-colour: var(--caelestis-raised-surface); --button-colour: var(--button-base-colour); display: inline-flex; flex-shrink: 0; align-items: center; justify-content: center; inline-size: 2rem; block-size: 2rem; padding: 0; border: var(--caelestis-border-width) solid color-mix(in oklab, var(--button-colour), #000 calc(var(--caelestis-depth) * 5%)); border-radius: var(--caelestis-pill-radius); outline-color: var(--button-colour); background: var(--button-colour); color: var(--caelestis-text); box-shadow: 0 0.5px 0 0.5px oklch(100% 0 0 / calc(var(--caelestis-depth) * 6%)) inset, 0 3px 2px -2px color-mix(in oklab, var(--button-colour) calc(var(--caelestis-depth) * 30%), transparent); cursor: pointer; }
  .pixel-preset.active { --button-base-colour: color-mix(in oklab, var(--caelestis-raised-surface) 95%, #000); box-shadow: none; }
  @media (hover: hover) { .pixel-preset:hover { --button-colour: color-mix(in oklab, var(--button-base-colour), #000 7%); } }
  .preset-icon { display: block; position: relative; inline-size: 1rem; block-size: 1rem; box-sizing: border-box; overflow: hidden; border: 1.5px solid currentColor; }
  .preset-icon.small::after { content: ''; position: absolute; display: block; inset: 0.21875rem; background: currentColor; }
  .preset-icon.full { background: currentColor; }
  .preset-icon.corner { background: currentColor; clip-path: polygon(0 0, 100% 0, 0 100%); }
  .preset-icon.diamond::after { content: ''; position: absolute; display: block; inset: 0.25rem; border-radius: 0.125rem; background: currentColor; rotate: 45deg; }
</style>
