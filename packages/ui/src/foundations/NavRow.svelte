<script lang="ts">
  import Icon from './Icon.svelte'
  import type { IconName } from './icons.svelte.js'

  /** One row of a page list, like a row in iOS Settings: it opens the page it names. */
  let {
    label,
    icon,
    summary = '',
    danger = false,
    onclick,
  }: {
    label: string
    icon: IconName
    /** The page's state at a glance, such as "2 on". */
    summary?: string
    danger?: boolean
    onclick: () => void
  } = $props()
</script>

<button class="nav-row" class:danger type="button" {onclick}>
  <span class="chip" aria-hidden="true"><Icon name={icon} /></span>
  <span class="label">{label}</span>
  {#if summary !== ''}<span class="summary">{summary}</span>{/if}
  <span class="chevron" aria-hidden="true"><Icon name="chevronRight" size="1rem" /></span>
</button>

<style>
  .nav-row { display: flex; inline-size: 100%; align-items: center; gap: 0.75rem; min-block-size: 3rem; padding: 0.25rem var(--caelestis-content-inset, 1rem); border: 0; background: transparent; color: var(--caelestis-text); font: 400 0.875rem/1.25 var(--caelestis-font); text-align: start; cursor: pointer; }
  @media (hover: hover) { .nav-row:hover { background: color-mix(in oklab, var(--caelestis-text) 6%, transparent); } }
  .nav-row:focus-visible { outline: 2px solid var(--caelestis-focus); outline-offset: -2px; }
  .danger { color: var(--caelestis-danger); }
  .chip { display: grid; flex: 0 0 auto; place-items: center; inline-size: 1.75rem; block-size: 1.75rem; border-radius: var(--caelestis-radius); background: var(--caelestis-raised-surface); }
  .label { flex: 1; min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .summary { flex: 0 1 auto; min-inline-size: 0; overflow: hidden; color: var(--caelestis-muted-text); font-size: 0.75rem; text-overflow: ellipsis; white-space: nowrap; }
  .chevron { display: grid; flex: 0 0 auto; place-items: center; color: var(--caelestis-muted-text); }
</style>
