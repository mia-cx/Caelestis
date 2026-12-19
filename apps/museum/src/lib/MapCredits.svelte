<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { BASEMAP_CREDIT } from './startup.ts'

  let { street }: { street: boolean } = $props()
</script>

<a href="https://wplace.live/" target="_blank" rel="noreferrer">{m.credits_canvas()}</a>
{#if street}
  {#each BASEMAP_CREDIT as credit, i (credit.url)}
    {i === 0 ? ' · ' : ' '}<a href={credit.url} target="_blank" rel="noreferrer">{credit.name}</a>
  {/each}
{/if}

<style>
  a {
    color: inherit;
    text-decoration: none;
    display: inline-block;
    max-width: 100%;
  }
  a:hover {
    color: var(--text);
  }
</style>
