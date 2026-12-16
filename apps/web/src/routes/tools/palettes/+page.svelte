<script lang="ts">
  import ToolPage from '#lib/tools/ToolPage.svelte'
  import { PALETTE_FORMATS, PALETTES, paletteFile } from '#lib/tools/palettes.js'
  import { ASEPRITE_URL, DITHERETTE_URL } from '#lib/tools.js'
</script>

<ToolPage
  title="Wplace palettes"
  lede="Every Wplace colour as a palette file, so your editor only offers colours you can paint."
  description="Download the Wplace colour palette for Aseprite, GIMP, Krita and Lospec: every colour, or the free colours only."
  path="/tools/palettes/"
>
  {#each PALETTES as palette (palette.slug)}
    <section class="panel flex flex-col gap-6 p-6">
      <h2 class="text-lg">{palette.name} <span class="text-muted">({palette.colours.length})</span></h2>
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
    <h2>Load it in Aseprite</h2>
    <ol>
      <li>Download wplace.gpl, or wplace-free.gpl if you haven’t bought any colours.</li>
      <li>In <a href={ASEPRITE_URL}>Aseprite</a>, open the menu above the colour palette and choose <b>Load Palette</b>.</li>
      <li>Pick the file. Draw at one pixel per Wplace pixel, then export a PNG.</li>
    </ol>
    <p>
      For Photoshop, Procreate, Paint.NET and other apps, open <a href={DITHERETTE_URL}>Ditherette</a>,
      pick the Wplace palette and choose <b>Export</b>.
    </p>
  </div>
</ToolPage>
