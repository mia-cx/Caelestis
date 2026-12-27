<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import MenuStyles from '../foundations/MenuStyles.svelte'
  import { prefersReducedMotion } from '../foundations/motion.js'
  import ResetButton from '../foundations/ResetButton.svelte'
  import SettingRow from '../foundations/SettingRow.svelte'
  import SectionHeader from '../foundations/SectionHeader.svelte'
  import SliderRow from '../foundations/SliderRow.svelte'
  import Subsection from '../foundations/Subsection.svelte'
  import Toggle from '../foundations/Toggle.svelte'
  import Icon from '../foundations/Icon.svelte'
  import type { Snippet } from 'svelte'
  import ColourInput from './ColourInput.svelte'
  import MarkerPreview from './MarkerPreview.svelte'
  import MarkerStyleRows from './MarkerStyleRows.svelte'
  import PixelPreset from './PixelPreset.svelte'
  import type {
    AppearanceEditorIntent,
    AppearanceEditorModel,
    AppearanceGroupKey,
    AppearanceNumberKey,
    AppearanceSliderModel,
  } from './model.js'
  import { isMarkerAtDefault, MARKER_SWITCHES, type MarkerKind, markerField } from './values.js'

  /**
   * Appearance: one long list of collapsible groups, a marker group per kind and then Colours
   * (docs/marker-styles.md). Every marker group shows the same marker style in the same order.
   */
  let { model, onIntent }: { model: AppearanceEditorModel; onIntent?: (intent: AppearanceEditorIntent) => void } = $props()
  const emit = (intent: AppearanceEditorIntent): void => onIntent?.(intent)
  const compact = $derived(model.variant === 'overlay')

  /** The marker groups on the page, in order, with their titles and, for a switched kind, its switch. */
  const KINDS: readonly { readonly kind: MarkerKind; readonly title: string; readonly switchLabel?: string; readonly note?: string }[] = [
    { kind: 'template', title: m.appearance_template_markers() },
    { kind: 'mismatch', title: m.appearance_mismatch_markers(), switchLabel: m.appearance_mismatch_switch(), note: m.appearance_mismatch_note() },
    { kind: 'target', title: m.appearance_target_markers(), switchLabel: m.appearance_target_switch(), note: m.appearance_target_note() },
    { kind: 'overflow', title: m.appearance_overflow_markers(), switchLabel: m.appearance_overflow_switch(), note: m.appearance_overflow_note() },
  ]

  /** Each group on the page, and the appearance group a template owns it through. */
  type Section = MarkerKind | 'colours'
  const OWNER: Record<Section, AppearanceGroupKey> = { template: 'pixels', mismatch: 'markers', target: 'markers', overflow: 'markers', colours: 'colours' }
  const group = (section: Section) => model.groups?.[OWNER[section]]
  const groupDisabled = (section: Section): boolean =>
    model.disabled === true || group(section)?.owned === false
  const isOn = (kind: MarkerKind): boolean => {
    const key = MARKER_SWITCHES[kind]
    return key === null || model.values[key]
  }

  // svelte-ignore state_referenced_locally -- ownership and the switches choose only the initial
  // disclosure; after that the user's expand/collapse action owns the local state.
  let expanded = $state<Record<Section, boolean>>({
    template: model.groups?.pixels.owned ?? true,
    mismatch: (model.groups?.markers.owned ?? true) && model.values.markMismatch,
    target: (model.groups?.markers.owned ?? true) && model.values.markSelectedColour,
    overflow: (model.groups?.markers.owned ?? true) && model.values.markOverflow,
    colours: model.groups?.colours.owned ?? true,
  })
  const settle = (): void => {
    // Without motion no transitionend follows, so the toggle itself is the settle.
    emit({ type: 'layout', settled: prefersReducedMotion() })
  }
  const toggleGroup = (section: Section): void => {
    expanded[section] = !expanded[section]
    settle()
  }
  /** The accordion settled — the host re-measures the menu's final natural height. */
  const groupSettled = (event: TransitionEvent): void => {
    if (event.propertyName === 'grid-template-rows') emit({ type: 'layout', settled: true })
  }
  /**
   * A kind turned off from its header folds away; turned on, directly or by its reset, it opens to
   * show what it marks. In a template's menu the switch sits inside the group, which stays open.
   */
  const switchKind = (kind: MarkerKind, on: boolean): void => {
    const key = MARKER_SWITCHES[kind]
    if (key === null) return
    emit({ type: 'set-boolean', key, value: on })
    if (compact) return
    expanded[kind] = on
    settle()
  }
  /** A group's reset: every setting of the kind back to its default, the switch included. */
  const resetKind = (kind: MarkerKind): void => {
    const key = MARKER_SWITCHES[kind]
    const on = key === null || model.defaults[key]
    emit({ type: 'reset-marker', kind, style: model.defaults[markerField(kind)], on })
    if (key !== null && expanded[kind] !== on) {
      expanded[kind] = on
      settle()
    }
  }

  const format = (slider: AppearanceSliderModel): ((value: number) => string) =>
    slider.format === 'percent' ? (value) => `${Math.round(value * 100)}%` : (value) => String(value)
  const kindSlider = (key: AppearanceNumberKey): AppearanceSliderModel | undefined =>
    model.sliders.find((slider) => slider.kind === undefined && slider.key === key)
  const markerSliders = (kind: MarkerKind): readonly AppearanceSliderModel[] =>
    model.sliders.filter((slider) => slider.kind === kind)
  const pickerChange = (open: boolean): void => emit({ type: 'picker', open })
  let marking = $state(false)
