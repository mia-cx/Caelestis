<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { Sentence, slot } from '@caelestis/ui/sentence'
  import { PixelStyles } from '@caelestis/ui/styles'
  import Divider from '../../lib/Divider.svelte'
  import MapCredits from '../../lib/MapCredits.svelte'
  import MuseumLinks from '../../lib/MuseumLinks.svelte'
  import { HISTORY_CREDIT as history } from '../../lib/startup.ts'
  import '../../lib/tokens.css'
  import { onMount } from 'svelte'
  import { followBrowserLanguage } from '../../lib/locale.svelte.ts'
  import hall from './dusk-hall.webp'
  import terrace from './dusk-terrace.webp'
  import garden from './dusk-garden.webp'
  import wplace from './wplace.webp'
  import museum from './museum.webp'
  import august from './kyoto-august.webp'
  import april from './kyoto-april.webp'

  onMount(followBrowserLanguage)

  // Open the same two dates on the map, centred on the changing artwork.
  const comparison =
    '/?lat=35.02172&lng=135.74424&zoom=13&t=2026-04-01T20:00Z&compare=2025-08-10T05:00Z'
  let split = $state(48)
</script>

<svelte:head>
  <link rel="preload" as="image" href={hall} fetchpriority="high" />
  <link rel="preload" as="image" href={terrace} fetchpriority="high" />
  <link rel="preload" as="image" href={garden} fetchpriority="high" />
</svelte:head>

<PixelStyles />

