<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import Choices from '../foundations/Choices.svelte'
  import SettingRow from '../foundations/SettingRow.svelte'
  import SliderRow from '../foundations/SliderRow.svelte'
  import Subsection from '../foundations/Subsection.svelte'
  import Toggle from '../foundations/Toggle.svelte'
  import ColourInput from './ColourInput.svelte'
  import type { AppearanceEditorIntent, AppearanceSliderModel, MarkerNumberKey } from './model.js'
  import { onDestroy } from 'svelte'
  import { onSpriteLoad, spriteFromFile, spriteImage } from './sprite.js'
  import {
    hasInnerCorners,
    type MarkerKind,
    type MarkerShape,
    type MarkerStyle,
    type MarkerUnit,
    shapeControls,
  } from './values.js'

  /**
   * One kind's marker style, in the order docs/marker-styles.md gives: Measured in, Shape, the
   * shape's own section, Fill and outline, and Position. Sections start collapsed, showing a
   * summary of their values.
   */
  let {
    kind,
    style,
    fallback,
    sliders,
    off,
    compact,
    onIntent,
  }: {
    kind: MarkerKind
    style: MarkerStyle
    /** What each setting resets to. */
    fallback: MarkerStyle
    /** This kind's number controls. */
    sliders: readonly AppearanceSliderModel[]
    /** The kind is off or the group follows the defaults: everything greys out. */
    off: boolean
    compact: boolean
    onIntent: (intent: AppearanceEditorIntent) => void
  } = $props()

  const UNITS: readonly { readonly id: MarkerUnit; readonly label: string }[] = [
    { id: 'screen', label: m.appearance_unit_screen() },
    { id: 'art', label: m.appearance_unit_art() },
  ]
  const SHAPE_NAMES: Record<MarkerShape, string> = { polygon: m.appearance_shape_polygon(), star: m.appearance_shape_star(), cross: m.appearance_shape_cross(), sprite: m.appearance_shape_sprite() }
  /** Each shape drawn as itself; the sprite as a framed picture, since it is whatever image is chosen. */
  const SHAPES: readonly { readonly id: MarkerShape; readonly label: string; readonly path: string }[] = [
    { id: 'polygon', label: SHAPE_NAMES.polygon, path: 'M8 1.5L13.6 4.75V11.25L8 14.5L2.4 11.25V4.75Z' },
    { id: 'star', label: SHAPE_NAMES.star, path: 'M8 1.5L9.7 6.15L14.66 6.34L10.76 9.4L12.11 14.16L8 11.4L3.89 14.16L5.24 9.4L1.34 6.34L6.3 6.15Z' },
    { id: 'cross', label: SHAPE_NAMES.cross, path: 'M6.5 2h3v4.5H14v3H9.5V14h-3V9.5H2v-3h4.5z' },
    { id: 'sprite', label: SHAPE_NAMES.sprite, path: 'M1.5 2.5h13v11h-13zM3 4v8h10V4zM4 11l2.5-3.5 2 2.5 1.5-1.5 2 2.5zM10 5h2v2h-2z' },
  ]

  let open = $state({ shape: false, fill: false, position: false })

  const set = <Key extends 'shape' | 'splitSize' | 'outline' | 'sprite' | 'colour'>(key: Key, value: MarkerStyle[Key]): void =>
    onIntent({ type: 'set-marker', kind, key, value } as AppearanceEditorIntent)
  const setUnit = (key: 'unit' | 'outlineUnit', value: MarkerUnit): void =>
    onIntent({ type: 'set-marker-unit', kind, key, value })

  const slider = (key: MarkerNumberKey): AppearanceSliderModel | undefined =>
    sliders.find((one) => one.key === key)
  /** A slider's typed value: its unit, and how much larger it reads than it is stored. */
  const entryOf = ({ format }: AppearanceSliderModel) =>
    format === 'percent'
      ? { unit: '%', scale: 100 }
      : format === 'degrees'
        ? { unit: '°', scale: 1 }
        : format === 'count'
          ? { unit: '', scale: 1 }
          : { unit: 'px', scale: 1 }
  const plain = (value: number): string => String(value)
  const sliderIntent = (found: AppearanceSliderModel, commit: boolean, value: number): AppearanceEditorIntent => {
    const key = found.key as MarkerNumberKey
    return commit ? { type: 'commit-marker', kind, key, value } : { type: 'preview-marker', kind, key, value }
  }

  const n = (value: number): number => Math.round(value * 1000) / 1000
  const shapeSummary = $derived.by((): string => {
    switch (style.shape) {
      case 'sprite':
        return style.sprite === null
          ? m.appearance_summary_sparkle({ size: n(style.size) })
          : m.appearance_summary_image({ size: n(style.size) })
      case 'polygon':
        return m.appearance_summary_polygon({ sides: style.sides, size: style.splitSize ? `${n(style.width)} × ${n(style.height)}` : n(style.size) })
      case 'star':
        return m.appearance_summary_star({ points: style.points, outer: n(style.outerRadius), inner: n(style.innerRadius) })
      case 'cross':
        return m.appearance_summary_cross({ arms: style.arms, length: n(style.length), thickness: n(style.thickness) })
    }
  })
  const fillSummary = $derived.by(() => {
    const colour = kind === 'template' ? m.appearance_template_colours() : style.colour
    const opacity = Math.round(style.opacity * 100)
    return style.outline
      ? m.appearance_summary_fill_outlined({ colour, opacity })
      : m.appearance_summary_fill({ colour, opacity })
  })
  const positionSummary = $derived(`${n(style.rotation)}° · ${n(style.offsetX)}, ${n(style.offsetY)} px`)

  let picker = $state<HTMLInputElement>()
  let thumb = $state<HTMLCanvasElement>()
  /** Counts decoded sprites, so the thumbnail draws once its image is ready. */
  let decoded = $state(0)
  onDestroy(onSpriteLoad(() => decoded++))
  /** The chosen sprite as it is stored: greyscale, averaging 50% grey. */
  $effect(() => {
    void decoded
    if (thumb === undefined) return
    const image = spriteImage(style.sprite)
    const ratio = globalThis.devicePixelRatio || 1
    const size = Math.round(thumb.clientWidth * ratio)
    thumb.width = size
    thumb.height = size
    const ctx = thumb.getContext('2d')
    if (ctx === null || image === null) return
    const scale = size / Math.max(image.width, image.height)
    ctx.imageSmoothingEnabled = scale < 1
    ctx.drawImage(image, (size - image.width * scale) / 2, (size - image.height * scale) / 2, image.width * scale, image.height * scale)
  })
  const chooseSprite = async (event: Event & { currentTarget: HTMLInputElement }): Promise<void> => {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (file === undefined) return
    set('sprite', await spriteFromFile(file))
  }
