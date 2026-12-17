<script lang="ts">
  import { BASEMAP_CREDIT } from './basemap.ts'

  let { street }: { street: boolean } = $props()
</script>

<a href="https://wplace.live/" target="_blank" rel="noreferrer">Canvas from Wplace</a>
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
