<script lang="ts">
  import { discordComponentEmbed, discordEmbedScript } from '@caelestis/social/discord'
  import Seo from '#lib/Seo.svelte'
  import { ARCHIVE_PATH, DASHBOARD_PATH, DOCS_PATH, INSTALL_GUIDE, SITE_URL } from '#lib/site.js'
  import StoreBadges from '#lib/StoreBadges.svelte'
  import { attachDeck } from '#lib/story/deck.js'
  import SlideNav from '#lib/story/SlideNav.svelte'
  import Story from '#lib/story/Story.svelte'
  import card from '../../static/social.png'

  const title = 'Caelestis · Wplace overlay, dithering, and alliance drafts'
  const description =
    'Free, open-source Wplace extension. Style your overlay, spot wrong pixels zoomed out, build templates where you will paint them, and draft live with your alliance.'
  const url = `${SITE_URL}/`
  const discordEmbed = discordComponentEmbed(
    {
      title,
      description,
      url,
      image: `${SITE_URL}${card}`,
      imageAlt: 'Caelestis — Stop squinting at your Wplace overlay. A pixel moon and stars.',
    },
    'Open Caelestis',
  )

  const structuredData = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'Caelestis',
    description,
    url,
    applicationCategory: 'BrowserApplication',
    operatingSystem: 'Chrome, Firefox',
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'EUR' },
  }).replace(/</g, '\\u003c')


  $effect(() => attachDeck(window))
</script>

<Seo {title} {description} path="/" />
<svelte:head>
  {@html discordEmbedScript(discordEmbed)}
  {@html `<script type="application/ld+json">${structuredData}</script>`}
</svelte:head>

{#snippet hero()}
  <h1 class="text-hero lg:text-hero-lg">Stop squinting at your Wplace overlay</h1>
  <p class="max-w-[40rem]">
    Style your overlay, spot wrong pixels zoomed all the way out, build templates where you'll paint
    them, and draft live with your alliance.
  </p>
  <StoreBadges />
  <p class="text-muted">
    Not on Chrome or Firefox? <a href={INSTALL_GUIDE}>Install the userscript.</a>
  </p>
  <SlideNav next={{ href: '#sky', label: 'Try it out' }} />
{/snippet}

{#snippet markers()}
  <h2 class="text-lg lg:text-xl">Spot a wrong pixel zoomed all the way out</h2>
  <p>
    Magenta crosshairs mark wrong-colour pixels and stay the same size on screen at every zoom, so
    griefers cannot hide. Mark only the work left for your selected colour, dim the other colours,
    and jump to the next unfinished pixel.
  </p>
  <p class="text-muted">Drag to look around, scroll to zoom, and click to paint the stars.</p>
  <SlideNav
    previous={{ href: '#moon', label: 'Back to your moon' }}
    next={{ href: '#friends', label: 'Watch your friends paint' }}
  />
{/snippet}

{#snippet friends()}
  <h2 class="text-lg lg:text-xl">See where your friends are painting</h2>
  <p>
    Share templates, draw claims, and see where other painters are viewing and what they have
    drafted live on an open-source alliance server. Run it with Docker or on Cloudflare, toggle
    presence, tile sharing, and activity reports separately, and check per-colour progress, painting
    pace, contributions, and timelapses on the web dashboard.
  </p>
  <p class="text-muted">Drag and scroll to look around the map for other painters.</p>
  <a href={DASHBOARD_PATH}>Open the demo dashboard</a>
  <SlideNav
    previous={{ href: '#sky', label: 'Back to the sky' }}
    next={{ href: '#studio', label: 'Turn a picture into pixels' }}
  />
{/snippet}

{#snippet studio()}
  <h2 class="text-lg lg:text-xl">Build your template where you'll paint it</h2>
  <p>
    Crop, scale, adjust levels and curves, and pick from several dithering algorithms against the
    Wplace palette in the template studio. Caelestis imports PNGs, Blue Marble exports, and .wplace
    files at their saved positions, and reads your Wplace personal and alliance templates.
  </p>
  <p class="text-muted">
    Drag the map to look around and the planet to place it, pull a corner to resize it, and change how it dithers in the studio.
  </p>
  <a href="{DOCS_PATH}use-caelestis/template-studio/">Read the template studio guide</a>
  <SlideNav
    previous={{ href: '#friends', label: 'Back to your friends' }}
    next={{ href: '#install', label: 'Get Caelestis' }}
  />
{/snippet}

<Story
  {hero}
  chapters={[
    { id: 'sky', content: markers },
    { id: 'friends', content: friends },
    { id: 'studio', content: studio },
  ]}
/>

<section
  id="install"
  data-slide
  class="mx-auto flex min-h-dvh max-w-[90rem] flex-col items-start justify-center gap-6 px-4 sm:px-8"
>
  <h2 class="text-xl">Install Caelestis before your charges refill</h2>
  <p class="max-w-[36rem]">
    Caelestis is a free, open-source community project with no ads, and Wplace does not make or
    endorse it.
  </p>
  <StoreBadges />
  <p class="max-w-[36rem] text-muted">
    Wondering about your Wplace account? <a href="/safe/">Read whether Caelestis is safe to use.</a>
    Using another overlay? <a href="/compare/">See how Wplace overlays compare.</a>
    Want to rewind Wplace or make a timelapse? <a href={ARCHIVE_PATH}>Open the Wplace archive.</a>
  </p>
  <SlideNav previous={{ href: '#moon', label: 'Back to the start' }} />
</section>