<main data-sveltekit-reload>
  <header>
    <div class="layer sky"></div>
    <div class="layer clouds"></div>
    <div class="layer city"></div>
    <div class="layer terrace"></div>
    <div class="layer hall"></div>
    <div class="layer garden"></div>
    <div class="welcome">
      <h1>
        <span>Wplace.Museum</span>
        <img src={wplace} width="206" height="54" alt="" />
        <img src={museum} width="198" height="54" alt="" />
      </h1>
      <a class="open caelestis-bevel" href="/">
        {m.archive_visit()}
        <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M3 11h14V9h-2V7h-2V5h3v2h2v2h2v2h2v3h-2v2h-2v2h-2v2h-3v-2h2v-2h2v-2H3z" />
        </svg>
      </a>
    </div>
    <a class="down" href="#kyoto" aria-label={m.museum_about_see_kyoto()}>
      <svg width="32" height="28" viewBox="0 0 16 14" fill="currentColor" aria-hidden="true">
        <path d="M1 0h3v2h2v2h4V2h2V0h3v3h-2v2h-2v2H5V5H3V3H1z" />
        <path d="M1 7h3v2h2v2h4V9h2V7h3v3h-2v2h-2v2H5v-2H3v-2H1z" />
      </svg>
    </a>
  </header>

  <div class="gallery" id="kyoto">
    <figure>
      <div class="compare" style:--split={split + '%'}>
        <img class="before" src={august} alt={m.museum_about_before_alt()}
          width="760" height="400" loading="lazy" fetchpriority="low" />
        <img class="after" src={april} alt={m.museum_about_after_alt()}
          width="760" height="400" loading="lazy" fetchpriority="low" />
        <Divider whole {split} label={m.museum_about_compare_label()} onChange={(value) => (split = value)} />
      </div>
      <figcaption>
        <time datetime="2025-08">{m.museum_about_august()}</time>
        <time datetime="2026-04">{m.museum_about_april()}</time>
        <a class="map-link" href={comparison}>
          {m.museum_about_compare_map()}
          <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path d="M3 10h14m-6-6 6 6-6 6" />
          </svg>
        </a>
        <p class="map-credit"><MapCredits street /></p>
      </figcaption>
    </figure>
  </div>

  <section>
    <h2>{m.museum_about_recording_title()}</h2>
    <p>{m.museum_about_recording_body()}</p>
    <h2>{m.museum_about_coverage_title()}</h2>
    <p>{m.museum_about_coverage_body()}</p>
    <h2>{m.museum_about_find_title()}</h2>
    {#snippet map()}<a href="/">{m.museum_about_open_map()}</a>{/snippet}
    <p><Sentence text={m.museum_about_find_body({ map: slot('map') })} elements={{ map }} /></p>
    <h2>{m.museum_about_timelapse_title()}</h2>
    <p>{m.museum_about_timelapse_body()}</p>
    <h2>{m.museum_about_cost_title()}</h2>
    <p>{m.museum_about_domain()}</p>
    {#snippet pricing()}<a href="https://developers.cloudflare.com/r2/pricing/">{m.museum_about_pricing()}</a>{/snippet}
    <p><Sentence text={m.museum_about_storage({ pricing: slot('pricing') })} elements={{ pricing }} /></p>
    <p>{m.museum_about_support()}</p>
    <MuseumLinks />
  </section>

  <footer>
    {#snippet wplaceLink()}<a href="https://wplace.live/">Wplace</a>{/snippet}
    {#snippet eralyon()}<a href={history.url}>Eralyon</a>{/snippet}
    {#snippet eralyonMaintainer()}<a href={history.maintainerUrl}>{history.maintainer}</a>{/snippet}
    {#snippet samuel()}<a href="https://github.com/samuelscheit/wplace-archive">Samuel Scheit</a>{/snippet}
    {#snippet snowpity()}<a href="https://archive.snowpity.lol/">Snowpity</a>{/snippet}
    {#snippet murolem()}<a href="https://github.com/murolem/wplace-archives">murolem</a>{/snippet}
    {#snippet compact()}<a href="https://github.com/bczhc/wplace-diffs">{m.museum_credits_compact()}</a>{/snippet}
    <p class="credits">
      <Sentence
        text={m.museum_credits({
          wplace: slot('wplace'),
          eralyon: slot('eralyon'),
          eralyonMaintainer: slot('eralyonMaintainer'),
          samuel: slot('samuel'),
          snowpity: slot('snowpity'),
          murolem: slot('murolem'),
          compact: slot('compact'),
        })}
        elements={{ wplace: wplaceLink, eralyon, eralyonMaintainer, samuel, snowpity, murolem, compact }}
      />
    </p>
  </footer>
</main>

<style>
  :global(body) {
    margin: 0;
    background: light-dark(#fffabc, #333941);
    color: light-dark(#333941, #fffabc);
    font-family: var(--font);
  }

  h1, p, figure {
    margin: 0;
  }

  header {
    position: relative;
    isolation: isolate;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    align-items: center;
    height: max(100svh, 37.5vw, 36rem);
    background: #4d31b8;
    color: #fffabc;
    view-timeline-name: --entrance;
  }

  img { image-rendering: pixelated; }

  .layer {
    z-index: -1;
    inset: auto 0 0;
    /* The top 140 rows of sky leave room for the stacked wordmark on phones. */
    height: calc(100% * 500 / 360);
    transform-origin: center 28%;
    image-rendering: pixelated;
  }

  .layer::after { inset: 0; }

  .layer, .layer::after {
    position: absolute;
    background-position: center bottom;
    background-size: cover;
    background-repeat: no-repeat;
  }

  .sky {
    --depth: 85;
    background-image: url('./dusk-sky.webp');
    --night: url('./night-sky.webp');
  }

  .clouds {
    --depth: 47;
    background-image: url('./dusk-clouds.webp');
    --night: url('./night-clouds.webp');
  }

  .city {
    --depth: 24;
    background-image: url('./dusk-city.webp');
    --night: url('./night-city.webp');
  }

  .hall, .welcome { --depth: 9; }

  .welcome {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 100%;
    transform-origin: center top;
  }

  .terrace {
    --depth: 4;
    background-image: url('./dusk-terrace.webp');
    --night: url('./night-terrace.webp');
  }

  .hall {
    background-image: url('./dusk-hall.webp');
    --night: url('./night-hall.webp');
  }

  .garden {
    --depth: 0;
    background-image: url('./dusk-garden.webp');
    --night: url('./night-garden.webp');
  }

  @keyframes nightfall {
    from { opacity: 0; }
    to { opacity: 1; }
  }

  /* Move the vanishing point with the viewport as the header scrolls out. */
  @keyframes parallax {
    from { perspective-origin: center top; }
    to { perspective-origin: center bottom; }
  }

  @media (prefers-reduced-motion: no-preference) {
    @supports (animation-timeline: view()) and (animation-range: exit-crossing) {
      header {
        --perspective: 100;
        perspective: calc(var(--perspective) * 1px);
        animation: parallax linear both;
        animation-timeline: --entrance;
        /* Start when the top leaves, even on screens shorter than the scene. */
        animation-range: exit-crossing;
      }

      /* Keep each layer flat and cancel perspective shrink. Paint the hall
         over the faster path so the paving slides underneath the steps. */
      .layer, .welcome {
        transform: translateZ(calc(-1px * var(--depth))) scale(calc(1 + var(--depth) / var(--perspective)));
      }

      .layer::after {
        content: '';
        background-image: var(--night);
        animation: nightfall linear both;
        animation-timeline: --entrance;
        animation-range: exit-crossing 0% exit-crossing 55%;
      }
    }
  }

  h1 {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    width: min(81%, 105svh);
    margin-block: max(3rem, 8svh) max(1.25rem, 3svh);
  }

  h1 span {
    position: absolute;
    width: 1px;
    height: 1px;
    clip-path: inset(50%);
    overflow: hidden;
  }

  h1 img {
    width: 49%;
    height: auto;
  }

  h1 img:first-of-type { width: 51%; }

  .down {
    position: absolute;
    bottom: 1.5%;
    display: grid;
    place-items: center;
    width: 4rem;
    height: 3.5rem;
    filter: drop-shadow(0 3px #000000) drop-shadow(0 -2px #000000);
  }

  header a:focus-visible { outline-color: #fff; }

  a {
    color: inherit;
    text-underline-offset: 0.22em;
  }

  a:hover { text-decoration-thickness: 2px; }

  a:focus-visible {
    outline: 3px solid var(--accent);
    outline-offset: 4px;
  }

  .open, .map-link {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 1rem;
    min-height: 44px;
    font-size: 1.5rem;
    text-decoration: none;
  }

  .open {
    --caelestis-bevel-size: 4rem;
    --caelestis-pixel-button: #28509e;
    --caelestis-pixel-button-light: #4093e4;
    --caelestis-pixel-button-shade: #333941;
    --caelestis-pixel-ink: #000000;
    filter: drop-shadow(0 5px #4a4284);
    padding: 0.25rem 1.75rem;
    min-height: var(--caelestis-bevel-size);
    color: #fff;
  }

  .map-link:hover {
    text-decoration: underline;
  }

  .gallery {
    overflow: clip;
    --gold: #f9dd3b;
    --trim: #95682a;
    --accent: var(--gold);
    --frame: clamp(14px, 2.5vw, 32px);
    padding-block: clamp(3rem, 8svh, 6rem) clamp(2rem, 6svh, 5rem);
    color: #fffabc;
    background:
      repeating-linear-gradient(45deg, transparent 0 28px, #3c3c3c 28px 30px),
      repeating-linear-gradient(-45deg, transparent 0 28px, #3c3c3c 28px 30px),
      #333941;
    border-block: 4px solid #000000;
    box-shadow: inset 0 5px var(--trim), inset 0 8px var(--gold), inset 0 18px #000000,
      inset 0 -5px var(--trim), inset 0 -8px var(--gold), inset 0 -18px #000000;
  }

  figure {
    position: relative;
    width: min(76%, 126svh, 76rem);
    margin-inline: auto;
  }

  figure::before, figure::after {
    content: '';
    position: absolute;
    top: 40%;
    width: min(19vw, 18rem);
    aspect-ratio: 1;
    background: url('./sconce.webp') center / 25% auto no-repeat;
    image-rendering: pixelated;
    pointer-events: none;
  }

  figure::before { left: -6vw; transform: translate(-50%, -50%); }
  figure::after { right: -6vw; transform: translate(50%, -50%); }

  .compare {
    position: relative;
    aspect-ratio: 760 / 400;
    border: var(--frame) solid transparent;
    border-image: url('./gilt.webp') 14 round;
    background: #000000;
    image-rendering: pixelated;
    box-shadow: 0 10px 0 #000000;
  }

  .compare img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .before { clip-path: inset(0 calc(100% - var(--split)) 0 0); }
  .after { clip-path: inset(0 0 0 var(--split)); }

  figcaption {
    margin-top: 1.5rem;
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    font-size: 1.125rem;
    line-height: 1.5;
  }

  time:last-of-type { grid-column: -2; justify-self: end; }

  .map-credit {
    --text: var(--gold);
    grid-column: 1 / -1;
    text-align: center;
    font-size: 1rem;
    text-wrap: balance;
  }

  .map-link {
    grid-area: 1 / 2;
    padding: 0.25rem 1.25rem;
    font-size: 1.125rem;
    color: #000000;
    background: var(--gold);
    border: 3px solid #000000;
    box-shadow: inset 0 3px #fffabc, inset 0 -4px #95682a, 0 4px #000000;
  }

  section, footer {
    width: min(86%, 48rem);
    margin-inline: auto;
    font-size: 1.125rem;
    line-height: 1.65;
    text-wrap: pretty;
  }

  section { padding-block: clamp(3rem, 8svh, 6rem); }

  h2 {
    margin: 0 0 0.75rem;
    color: light-dark(#600018, #f9dd3b);
    font-size: clamp(1.5rem, 3.25vw, 2.25rem);
    line-height: 1.2;
    font-weight: normal;
    text-wrap: balance;
  }

  p + h2 { margin-top: 2.5rem; }
  p + p { margin-top: 1rem; }

  footer {
    border-top: 3px double light-dark(#d18051, #9c846b);
    padding-block: 2rem 4rem;
    color: light-dark(#684634, #d2d2d2);
    font-size: 1rem;
  }

  .credits a { white-space: nowrap; }

  :global([data-caelestis-style='classic']) .open {
    background: #28509e;
    border-radius: var(--radius);
  }

  @media (max-aspect-ratio: 4/5) {
    header { height: clamp(42rem, 100svh, 218vw); }
    .layer { height: 100%; transform-origin: center top; }
    h1 {
      width: min(80%, 43svh);
      flex-direction: column;
      margin-block: max(3rem, 9svh) max(1.25rem, 4svh);
    }
    h1 img:first-of-type { width: 100%; }
    h1 img:last-of-type { width: 96%; }
  }

  @media (max-width: 54rem), (max-height: 46rem) {
    .open, .map-link { font-size: 1.125rem; }
    .open { --caelestis-bevel-size: 3rem; padding-inline: 1.25rem; }
  }

  @media (max-width: 62rem), (max-aspect-ratio: 11/10) {
    figure { width: 92%; }
    figure::before, figure::after { display: none; }
    figcaption { grid-template-columns: 1fr 1fr; gap: 1rem; }
    .map-link { grid-area: 2 / 1 / 3 / -1; justify-self: center; }
  }

  @media (max-width: 40rem) {
    .compare { aspect-ratio: 1 / 1.12; }
    time, .map-link { font-size: 1rem; }
    .map-link { padding-inline: 0.75rem; }
    .credits { font-size: 0.94rem; }
  }
</style>
