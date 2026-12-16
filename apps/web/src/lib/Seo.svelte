<script lang="ts">
  import { SITE_NAME, SITE_URL } from '#lib/site.js'
  // Imported, so the shared URL changes with the card and link previews never keep an old one.
  // static/ still serves it at /social.png for previews that kept that URL.
  import card from '../../static/social.png'

  /** One page's search and share metadata. `path` is the page's own canonical path. */
  let {
    title,
    description,
    path,
    image: customImage,
    imageAlt,
  }: {
    title: string
    description: string
    path: string
    image?: string
    imageAlt?: string
  } = $props()

  const url = $derived(`${SITE_URL}${path}`)
  const image = $derived(`${SITE_URL}${customImage ?? card}`)
</script>

<svelte:head>
  <title>{title}</title>
  <meta name="description" content={description} />
  <link rel="canonical" href={url} />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content={SITE_NAME} />
  <meta property="og:title" content={title} />
  <meta property="og:description" content={description} />
  <meta property="og:url" content={url} />
  <meta property="og:image" content={image} />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  {#if imageAlt}
    <meta property="og:image:alt" content={imageAlt} />
    <meta name="twitter:image:alt" content={imageAlt} />
  {/if}
  <meta name="twitter:card" content="summary_large_image" />
</svelte:head>
