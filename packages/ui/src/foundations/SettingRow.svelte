<script lang="ts">
  import type { Snippet } from 'svelte'
  import ResetButton from './ResetButton.svelte'

  /**
   * One setting: its label (and hint) and its control. `reset` ends the row in the shared reset
   * column, greyed out at the default; `'empty'` keeps that column's space for a row with nothing
   * to reset. `disabled` greys out a setting that depends on another, without indenting it.
   */
  let {
    label,
    hint,
    details,
    children,
    compact = false,
    depth,
    disabled = false,
    reset,
  }: {
    label: string
    hint?: string | Snippet | undefined
    details?: Snippet | undefined
    children: Snippet
    compact?: boolean
    depth?: number
    disabled?: boolean
    reset?: { readonly atDefault: boolean; readonly onReset: () => void } | 'empty' | undefined
  } = $props()
</script>

<div class:compact class:hierarchy={depth !== undefined} class:disabled class="row" data-depth={depth}>
  <div class="copy">
    <span>{label}</span>
    {#if typeof hint === 'string'}<small>{hint}</small>{:else if hint !== undefined}<small>{@render hint()}</small>{/if}
    {#if details !== undefined}{@render details()}{/if}
  </div>
  <div class="control">
    {@render children()}
    {#if reset === 'empty'}
      <ResetButton {label} />
    {:else if reset !== undefined}
      <ResetButton {label} atDefault={reset.atDefault} {disabled} onReset={reset.onReset} />
    {/if}
  </div>
</div>

<style>
  .row { display: flex; align-items: center; justify-content: space-between; gap: 1rem; min-block-size: 3rem; padding: 0.5rem var(--caelestis-content-inset, 1rem); color: var(--caelestis-text); font: 400 0.875rem/1.25 var(--caelestis-font); }
  .copy { display: flex; flex: 1; min-inline-size: 0; flex-direction: column; }
  small { color: var(--caelestis-muted-text); font-size: 0.75rem; }
  .control { display: flex; flex: 0 0 auto; align-items: center; justify-content: flex-end; gap: 0.75rem; }
  .compact { min-block-size: 2rem; padding: 0.25rem; gap: 0.75rem; font-size: 0.75rem; }
  .compact .copy { opacity: 0.8; }
  .compact .control { gap: 0.5rem; }
  .disabled { opacity: 0.45; }
  /* A dependent setting lines up with the one it depends on; it greys out rather than indents. */
  .hierarchy { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0.75rem; min-block-size: 2.75rem; padding: 0.375rem 0; }
  .hierarchy .control { min-inline-size: 0; }
  .hierarchy:is([data-depth='1'], [data-depth='2']) .copy { font-size: 0.75rem; opacity: 0.8; }
  .hierarchy.compact { min-block-size: 2rem; padding-block: 0.25rem; }
</style>
