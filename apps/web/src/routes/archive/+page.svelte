<script lang="ts">
  import ExportShowcase from '#lib/archive/ExportShowcase.svelte'
  import ModeExplorer from '#lib/archive/ModeExplorer.svelte'
  import SpotLauncher from '#lib/archive/SpotLauncher.svelte'
  import TimelapseStage from '#lib/archive/TimelapseStage.svelte'
  import { ERALYON_CREDIT, SHORTCUTS } from '#lib/archive/data.js'
  import Seo from '#lib/Seo.svelte'
  import { ARCHIVE_PATH, ARCHIVE_URL, DASHBOARD_PATH, DOCS_PATH, SITE_URL } from '#lib/site.js'

  const title = 'Wplace timelapse and archive · Caelestis'
  const description =
    'Replay the Wplace canvas through time in any browser. Fly to any place, scrub live history and historic daily snapshots, inspect activity and contested heatmaps, and export PNG, WebP, APNG or GIF clips.'

  const structuredData = JSON.stringify([
    {
      '@context': 'https://schema.org',
      '@type': 'WebApplication',
      name: 'Caelestis Wplace Archive',
      description,
      url: ARCHIVE_URL,
      mainEntityOfPage: `${SITE_URL}${ARCHIVE_PATH}`,
      applicationCategory: 'MultimediaApplication',
      operatingSystem: 'Any modern web browser',
      isAccessibleForFree: true,
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'EUR' },
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Caelestis', item: `${SITE_URL}/` },
        { '@type': 'ListItem', position: 2, name: 'Wplace timelapse archive', item: `${SITE_URL}${ARCHIVE_PATH}` },
      ],
    },
  ]).replace(/</g, '\\u003c')
</script>

<Seo
  {title}
  {description}
  path={ARCHIVE_PATH}
  image="/archive/social-archive.png"
  imageAlt="Split comparison of Kyoto on Wplace between August 2025 and December 2026"
/>

<svelte:head>
  {@html `<script type="application/ld+json">${structuredData}</script>`}
</svelte:head>

