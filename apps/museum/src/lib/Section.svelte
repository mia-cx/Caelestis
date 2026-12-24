<script lang="ts">
  /** A collapsible group of a panel's settings (DESIGN.md): while closed, its heading also shows
   * the settings it holds, so none hides behind it. */
  import type { Snippet } from 'svelte'

  type Props = { title: string; summary: string; open?: boolean; children: Snippet }

  let { title, summary, open = $bindable(false), children }: Props = $props()
</script>

<details bind:open>
  <summary>
    <span class="title">{title}</span>
    <span class="summary">{summary}</span>
    <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
      <path d="M0 3h12v2h-2v2H8v2H4V7H2V5H0z" fill="currentColor" class="pixel" />
      <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" class="classic" />
    </svg>
  </summary>
  {@render children()}
</details>

<style>
  details {
    border-top: 1px solid var(--border);
    interpolate-size: allow-keywords;
  }
  details::details-content {
    height: 0;
    overflow: clip;
    transition:
      height 160ms ease-out,
      content-visibility 160ms allow-discrete;
  }
  details[open]::details-content {
    height: auto;
  }
  summary {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 36px;
    padding: 0 12px;
    list-style: none;
    cursor: pointer;
    user-select: none;
  }
  summary::-webkit-details-marker {
    display: none;
  }
  summary:hover {
    background: var(--hover);
  }
  summary:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .title {
    flex: none;
  }
  .summary {
    flex: 1;
    overflow: hidden;
    color: var(--muted);
    font-size: var(--size-small);
    font-variant-numeric: tabular-nums;
    text-align: end;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  [open] .summary {
    visibility: hidden;
  }
  svg {
    flex: none;
    color: var(--muted);
    transition: rotate 160ms ease-out;
  }
  [open] svg {
    rotate: 180deg;
  }
  .classic,
  :global([data-caelestis-style='classic']) .pixel {
    display: none;
  }
  :global([data-caelestis-style='classic']) .classic {
    display: inline;
  }
  @media (pointer: coarse) {
    summary {
      min-height: 44px;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    details::details-content,
    svg {
      transition: none;
    }
  }
</style>
