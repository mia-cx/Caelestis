<script lang="ts">
  import MenuStyles from '../foundations/MenuStyles.svelte'
  import { prefersReducedMotion, shift, tokenized } from '../foundations/motion.js'
  import Button from '../foundations/Button.svelte'
  import NavRow from '../foundations/NavRow.svelte'
  import SettingRow from '../foundations/SettingRow.svelte'
  import SectionHeader from '../foundations/SectionHeader.svelte'
  import SliderRow from '../foundations/SliderRow.svelte'
  import Toggle from '../foundations/Toggle.svelte'
  import Icon from '../foundations/Icon.svelte'
  import type { IconName } from '../foundations/icons.svelte.js'
  import type { Snippet } from 'svelte'
  import ColourInput from './ColourInput.svelte'
  import PixelPreset from './PixelPreset.svelte'
  import type {
    AppearanceEditorIntent,
    AppearanceEditorModel,
    AppearanceGroupKey,
    AppearanceNumberKey,
    AppearanceSliderModel,
  } from './model.js'

  let { model, onIntent }: { model: AppearanceEditorModel; onIntent?: (intent: AppearanceEditorIntent) => void } = $props()
  const emit = (intent: AppearanceEditorIntent): void => onIntent?.(intent)
  const format = (slider: AppearanceSliderModel): ((value: number) => string) => {
    switch (slider.format) {
      case 'percent': return (value) => `${Math.round(value * 100)}%`
      case 'degrees': return (value) => `${Math.round(value)}°`
      case 'pixels': return (value) => `${Math.round(value)}px`
      case 'decimal-pixels': return (value) => `${Number(value.toFixed(2))}px`
    }
  }
  const pickerChange = (open: boolean): void => emit({ type: 'picker', open })
  const sliderInput = (key: AppearanceNumberKey, value: number): void =>
    emit({ type: 'preview-number', key, value })
  const sliderCommit = (key: AppearanceNumberKey, value: number): void =>
    emit({ type: 'commit-number', key, value })
  const pixelSliders = $derived(model.sliders.filter((slider) => slider.group === 'pixels'))
  const markerSlider = (key: AppearanceNumberKey): AppearanceSliderModel | undefined =>
    model.sliders.find((slider) => slider.key === key)
  const group = (key: AppearanceGroupKey) => model.groups?.[key]
  const compact = $derived(model.variant === 'overlay')
  const groupDisabled = (key: AppearanceGroupKey): boolean =>
    model.disabled === true || group(key)?.owned === false
  // svelte-ignore state_referenced_locally -- group ownership chooses only the initial disclosure;
  // after that the user's expand/collapse action owns the local state.
  let expanded = $state<Record<AppearanceGroupKey, boolean>>({
    pixels: model.groups?.pixels.owned ?? true,
    markers: model.groups?.markers.owned ?? true,
    colours: model.groups?.colours.owned ?? true,
  })
  const toggleGroup = (key: AppearanceGroupKey): void => {
    expanded[key] = !expanded[key]
    // Without motion no transitionend follows, so the toggle itself is the settle.
    emit({ type: 'layout', settled: prefersReducedMotion() })
  }
  /**
   * The defaults editor nests like Settings: Pixels, Markers and Colours each open as a page with
   * a back button. A template's compact overlay menu keeps its collapsible groups.
   */
  const TITLES: Record<AppearanceGroupKey, string> = { pixels: 'Pixels', markers: 'Markers', colours: 'Colours' }
  let page = $state<AppearanceGroupKey | null>(null)
  /** 1 while going deeper, -1 while coming back, so the page slide runs the right way. */
  let direction = $state(1)
  const open = (key: AppearanceGroupKey): void => { direction = 1; page = key }
  const back = (): void => { direction = -1; page = null }
  const slide = tokenized(shift, '--caelestis-duration-fast')
  const pixelSummary = $derived(model.pixelPresets.find((preset) => preset.active)?.label ?? 'Custom')
  const markerSummary = $derived(
    [model.values.markMismatch && 'Mismatched', model.values.markSelectedColour && 'Selected'].filter(Boolean).join(' · ') || 'Off',
  )
  const colourSummary = $derived(
    model.colourPresets.find((preset) => preset.active)?.label ??
      `${model.palette.filter((colour) => colour.visible).length} of ${model.palette.length}`,
  )

  /** The accordion settled — the host re-measures the menu's final natural height. */
  const groupSettled = (event: TransitionEvent): void => {
    if (event.propertyName === 'grid-template-rows') emit({ type: 'layout', settled: true })
  }
