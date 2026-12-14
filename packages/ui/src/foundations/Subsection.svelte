<script lang="ts">
  import type { Snippet } from 'svelte'
  import Icon from './Icon.svelte'

  /**
   * A collapsible section inside a settings list: its title in the label column, a summary of its
   * values in the value column while collapsed, and its caret in the reset column, so a section
   * adds a level without indenting anything and a changed value never hides behind its heading.
   */
  let {
    title,
    summary,
    open,
    disabled = false,
    compact = false,
    onToggle,
    children,
  }: {
    title: string
    summary: string
    open: boolean
    disabled?: boolean
    compact?: boolean
    onToggle: () => void
    children: Snippet
  } = $props()
</script>

<button type="button" class="subsection" class:compact class:disabled aria-expanded={open} onclick={onToggle}>
  <span class="title">{title}</span>
  <span class="summary">{open ? '' : summary}</span>
  <span class="caret" class:open aria-hidden="true"><Icon name="caret" size="0.75rem" /></span>
</button>
{#if open}{@render children()}{/if}

<style>
  .subsection { display: grid; grid-column: 1 / -1; grid-template-columns: minmax(0, 1fr) auto 1.5rem; align-items: center; gap: 0.75rem; inline-size: 100%; min-block-size: 2.75rem; margin-block-start: 0.25rem; padding: 0; border: 0; border-block-start: 1px solid var(--caelestis-border); background: none; color: var(--caelestis-text); font: 400 0.875rem/1.2 var(--caelestis-font); text-align: start; cursor: pointer; }
  .compact { min-block-size: 2rem; gap: 0.5rem; font-size: 0.75rem; }
  .summary { color: var(--caelestis-muted-text); font-size: 0.75rem; font-variant-numeric: tabular-nums; text-align: end; }
  .caret { display: grid; place-items: center; opacity: 0.6; transition: transform var(--caelestis-duration-quick) var(--caelestis-ease-smooth-out); }
  .caret.open { transform: rotate(90deg); }
  .disabled { opacity: 0.45; }
  .subsection:focus-visible { border-radius: var(--caelestis-radius); outline: 2px solid var(--caelestis-focus); outline-offset: 2px; }
  @media (prefers-reduced-motion: reduce) { .caret { transition: none; } }
</style>
