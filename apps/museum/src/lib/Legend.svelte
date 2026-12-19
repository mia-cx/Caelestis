<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import type { Legend } from './player.ts'

  type Props = {
    legend: Legend
    /** The heat ramp's stops, low to high, sRGB hex. */
    ramp: string[]
  }

  let { legend, ramp }: Props = $props()

  /** The day counting began, `2026-11-02`. */
  const since = $derived(legend.since === null ? undefined : new Date(legend.since).toISOString().slice(0, 10))
</script>

<figure class="legend caelestis-surface">
  <figcaption>{legend.title}</figcaption>
  <!-- Blended in linear light, as the player blends the ramp over the map. -->
  <div class="ramp" style:background={`linear-gradient(in srgb-linear to right, ${ramp.join(', ')})`}></div>
  <div class="ends"><span>{legend.low}</span><span>{legend.high}</span></div>
  {#if since}<p>{m.legend_since({ since })}</p>{/if}
</figure>

<style>
  .legend {
    width: 180px;
    margin: 0;
    padding: 8px 10px;
  }
  /* Pixel frames it in ink (caelestis-surface). */
  :global([data-caelestis-style='classic']) .legend {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-glass);
  }
  figcaption {
    font-size: var(--size-small);
    color: var(--text);
  }
  .ramp {
    height: 10px;
    margin: 6px 0 2px;
  }
  .ends {
    display: flex;
    justify-content: space-between;
  }
  .ends,
  p {
    font-size: var(--size-tiny);
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  p {
    margin: 2px 0 0;
  }
</style>
