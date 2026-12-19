<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { discordComponentEmbed, discordEmbedScript } from '@caelestis/social/discord'
  import Seo from '#lib/Seo.svelte'
  import { ARCHIVE_PATH, DASHBOARD_PATH, DOCS_PATH, INSTALL_GUIDE, SITE_URL } from '#lib/site.js'
  import StoreBadges from '#lib/StoreBadges.svelte'
  import { attachDeck } from '#lib/story/deck.js'
  import SlideNav from '#lib/story/SlideNav.svelte'
  import Story from '#lib/story/Story.svelte'
  import card from '../../static/social.png'

  const title = $derived(m.home_seo_title())
  const description = $derived(m.home_seo_description())
  const url = `${SITE_URL}/`
  const discordEmbed = $derived(
    discordComponentEmbed(
      {
        title,
        description,
        url,
        image: `${SITE_URL}${card}`,
        imageAlt: m.home_card_alt(),
      },
      m.home_open(),
    ),
  )

  const structuredData = $derived(JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'Caelestis',
    description,
    url,
    applicationCategory: 'BrowserApplication',
    operatingSystem: 'Chrome, Firefox',
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'EUR' },
  }).replace(/</g, '\\u003c'))


  $effect(() => attachDeck(window))
</script>

<Seo {title} {description} path="/" />
<svelte:head>
  {@html discordEmbedScript(discordEmbed)}
  {@html `<script type="application/ld+json">${structuredData}</script>`}
</svelte:head>

{#snippet hero()}
  <h1 class="text-hero lg:text-hero-lg">{m.home_hero_title()}</h1>
  <p class="max-w-[40rem]">
    {m.home_hero_body()}
  </p>
  <StoreBadges />
  <p class="text-muted">
    {m.home_other_browsers()} <a href={INSTALL_GUIDE}>{m.home_install_userscript()}</a>
  </p>
  <SlideNav next={{ href: '#sky', label: m.home_try_it() }} />
{/snippet}

{#snippet markers()}
  <h2 class="text-lg lg:text-xl">{m.home_markers_title()}</h2>
  <p>
    {m.home_markers_body()}
  </p>
  <p class="text-muted">{m.home_markers_hint()}</p>
  <SlideNav
    previous={{ href: '#moon', label: m.home_back_moon() }}
    next={{ href: '#friends', label: m.home_next_friends() }}
  />
{/snippet}

{#snippet friends()}
  <h2 class="text-lg lg:text-xl">{m.home_friends_title()}</h2>
  <p>
    {m.home_friends_body()}
  </p>
  <p class="text-muted">{m.home_friends_hint()}</p>
  <a href={DASHBOARD_PATH}>{m.home_open_demo()}</a>
  <SlideNav
    previous={{ href: '#sky', label: m.home_back_sky() }}
    next={{ href: '#studio', label: m.home_next_studio() }}
  />
{/snippet}

{#snippet studio()}
  <h2 class="text-lg lg:text-xl">{m.home_studio_title()}</h2>
  <p>
    {m.home_studio_body()}
  </p>
  <p class="text-muted">
    {m.home_studio_hint()}
  </p>
  <a href="{DOCS_PATH}use-caelestis/template-studio/">{m.home_studio_guide()}</a>
  <SlideNav
    previous={{ href: '#friends', label: m.home_back_friends() }}
    next={{ href: '#install', label: m.home_next_install() }}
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
  class="container mx-auto flex min-h-dvh flex-col items-start justify-center gap-6 px-4 sm:px-8"
>
  <h2 class="text-xl">{m.home_install_title()}</h2>
  <p class="max-w-[36rem]">
    {m.home_install_body()}
  </p>
  <StoreBadges />
  <p class="max-w-[36rem] text-muted">
    {m.home_safety_question()} <a href="/safe/">{m.home_safety_link()}</a>
    {m.home_compare_question()} <a href="/compare/">{m.home_compare_link()}</a>
    {m.home_museum_question()} <a href={ARCHIVE_PATH}>{m.home_museum_link()}</a>
  </p>
  <SlideNav previous={{ href: '#moon', label: m.home_back_start() }} />
</section>
