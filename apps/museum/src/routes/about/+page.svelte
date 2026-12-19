<script lang="ts">
  import { PixelStyles } from '@caelestis/ui/styles'
  import Divider from '../../lib/Divider.svelte'
  import { HISTORY_CREDIT as history } from '../../lib/startup.ts'
  import '../../lib/tokens.css'
  import august from './kyoto-august.webp'
  import april from './kyoto-april.webp'

  // Open the same two dates on the map, centred on the changing artwork.
  const comparison =
    '/?lat=35.02172&lng=135.74424&zoom=13&t=2026-04-01T20:00Z&compare=2025-08-10T05:00Z&street=false'
  let split = $state(48)
</script>

<PixelStyles />

<main data-sveltekit-reload>
  <header>
    <h1>Wplace Museum</h1>
    <p>Find the pixel art you remember, even if it’s been painted over. Rewind the Wplace map, compare two dates or save a timelapse for free.</p>
    <a class="open caelestis-bevel" href="/">
      Visit the museum
      <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M3 11h14V9h-2V7h-2V5h3v2h2v2h2v2h2v3h-2v2h-2v2h-2v2h-3v-2h2v-2h2v-2H3z" />
      </svg>
    </a>
  </header>

  <figure>
    <div class="compare" style:--split={split + '%'}>
      <div class="frame before">
        <img src={august} alt="An orange fox and a framed bouquet on the Wplace canvas in Kyoto" width="760" height="400" fetchpriority="high" />
        <time datetime="2025-08"><span>August 2025</span></time>
      </div>
      <div class="frame after">
        <img src={april} alt="A pagoda now stands where the fox was, beside a river and a purple street grid" width="760" height="400" fetchpriority="high" />
        <time datetime="2026-04"><span>April 2026</span></time>
      </div>
      <Divider whole {split} label="Compare Kyoto in August 2025 and April 2026" onChange={(value) => (split = value)} />
    </div>

    <figcaption>
      <a class="map-link" href={comparison}>
        Compare Kyoto on the map
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <path d="M3 10h14m-6-6 6 6-6 6" />
        </svg>
      </a>
      <p class="credits">
        We record the <a href="https://wplace.live/">Wplace</a> canvas. Our collection also includes
        historical snapshots from <a href={history.url}>Eralyon</a> (<a href={history.maintainerUrl}>{history.maintainer}</a>),
        <a href="https://github.com/samuelscheit/wplace-archive">Samuel Scheit</a>,
        <a href="https://archive.snowpity.lol/">Snowpity</a> and
        <a href="https://github.com/murolem/wplace-archives">murolem</a>
        (via <a href="https://github.com/bczhc/wplace-diffs">bczhc’s compact archive</a>).
      </p>
    </figcaption>
  </figure>

  <section>
    <h2>How do I find my old Wplace art?</h2>
    <p><a href="/">Open the map</a> and paste a Wplace link into the search box, or search for your town.
      Drag the timeline back to when you painted. For older dates, open Layers and turn on the daily snapshots from Eralyon.</p>
    <h2>Can I make a timelapse if I didn’t record it?</h2>
    <p>Yes. Choose Share or download, draw a box around your art and open Download.
      Pick Animation, set the start and end dates and save a GIF. You don’t need an account or a browser extension.</p>
  </section>
</main>

<style>
  :global(body) {
    margin: 0;
    background: var(--background);
    color: var(--text);
    font-family: var(--font);
  }

  main {
    width: min(90%, 82.5rem);
    margin-inline: auto;
    padding-block: clamp(2rem, 5svh, 6rem) 2rem;
  }

  header {
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: center;
    gap: 1rem 3rem;
    margin-bottom: clamp(1.75rem, 4svh, 3.75rem);
  }

  h1, p, figure {
    margin: 0;
  }

  h1 {
    font-size: clamp(3rem, round(down, 7vw, 0.75rem), 6rem);
    font-weight: normal;
    line-height: 1;
  }

  header p {
    max-width: 46rem;
    font-size: 1.5rem;
    line-height: 1.4;
    text-wrap: balance;
  }

  a {
    color: inherit;
    text-underline-offset: 0.22em;
  }

  a:hover {
    color: var(--text);
  }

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
    --caelestis-pixel-button: var(--caelestis-primary);
    --caelestis-pixel-button-light: var(--caelestis-pixel-primary-light);
    --caelestis-pixel-button-shade: var(--caelestis-pixel-primary-shade);
    grid-area: 1 / 2;
    padding: 0.25rem 1.75rem;
    min-height: var(--caelestis-bevel-size);
    color: var(--caelestis-primary-content);
  }

  .map-link:hover {
    text-decoration: underline;
  }

  .compare {
    --ink: #141518;
    --inset: 1.25rem;
    position: relative;
    height: clamp(21rem, 58svh, 42rem);
    overflow: hidden;
    background: var(--ink);
    border-radius: var(--radius);
  }

  .frame, img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }

  img {
    image-rendering: pixelated;
    object-fit: cover;
  }

  .before {
    clip-path: inset(0 calc(100% - var(--split)) 0 0);
  }

  .after {
    clip-path: inset(0 0 0 var(--split));
  }

  time {
    position: absolute;
    top: var(--inset);
    container-type: inline-size;
    display: flex;
  }

  .before time { left: var(--inset); right: calc(100% - var(--split)); }
  .after time { right: var(--inset); left: var(--split); justify-content: flex-end; }

  time span {
    padding: 0.5rem 0.875rem;
    background: var(--ink);
    color: #fff;
    font-size: 1.5rem;
    border-radius: var(--radius);
  }

  /* Hide each date as its side becomes too narrow to show the whole label. */
  @container (width < 12rem) {
    time span { display: none; }
  }

  figcaption {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.5rem 1.5rem;
    justify-content: space-between;
    padding-top: 1.25rem;
  }

  .credits {
    color: var(--muted);
    font-size: 1rem;
    line-height: 1.5;
    text-wrap: pretty;
  }

  .credits a { white-space: nowrap; }

  section {
    max-width: 46rem;
    margin: 3rem auto;
    font-size: 1.125rem;
    line-height: 1.5;
  }

  h2 {
    margin: 2rem 0 0.5rem;
    font-size: 1.5rem;
    line-height: 1.2;
    font-weight: normal;
  }

  :global([data-caelestis-style='classic']) h1 {
    font-weight: 700;
    letter-spacing: -0.05em;
    font-size: min(5.5vw, 6rem);
  }

  :global([data-caelestis-style='classic']) .open {
    background: var(--text);
    color: var(--surface);
    border-radius: var(--radius);
  }

  @media (max-width: 54rem) {
    header {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
    }

    h1 { font-size: clamp(2rem, 12.5vw, 4.5rem); }
    :global([data-caelestis-style='classic']) h1 { font-size: min(10vw, 4rem); }
    header p, .open, .map-link { font-size: 1.125rem; }
    .open { --caelestis-bevel-size: 3rem; padding-inline: 1.25rem; }
    .compare { --inset: 0.75rem; height: clamp(16rem, 48svh, 100vw); }
    time span { font-size: 1rem; padding: 0.5rem; }
    @container (width >= 7.5rem) {
      time span { display: block; }
    }
    figcaption { padding-top: 0.75rem; }
    .credits { font-size: 0.875rem; }
  }
</style>
