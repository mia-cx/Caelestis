<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { Sentence, slot } from '@caelestis/ui/sentence'
  import Seo from '#lib/Seo.svelte'
  import { ARCHIVE_PATH, ARCHIVE_URL, DASHBOARD_PATH, DOCS_PATH, SITE_URL } from '#lib/site.js'
  import kyoto from './kyoto.png'

  // The share card is the archive's render of this opening view. The loop runs to the end of the
  // Eralyon history, one frame a day, so it plays about thirteen days a second.
  const kyotoReplay = 'lat=35.0116&lng=135.7681&zoom=12&t=2025-08-28T23:00Z&end=2026-05-19T23:00Z&duration=20s'

  const title = $derived(m.archive_seo_title())
  const description = $derived(m.archive_seo_description())

  const structuredData = $derived(JSON.stringify([
    {
      '@context': 'https://schema.org',
      '@type': 'WebApplication',
      name: 'Wplace Museum',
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
          name: 'Wplace Museum',
          item: `${SITE_URL}${ARCHIVE_PATH}`,
        },
      ],
    },
  ]).replace(/</g, '\\u003c'))
</script>

<Seo
  {title}
  {description}
  path={ARCHIVE_PATH}
  image={kyoto}
  imageAlt={m.archive_image_alt()}
/>

<svelte:head>
  <link rel="preconnect" href={ARCHIVE_URL} />
  <link rel="preconnect" href="https://cdn.wplace.museum" crossorigin="anonymous" />
  {@html `<script type="application/ld+json">${structuredData}</script>`}
</svelte:head>

<div class="archive-page">
  <section class="container mx-auto px-4 sm:px-8 hero-band">
    <div class="hero-head">
      <div class="hero-copy">
        <h1 class="text-hero lg:text-hero-lg">{m.archive_hero_title()}</h1>
        <p class="lede">
          {m.archive_hero_body()}
        </p>
      </div>
      <div class="hero-actions">
        <a class="pixel-button pixel-button-primary" href={ARCHIVE_URL} target="_blank" rel="noopener">
          {m.archive_visit()}
        </a>
      </div>
    </div>

    <div class="player-shell">
      <div class="player-frame">
        <iframe
          src={`${ARCHIVE_URL}embed?${kyotoReplay}`}
          title={m.archive_player_title()}
          loading="eager"
          class="player-iframe"
        ></iframe>
      </div>
      <p class="player-note">
        <a href={`${ARCHIVE_URL}?${kyotoReplay}`} target="_blank" rel="noopener">{m.archive_open_kyoto()}</a>
      </p>
    </div>
  </section>

  <section class="container mx-auto px-4 sm:px-8 tasks-band" aria-label={m.archive_tasks()}>
    <div class="task-col">
      <h2 class="text-lg lg:text-xl">{m.archive_find_title()}</h2>
      {#snippet archive()}<a href="https://wplace.eralyon.net/">Wplace Daily Archives</a>{/snippet}
      {#snippet layers()}<strong>{m.archive_layers()}</strong>{/snippet}
      <p>
        <Sentence text={m.archive_find_body({ archive: slot('archive'), layers: slot('layers') })} elements={{ archive, layers }} />
      </p>
    </div>

    <div class="task-col">
      <h2 class="text-lg lg:text-xl">{m.archive_gif_title()}</h2>
      {#snippet share()}<strong>{m.archive_share_or_download()}</strong>{/snippet}
      {#snippet download()}<strong>{m.archive_download()}</strong>{/snippet}
      {#snippet animation()}<strong>{m.archive_animation()}</strong>{/snippet}
      {#snippet gif()}<strong>GIF</strong>{/snippet}
      {#snippet length()}<strong>{m.archive_length()}</strong>{/snippet}
      {#snippet downloadGif()}<strong>{m.archive_download_gif()}</strong>{/snippet}
      <p>
        <Sentence text={m.archive_gif_box({ share: slot('share') })} elements={{ share }} />
        <Sentence text={m.archive_gif_format({ download: slot('download'), animation: slot('animation'), gif: slot('gif') })} elements={{ download, animation, gif }} />
        <Sentence text={m.archive_gif_length({ length: slot('length'), download: slot('download') })} elements={{ length, download: downloadGif }} />
      </p>
    </div>
  </section>

  <section class="container mx-auto px-4 sm:px-8 close-band">
    <h2 class="text-lg lg:text-xl">{m.archive_free_title()}</h2>
    {#snippet templates()}<a href="/alliances/">{m.archive_free_templates_link()}</a>{/snippet}
    {#snippet demo()}<a href={DASHBOARD_PATH}>{m.archive_free_demo_link()}</a>{/snippet}
    <p class="close-copy">
      <Sentence text={m.archive_free_body({ templates: slot('templates'), demo: slot('demo') })} elements={{ templates, demo }} />
    </p>
    <div class="close-actions">
      <a class="pixel-button pixel-button-primary" href={ARCHIVE_URL} target="_blank" rel="noopener">
        {m.archive_visit()}
      </a>
      <a class="secondary-link" href={`${ARCHIVE_URL}about`}>{m.archive_about_museum()}</a>
      <a class="secondary-link" href="/">{m.archive_get_extension()}</a>
      <a class="secondary-link" href={DOCS_PATH}>{m.archive_read_docs()}</a>
    </div>
  </section>
</div>

<style>
  .archive-page {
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
    border-color: var(--accent);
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
