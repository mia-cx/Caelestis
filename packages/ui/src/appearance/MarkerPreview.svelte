<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { onDestroy } from 'svelte'
  import { drawPreview, type PreviewZoom } from './marker-scene.js'
  import { onSpriteLoad } from './sprite.js'
  import type { MarkerKind, MarkerStyle } from './values.js'

  /**
   * One kind of marker on a small patch of canvas, twice: zoomed out at 8 screen pixels per art
   * pixel and zoomed in at 24, so the difference between art and screen pixels shows.
   */
  let {
    kind,
    title,
    template,
    style,
    on,
  }: { kind: MarkerKind; title: string; template: MarkerStyle; style: MarkerStyle; on: boolean } = $props()

  const ZOOMS: readonly (readonly [PreviewZoom, string])[] = [
    ['out', m.appearance_preview_zoomed_out()],
    ['in', m.appearance_preview_zoomed_in()],
  ]
  const canvases: Partial<Record<PreviewZoom, HTMLCanvasElement>> = $state({})
  let loaded = $state(0)
  onDestroy(onSpriteLoad(() => loaded++))

  $effect(() => {
    void loaded
    for (const [zoom] of ZOOMS) {
      const canvas = canvases[zoom]
      if (canvas === undefined) continue
      drawPreview(canvas, kind, zoom, template, style, on)
    }
  })

  /** Redraw at the new size; a canvas sizes its buffer to its box. */
  const resized = (canvas: HTMLCanvasElement) => {
    const observer = new ResizeObserver(() => loaded++)
    observer.observe(canvas)
    return () => observer.disconnect()
  }
</script>

<div class="previews">
  {#each ZOOMS as [zoom, caption] (zoom)}
    <figure>
      <canvas bind:this={canvases[zoom]} {@attach resized} aria-label={m.appearance_preview_label({ title, zoom: caption.toLowerCase() })}></canvas>
      <figcaption>{caption}</figcaption>
    </figure>
  {/each}
</div>

<style>
  .previews { display: grid; grid-column: 1 / -1; grid-template-columns: 1fr 1fr; gap: 0.5rem; margin-block: 0.25rem 0.5rem; }
  figure { margin: 0; min-inline-size: 0; }
  canvas { display: block; inline-size: 100%; block-size: 10rem; border-radius: var(--caelestis-radius); }
  figcaption { margin-block-start: 0.25rem; color: var(--caelestis-muted-text); font-size: 0.6875rem; }
</style>
