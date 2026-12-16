<script lang="ts">
  import Seo from '#lib/Seo.svelte'
  import { ARCHIVE_PATH, ARCHIVE_URL, DASHBOARD_PATH, DOCS_PATH, SITE_URL } from '#lib/site.js'
  import kyoto from './kyoto.png'

  // The share card is the archive's render of this opening view.
  const playerUrl = `${ARCHIVE_URL}?lat=35.0116&lng=135.7681&zoom=12&t=2025-08-28T23:00Z&speed=7d`

  const title = 'Wplace archive and timelapse maker · Caelestis'
  const description =
    'Make a Wplace timelapse even if you never hit record. Search for a place or paste a Wplace link, rewind the map and save a GIF.'

  const structuredData = JSON.stringify([
    {
      '@context': 'https://schema.org',
      '@type': 'WebApplication',
      name: 'Caelestis Wplace Archive',
      description,
      url: ARCHIVE_URL,
      mainEntityOfPage: `${SITE_URL}${ARCHIVE_PATH}`,
      applicationCategory: 'MultimediaApplication',
      isAccessibleForFree: true,
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'EUR' },
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Caelestis', item: `${SITE_URL}/` },
        {
          '@type': 'ListItem',
          position: 2,
          name: 'Wplace archive',
          item: `${SITE_URL}${ARCHIVE_PATH}`,
        },
      ],
    },
  ]).replace(/</g, '\\u003c')
</script>

<Seo
  {title}
  {description}
  path={ARCHIVE_PATH}
  image={kyoto}
  imageAlt="The Wplace canvas around Kyoto, Japan on 28 August 2025 at 23:00 UTC"
/>

<svelte:head>
  <link rel="preconnect" href={ARCHIVE_URL} />
  <link rel="preconnect" href="https://cdn.caelest.is" crossorigin="anonymous" />
  {@html `<script type="application/ld+json">${structuredData}</script>`}
</svelte:head>

<div class="archive-page">
  <section class="container hero-band">
    <div class="hero-head">
      <div class="hero-copy">
        <h1 class="text-hero lg:text-hero-lg">Rewind your corner of Wplace</h1>
        <p class="lede">
          You can make a Wplace timelapse even if you never hit record.
          Paste a Wplace link into the Caelestis archive or search for your town.
        </p>
      </div>
      <div class="hero-actions">
        <a class="action archive-cta" href={ARCHIVE_URL} target="_blank" rel="noopener">
          Open the archive
        </a>
      </div>
    </div>

    <div class="player-shell">
      <div class="player-frame">
        <iframe
          src={playerUrl}
          title="Wplace timelapse of Kyoto starting on 28 August 2025"
          loading="eager"
          allow="fullscreen; clipboard-write"
          class="player-iframe"
        ></iframe>
      </div>
      <p class="player-note">
        <a href={playerUrl} target="_blank" rel="noopener">Open Kyoto in the archive</a>
      </p>
    </div>
  </section>

  <section class="container tasks-band" aria-label="What you can do in the archive">
    <div class="task-col">
      <h2 class="text-lg lg:text-xl">Find a painting that’s gone</h2>
      <p>
        Drag the timeline back until you see it again. Pause there to save a PNG or send a friend
        a link to that spot in time. For older artwork, turn on the daily snapshots from
        <a href="https://wplace.eralyon.net/">Wplace Daily Archives</a> by Hugi-R in <strong>Layers</strong>.
      </p>
    </div>

    <div class="task-col">
      <h2 class="text-lg lg:text-xl">Turn a week of painting into a GIF</h2>
      <p>
        Choose <strong>Share or download</strong> and draw a box around your art.
        Switch to <strong>Download</strong>, then pick <strong>Animation</strong> and <strong>GIF</strong>.
        Set the dates a week apart, leave <strong>Length</strong> at ten seconds and choose <strong>Download GIF</strong>.
      </p>
    </div>
  </section>

  <section class="container close-band">
    <h2 class="text-lg lg:text-xl">Watch the map for free</h2>
    <p class="close-copy">
      You can replay and export without an account or extension. To follow
      <a href="/alliances/">your alliance’s templates</a> alongside a progress graph,
      <a href={DASHBOARD_PATH}>try the demo dashboard</a>.
    </p>
    <div class="close-actions">
      <a class="action archive-cta" href={ARCHIVE_URL} target="_blank" rel="noopener">
        Open the archive
      </a>
      <a class="secondary-link" href="/">Get the Caelestis extension</a>
      <a class="secondary-link" href={DOCS_PATH}>Read the docs</a>
    </div>
  </section>
</div>

<style>
  .archive-page {
    --archive-teal: #5fb3a8;
    --archive-teal-ink: #10201e;
    --archive-canvas: #141518;
    display: flex;
    flex-direction: column;
    gap: 3.5rem;
    padding-top: 1.5rem;
  }

  @media (min-width: 64rem) {
    .archive-page {
      gap: 4.5rem;
      padding-top: 2rem;
    }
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
    display: flex;
    flex-direction: column;
    gap: 2rem;
  }

  .hero-head {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 1.5rem;
  }

  @media (min-width: 64rem) {
    .hero-head {
      flex-direction: row;
      align-items: flex-end;
      justify-content: space-between;
      gap: 2.5rem;
    }
  }

  .hero-copy {
    display: flex;
    flex-direction: column;
    gap: 1rem;
    max-width: 48rem;
  }

  .lede {
    color: var(--muted);
    max-width: 44rem;
  }

  .hero-actions {
    flex-shrink: 0;
  }

  .archive-cta {
    background: var(--archive-teal);
    color: var(--archive-teal-ink);
    white-space: nowrap;
  }

  .archive-cta:hover {
    background: color-mix(in oklab, var(--archive-teal) 88%, white);
  }

  .player-shell {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .player-frame {
    width: 100%;
    height: clamp(32rem, 74dvh, 40rem);
    border: var(--ui-px) solid var(--rule);
    background: var(--archive-canvas);
  }

  .player-frame:focus-within {
    border-color: var(--archive-teal);
  }

  @media (min-width: 40rem) {
    .player-frame {
      height: clamp(34rem, 72dvh, 48rem);
    }
  }

  .player-iframe {
    display: block;
    width: 100%;
    height: 100%;
    border: 0;
    background: var(--archive-canvas);
  }

  .player-note {
    color: var(--muted);
  }

  .player-note a {
    color: var(--text);
  }

  .tasks-band {
    display: grid;
    grid-template-columns: 1fr;
    gap: 2.5rem;
    padding-top: 2.5rem;
    border-top: var(--ui-px) solid var(--rule);
  }

  @media (min-width: 56rem) {
    .tasks-band {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 3.5rem;
    }
  }

  .task-col {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .task-col p {
    color: var(--muted);
  }

  .task-col strong,
  .task-col a {
    color: var(--text);
    font-weight: normal;
  }

  .close-band {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 1.25rem;
    padding-top: 2.5rem;
    border-top: var(--ui-px) solid var(--rule);
  }

  .close-copy {
    max-width: 44rem;
    color: var(--muted);
  }

  .close-copy a,
  .secondary-link {
    color: var(--text);
  }

  .close-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 1rem 1.5rem;
  }
</style>
