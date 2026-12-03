<script lang="ts">
  import OverlayDemo from '#lib/demo/OverlayDemo.svelte'
  import Seo from '#lib/Seo.svelte'
  import { DASHBOARD_PATH, DOCS_PATH, INSTALL_GUIDE, SITE_URL } from '#lib/site.js'
  import StoreBadges from '#lib/StoreBadges.svelte'
  import Story from '#lib/story/Story.svelte'

  const description =
    'Pixel styles your way, mismatch markers you can see from across the map, and live alliance painting. A free Wplace overlay for Chrome and Firefox.'

  const structuredData = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'Caelestis',
    description,
    url: `${SITE_URL}/`,
    applicationCategory: 'BrowserApplication',
    operatingSystem: 'Chrome, Firefox',
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'EUR' },
  }).replace(/</g, '\\u003c')
</script>

<Seo title="Caelestis · Wplace overlay for Chrome and Firefox" {description} path="/" />
<svelte:head>
  {@html `<script type="application/ld+json">${structuredData}</script>`}
</svelte:head>

{#snippet hero()}
  <h1 class="text-hero lg:text-hero-lg">Your template, your rules</h1>
  <p>
    Shape every overlay pixel, spot every wrong one from across the map, and paint with your
    alliance live.
  </p>
  <StoreBadges />
  <p class="text-muted">
    On another browser? <a href={INSTALL_GUIDE}>Install the userscript</a>
  </p>
{/snippet}

{#snippet styles()}
  <h2 class="text-xl">Dots, squares or corners</h2>
  <p>
    Pick how the overlay draws each pixel, then tune its size, rounding, rotation and opacity until
    the paint underneath stays readable.
  </p>
{/snippet}

{#snippet markers()}
  <h2 class="text-xl">Markers that never shrink</h2>
  <p>
    Mismatch markers keep their size at every zoom. Zoom all the way out and every wrong pixel still
    has a magenta crosshair on it.
  </p>
{/snippet}

{#snippet alliance()}
  <h2 class="text-xl">Paint as one alliance</h2>
  <p>
    Connect to your alliance's server to share templates, see who is painting where, and claim the
    area you'll take.
  </p>
  <a href={DASHBOARD_PATH}>Open the demo dashboard</a>
{/snippet}

{#snippet studio()}
  <h2 class="text-xl">Any image, Wplace colours</h2>
  <p>
    The template studio crops, scales and dithers your image to the Wplace palette, and can stick to
    the colours you own.
  </p>
  <a href="{DOCS_PATH}use-caelestis/template-studio/">Read the template studio guide</a>
{/snippet}

<Story {hero} chapters={[styles, markers, alliance, studio]} />

<section class="mx-auto grid max-w-[90rem] gap-12 px-4 pt-24 sm:px-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,36rem)] lg:items-center">
  <div class="flex max-w-[30rem] flex-col gap-4">
    <h2 class="text-xl">Try it</h2>
    <p class="text-muted">Click or press Space to paint, right-click to erase, scroll to zoom, drag to pan.</p>
  </div>
  <OverlayDemo />
</section>

<section class="mx-auto flex max-w-[90rem] flex-col items-start gap-6 px-4 pt-24 sm:px-8">
  <h2 class="text-xl">Put it on your map</h2>
  <p class="max-w-[36rem]">Free, open source, no ads.</p>
  <StoreBadges />
</section>
