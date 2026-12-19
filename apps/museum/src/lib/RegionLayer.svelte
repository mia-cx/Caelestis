<script lang="ts" module>
  import { loadRegions } from './regions.ts'

  let directory: ReturnType<typeof loadRegions> | undefined
</script>

<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import type { MapSize } from './export.ts'
  import type { Place } from './geo.ts'

  let { lat, lng, zoom, size, opacity }: Place & { size: MapSize; opacity: number } = $props()
  // The parent replaces its view on every tick. Compare the coordinates before
  // invalidating the drawing effect, even when Svelte passes them as getters.
  const latitude = $derived(lat)
  const longitude = $derived(lng)
  const level = $derived(zoom)
  let canvas = $state<HTMLCanvasElement>()
  let draw = $state<Awaited<ReturnType<typeof loadRegions>>>()
  let failed = $state(false)
  let ratio = $state(1)

  $effect(() => {
    directory ??= loadRegions()
    directory.then((renderer) => (draw = renderer)).catch((error) => {
      directory = undefined
      failed = true
      console.error(error)
    })
  })

  // Only a camera or size change needs a new frame. Playback leaves the layer in place.
  $effect(() => {
    if (!draw || size.width <= 0 || size.height <= 0) return
    const ctx = canvas?.getContext('2d')
    if (!ctx) return
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    draw(ctx, { lat: latitude, lng: longitude, zoom: level }, size)
  })
</script>

<svelte:window bind:devicePixelRatio={ratio} />

{#if failed}
  <p role="status">{m.regions_failed()}</p>
{:else}
  <canvas
    bind:this={canvas}
    width={Math.round(size.width * ratio)}
    height={Math.round(size.height * ratio)}
    style:width={`${size.width}px`}
    style:height={`${size.height}px`}
    style:opacity
    aria-hidden="true"
  ></canvas>
{/if}

<style>
  canvas, p {
    pointer-events: none;
    position: fixed;
    top: 0;
    left: 0;
  }
  p {
    top: 60px;
    background: var(--surface);
    color: var(--text);
    padding: 8px;
  }
</style>