</script>

<MenuStyles />

{#snippet section(key: AppearanceGroupKey, title: string, icon: IconName, body: Snippet)}
  <section>
    <SectionHeader {title} icon={compact ? undefined : icon} expanded={expanded[key]} onToggle={compact ? () => toggleGroup(key) : undefined}>
      {#snippet actions()}
        {#if group(key) !== undefined}
        <label class="defaults"><Toggle label={`Use default ${key}`} compact checked={!group(key)?.owned} disabled={model.disabled || group(key)?.locked === true} onChange={(checked) => emit({ type: 'set-group-owned', group: key, owned: !checked })} /> Use defaults</label>
        {/if}
      {/snippet}
    </SectionHeader>
    <div class="acc" data-open={String(expanded[key])}>
      <div class="acc-panel" inert={!expanded[key]} aria-hidden={!expanded[key]} ontransitionend={groupSettled}>
        <fieldset class="acc-inner" disabled={groupDisabled(key)}>{@render body()}</fieldset>
      </div>
    </div>
  </section>
{/snippet}

{#snippet nestedSlider(key: AppearanceNumberKey, depth: number)}
  {@const slider = markerSlider(key)}
  {#if slider !== undefined}
    <SliderRow {...slider} {compact} {depth} resettable={false} format={format(slider)} onInput={(value) => sliderInput(key, value)} onCommit={(value) => sliderCommit(key, value)} onReset={(value) => sliderCommit(key, value)} />
  {/if}
{/snippet}

{#snippet pixels()}
    <SettingRow label="Pixel style" {compact}>
      {#snippet children()}
        <div class="presets" role="group" aria-label="Pixel style">
          {#each model.pixelPresets as preset (preset.id)}
            <PixelPreset {preset} onclick={() => emit({ type: 'pixel-preset', id: preset.id })} />
          {/each}
        </div>
      {/snippet}
    </SettingRow>
    <SettingRow label="Contrast outline" hint={compact ? undefined : 'Visible behind the overlay until Wplace art covers it'} {compact}>
      {#snippet children()}
        <Toggle label="Contrast outline" checked={model.values.contrastOutline} {compact} onChange={(value) => emit({ type: 'set-boolean', key: 'contrastOutline', value })} />
      {/snippet}
    </SettingRow>
    <div class="sliders">
      {#each pixelSliders as slider (slider.key)}
        <SliderRow {...slider} {compact} format={format(slider)} onInput={(value) => sliderInput(slider.key, value)} onCommit={(value) => sliderCommit(slider.key, value)} onReset={(value) => sliderCommit(slider.key, value)} />
      {/each}
    </div>
{/snippet}

{#snippet markers()}
    <div class="marker-settings">
    <SettingRow label="Mark mismatched pixels" {compact} depth={0}>
      {#snippet children()}
        <Toggle label="Mark mismatched pixels" checked={model.values.markMismatch} {compact} onChange={(value) => emit({ type: 'set-boolean', key: 'markMismatch', value })} />
      {/snippet}
    </SettingRow>
    <div class:disabled={!model.values.markMismatch} class="nested">
      {@render nestedSlider('markerSize', 1)}
      {@render nestedSlider('markerThickness', 1)}
      <SettingRow label="Colour" {compact} depth={1}>
        {#snippet children()}
          <ColourInput label="Marker colour" value={model.values.markerColour} disabled={!model.values.markMismatch} onPreview={(value) => emit({ type: 'preview-colour', key: 'markerColour', value })} onCommit={(value) => emit({ type: 'commit-colour', key: 'markerColour', value })} onOpenChange={pickerChange} />
        {/snippet}
      </SettingRow>
      <SettingRow label="Include unpainted pixels" {compact} depth={1}>
        {#snippet children()}
          <Toggle label="Include unpainted pixels" checked={model.values.markUnpainted} {compact} disabled={!model.values.markMismatch} onChange={(value) => emit({ type: 'set-boolean', key: 'markUnpainted', value })} />
        {/snippet}
      </SettingRow>
      {@render nestedSlider('unpaintedLimit', 2)}
      <SettingRow label="Dim other colours" hint="While following the selected colour" {compact} depth={1}>
        {#snippet children()}
          <Toggle label="Dim other colours" checked={model.values.dimOthers} {compact} disabled={!model.values.markMismatch} onChange={(value) => emit({ type: 'set-boolean', key: 'dimOthers', value })} />
        {/snippet}
      </SettingRow>
      <div>
        {@render nestedSlider('otherOpacity', 2)}
        <SettingRow label="Marked in" {compact} depth={2}>
          {#snippet children()}
            <div class="same-colour">
              <ColourInput label="Colour for other colours" value={model.values.otherColour ?? model.values.markerColour} disabled={!model.values.markMismatch || !model.values.dimOthers} onPreview={(value) => emit({ type: 'preview-colour', key: 'otherColour', value })} onCommit={(value) => emit({ type: 'commit-colour', key: 'otherColour', value })} onOpenChange={pickerChange} />
              <button class="choice caelestis-bevel" type="button" class:active={model.values.otherColour === null} aria-pressed={model.values.otherColour === null} disabled={!model.values.markMismatch || !model.values.dimOthers} onclick={() => emit({ type: 'set-colour', key: 'otherColour', value: null })}>Same</button>
            </div>
          {/snippet}
        </SettingRow>
      </div>
    </div>

    <SettingRow label="Mark selected colour pixels" hint="Follows the colour selected in Wplace" {compact} depth={0}>
      {#snippet children()}
        <Toggle label="Mark selected colour pixels" checked={model.values.markSelectedColour} {compact} onChange={(value) => emit({ type: 'set-boolean', key: 'markSelectedColour', value })} />
      {/snippet}
    </SettingRow>
    <div class:disabled={!model.values.markSelectedColour} class="nested">
      {@render nestedSlider('selectedMarkerSize', 1)}
      {@render nestedSlider('selectedMarkerThickness', 1)}
      <SettingRow label="Colour" {compact} depth={1}>
        {#snippet children()}
          <ColourInput label="Selected colour marker colour" value={model.values.selectedMarkerColour} disabled={!model.values.markSelectedColour} onPreview={(value) => emit({ type: 'preview-colour', key: 'selectedMarkerColour', value })} onCommit={(value) => emit({ type: 'commit-colour', key: 'selectedMarkerColour', value })} onOpenChange={pickerChange} />
        {/snippet}
      </SettingRow>
    </div>
    </div>
{/snippet}

{#snippet colours()}
    <div class="colour-toolbar">
      <div class="presets" role="group" aria-label="Colour presets">
        {#each model.colourPresets as preset (preset.id)}
          <button class="choice caelestis-bevel" type="button" class:active={preset.active} disabled={preset.disabled} aria-pressed={preset.active} onclick={() => emit({ type: 'colour-preset', id: preset.id })}>{preset.label}</button>
        {/each}
      </div>
      {#if model.showOnlySelectedColour !== false}
        <button class="choice only-selected caelestis-bevel" type="button" class:active={model.onlySelectedColour} aria-label="Highlight the selected colour" aria-pressed={model.onlySelectedColour} title={model.paintOpen ? 'Highlight the selected colour' : 'Open Wplace’s paint drawer to pick a colour'} onclick={() => emit({ type: 'only-selected-colour', value: !model.onlySelectedColour })}>
          <Icon name="palette" size="1rem" />
        </button>
      {/if}
    </div>
    <div class="swatches">
      <div class="palette" role="group" aria-label="Visible colours">
        {#each model.palette as colour (colour.index)}
          <button type="button" class="palette-swatch" data-on={colour.visible} style:background={colour.hex} aria-label={`${colour.name}, ${colour.kind}`} aria-pressed={colour.visible} aria-disabled={model.disabled} title={`${colour.name} · ${colour.kind}`} onclick={() => { if (!model.disabled) emit({ type: 'toggle-colour', index: colour.index, visible: !colour.visible }) }}>
            <span class="swatch-badge" aria-hidden="true"><span><Icon name={colour.visible ? 'eye' : 'eyeOff'} size="78%" /></span></span>
          </button>
        {/each}
      </div>
    </div>
{/snippet}

<div class:compact class="editor">
  {#if compact}
    {@render section('pixels', 'Pixels', 'tune', pixels)}
    {#if model.showMarkers !== false}{@render section('markers', 'Markers', 'search', markers)}{/if}
    {@render section('colours', 'Colours', 'palette', colours)}
  {:else}
    {#each [page] as shown (shown ?? 'root')}
      <div class="page" in:slide|global={{ distance: '--caelestis-distance-large', dx: direction, blur: '--caelestis-blur-small' }} out:slide|global={{ distance: '--caelestis-distance-large', dx: -direction, blur: '--caelestis-blur-small' }}>
        {#if shown === null}
          <nav class="nav-list" aria-label="Appearance">
            <NavRow label={TITLES.pixels} icon="gridView" summary={pixelSummary} onclick={() => open('pixels')} />
            {#if model.showMarkers !== false}<NavRow label={TITLES.markers} icon="search" summary={markerSummary} onclick={() => open('markers')} />{/if}
            <NavRow label={TITLES.colours} icon="palette" summary={colourSummary} onclick={() => open('colours')} />
          </nav>
        {:else}
          <div class="page-head">
            <Button label="Back to Appearance" kind="ghost" size="small" iconOnly onclick={back}><Icon name="arrowBack" /></Button>
            <h3>{TITLES[shown]}</h3>
            {#if group(shown) !== undefined}
              <label class="defaults"><Toggle label={`Use default ${shown}`} compact checked={!group(shown)?.owned} disabled={model.disabled || group(shown)?.locked === true} onChange={(checked) => emit({ type: 'set-group-owned', group: shown, owned: !checked })} /> Use defaults</label>
            {/if}
          </div>
          <fieldset disabled={groupDisabled(shown)}>
            {@render (shown === 'pixels' ? pixels : shown === 'markers' ? markers : colours)()}
          </fieldset>
        {/if}
      </div>
    {/each}
  {/if}
</div>

<style>
  .editor { display: grid; flex: 1; min-block-size: 0; color: var(--caelestis-text); font: 400 0.875rem/1.3 var(--caelestis-font); }
  .editor.compact { display: block; overflow-y: auto; padding: 0; font-size: 0.75rem; }
  /* Outgoing and incoming pages share one grid cell, so the slide never shifts layout. */
  .page { grid-area: 1 / 1; min-block-size: 0; overflow-y: auto; padding-block-end: 0.75rem; }
  .nav-list { display: flex; flex-direction: column; padding-block: 0.5rem; }
  .page-head { display: flex; align-items: center; gap: 0.25rem; padding: 0.5rem var(--caelestis-content-inset, 1rem) 0.25rem calc(var(--caelestis-content-inset, 1rem) - 0.5rem); }
  .page-head h3 { flex: 1; margin: 0; font: 700 1rem/1.25 var(--caelestis-font); }
  .defaults { display: flex; align-items: center; gap: 0.5rem; color: var(--caelestis-muted-text); font-size: 0.75rem; font-weight: 400; white-space: nowrap; }
  fieldset { min-inline-size: 0; margin: 0; padding: 0; border: 0; }
  fieldset:disabled { opacity: 0.7; pointer-events: none; }
  /* Compact groups accord in and out of their header (transitions.dev 21): grid rows carry the
     height, the inner wrapper clips and fades. Non-compact never toggles, so this is scoped. */
  .compact .acc-panel { display: grid; grid-template-rows: 0fr; transition: grid-template-rows var(--caelestis-duration-quick) var(--caelestis-ease-smooth-out); }
  .compact .acc[data-open='true'] .acc-panel { grid-template-rows: 1fr; transition-duration: var(--caelestis-duration-fast); }
  .compact .acc-inner { overflow: hidden; min-block-size: 0; opacity: 0; filter: blur(var(--caelestis-blur-small)); transition: opacity var(--caelestis-duration-quick) var(--caelestis-ease-smooth-out), filter var(--caelestis-duration-quick) var(--caelestis-ease-smooth-out); }
  .compact .acc[data-open='true'] .acc-inner { opacity: 1; filter: none; transition-duration: var(--caelestis-duration-fast); }
  @media (prefers-reduced-motion: reduce) {
    .acc-panel, .acc-inner { transition: none !important; }
  }
  .sliders, .marker-settings { padding-inline: var(--caelestis-content-inset, 1rem); }
  .sliders { display: grid; grid-template-columns: minmax(0, max-content) minmax(0, 1fr); column-gap: 0.75rem; }
  .sliders :global(label) { grid-column: 1 / -1; grid-template-columns: subgrid; }
  .compact .sliders { column-gap: 0.5rem; }
  .compact .sliders, .compact .marker-settings { padding-inline: 0.25rem; }
  .disabled { opacity: 0.45; }
  .presets, .same-colour, .colour-toolbar { display: flex; align-items: center; gap: 0.25rem; }
  .choice { --button-colour: var(--caelestis-raised-surface); display: inline-flex; flex-shrink: 0; align-items: center; justify-content: center; border: var(--caelestis-border-width) solid color-mix(in oklab, var(--button-colour), #000 calc(var(--caelestis-depth) * 5%)); outline-color: var(--button-colour); background: var(--button-colour); color: var(--caelestis-text); box-shadow: 0 0.5px 0 0.5px oklch(100% 0 0 / calc(var(--caelestis-depth) * 6%)) inset, 0 3px 2px -2px color-mix(in oklab, var(--button-colour) calc(var(--caelestis-depth) * 30%), transparent); font: 600 0.75rem/1 var(--caelestis-font); cursor: pointer; }
  .choice { block-size: 1.5rem; padding-inline: 0.5rem; border-radius: var(--caelestis-radius); font-size: 0.6875rem; }
  .only-selected { inline-size: 1.5rem; padding-inline: 0; }
  .choice.active { --button-colour: var(--caelestis-primary); color: var(--caelestis-primary-content); box-shadow: none; }
  @media (hover: hover) { .choice:hover { --button-colour: color-mix(in oklab, var(--button-colour), #000 7%); } }
  .colour-toolbar { flex-wrap: wrap; justify-content: space-between; padding: 0 var(--caelestis-content-inset, 1rem) 0.5rem; }
  .compact .colour-toolbar { padding-inline: 0; }
  .swatches { container-type: inline-size; padding: 0 var(--caelestis-content-inset, 1rem); }
  .compact .swatches { padding-inline: 0; }
  .palette { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.5rem; }
  @container (min-width: 17.5rem) { .palette { grid-template-columns: repeat(8, 1fr); } }
  @container (min-width: 35.5rem) { .palette { grid-template-columns: repeat(16, 1fr); } }
  @container (min-width: 71.5rem) { .palette { grid-template-columns: repeat(32, 1fr); } }
  .palette-swatch { position: relative; min-inline-size: 1.5rem; aspect-ratio: 1; padding: 0; border: 1px solid rgb(0 0 0 / 0.25); border-radius: var(--caelestis-pill-radius); outline: 2px solid transparent; outline-offset: 1px; opacity: 0.7; cursor: pointer; transition: opacity 100ms ease-out, outline-color 100ms ease-out; }
  .palette-swatch[data-on='true'] { outline-color: var(--caelestis-text); opacity: 1; }
  .palette-swatch[data-on='false']::after { content: ''; position: absolute; inset-inline-start: 15%; inset-block-start: calc(50% - 1px); inline-size: 70%; block-size: 2px; border-radius: var(--caelestis-pill-radius); background: currentColor; box-shadow: 0 0 0 1px var(--caelestis-surface); transform: rotate(-45deg); pointer-events: none; }
  .swatch-badge { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; opacity: 0; transition: opacity 80ms ease-out; pointer-events: none; }
  .palette-swatch:hover .swatch-badge, .palette-swatch:focus-visible .swatch-badge { opacity: 1; }
  .swatch-badge > span { display: flex; align-items: center; justify-content: center; inline-size: 72%; block-size: 72%; border-radius: var(--caelestis-pill-radius); box-sizing: border-box; }
  .palette-swatch[data-on='true'] .swatch-badge > span { background: var(--caelestis-text); color: var(--caelestis-surface); }
  .palette-swatch[data-on='false'] .swatch-badge > span { border: 1.5px solid var(--caelestis-text); background: var(--caelestis-surface); color: var(--caelestis-text); }

  button:focus-visible { outline: 2px solid var(--caelestis-focus); outline-offset: 2px; }
  button:disabled, button[aria-disabled='true'] { pointer-events: none; cursor: not-allowed; opacity: 0.3; }
  @media (forced-colors: active) { .palette-swatch[data-on='true'] { outline: 3px solid CanvasText; } }
</style>
