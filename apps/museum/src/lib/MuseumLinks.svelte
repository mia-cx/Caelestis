<script lang="ts">
  import * as m from '@caelestis/i18n/messages'

  let { inPlayer = false }: { inPlayer?: boolean } = $props()
</script>

<nav class:compact={inPlayer}>
  {#if inPlayer}
    <a href="/about" target="_blank" rel="noreferrer">{m.site_about()}</a>
  {/if}
  <a href="https://github.com/mia-cx/Caelestis" target="_blank" rel="noreferrer">GitHub</a>
  <a class="sponsor caelestis-bevel" href="https://github.com/sponsors/mia-riezebos" target="_blank" rel="noreferrer">
    <svg viewBox="0 0 13 11" width="13" height="11" fill="currentColor" aria-hidden="true">
      <path d="M1 0h4v1h1v1h1V1h1V0h4v1h1v4h-1v1h-1v1h-1v1H9v1H8v1H7v1H6v-1H5V9H4V8H3V7H2V6H1V5H0V1h1z" />
    </svg>
    {m.museum_sponsor()}
  </a>
</nav>

<style>
  nav {
    --caelestis-bevel-size: 44px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 1.5rem;
    margin-top: 1.25rem;
  }
  .compact {
    --caelestis-bevel-size: 34px;
    justify-content: space-between;
    gap: 8px;
    margin-top: 4px;
    border-top: 1px solid var(--border);
    padding: 8px 12px 4px;
  }
  a {
    display: inline-flex;
    align-items: center;
    gap: 0.6em;
    min-height: var(--caelestis-bevel-size);
    color: inherit;
    text-underline-offset: 0.22em;
  }
  a:hover { text-decoration-thickness: 2px; }
  a:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
  .sponsor {
    --caelestis-pixel-button: #f38da9;
    --caelestis-pixel-button-light: #fff;
    --caelestis-pixel-button-shade: #ec1f80;
    --caelestis-pixel-ink: #000;
    padding-inline: 1em;
    color: #000;
    text-decoration: none;
  }
  .sponsor:focus-visible { outline-color: light-dark(#000, #fff); }
  .sponsor svg { color: #600018; }
  :global([data-caelestis-style='classic']) .sponsor {
    border-radius: var(--radius);
    background: var(--caelestis-pixel-button);
  }
  .sponsor:hover { text-decoration: underline; }
</style>
