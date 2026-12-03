<script lang="ts">
  import OverlayDemo from '#lib/demo/OverlayDemo.svelte'
  import Seo from '#lib/Seo.svelte'
  import { DASHBOARD_PATH, DOCS_PATH, INSTALL_GUIDE, SITE_URL } from '#lib/site.js'
  import StoreBadges from '#lib/StoreBadges.svelte'
  import Story from '#lib/story/Story.svelte'

  const description =
    'Free, open-source Wplace extension. Style your overlay, spot wrong pixels zoomed out, dither to colours you own, and draft live with your alliance.'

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

<Seo title="Caelestis · Wplace overlay, dithering, and alliance drafts" {description} path="/" />
<svelte:head>
  {@html `<script type="application/ld+json">${structuredData}</script>`}
</svelte:head>

{#snippet hero()}
  <h1 class="text-hero lg:text-hero-lg">Stop squinting at your Wplace overlay</h1>
  <p>
    Style your overlay, spot wrong pixels zoomed all the way out, dither to the colours you own, and
    draft live with your alliance.
  </p>
  <StoreBadges />
  <p class="text-muted">
    Not on Chrome or Firefox? <a href={INSTALL_GUIDE}>Install the userscript.</a>
  </p>
{/snippet}

{#snippet styles()}
  <h2 class="text-xl">Dots, squares, corner triangles, or diamonds</h2>
  <p>
    Switch between Small pixel, Full pixel, and Corner presets, or push size up to 200% of a cell with
    rounding, rotation, offset, and opacity sliders. Add a contrast outline so overlay pixels stay
    clear, and sample template colours straight off the map with Wplace's own colour picker.
  </p>
{/snippet}

{#snippet markers()}
  <h2 class="text-xl">Spot a wrong pixel zoomed all the way out</h2>
  <p>
    Magenta crosshairs mark wrong-colour pixels and stay the same size on screen at every zoom, so
    griefers cannot hide. Mark only the work left for your selected colour, dim the other colours,
    and jump to the next unfinished pixel.
  </p>
{/snippet}

{#snippet alliance()}
  <h2 class="text-xl">Draft and claim live with your alliance</h2>
  <p>
    Share templates, draw claims, and see where other painters are viewing and what they have
    drafted live on an open-source alliance server. Run it with Docker or on Cloudflare, toggle
    presence, tile sharing, and activity reports separately, and check per-colour progress, painting
    pace, contributions, and timelapses on the web dashboard.
  </p>
  <a href={DASHBOARD_PATH}>Open the demo dashboard</a>
{/snippet}

{#snippet studio()}
  <h2 class="text-xl">Dither to the colours you own</h2>
  <p>
    Crop, scale, adjust levels and curves, and pick from several dithering algorithms against the
    Wplace palette in the template studio. Caelestis imports PNGs, Blue Marble exports, and .wplace
    files at their saved positions, and reads your Wplace personal and alliance templates.
  </p>
  <a href="{DOCS_PATH}use-caelestis/template-studio/">Read the template studio guide</a>
{/snippet}

<Story {hero} chapters={[styles, markers, alliance, studio]} />

<section
  class="mx-auto grid max-w-[90rem] gap-12 px-4 pt-24 sm:px-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,36rem)] lg:items-center"
>
  <div class="flex max-w-[30rem] flex-col gap-4">
    <h2 class="text-xl">Place a few pixels</h2>
    <p class="text-muted">Click or press Space to paint, right-click to erase, scroll to zoom, and drag to pan.</p>
  </div>
  <OverlayDemo />
</section>

<section class="mx-auto flex max-w-[90rem] flex-col items-start gap-6 px-4 pt-24 sm:px-8">
  <h2 class="text-xl">Install Caelestis before your charges refill</h2>
  <p class="max-w-[36rem]">
    Caelestis is a free, open-source community project with no ads, and Wplace does not make or
    endorse it.
  </p>
  <StoreBadges />
</section>
