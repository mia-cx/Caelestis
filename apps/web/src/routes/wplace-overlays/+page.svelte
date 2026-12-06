<script lang="ts">
  import Seo from '#lib/Seo.svelte'
  import { DOCS_PATH, INSTALL_GUIDE } from '#lib/site.js'
  import StoreBadges from '#lib/StoreBadges.svelte'
  import AnswerGlyph, { LABELS } from './Answer.svelte'
  import { type Answer, CHECKED_ON, CRITERIA, CRITERION_KEYS, NOTES, TOOLS } from './tools.js'

  const title = 'Wplace overlays compared'
  const answers = Object.keys(LABELS) as Answer[]

  // Runs of consecutive criteria in one group, for the heading row above the criteria.
  const groups: { label: string; span: number }[] = []
  for (const key of CRITERION_KEYS) {
    const last = groups.at(-1)
    if (last?.label === CRITERIA[key].group) last.span++
    else groups.push({ label: CRITERIA[key].group, span: 1 })
  }
  // The first criterion of each group draws the rule that sets its group apart.
  const groupStarts = new Set(
    CRITERION_KEYS.filter((key, index) => {
      const previous = CRITERION_KEYS[index - 1]
      return !previous || CRITERIA[previous].group !== CRITERIA[key].group
    }),
  )
  const noteNumber = (note: string) => NOTES.indexOf(note) + 1
</script>

<Seo
  title="{title} · Caelestis"
  description="Wplace's built-in overlays beside Blue Marble, Caelestis, Mr. Wplace, Wplace Gliz and wplace.live Template Manager on {CRITERION_KEYS.length} criteria, each checked against the tool's own pages on {CHECKED_ON}."
  path="/wplace-overlays/"
/>

<article class="mx-auto flex max-w-[72rem] flex-col gap-6 px-4 py-12 sm:px-8 [&>p]:max-w-[44rem]">
  <h1 class="text-xl">{title}</h1>
  <p>
    Wplace has overlays built in: they convert an image to the palette, mark wrong and missing
    pixels, show one colour at a time, count what's left, and share with your alliance. Caelestis
    adds markers that keep their size zoomed out, live templates, claims and drafts on an alliance
    server, and progress history with timelapses. Mr. Wplace packs the most extras into one store
    extension. Blue Marble is the best known, but since 1 December 2026 its README says nobody
    maintains it.
  </p>
  <p>
    None of them describes painting for you. Wplace's overlays guide says the reference does not place
    pixels on the shared map, and Blue Marble's and Template Manager's READMEs say they won't. Mr.
    Wplace's and Wplace Gliz's pages describe overlays, highlights and counts, never automatic
    painting. In Caelestis you place every pixel and submit with Wplace's own Paint button.
  </p>
  <p class="text-muted">
    The Caelestis team wrote this page. Wplace's own overlays come first, as the baseline, and the mods
    follow alphabetically. Every fact about another tool comes from its own README, website, store
    listing or patch notes, checked on {CHECKED_ON}; Wplace's row also draws on the Wplace modding
    guide, which the Caelestis team keeps. Overlay Pro, Easeler and Wplace Tracer are left out because
    their own pages show no update since August or September 2025.
  </p>

  <div class="flex flex-col gap-3">
    <ul class="flex flex-wrap gap-x-6 gap-y-2" aria-label="Key">
      {#each answers as answer (answer)}
        <li class="flex items-center gap-2">
          <AnswerGlyph {answer} labelled={false} />
          {LABELS[answer]}
        </li>
      {/each}
    </ul>

    <!-- Relative, so the cells' screen-reader labels scroll with the grid instead of widening the page. -->
    <div
      class="relative overflow-x-auto overscroll-x-contain border-[length:var(--ui-px)] border-rule"
      role="region"
      aria-label="Comparison grid"
    >
      <table class="w-full border-collapse text-left">
        <caption class="sr-only">Wplace overlays on the same criteria, checked on {CHECKED_ON}</caption>
        <thead>
          <tr>
            <td rowspan="2" class="sticky left-0 z-10 bg-paper"></td>
            {#each groups as group (group.label)}
              <th
                scope="colgroup"
                colspan={group.span}
                class="border-l-[length:var(--ui-px)] border-rule px-2 pt-3 font-normal whitespace-nowrap text-muted"
              >
                {group.label}
              </th>
            {/each}
          </tr>
          <tr>
            {#each CRITERION_KEYS as key (key)}
              <th
                scope="col"
                class="px-1.5 pt-3 pb-2 align-bottom font-normal {groupStarts.has(key)
                  ? 'border-l-[length:var(--ui-px)] border-rule'
                  : ''}"
              >
                <!-- Read bottom to top, so a column stays one glyph wide. -->
                <span class="mx-auto block rotate-180 whitespace-nowrap [writing-mode:vertical-rl]">
                  {CRITERIA[key].label}
                </span>
              </th>
            {/each}
          </tr>
        </thead>
        <tbody>
          {#each TOOLS as tool (tool.id)}
            <tr class="border-t-[length:var(--ui-px)] border-rule">
              <th
                scope="row"
                class="sticky left-0 z-10 w-28 min-w-28 bg-paper p-3 align-top font-normal sm:w-40 sm:min-w-40"
              >
                <a href="#{tool.id}">{tool.name}</a>
              </th>
              {#each CRITERION_KEYS as key (key)}
                {@const cell = tool.cells[key]}
                <td
                  class="px-1.5 py-3 align-top {groupStarts.has(key)
                    ? 'border-l-[length:var(--ui-px)] border-rule'
                    : ''}"
                >
                  <div class="flex flex-col items-center gap-1">
                    <AnswerGlyph answer={cell.answer} />
                    {#if cell.note}
                      {@const number = noteNumber(cell.note)}
                      <a href="#note-{number}" aria-label="Note {number}" class="text-xs text-muted">{number}</a>
                    {/if}
                  </div>
                </td>
              {/each}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>

    <ol class="list-decimal columns-1 gap-8 pl-8 text-muted lg:columns-2" aria-label="Notes">
      {#each NOTES as note, index (note)}
        <li id="note-{index + 1}" class="mb-2 break-inside-avoid scroll-mt-6">{note}.</li>
      {/each}
    </ol>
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
      in on every part of it. None of the other tools' pages, Wplace's included, describe markers that
      keep their size.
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
      userscript and for iPhone and iPad. Using Wplace's own overlays?
      <a href="{DOCS_PATH}use-caelestis/templates/">Caelestis reads your personal and alliance templates</a>,
      so they're already in its library. Coming from Blue Marble?
      <a href="{DOCS_PATH}use-caelestis/templates/">Import your Blue Marble export</a> and it lands at
      its saved position.
    </p>
    <StoreBadges />
  </section>
</article>
