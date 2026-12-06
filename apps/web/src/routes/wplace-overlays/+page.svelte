<script lang="ts">
  import Seo from '#lib/Seo.svelte'
  import { DOCS_PATH, INSTALL_GUIDE } from '#lib/site.js'
  import StoreBadges from '#lib/StoreBadges.svelte'
  import { CHECKED_ON, CRITERIA, TOOLS } from './tools.js'

  const title = 'Wplace overlays compared'
  const criteria = Object.entries(CRITERIA) as [keyof typeof CRITERIA, string][]
</script>

<Seo
  title="{title} · Caelestis"
  description="Blue Marble, Caelestis, Mr. Wplace, Wplace Gliz and wplace.live Template Manager on the same criteria, each checked against the tool's own pages on {CHECKED_ON}."
  path="/wplace-overlays/"
/>

<article class="mx-auto flex max-w-[72rem] flex-col gap-6 px-4 py-12 sm:px-8 [&>p]:max-w-[44rem]">
  <h1 class="text-xl">{title}</h1>
  <p>
    This page compares five Wplace overlays that got updates in 2026: Blue Marble, Caelestis, Mr.
    Wplace, Wplace Gliz and wplace.live Template Manager. Mr. Wplace packs the most extras into one store extension.
    Caelestis is the one for alliances, with markers that stay visible zoomed out and live templates,
    claims and drafts on a shared server. Blue Marble is the best known, but since 1 December 2026
    its README says nobody maintains it.
  </p>
  <p>
    None of them paints for you. Blue Marble's and Template Manager's READMEs say so outright, and
    the pages for Mr. Wplace and Wplace Gliz describe overlays, highlights and counts, never
    automatic painting. In Caelestis you place every pixel and submit with Wplace's own Paint button.
  </p>
  <p class="text-muted">
    The Caelestis team wrote this page. Tools are listed alphabetically. Every fact about the other
    tools comes from their own README, website or store listing, checked on {CHECKED_ON}, and "Not
    stated" means their pages don't say. Overlay Pro, Easeler and Wplace Tracer are left out because
    their own pages show no update since August or September 2025.
  </p>

  <div
    class="overflow-x-auto overscroll-x-contain border-[length:var(--ui-px)] border-rule"
    role="region"
    aria-label="Comparison table"
  >
    <table class="w-full min-w-[60rem] border-collapse text-left align-top">
      <caption class="sr-only">Wplace overlays on the same criteria, checked on {CHECKED_ON}</caption>
      <thead>
        <tr>
          <td class="sticky left-0 bg-paper"></td>
          {#each TOOLS as tool (tool.id)}
            <th scope="col" class="p-3 align-bottom">
              <a href="#{tool.id}">{tool.name}</a>
            </th>
          {/each}
        </tr>
      </thead>
      <tbody>
        {#each criteria as [key, label] (key)}
          <tr class="border-t-[length:var(--ui-px)] border-rule">
            <th scope="row" class="sticky left-0 w-28 bg-paper sm:w-36 p-3 align-top text-muted">{label}</th>
            {#each TOOLS as tool (tool.id)}
              <td class="p-3 align-top">{tool.cells[key]}</td>
            {/each}
          </tr>
        {/each}
      </tbody>
    </table>
  </div>

  {#each TOOLS as tool (tool.id)}
    <section
      id={tool.id}
      class="flex max-w-[44rem] scroll-mt-6 flex-col gap-4 border-t-[length:var(--ui-px)] border-rule pt-6"
    >
      <h2 class="text-lg">{tool.name}</h2>
      <p>{tool.about}</p>
      <p><span class="text-muted">Drawback:</span> {tool.drawback}</p>
      <p class="text-muted">
        Checked on {CHECKED_ON}:
        {#each tool.sources as source, index (source.href)}
          <a href={source.href}>{source.label}</a>{index < tool.sources.length - 1 ? ', ' : '.'}
        {/each}
      </p>
    </section>
  {/each}

  <section class="flex flex-col gap-4 border-t-[length:var(--ui-px)] border-rule pt-6">
    <h2 class="text-lg">Wrong pixels, zoomed out</h2>
    <p class="max-w-[44rem]">
      Caelestis draws its markers at a fixed size on screen, so they stay visible when single pixels
      are too small to see. You can find a griefed or missing pixel on a large artwork without zooming
      in on every part of it. None of the other tools' pages describe markers that keep their size.
    </p>
    <figure class="flex flex-col gap-3">
      <img
        src="/wplace-overlays/markers-zoomed-out.webp"
        alt="A large artwork on Wplace seen zoomed out. Crosshair markers on the sleeve show pixels still waiting for the selected colour, and each palette swatch shows how many pixels of that colour remain."
        width="1310"
        height="900"
        loading="lazy"
        class="panel h-auto w-full max-w-[56rem]"
      />
      <figcaption class="max-w-[44rem] text-muted">
        Caelestis zoomed out over a large artwork: the crosshairs on the sleeve mark the pixels still
        waiting for the selected colour, and each swatch counts what's left.
      </figcaption>
    </figure>
  </section>

  <section class="flex flex-col gap-4 border-t-[length:var(--ui-px)] border-rule pt-6">
    <h2 class="text-lg">Try Caelestis</h2>
    <p class="max-w-[44rem]">
      Add it from your browser's store, or follow the <a href={INSTALL_GUIDE}>install guide</a> for the
      userscript and for iPhone and iPad. Coming from Blue Marble?
      <a href="{DOCS_PATH}use-caelestis/templates/">Import your Blue Marble export</a> and it lands at
      its saved position.
    </p>
    <StoreBadges />
  </section>
</article>
