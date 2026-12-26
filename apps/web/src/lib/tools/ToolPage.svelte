<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { PixelStyles, SliderStyles } from '@caelestis/ui'
  import type { Snippet } from 'svelte'
  import Seo from '#lib/Seo.svelte'

  /**
   * A tool's page: its heading and lede over the tool, with the way back to every tool. The
   * page's fields, checkboxes and sliders are the extension's own (@caelestis/ui), in its pixel
   * style.
   */
  let {
    title,
    lede,
    description,
    path,
    children,
  }: {
    title: string
    /** Left out when the tool explains itself. */
    lede?: string
    description: string
    path: string
    children: Snippet
  } = $props()
</script>

<Seo title="{title} · Caelestis" {description} {path} />
<PixelStyles />
<SliderStyles />

<article data-caelestis-style="pixel" class="container mx-auto flex flex-col gap-6 px-4 py-12 sm:px-8">
  <a href="/tools/" class="self-start text-muted">{m.tools_all()}</a>
  <h1 class="text-xl">{title}</h1>
  {#if lede}<p class="text-muted">{lede}</p>{/if}
  {@render children()}
</article>
