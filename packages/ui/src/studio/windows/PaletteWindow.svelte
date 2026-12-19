<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import Icon from '../../foundations/Icon.svelte'
  import type { StudioPaletteScope, TemplateStudioIntent, TemplateStudioModel } from '../model.js'
  import Segmented from '../Segmented.svelte'

  /** The Wplace colours the template may use, as Ditherette web's palette without custom palettes. */
  let { model, onIntent }: { model: TemplateStudioModel; onIntent: (intent: TemplateStudioIntent) => void } = $props()

  const SCOPES: readonly { id: StudioPaletteScope; label: string }[] = [
    { id: 'all', label: m.appearance_colours_all() },
    { id: 'free', label: m.appearance_colours_free() },
    { id: 'premium', label: m.appearance_colours_premium() },
    { id: 'owned', label: m.appearance_colours_owned() },
  ]
  const selected = $derived(model.palette.colours.filter((colour) => colour.selected))
  const used = $derived(model.palette.colours.filter((colour) => colour.pixels > 0).length)
</script>

<fieldset disabled={model.pending}>
  <Segmented
    label={m.appearance_colour_presets()}
    value={model.palette.scope}
    options={SCOPES.map((scope) =>
      scope.id === 'owned' && !model.palette.ownedKnown
        ? { ...scope, disabled: true, title: m.studio_owned_log_in() }
        : scope,
    )}
    onChange={(scope) => onIntent({ type: 'scope', scope })}
  />
  <div class="swatches" role="group" aria-label={m.studio_palette_colours()}>
    {#each model.palette.colours as colour (colour.index)}
      {@const detail = colour.pixels > 0 ? `${colour.pixels.toLocaleString()} px` : colour.selected ? m.studio_palette_unused() : m.studio_palette_off()}
      <button
        type="button"
        class="swatch"
        data-on={colour.selected}
        style:background={colour.hex}
        aria-label={m.studio_palette_colour_detail({ colour: m.appearance_colour_label({ name: colour.name, kind: colour.kind }), detail })}
        aria-pressed={colour.selected}
        title={m.studio_palette_colour_title({ colour: m.appearance_colour_title({ name: colour.name, kind: colour.kind }), detail })}
        disabled={colour.selected && selected.length === 1}
        onclick={() => onIntent({ type: 'colour', index: colour.index, selected: !colour.selected })}
      >
        <span class="badge" aria-hidden="true"><span><Icon name={colour.selected ? 'eye' : 'eyeOff'} size="78%" /></span></span>
      </button>
    {/each}
  </div>
  <p class="hint summary">{model.source === null ? m.studio_palette_summary({ selected: selected.length, total: model.palette.colours.length }) : m.studio_palette_summary_used({ selected: selected.length, total: model.palette.colours.length, used })}</p>

</fieldset>

<style>
  fieldset { display: contents; }
  .swatches { display: grid; grid-template-columns: repeat(8, 1fr); gap: 0.4rem; }
  .swatch {
    position: relative;
    min-inline-size: 1.25rem;
    aspect-ratio: 1;
    padding: 0;
    border: 1px solid rgb(0 0 0 / 0.25);
    border-radius: var(--caelestis-pill-radius);
    outline: 2px solid transparent;
    outline-offset: 1px;
    opacity: 0.55;
    cursor: pointer;
    transition: opacity 100ms ease-out, outline-color 100ms ease-out;
  }
  .swatch[data-on='true'] { outline-color: var(--caelestis-text); opacity: 1; }
  .swatch[data-on='false']::after {
    content: '';
    position: absolute;
    inset-inline-start: 15%;
    inset-block-start: calc(50% - 1px);
    inline-size: 70%;
    block-size: 2px;
    border-radius: var(--caelestis-pill-radius);
    background: currentColor;
    box-shadow: 0 0 0 1px var(--caelestis-surface);
    transform: rotate(-45deg);
    pointer-events: none;
  }
  .swatch:focus-visible { outline-color: var(--caelestis-focus); }
  .badge { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; opacity: 0; transition: opacity 80ms ease-out; pointer-events: none; }
  .swatch:hover .badge, .swatch:focus-visible .badge { opacity: 1; }
  .badge > span { display: flex; align-items: center; justify-content: center; inline-size: 72%; block-size: 72%; border-radius: var(--caelestis-pill-radius); box-sizing: border-box; }
  .swatch[data-on='true'] .badge > span { background: var(--caelestis-text); color: var(--caelestis-surface); }
  .swatch[data-on='false'] .badge > span { border: 1.5px solid var(--caelestis-text); background: var(--caelestis-surface); color: var(--caelestis-text); }
  .summary { font-variant-numeric: tabular-nums; }
  @media (forced-colors: active) { .swatch[data-on='true'] { outline: 3px solid CanvasText; } }
</style>