<div class="archive-page">
  <section class="hero-band">
    <div class="world-backdrop" aria-hidden="true">
      <img src="/archive/frames/world.webp" alt="" width="1200" height="630" loading="eager" />
    </div>

    <div class="container hero-grid">
      <div class="hero-copy">
        <h1 class="text-hero lg:text-hero-lg">Replay the Wplace canvas through time</h1>
        <p class="lede">
          The Caelestis Wplace archive lets you replay the entire world canvas in any browser, with
          no extension or account required. Fly to any city, scrub back through the live archive or
          optional historic daily snapshots, inspect activity and contested heatmaps, and export
          lossless images or looping clips.
        </p>
        <div class="hero-actions">
          <a class="action archive-cta" href={ARCHIVE_URL} target="_blank" rel="noopener">
            Open the archive
          </a>
          <a class="secondary-link" href="#jump">Jump to coordinates</a>
        </div>
      </div>

      <div class="hero-stage">
        <TimelapseStage />
      </div>
    </div>
  </section>

  <section id="modes" class="container band">
    <div class="band-head">
      <h2 class="text-lg lg:text-xl">Read the canvas three ways</h2>
      <p class="band-intro">
        Switch between the painted canvas, recent painting activity, and contested areas where
        pixels get overwritten again and again. Layer a colour or greyscale street map underneath,
        fade the pixel art to check geography, or press U to hide every control.
      </p>
    </div>
    <ModeExplorer />
  </section>

  <section id="jump" class="container band">
    <div class="band-head">
      <h2 class="text-lg lg:text-xl">Fly straight to any place</h2>
      <p class="band-intro">
        Open archive.caelest.is without a link to frame your country automatically, search places
        worldwide, or paste coordinates and map links from Wplace, OpenStreetMap, or Google Maps.
        Right-click or long-press anywhere on the map to open that spot in Wplace, copy
        coordinates, copy a link, or select its tile for export.
      </p>
    </div>
    <SpotLauncher />
  </section>

  <section id="export" class="container band">
    <div class="band-head">
      <h2 class="text-lg lg:text-xl">Export lossless images, looping clips, and embeds</h2>
      <p class="band-intro">
        Draw a pixel-snapped selection anywhere on the map and render lossless PNG or WebP stills
        and looping APNG or GIF animations straight in your browser, at 10 to 50 fps and 1–8× pixel
        scale, with an optional UTC timestamp and street map. Copy a permalink to any moment or
        span, or drop a looping iframe embed onto your own page.
      </p>
    </div>
    <ExportShowcase />
  </section>

  <section id="controls" class="container band details-grid">
    <div class="detail-col">
      <h2 class="text-lg lg:text-xl">Keyboard controls</h2>
      <div class="shortcuts-wrap">
        <table class="shortcuts-table">
          <thead>
            <tr>
              <th scope="col">Keys</th>
              <th scope="col">Action</th>
            </tr>
          </thead>
          <tbody>
            {#each SHORTCUTS as row (row.action)}
              <tr>
                <td class="key-cell">
                  {#each row.keys as key, i (key)}
                    {#if i > 0}<span class="key-sep">/</span>{/if}<kbd>{key}</kbd>
                  {/each}
                </td>
                <td>{row.action}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </div>

    <div class="detail-col">
      <h2 class="text-lg lg:text-xl">How the archive works</h2>
      <div class="facts-list">
        <div class="fact">
          <h3>Standalone browser player</h3>
          <p>
            The archive runs at <a href={ARCHIVE_URL} target="_blank" rel="noopener">archive.caelest.is</a>
            on its own. You do not need the Caelestis browser extension, a userscript, or a Wplace
            account to watch, scrub, or export.
          </p>
        </div>
        <div class="fact">
          <h3>Live capture and historic snapshots</h3>
          <p>
            The live archive captures the full 2048 × 2048 Wplace tile grid continuously up to a few
            minutes ago, with a zoomable UTC timeline down to an hour and speeds from real time up
            to a year per second. For earlier history back to August 2025, turn on
            <strong>Historic daily snapshots from Eralyon</strong> in the Layers menu—sourced from
            <a href={ERALYON_CREDIT.url} target="_blank" rel="noreferrer">{ERALYON_CREDIT.name}</a>
            by
            <a href={ERALYON_CREDIT.maintainerUrl} target="_blank" rel="noreferrer"
              >{ERALYON_CREDIT.maintainer}</a
            >—or open any link whose timestamp falls before the live archive.
          </p>
        </div>
        <div class="fact">
          <h3>World archive or alliance dashboard</h3>
          <p>
            Use the archive to explore the entire public canvas. If your alliance wants per-template
            progress charts, colour counts, and contributor leaderboards, those live on a Caelestis
            server dashboard: <a href="/alliances/">read how alliances use Caelestis</a> or
            <a href={DASHBOARD_PATH}>open the demo dashboard</a>.
          </p>
        </div>
      </div>
    </div>
  </section>

  <section class="container close-band">
    <h2 class="text-lg lg:text-xl">Start watching at archive.caelest.is</h2>
    <p class="close-copy">
      Free, open-source community archive with no ads. Wplace does not make or endorse it.
    </p>
    <div class="hero-actions">
      <a class="action archive-cta" href={ARCHIVE_URL} target="_blank" rel="noopener">
        Open archive.caelest.is
      </a>
      <a class="secondary-link" href="/">Get the Caelestis overlay extension</a>
      <a class="secondary-link" href={DOCS_PATH}>Read the docs</a>
    </div>
  </section>
</div>

<style>
  .archive-page {
    --archive-teal: #5fb3a8;
    --archive-teal-ink: #10201e;
    display: flex;
    flex-direction: column;
    gap: 5rem;
  }

  .container {
    width: 100%;
    max-width: 90rem;
    margin-inline: auto;
    padding-inline: 1rem;
  }

  @media (min-width: 40rem) {
    .container {
      padding-inline: 2rem;
    }
  }

  .hero-band {
    position: relative;
    overflow: hidden;
    padding-top: 2rem;
    padding-bottom: 3rem;
    border-bottom: var(--ui-px) solid var(--rule);
  }

  @media (min-width: 64rem) {
    .hero-band {
      padding-top: 4.5rem;
      padding-bottom: 6.5rem;
    }
  }

  .world-backdrop {
    position: absolute;
    inset: 0;
    pointer-events: none;
    overflow: hidden;
  }

  .world-backdrop img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    image-rendering: pixelated;
    opacity: 0.22;
    mask-image: linear-gradient(to bottom, black 0%, rgb(0 0 0 / 0.45) 55%, transparent 100%);
  }

  .hero-grid {
    position: relative;
    display: grid;
    grid-template-columns: 1fr;
    gap: 2.5rem;
    align-items: center;
  }

  @media (min-width: 68rem) {
    .hero-grid {
      grid-template-columns: minmax(0, 0.85fr) minmax(0, 1.15fr);
      gap: 3rem;
    }
  }

  .hero-copy {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 1.5rem;
  }

  .lede {
    max-width: 38rem;
    color: var(--text);
  }

  .hero-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 1rem 1.5rem;
  }

  .archive-cta {
    background: var(--archive-teal);
    color: var(--archive-teal-ink);
  }

  .archive-cta:hover {
    background: color-mix(in oklab, var(--archive-teal) 88%, white);
  }

  .secondary-link {
    color: var(--text);
  }

  .hero-stage {
    min-width: 0;
  }

  .band {
    display: flex;
    flex-direction: column;
    gap: 2rem;
  }

  .band-head {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    max-width: 46rem;
  }

  .band-intro {
    color: var(--muted);
  }

  .details-grid {
    display: grid;
    grid-template-columns: 1fr;
    gap: 3rem;
    padding-top: 2.5rem;
    border-top: var(--ui-px) solid var(--rule);
  }

  @media (min-width: 60rem) {
    .details-grid {
      grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr);
      gap: 3.5rem;
    }
  }

  .detail-col {
    display: flex;
    flex-direction: column;
    gap: 1.5rem;
  }

  .shortcuts-wrap {
    overflow-x: auto;
    background: var(--surface);
    clip-path: var(--pixel-corners-lg);
  }

  .shortcuts-table {
    width: 100%;
    border-collapse: collapse;
    text-align: left;
  }

  .shortcuts-table th,
  .shortcuts-table td {
    padding: 0.75rem 1rem;
    vertical-align: top;
  }

  .shortcuts-table th {
    color: var(--muted);
    font-weight: normal;
  }

  .shortcuts-table tbody tr > * {
    border-top: var(--ui-px) solid var(--rule);
  }

  .key-cell {
    white-space: nowrap;
  }

  kbd {
    display: inline-block;
    min-width: 1.75rem;
    padding: 0.0625rem 0.4375rem;
    background: var(--paper);
    border: 1px solid var(--rule);
    color: var(--text);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.8125rem;
    line-height: 1.35rem;
    text-align: center;
  }

  .key-sep {
    margin-inline: 0.35rem;
    color: var(--muted);
  }

  .facts-list {
    display: flex;
    flex-direction: column;
    gap: 1.5rem;
  }

  .fact {
    display: flex;
    flex-direction: column;
    gap: 0.375rem;
    padding-bottom: 1.5rem;
    border-bottom: var(--ui-px) solid var(--rule);
  }

  .fact:last-child {
    padding-bottom: 0;
    border-bottom: 0;
  }

  .fact h3 {
    font-size: 1.25rem;
    line-height: 1.75rem;
    color: var(--text);
  }

  .fact p {
    color: var(--muted);
  }

  .fact a {
    color: var(--text);
  }

  .fact strong {
    color: var(--text);
    font-weight: normal;
  }

  .close-band {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 1.25rem;
    padding-top: 3rem;
    border-top: var(--ui-px) solid var(--rule);
  }

  .close-copy {
    max-width: 38rem;
    color: var(--muted);
  }
</style>
