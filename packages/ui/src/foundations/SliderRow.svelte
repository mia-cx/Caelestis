<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { commitOnGestureEnd } from './gesture.js'
  import ResetButton from './ResetButton.svelte'
  import SliderStyles from './SliderStyles.svelte'

  interface Props {
    label: string
    value: number
    defaultValue: number
    min: number
    max: number
    step: number
    format: (value: number) => string
    compact?: boolean
    disabled?: boolean
    depth?: number
    resettable?: boolean
    /**
     * A typed value field in place of the read-out: the value in `unit`, `scale` times what is
     * stored (100 for a percentage).
     */
    entry?: { readonly unit: string; readonly scale: number } | undefined
    onInput?: (value: number) => void
    onCommit?: (value: number) => void
    onReset?: (value: number) => void
  }

  let {
    label,
    value,
    defaultValue,
    min,
    max,
    step,
    format,
    compact = false,
    disabled = false,
    depth,
    resettable = true,
    entry,
    onInput,
    onCommit,
    onReset,
  }: Props = $props()

  let local = $state(0)
  let dirty = $state(false)
  let field = $state<HTMLInputElement>()
  $effect(() => { local = value })
  /** Lengths and percentages to three decimals, so 0.025 px and 12.5% read as typed. */
  const shown = (stored: number): string =>
    String(Math.round(stored * (entry?.scale ?? 1) * 1000) / 1000)
  // The field follows the value unless it is being typed in, where it would undo the typing.
  $effect(() => {
    const text = shown(local)
    if (field !== undefined && !field.matches(':focus')) field.value = text
  })

  const input = (): void => {
    if (disabled) return
    dirty = true
    onInput?.(local)
  }

  const commit = (): void => {
    if (!dirty || disabled) return
    dirty = false
    onCommit?.(local)
  }

  const atDefault = $derived(Math.abs(local - defaultValue) < 1e-9)
  const reset = (): void => {
    if (disabled || !resettable) return
    local = defaultValue
    onReset?.(defaultValue)
  }

  /** The typed value, stored, or null while it is not a number. */
  const typed = (text: string): number | null => {
    const parsed = Number(text.trim().replace(',', '.'))
    return text.trim() === '' || !Number.isFinite(parsed) ? null : parsed / (entry?.scale ?? 1)
  }
  const clamp = (next: number): number => Math.min(max, Math.max(min, next))

  /** A typed value applies as soon as it is a number in range; leaving the field tidies it up. */
  const typing = (event: Event & { currentTarget: HTMLInputElement }): void => {
    const next = typed(event.currentTarget.value)
    if (next === null || next < min || next > max) return
    local = next
    input()
  }
  const settle = (event: Event & { currentTarget: HTMLInputElement }): void => {
    local = clamp(typed(event.currentTarget.value) ?? local)
    event.currentTarget.value = shown(local)
    dirty = true
    commit()
  }
  /** Arrow keys step the typed value, ten steps with Shift. */
  const stepKey = (event: KeyboardEvent & { currentTarget: HTMLInputElement }): void => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    local = clamp(local + (event.key === 'ArrowUp' ? step : -step) * (event.shiftKey ? 10 : 1))
    event.currentTarget.value = shown(local)
    dirty = true
    commit()
  }
</script>

<label class:compact class:hierarchy={depth !== undefined} class:disabled={disabled} class:entry={entry !== undefined} data-depth={depth}>
  <span class="name">{label}</span>
  <span class="control">
    <input
      type="range"
      class="caelestis-slider"
      {min}
      {max}
      {step}
      {disabled}
      aria-label={label}
      aria-disabled={disabled}
      title={resettable ? m.slider_reset_hint() : undefined}
      style:--fill={`${max === min ? 0 : ((local - min) / (max - min)) * 100}%`}
      bind:value={local}
      oninput={input}
      ondblclick={reset}
      onmousedown={(event) => { if (event.button === 1) event.preventDefault() }}
      onauxclick={(event) => { if (event.button === 1) { event.preventDefault(); reset() } }}
      onpointerdown={(event) => { if (disabled) event.preventDefault() }}
      onkeydown={(event) => { if (disabled) event.preventDefault() }}
      {@attach commitOnGestureEnd(commit)}
    />
    {#if entry !== undefined}
      <span class="field caelestis-field">
        <input bind:this={field} inputmode="decimal" aria-label={`${label} value`} {disabled} oninput={typing} onchange={settle} onkeydown={stepKey} />
        {#if entry.unit !== ''}<span class="unit">{entry.unit}</span>{/if}
      </span>
    {:else}
      <span class="readout">{format(local)}</span>
    {/if}
    {#if resettable}<ResetButton {label} atDefault={atDefault} {disabled} onReset={reset} />{/if}
  </span>
</label>
<SliderStyles />

<style>
  label { display: grid; grid-template-columns: minmax(5rem, auto) minmax(0, 1fr); align-items: center; gap: 0.75rem; min-block-size: 0; padding: 0.5rem 0; color: var(--caelestis-text); font: 400 0.875rem/1.2 var(--caelestis-font); }
  label.compact { grid-template-columns: minmax(3.5rem, auto) minmax(0, 1fr); gap: 0.5rem; font-size: 0.75rem; }
  label.disabled { opacity: 0.45; }
  .control { display: flex; min-inline-size: 0; align-items: center; gap: 0.75rem; }
  .compact .control { gap: 0.5rem; }
  .control > input { flex: 1; min-inline-size: 0; inline-size: clamp(3rem, 20rem, 100%); }
  .readout { flex: 0 0 2.75rem; color: var(--caelestis-muted-text); text-align: end; font-size: 0.72rem; font-variant-numeric: tabular-nums; }
  .compact .readout { flex-basis: 2.5rem; }
  /* A typed value: the panel's field frame, holding the number and its unit. */
  .field { display: inline-flex; flex: 0 0 4.75rem; align-items: center; inline-size: 4.75rem; block-size: 1.75rem; padding-inline: 0.375rem; border: 1px solid var(--caelestis-border); border-radius: var(--caelestis-radius); background: var(--caelestis-surface); }
  .compact .field { flex-basis: 4rem; inline-size: 4rem; block-size: 1.5rem; }
  .field input { inline-size: 100%; min-inline-size: 0; padding: 0; border: 0; background: none; color: inherit; font: inherit; font-size: 0.8125rem; font-variant-numeric: tabular-nums; text-align: end; outline: none; }
  .compact .field input { font-size: 0.75rem; }
  .unit { padding-inline-start: 0.2rem; color: var(--caelestis-muted-text); font-size: 0.75rem; }
  /* A dependent setting lines up with the one it depends on; it greys out rather than indents. */
  .hierarchy { grid-template-columns: minmax(0, 1fr) 8.5rem; padding-block: 0.5rem; }
  .hierarchy.compact .control { gap: 0.5rem; }
  .hierarchy.compact { grid-template-columns: minmax(0, 1fr) 8.5rem; padding-block: 0.25rem; }
  .hierarchy:is([data-depth='1'], [data-depth='2']) .name { font-size: 0.75rem; opacity: 0.8; }
</style>