</script>

{#snippet number(key: MarkerNumberKey, disabled = false)}
  {@const found = slider(key)}
  {#if found !== undefined}
    <SliderRow {...found} disabled={off || disabled || found.disabled === true} {compact} depth={0} entry={entryOf(found)} format={plain} onInput={(value) => onIntent(sliderIntent(found, false, value))} onCommit={(value) => onIntent(sliderIntent(found, true, value))} onReset={(value) => onIntent(sliderIntent(found, true, value))} />
  {/if}
{/snippet}

{#snippet units(key: 'unit' | 'outlineUnit', label: string, disabled: boolean, hint?: string)}
  <SettingRow {label} {hint} {compact} depth={0} {disabled} reset={{ atDefault: style[key] === fallback[key], onReset: () => setUnit(key, fallback[key]) }}>
    {#snippet children()}
      <Choices {label} options={UNITS} active={style[key]} {disabled} onChoose={(unit) => setUnit(key, unit)} />
    {/snippet}
  </SettingRow>
{/snippet}

{@render units('unit', m.appearance_marker_unit(), off, style.unit === 'art' ? m.appearance_unit_art_hint() : m.appearance_unit_screen_hint())}
<SettingRow label={m.appearance_marker_shape()} {compact} depth={0} disabled={off} reset={{ atDefault: style.shape === fallback.shape, onReset: () => set('shape', fallback.shape) }}>
  {#snippet children()}
    <Choices label={m.appearance_marker_shape()} options={SHAPES} active={style.shape} disabled={off} onChoose={(shape) => set('shape', shape)} />
  {/snippet}
</SettingRow>

<Subsection title={SHAPE_NAMES[style.shape]} summary={shapeSummary} open={open.shape} disabled={off} {compact} onToggle={() => { open.shape = !open.shape }}>
  {#if style.shape === 'sprite'}
    <SettingRow label={m.appearance_marker_sprite()} hint={m.appearance_sprite_hint()} {compact} depth={0} disabled={off} reset={{ atDefault: style.sprite === fallback.sprite, onReset: () => set('sprite', fallback.sprite) }}>
      {#snippet children()}
        <canvas class="thumb" bind:this={thumb} aria-hidden="true"></canvas>
        <button type="button" class="pick caelestis-bevel" disabled={off} onclick={() => picker?.click()}>{m.appearance_sprite_choose()}</button>
        <input class="file" type="file" accept="image/png,image/svg+xml" tabindex="-1" aria-hidden="true" bind:this={picker} onchange={chooseSprite} />
      {/snippet}
    </SettingRow>
    {@render number('size')}
  {:else}
    {#each shapeControls(style) as key (key)}
      {#if key === 'outerRounding' || key === 'innerRounding'}
        {@render number(key, key === 'innerRounding' && !hasInnerCorners(style))}
      {:else}
        {@render number(key)}
      {/if}
      {#if key === 'sides'}
        <SettingRow label={m.appearance_marker_split_size()} {compact} depth={0} disabled={off} reset={{ atDefault: style.splitSize === fallback.splitSize, onReset: () => set('splitSize', fallback.splitSize) }}>
          {#snippet children()}
            <Toggle label={m.appearance_marker_split_size()} checked={style.splitSize} disabled={off} {compact} onChange={(value) => set('splitSize', value)} />
          {/snippet}
        </SettingRow>
      {/if}
    {/each}
  {/if}
</Subsection>

<Subsection title={m.appearance_fill_and_outline()} summary={fillSummary} open={open.fill} disabled={off} {compact} onToggle={() => { open.fill = !open.fill }}>
  {#if kind === 'template'}
    <SettingRow label={m.appearance_marker_colour()} {compact} depth={0} disabled={off} reset="empty">
      {#snippet children()}<span class="note">{m.appearance_template_colour_note()}</span>{/snippet}
    </SettingRow>
  {:else}
    <SettingRow label={m.appearance_marker_colour()} {compact} depth={0} disabled={off} reset={{ atDefault: style.colour === fallback.colour, onReset: () => set('colour', fallback.colour) }}>
      {#snippet children()}
        <ColourInput label={m.appearance_marker_colour_label({ kind })} value={style.colour} disabled={off} onPreview={(value) => onIntent({ type: 'preview-marker', kind, key: 'colour', value })} onCommit={(value) => onIntent({ type: 'commit-marker', kind, key: 'colour', value })} onOpenChange={(value) => onIntent({ type: 'picker', open: value })} />
      {/snippet}
    </SettingRow>
  {/if}
  {@render number('opacity')}
  <SettingRow label={m.appearance_marker_outline()} {compact} depth={0} disabled={off} reset={{ atDefault: style.outline === fallback.outline, onReset: () => set('outline', fallback.outline) }}>
    {#snippet children()}
      <Toggle label={m.appearance_marker_outline()} checked={style.outline} disabled={off} {compact} onChange={(value) => set('outline', value)} />
    {/snippet}
  </SettingRow>
  {@render units('outlineUnit', m.appearance_marker_outline_unit(), off || !style.outline)}
  {@render number('outlineThickness', !style.outline)}
</Subsection>

<Subsection title={m.appearance_position()} summary={positionSummary} open={open.position} disabled={off} {compact} onToggle={() => { open.position = !open.position }}>
  {@render number('rotation')}
  {@render number('offsetX')}
  {@render number('offsetY')}
</Subsection>

<style>
  .note { margin: 0; color: var(--caelestis-muted-text); font-size: 0.75rem; }
  .thumb { flex: 0 0 1.75rem; inline-size: 1.75rem; block-size: 1.75rem; }
  .file { position: absolute; inline-size: 1px; block-size: 1px; opacity: 0; pointer-events: none; }
  .pick { --button-base-colour: var(--caelestis-raised-surface); --button-colour: var(--button-base-colour); display: inline-flex; align-items: center; block-size: 1.5rem; padding-inline: 0.5rem; border: var(--caelestis-border-width) solid color-mix(in oklab, var(--button-colour), #000 calc(var(--caelestis-depth) * 5%)); border-radius: var(--caelestis-radius); background: var(--button-colour); color: var(--caelestis-text); font: 600 0.6875rem/1 var(--caelestis-font); cursor: pointer; }
</style>
