<script lang="ts">
  import card from '#lib/archive/card.png'
  import { archiveLink, parseView } from '#lib/archive/link.js'
  import Player, { type Moment } from '#lib/archive/Player.svelte'
  import Seo from '#lib/Seo.svelte'
  import { ARCHIVE_PATH, ARCHIVE_URL, SITE_URL } from '#lib/site.js'

  const description =
    'Replay the whole Wplace canvas up to a few minutes ago, with daily snapshots back to August 2025. Find when your art was griefed and export a clip. No extension.'

  const structuredData = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    name: 'Wplace timelapse',
    description,
    url: ARCHIVE_URL,
    applicationCategory: 'MultimediaApplication',
    operatingSystem: 'Any',
    browserRequirements: 'Requires WebGPU or WebGL2',
    isAccessibleForFree: true,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'EUR' },
    publisher: { '@type': 'Organization', name: 'Caelestis', url: `${SITE_URL}/` },
  }).replace(/</g, '\\u003c')

  let moment = $state<Moment>('years')
  let pasted = $state('')
  let wrong = $state(false)

  const rewind = (event: SubmitEvent) => {
    event.preventDefault()
    const view = parseView(pasted)
    wrong = !view
    if (view) location.assign(archiveLink(view))
  }

  /** Plays the grief in the player at the top, and takes the reader there. */
  const playGrief = () => {
    moment = 'grief'
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    document.getElementById('player')?.scrollIntoView({ behavior: still ? 'instant' : 'smooth', block: 'center' })
    document.querySelector<HTMLInputElement>('#player input[value="grief"]')?.focus({ preventScroll: true })
  }
</script>

<Seo
  title="Wplace timelapse: rewind the whole canvas · Caelestis"
  {description}
  path={ARCHIVE_PATH}
  image={card}
/>
<svelte:head>
  {@html `<script type="application/ld+json">${structuredData}</script>`}
</svelte:head>

<div class="mx-auto flex max-w-[90rem] flex-col gap-24 px-4 pt-6 sm:px-8 lg:gap-36 lg:pt-12">
  <section
    aria-labelledby="rewind"
    class="grid gap-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:items-center lg:gap-16"
  >
    <div class="flex flex-col items-start gap-6">
      <h1 id="rewind" class="text-hero lg:text-hero-lg">Rewind the whole Wplace canvas</h1>
      <p class="max-w-[36rem]">
        The Caelestis timelapse replays the whole Wplace canvas up to a few minutes ago, with daily
        snapshots reaching back to August 2025. Search a city or paste a Wplace link, scrub through
        time, and export a clip. It runs in your browser at archive.caelest.is, with no extension to
        install.
      </p>
      <a class="action" href={ARCHIVE_URL}>Open the timelapse</a>

      <form class="flex w-full max-w-[36rem] flex-col gap-2" action={ARCHIVE_URL} onsubmit={rewind}>
        <label for="spot">Paste a Wplace link or coordinates</label>
        <div class="flex flex-wrap gap-3">
          <input
            id="spot"
            class="field min-w-[12rem] flex-1"
            type="text"
            inputmode="url"
            autocomplete="off"
            spellcheck="false"
            placeholder="https://wplace.live/?lat=…"
            bind:value={pasted}
            oninput={() => (wrong = false)}
            aria-invalid={wrong}
            aria-describedby="spot-error"
          />
          <button class="pixel-button shrink-0" type="submit">Rewind this spot</button>
        </div>
        <!-- Holds its line empty, so the error never pushes the page down. -->
        <p id="spot-error" class="min-h-6 text-[var(--no)]" aria-live="polite">
          {#if wrong}Paste a link from Wplace, or coordinates such as 35.68, 139.77.{/if}
        </p>
      </form>
    </div>

    <Player id="player" bind:moment />
  </section>

  <div class="grid gap-24 lg:grid-cols-2 lg:gap-x-16 lg:gap-y-24">
    <section aria-labelledby="grief" class="flex flex-col items-start gap-6">
      <h2 id="grief" class="text-lg lg:text-xl">Find the minute your art was griefed</h2>
      <p class="max-w-[36rem]">
        On 16 December 2026 a flag in central Tokyo was whole at 14:07 UTC. By 14:15 someone had
        scribbled over it, and by 14:27 its top half was white again. Step back to the minute
        before a grief to see what was there, then play the timelapse backwards or faster to follow
        what happened next.
      </p>
      <button class="pixel-button" type="button" onclick={playGrief}>
        Play this grief
      </button>
    </section>

    <section aria-labelledby="busiest" class="flex flex-col items-start gap-6">
      <h2 id="busiest" class="text-lg lg:text-xl">See where the canvas is busiest</h2>
      <p class="max-w-[36rem]">
        Switch the map to Activity to see where the canvas changes most, or to Contested to find
        pixels painted over again and again. Each counts the last 24 hours, 7 days, 30 days, or all
        of it.
      </p>
    </section>

    <section aria-labelledby="clip" class="flex flex-col items-start gap-6">
      <h2 id="clip" class="text-lg lg:text-xl">Take a clip with you</h2>
      <p class="max-w-[36rem]">
        Draw a box around your art and export it as a PNG or WebP image, or as an APNG or GIF
        animation of any stretch of time, with the time stamped in the corner if you like.
        Right-click or long-press the map to copy a link to that spot, or to open it in Wplace.
      </p>
    </section>

    <section aria-labelledby="before" class="flex flex-col items-start gap-6">
      <h2 id="before" class="text-lg lg:text-xl">Before the archive started watching</h2>
      <p class="max-w-[36rem]">
        Caelestis has recorded the canvas itself since December 2026. For earlier months, the
        timelapse plays daily snapshots back to August 2025 from
        <a href="https://wplace.eralyon.net">Wplace Daily Archives</a>, which Hugi-R collects and
        shares. Turn on Historic daily snapshots in the Layers menu, or open a link to an older
        moment, to see them.
      </p>
    </section>
  </div>

  <section aria-labelledby="install" class="flex flex-col items-center gap-6 text-center">
    <img
      src="/logo.png"
      alt=""
      width="104"
      height="128"
      class="[image-rendering:pixelated]"
      loading="lazy"
    />
    <h2 id="install" class="text-lg lg:text-xl">Nothing to install</h2>
    <p class="max-w-[36rem]">
      The timelapse is a web page, free to use without an account. It plays in browsers with WebGPU
      or WebGL2, phones included.
    </p>
    <a class="action" href={ARCHIVE_URL}>Open the timelapse</a>
    <p class="text-muted">
      Painting with your alliance? <a href="/">See what the Caelestis extension does.</a>
    </p>
  </section>
</div>

<style>
  /* A text field in the site's pixel chrome: an ink frame around a shaded well. */
  .field {
    min-height: 2.75rem;
    padding-inline: 0.75rem;
    border: 2px solid var(--ink);
    background: var(--well);
    box-shadow: inset 2px 2px 0 var(--well-shade);
    color: var(--text);
  }

  .field::placeholder {
    color: var(--muted);
  }

  .field[aria-invalid='true'] {
    border-color: var(--no);
  }
</style>
