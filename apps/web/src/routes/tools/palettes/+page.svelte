<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { Sentence, slot } from '@caelestis/ui/sentence'
  import ToolPage from '#lib/tools/ToolPage.svelte'
  import { PALETTE_FORMATS, PALETTES, paletteFile } from '#lib/tools/palettes.js'
  import { ASEPRITE_URL, DITHERETTE_URL } from '#lib/tools.js'
</script>

<ToolPage
  title={m.palettes_title()}
  lede={m.palettes_lede()}
  description={m.palettes_description()}
  path="/tools/palettes/"
>
  {#each PALETTES as palette (palette.slug)}
    <section class="panel flex flex-col gap-6 p-6">
      <h2 class="text-lg">{m.palettes_name({ slug: palette.slug })} <span class="text-muted">({palette.colours.length})</span></h2>
      <ul class="grid grid-cols-[repeat(auto-fill,minmax(2.25rem,1fr))] gap-1.5">
        {#each palette.colours as colour (colour.index)}
          <li
            class="aspect-square"
            style:background-color={colour.hex}
            title="{colour.name} {colour.hex}"
          >
            <span class="sr-only">{colour.name} {colour.hex}</span>
          </li>
        {/each}
      </ul>
      <ul class="flex flex-col gap-3">
        {#each PALETTE_FORMATS as format (format.extension)}
          {@const file = paletteFile(palette, format)}
          <li class="flex flex-wrap items-center gap-x-4 gap-y-2">
            <a class="pixel-button" href="/tools/palettes/{file}" download={file}>{file}</a>
            <span class="text-muted">{format.apps}</span>
          </li>
        {/each}
      </ul>
    </section>
  {/each}

  <div class="page-prose">
    <h2>{m.palettes_aseprite_title()}</h2>
    <ol>
      <li>{m.palettes_step_download()}</li>
      {#snippet aseprite()}<a href={ASEPRITE_URL}>Aseprite</a>{/snippet}
      {#snippet load()}<b>{m.palettes_load_palette()}</b>{/snippet}
      <li><Sentence text={m.palettes_step_open({ aseprite: slot('aseprite'), load: slot('load') })} elements={{ aseprite, load }} /></li>
      <li>{m.palettes_step_draw()}</li>
    </ol>
    {#snippet ditherette()}<a href={DITHERETTE_URL}>Ditherette</a>{/snippet}
    {#snippet exportLabel()}<b>{m.palettes_export()}</b>{/snippet}
    <p>
      <Sentence text={m.palettes_other_apps({ ditherette: slot('ditherette'), export: slot('export') })} elements={{ ditherette, export: exportLabel }} />
    </p>
  </div>
</ToolPage>
