<script lang="ts">
  import { onMount } from 'svelte'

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
  }

  let canvas: HTMLCanvasElement
  let error = $state<string>()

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
    const player: Player = await import(/* @vite-ignore */ PLAYER)
    await player.default()
    await player.start(canvas, SOURCES, (message) => (error = message))
  }
</script>

<svelte:head>
  <title>Wplace timelapse</title>
</svelte:head>

<canvas bind:this={canvas}></canvas>
{#if error}
  <pre>{error}</pre>
{/if}

<style>
  :global(html, body) {
    margin: 0;
    height: 100%;
    overflow: hidden;
    background: #141518;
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
    background: #141518;
    color: #d8d8d8;
    font: 14px/1.5 ui-monospace, monospace;
    white-space: pre-wrap;
  }
</style>