</script>

<MenuStyles />

{#snippet section(key: Section, title: string, body: Snippet, controls?: Snippet)}
  <section>
    <SectionHeader {title} expanded={expanded[key]} onToggle={() => toggleGroup(key)}>
      {#snippet actions()}
        {#if group(key) !== undefined}
          <label class="defaults"><Toggle label={m.appearance_use_default_group({ group: title.toLowerCase() })} compact checked={!group(key)?.owned} disabled={model.disabled || group(key)?.locked === true} onChange={(checked) => emit({ type: 'set-group-owned', group: OWNER[key], owned: !checked })} /> {m.appearance_use_defaults()}</label>
        {/if}
        {#if controls !== undefined}{@render controls()}{/if}
      {/snippet}
    </SectionHeader>
    <div class="acc" data-open={String(expanded[key])}>
      <div class="acc-panel" inert={!expanded[key]} aria-hidden={!expanded[key]} ontransitionend={groupSettled}>
        <fieldset class="acc-inner" disabled={groupDisabled(key)}>{@render body()}</fieldset>
      </div>
    </div>
  </section>
{/snippet}

{#snippet kindSettings(key: AppearanceNumberKey, off: boolean)}
  {@const found = kindSlider(key)}
  {#if found !== undefined}
    <SliderRow {...found} disabled={off || found.disabled === true} {compact} depth={0} entry={{ unit: '%', scale: 100 }} format={format(found)} onInput={(value) => emit({ type: 'preview-number', key, value })} onCommit={(value) => emit({ type: 'commit-number', key, value })} onReset={(value) => emit({ type: 'commit-number', key, value })} />
  {/if}
{/snippet}

{#snippet mismatchMarking()}
  {@const off = !model.values.markMismatch}
  {@const values = model.values}
  {@const defaults = model.defaults}
  {@const marked = values.markUnpainted ? m.appearance_marking_unpainted() : m.appearance_marking_wrong_colours()}
  <Subsection title={m.appearance_marking()} summary={values.dimOthers ? m.appearance_marking_others_dimmed({ marked }) : marked} open={marking} disabled={off} {compact} onToggle={() => { marking = !marking }}>
    <SettingRow label={m.appearance_include_unpainted()} {compact} depth={0} disabled={off} reset={{ atDefault: values.markUnpainted === defaults.markUnpainted, onReset: () => emit({ type: 'set-boolean', key: 'markUnpainted', value: defaults.markUnpainted }) }}>
      {#snippet children()}
        <Toggle label={m.appearance_include_unpainted()} checked={values.markUnpainted} {compact} disabled={off} onChange={(value) => emit({ type: 'set-boolean', key: 'markUnpainted', value })} />
      {/snippet}
    </SettingRow>
    {@render kindSettings('unpaintedLimit', off || !values.markUnpainted)}
    <SettingRow label={m.appearance_dim_others()} hint={m.appearance_dim_others_hint()} {compact} depth={0} disabled={off} reset={{ atDefault: values.dimOthers === defaults.dimOthers, onReset: () => emit({ type: 'set-boolean', key: 'dimOthers', value: defaults.dimOthers }) }}>
      {#snippet children()}
        <Toggle label={m.appearance_dim_others()} checked={values.dimOthers} {compact} disabled={off} onChange={(value) => emit({ type: 'set-boolean', key: 'dimOthers', value })} />
      {/snippet}
    </SettingRow>
    {@render kindSettings('otherOpacity', off || !values.dimOthers)}
    <SettingRow label={m.appearance_other_colour()} {compact} depth={0} disabled={off || !values.dimOthers} reset={{ atDefault: values.otherColour === defaults.otherColour, onReset: () => emit({ type: 'set-colour', key: 'otherColour', value: defaults.otherColour }) }}>
      {#snippet children()}
        <ColourInput label={m.appearance_other_colour_label()} value={values.otherColour ?? values.mismatchMarker.colour} disabled={off || !values.dimOthers} onPreview={(value) => emit({ type: 'preview-colour', key: 'otherColour', value })} onCommit={(value) => emit({ type: 'commit-colour', key: 'otherColour', value })} onOpenChange={pickerChange} />
        <button class="choice caelestis-bevel" type="button" class:active={values.otherColour === null} aria-pressed={values.otherColour === null} disabled={off || !values.dimOthers} onclick={() => emit({ type: 'set-colour', key: 'otherColour', value: null })}>{m.appearance_other_colour_same()}</button>
      {/snippet}
    </SettingRow>
  </Subsection>
{/snippet}

{#snippet colours()}
    <div class="colour-toolbar">
      <div class="presets" role="group" aria-label={m.appearance_colour_presets()}>
        {#each model.colourPresets as preset (preset.id)}
          <button class="choice caelestis-bevel" type="button" class:active={preset.active} disabled={preset.disabled} aria-pressed={preset.active} onclick={() => emit({ type: 'colour-preset', id: preset.id })}>{preset.label}</button>
        {/each}
      </div>
      {#if model.showOnlySelectedColour !== false}
        <button class="choice only-selected caelestis-bevel" type="button" class:active={model.onlySelectedColour} aria-label={m.appearance_only_selected()} aria-pressed={model.onlySelectedColour} title={model.paintOpen ? m.appearance_only_selected() : m.appearance_only_selected_closed()} onclick={() => emit({ type: 'only-selected-colour', value: !model.onlySelectedColour })}>
          <Icon name="selectedColour" size="1rem" />
        </button>
      {/if}
    </div>
    <div class="swatches">
      <div class="palette" role="group" aria-label={m.appearance_visible_colours()}>
        {#each model.palette as colour (colour.index)}
          <button type="button" class="palette-swatch" data-on={colour.visible} style:background={colour.hex} aria-label={m.appearance_colour_label({ name: colour.name, kind: colour.kind })} aria-pressed={colour.visible} aria-disabled={model.disabled} title={m.appearance_colour_title({ name: colour.name, kind: colour.kind })} onclick={() => { if (!model.disabled) emit({ type: 'toggle-colour', index: colour.index, visible: !colour.visible }) }}>
            <span class="swatch-badge" aria-hidden="true"><span><Icon name={colour.visible ? 'eye' : 'eyeOff'} size="78%" /></span></span>
          </button>
        {/each}
      </div>
    </div>
{/snippet}

<div class:compact class="editor">
  {#each KINDS as { kind, title, switchLabel, note } (kind)}
    {#if kind === 'template' || (model.showMarkers !== false && (kind !== 'overflow' || model.showOverflow !== false))}
      {@const style = model.values[markerField(kind)]}
      {@const off = !isOn(kind)}
      {#snippet body()}
        {@const key = MARKER_SWITCHES[kind]}
        <div class="settings">
          {#if compact && key !== null && switchLabel !== undefined}
            <!-- A template's menu keeps only Use defaults in its headings, so the switch leads the body. -->
            <SettingRow label={switchLabel} hint={note} {compact} depth={0} reset={{ atDefault: model.values[key] === model.defaults[key], onReset: () => switchKind(kind, model.defaults[key]) }}>
              {#snippet children()}
                <Toggle label={switchLabel} checked={model.values[key]} {compact} onChange={(value) => switchKind(kind, value)} />
              {/snippet}
            </SettingRow>
          {:else if note !== undefined}
            <p class="note">{note}</p>
          {/if}
          <MarkerPreview {kind} {title} template={model.values.templateMarker} {style} on={!off} />
          {#if kind === 'template'}
            <SettingRow label={m.appearance_presets()} {compact} depth={0} reset="empty">
              {#snippet children()}
                <div class="presets" role="group" aria-label={m.appearance_presets()}>
                  {#each model.pixelPresets as preset (preset.id)}
                    <PixelPreset {preset} onclick={() => emit({ type: 'pixel-preset', id: preset.id })} />
                  {/each}
                </div>
              {/snippet}
            </SettingRow>
          {/if}
          <MarkerStyleRows {kind} {style} fallback={model.defaults[markerField(kind)]} sliders={markerSliders(kind)} {off} {compact} onIntent={emit} />
          {#if kind === 'mismatch'}{@render mismatchMarking()}{/if}
        </div>
      {/snippet}
      {#snippet header()}
        {@const key = MARKER_SWITCHES[kind]}
        {#if key !== null && switchLabel !== undefined}
          <span class="switch" title={switchLabel}><Toggle label={switchLabel} checked={model.values[key]} compact disabled={groupDisabled(kind)} onChange={(value) => switchKind(kind, value)} /></span>
        {/if}
        <ResetButton label={m.appearance_reset_group({ group: title.toLowerCase() })} atDefault={isMarkerAtDefault(model.values, model.defaults, kind)} disabled={groupDisabled(kind)} onReset={() => resetKind(kind)} />
      {/snippet}
      {@render section(kind, title, body, compact ? undefined : header)}
    {/if}
  {/each}
  {@render section('colours', m.appearance_colours(), colours)}
</div>

<style>
  .editor { flex: 1; min-block-size: 0; overflow-y: auto; padding-block-end: 0.75rem; color: var(--caelestis-text); font: 400 0.875rem/1.3 var(--caelestis-font); }
  .editor.compact { padding: 0; font-size: 0.75rem; }
  /* Group headers line up with their rows: the title over the labels, the reset over the resets. */
  .editor:not(.compact) > section > :global(.section) { padding-inline: var(--caelestis-content-inset, 1rem); }
  .editor > section > :global(.section .actions) { gap: 0.75rem; }
  .compact > section > :global(.section .actions) { gap: 0.5rem; }
  .defaults { display: flex; align-items: center; gap: 0.5rem; color: var(--caelestis-muted-text); font-size: 0.75rem; font-weight: 400; white-space: nowrap; }
  .switch { display: inline-flex; }
  fieldset { min-inline-size: 0; margin: 0; padding: 0; border: 0; }
  fieldset:disabled { opacity: 0.7; pointer-events: none; }
  /* Groups accord in and out of their header (transitions.dev 21): grid rows carry the height,
     the inner wrapper clips and fades. */
  .acc-panel { display: grid; grid-template-rows: 0fr; transition: grid-template-rows var(--caelestis-duration-quick) var(--caelestis-ease-smooth-out); }
  .acc[data-open='true'] .acc-panel { grid-template-rows: 1fr; transition-duration: var(--caelestis-duration-fast); }
  .acc-inner { overflow: hidden; min-block-size: 0; opacity: 0; filter: blur(var(--caelestis-blur-small)); transition: opacity var(--caelestis-duration-quick) var(--caelestis-ease-smooth-out), filter var(--caelestis-duration-quick) var(--caelestis-ease-smooth-out); }
  .acc[data-open='true'] .acc-inner { opacity: 1; filter: none; transition-duration: var(--caelestis-duration-fast); }
  @media (prefers-reduced-motion: reduce) {
    .acc-panel, .acc-inner { transition: none !important; }
  }
  /* Every group shares one label column, so every slider track starts and ends at the same x.
     Other rows span the width, their controls at the end, every row's reset in one column. */
  .editor { --slider-label-column: 8.5rem; }
  .editor.compact { --slider-label-column: 6.5rem; }
  .settings { display: grid; grid-template-columns: var(--slider-label-column) minmax(0, 1fr); column-gap: 0.75rem; padding-inline: var(--caelestis-content-inset, 1rem); }
  .compact .settings { column-gap: 0.5rem; padding-inline: 0.25rem; }
  .settings > :global(*) { grid-column: 1 / -1; }
  .settings :global(.row) { grid-column: 1 / -1; }
  .settings :global(label.hierarchy) { grid-column: 1 / -1; grid-template-columns: subgrid; }
  .note { margin: 0; padding-block-end: 0.25rem; color: var(--caelestis-muted-text); font-size: 0.75rem; }
  .presets, .colour-toolbar { display: flex; align-items: center; gap: 0.25rem; }
  .choice { --button-base-colour: var(--caelestis-raised-surface); --button-colour: var(--button-base-colour); display: inline-flex; flex-shrink: 0; align-items: center; justify-content: center; border: var(--caelestis-border-width) solid color-mix(in oklab, var(--button-colour), #000 calc(var(--caelestis-depth) * 5%)); outline-color: var(--button-colour); background: var(--button-colour); color: var(--caelestis-text); box-shadow: 0 0.5px 0 0.5px oklch(100% 0 0 / calc(var(--caelestis-depth) * 6%)) inset, 0 3px 2px -2px color-mix(in oklab, var(--button-colour) calc(var(--caelestis-depth) * 30%), transparent); font: 600 0.75rem/1 var(--caelestis-font); cursor: pointer; }
  .choice { block-size: 1.5rem; padding-inline: 0.5rem; border-radius: var(--caelestis-radius); font-size: 0.6875rem; }
  .only-selected { inline-size: 1.5rem; padding-inline: 0; }
  .choice.active { --button-base-colour: var(--caelestis-primary); color: var(--caelestis-primary-content); box-shadow: none; }
  @media (hover: hover) { .choice:hover { --button-colour: color-mix(in oklab, var(--button-base-colour), #000 7%); } }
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
