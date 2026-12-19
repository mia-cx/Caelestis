<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import type { TreePreviewArt, TreeRowModel } from './model.js'
  import { previewPixels } from './preview-pixels.js'

  type Preview = NonNullable<TreeRowModel['preview']>

  /** `scroller` is the scrolling ancestor whose viewport decides when the art draws. */
  let { preview, name, scroller }: { preview: Preview; name: string; scroller: HTMLElement | undefined } = $props()
  let canvas = $state<HTMLCanvasElement>()
  let nearViewport = $state(false)
  /** Art fetched for a row that had none, keyed by the loader that fetched it. */
  let fetched = $state<{ readonly load: Preview['loadArt']; readonly art: TreePreviewArt | undefined }>()
  let drawn: TreePreviewArt | undefined

  const settled = $derived(fetched !== undefined && fetched.load === preview.loadArt)
  const art = $derived(preview.art ?? (settled ? fetched?.art : undefined))
  const unavailable = $derived(art === undefined && (preview.loadArt === undefined || settled))

  $effect(() => {
    if (canvas === undefined || scroller === undefined) return
    const observer = new IntersectionObserver(([entry]) => {
      nearViewport = entry?.isIntersecting === true
    }, { root: scroller, rootMargin: '128px' })
    observer.observe(canvas)
    return () => observer.disconnect()
  })

  $effect(() => {
    const load = preview.loadArt
    if (preview.art !== undefined || load === undefined || !nearViewport || settled) return
    let cancelled = false
    const finish = (art: TreePreviewArt | undefined) => {
      if (!cancelled) fetched = { load, art }
    }
    load().then(finish, () => finish(undefined))
    return () => {
      cancelled = true
    }
  })

  $effect(() => {
    if (canvas === undefined || !nearViewport || art === drawn) return
    const context = canvas.getContext('2d')
    if (context === null) return
    drawn = art
    if (art === undefined) {
      context.clearRect(0, 0, canvas.width, canvas.height)
      return
    }
    const pixels = previewPixels(art.indices, art.width, art.height)
    canvas.width = pixels.width
    canvas.height = pixels.height
    context.putImageData(new ImageData(pixels.data, pixels.width, pixels.height), 0, 0)
  })
</script>

<div class="preview">
  <canvas bind:this={canvas} width="1" height="1" style:aspect-ratio={`${preview.width} / ${preview.height}`} aria-label={m.tree_preview_label({ name })}></canvas>
  {#if unavailable}<span class="unavailable">{m.tree_preview_unavailable()}</span>{/if}
</div>

<style>
  .preview { position: relative; display: flex; align-items: center; justify-content: center; block-size: 8rem; padding: 0.5rem; background-color: var(--caelestis-surface); background-image: repeating-conic-gradient(color-mix(in oklab, var(--caelestis-text) 7%, transparent) 0% 25%, transparent 0% 50%); background-size: 1rem 1rem; }
  canvas { display: block; max-inline-size: 100%; max-block-size: 100%; inline-size: auto; block-size: 100%; object-fit: contain; image-rendering: pixelated; }
  .unavailable { position: absolute; color: var(--caelestis-muted-text); font-size: 0.75rem; }
</style>
