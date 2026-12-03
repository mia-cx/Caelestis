<script lang="ts">
  import OverlayDemo from '#lib/demo/OverlayDemo.svelte'
  import Seo from '#lib/Seo.svelte'
  import { DASHBOARD_PATH, DOCS_PATH, INSTALL_GUIDE, SITE_URL, STORES } from '#lib/site.js'

  const description =
    'Put your pixel art on the Wplace map, find every missing or wrong pixel, and paint with your alliance. Free for Chrome and Firefox.'

  const features = [
    {
      title: 'Turn any image into Wplace colours',
      body: 'The template studio crops and scales your image, adjusts levels and curves, and dithers it to the Wplace palette. You can limit it to the colours you own, or import PNG images, Blue Marble exports and .wplace files.',
      links: [{ label: 'Read the template studio guide', href: `${DOCS_PATH}use-caelestis/template-studio/` }],
    },
    {
      title: 'Markers you can see from across the map',
      body: 'Mismatch markers keep the same size on screen at every zoom. Jump to the next unfinished pixel, or mark only the work left for the colour you hold.',
      links: [{ label: 'Read the painting guide', href: `${DOCS_PATH}use-caelestis/overlay-and-painting/` }],
    },
    {
      title: 'Paint with your alliance',
      body: "Connect to your alliance's Caelestis server to share templates, see each colour's progress, and draw claims around the areas you plan to paint. The dashboard shows progress, painting pace, contributions and timelapses outside Wplace.",
      links: [
        { label: 'Open the dashboard', href: DASHBOARD_PATH },
        { label: 'Run your own server', href: `${DOCS_PATH}run-a-server/` },
      ],
    },
  ]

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

<section class="grid items-center gap-12 pt-8 pb-16 lg:grid-cols-[minmax(0,1fr)_minmax(0,36rem)] lg:pt-16">
  <div class="flex max-w-[40rem] flex-col gap-8">
    <h1 class="text-hero lg:text-hero-lg">A Wplace overlay that shows what's left to paint</h1>
    <p class="max-w-[36rem]">
      Put your pixel art on the Wplace map as a template. Caelestis marks every pixel that's
      missing or painted the wrong colour. Local templates work without an account or a server.
    </p>
    <div class="flex flex-wrap gap-4">
      <a class="action" href={STORES.chrome}>Add to Chrome</a>
      <a class="action" href={STORES.firefox}>Add to Firefox</a>
    </div>
    <p class="text-muted">
      On another browser? <a href={INSTALL_GUIDE}>Install the userscript</a>
    </p>
  </div>

  <OverlayDemo />
</section>

<section class="grid gap-12 py-16 md:grid-cols-3" aria-label="Features">
  {#each features as feature (feature.title)}
    <article class="flex flex-col gap-4">
      <h2 class="text-lg">{feature.title}</h2>
      <p class="text-muted">{feature.body}</p>
      <ul class="flex flex-col gap-2">
        {#each feature.links as link (link.href)}
          <li><a href={link.href}>{link.label}</a></li>
        {/each}
      </ul>
    </article>
  {/each}
</section>
