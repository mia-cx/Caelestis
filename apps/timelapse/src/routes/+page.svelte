<script lang="ts">
  import { onMount } from 'svelte'
  import PlaceSearch from '../lib/PlaceSearch.svelte'
  import type { Place, PlaceKind } from '../lib/places/search.ts'

  const PLAYER = '/player/wpa_player.js'
  /** The R2 bucket the archive publishes to, behind Cloudflare's cache; in dev, the dev
   * server's proxy to it (vite.config.ts). */
  const CDN = import.meta.env.DEV ? '/cdn' : 'https://cdn.caelest.is'
  /**
   * The published timelapses, oldest first, played as one timeline: the canvas before the
   * archive started, built from Wplace Daily Archives by `wpa-backfill`, then the archive's
   * own. One that isn't published yet is left out.
   */
  const SOURCES = [`${CDN}/eralyon`, CDN]

  /** The wasm-bindgen module `pnpm player` writes to static/player. */
  type Player = {
    default: () => Promise<unknown>
    start: (
      canvas: HTMLCanvasElement,
      sources: string[],
      onError: (message: string) => void,
    ) => Promise<void>
    /** Moves the view along MapLibre's flyTo curve, or at once without `animate`. */
    flyTo: (lat: number, lng: number, zoom: number, animate: boolean) => void
  }

  /** The web-map zoom a search result opens at, by what kind of place it is. */
  const ZOOM: Record<PlaceKind, number> = {
    country: 5,
    region: 7,
    city: 11,
    town: 12,
    village: 13,
    neighbourhood: 14,
  }

  let canvas: HTMLCanvasElement
  let player: Player | undefined
  let error = $state<string>()

  function flyTo(place: Place) {
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    player?.flyTo(place.lat, place.lng, ZOOM[place.kind], !still)
  }

  onMount(() => {
    if (!('gpu' in navigator)) {
      error = isSecureContext
        ? "This player needs WebGPU, which this browser doesn't offer."
        : 'This player needs WebGPU, which browsers only offer on https and localhost pages.'
      return
    }
    play().catch((reason) => (error = `The player couldn't start: ${reason}`))
  })

  async function play() {
    // Served from static/ as wasm-bindgen wrote it, so type checks don't need the Rust build.
    const module: Player = await import(/* @vite-ignore */ PLAYER)
    await module.default()
    player = module
    await module.start(canvas, SOURCES, (message) => (error = message))
  }
</script>

<svelte:head>
  <title>Wplace timelapse</title>
</svelte:head>

<canvas bind:this={canvas}></canvas>
<PlaceSearch index={`${CDN}/places/`} onSelect={flyTo} />
{#if error}
  <pre>{error}</pre>
{/if}

<style>
  /* Colour roles (DESIGN.md); the player's control bar uses the same values. */
  :global(:root) {
    --background: #141518;
    --surface: #1b1c20;
    --surface-glass: #1b1c20f2;
    --hover: #2a2c32;
    --border: #2c2e34;
    --text: #e4e4e7;
    --muted: #8b8d94;
    --accent: #5fb3a8;
    --radius: 8px;
    color-scheme: dark;
  }
  :global(html, body) {
    margin: 0;
    height: 100%;
    overflow: hidden;
    background: var(--background);
  }
  canvas {
    display: block;
    width: 100%;
    height: 100%;
    outline: none;
  }
  pre {
    position: fixed;
    inset: 0;
    margin: 0;
    padding: 24px;
    background: var(--background);
    color: var(--text);
    font: 14px/1.5 ui-monospace, monospace;
    white-space: pre-wrap;
  }
</style>
