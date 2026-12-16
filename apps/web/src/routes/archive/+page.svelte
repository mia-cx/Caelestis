<script lang="ts">
  import {
    archiveHost,
    buildArchivePlayerUrl,
    DEFAULT_ARCHIVE_VIEW,
    ERALYON_CREDIT,
  } from '#lib/archive.js'
  import Seo from '#lib/Seo.svelte'
  import { ARCHIVE_PATH, ARCHIVE_URL, DASHBOARD_PATH, DOCS_PATH, SITE_URL } from '#lib/site.js'

  const host = archiveHost(ARCHIVE_URL)
  const playerOrigin = new URL(ARCHIVE_URL).origin
  const playerUrl = buildArchivePlayerUrl(ARCHIVE_URL, DEFAULT_ARCHIVE_VIEW)

  const title = 'Wplace archive and timelapse maker · Caelestis'
  const description =
    'Rewind the Wplace canvas to see art that was painted over, or turn a finished piece into a GIF or APNG timelapse without having recorded it.'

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

<Seo {title} {description} path={ARCHIVE_PATH} />

<svelte:head>
  <link rel="preconnect" href={playerOrigin} />
  <link rel="preconnect" href="https://cdn.caelest.is" crossorigin="anonymous" />
  {@html `<script type="application/ld+json">${structuredData}</script>`}
</svelte:head>

<div class="archive-page">
  <section class="container hero-band">
    <div class="hero-head">
      <div class="hero-copy">
        <h1 class="text-hero lg:text-hero-lg">Rewind Wplace and export a timelapse</h1>
        <p class="lede">
          The Caelestis Wplace archive lets you rewind the world canvas to see art that was painted
          over, or turn a finished piece into a timelapse without having recorded it. No extension,
          server, or account needed — search a city, paste a Wplace link, scrub back, and export
          straight from the player below.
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
          title="Caelestis Wplace archive player"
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
      <h2 class="text-lg lg:text-xl">See art that's already gone</h2>
      <p>
        Search for a town or paste a Wplace link in the player above, then drag the timeline back
        until your piece reappears. Open <strong>Layers</strong> for the street map or historic
        daily snapshots from
        <a href={ERALYON_CREDIT.url} target="_blank" rel="noreferrer">{ERALYON_CREDIT.name}</a>
        by
        <a href={ERALYON_CREDIT.maintainerUrl} target="_blank" rel="noreferrer"
          >{ERALYON_CREDIT.maintainer}</a
        >, switch to <strong>Activity</strong> or <strong>Contested</strong> to spot busy areas, or
        copy a link to that exact moment.
      </p>
    </div>

    <div class="task-col">
      <h2 class="text-lg lg:text-xl">Make a timelapse without recording</h2>
      <p>
        You don't need to capture frames while you paint. Open <strong>Export</strong> in the
        player, frame your art on the map, and pick an <strong>Image</strong> (PNG or WebP) or an
        <strong>Animation</strong> (APNG or GIF). Choose your date range, playback length or speed,
        frame rate, and pixel scale to render straight in your browser.
      </p>
    </div>
  </section>

  <section class="container close-band">
    <h2 class="text-lg lg:text-xl">Watch on {host}</h2>
    <p class="close-copy">
      Tracking a team's templates and pixel progress instead of the public map?
      <a href="/alliances/">See how alliances use Caelestis</a> or
      <a href={DASHBOARD_PATH}>open the demo dashboard</a>.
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
