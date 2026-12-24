<!--
  The timelapse for an iframe on another site: one view looping one span of time
  (src/lib/embed.ts), with a slim strip beneath it to play, pause, scrub and switch theme.
  The street map shows unless the link turns it off (`street=false`). Snapshots from the older
  history are credited for the whole loop when its span reaches into them.
  The view is fixed: the player draws behind an inert wrapper, so no pointer, touch, wheel or
  key reaches it, and a gesture over the map scrolls the host page instead. It plays while
  at least a quarter of it is on screen, unless the viewer paused it or asks for less motion.
-->
<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { onMount } from 'svelte'
  import { PixelStyles, SliderStyles } from '@caelestis/ui/styles'
  import { type Basemap, createBasemap } from '../../lib/basemap.ts'
  import { embedSpan } from '../../lib/embed.ts'
  import MapCredits from '../../lib/MapCredits.svelte'
  import { loopSpeed, parsePermalink } from '../../lib/permalink.ts'
  import { loadPlayer, type Player, startError, type View } from '../../lib/player.ts'
  import { showsHistory, sources, warmUp } from '../../lib/startup.ts'
  import { storedStyle, storedTheme, storeTheme, type Theme } from '../../lib/theme.ts'
  import Throbber from '../../lib/Throbber.svelte'
  import '../../lib/tokens.css'
  import { followBrowserLanguage } from '../../lib/locale.svelte.ts'

  /** The share of the embed on screen from which it plays. */
  const ON_SCREEN = 0.25
  /** Narrower than this, the time drops its year and zone. */
  const NARROW = 440
  /** Allow a little movement during a tap, in CSS pixels. */
  const TAP_SLOP = 6

  const link = parsePermalink(new URLSearchParams(location.search))

  let canvas: HTMLCanvasElement
  let player = $state<Player>()
  let basemap = $state.raw<Basemap>()
  let view = $state.raw<View>()
  let error = $state<string>()
  let systemDark = $state(true)
  let innerWidth = $state(0)
  let choice = $state(storedTheme())
  const theme: Theme = $derived(choice === 'auto' ? (systemDark ? 'night' : 'day') : choice)
  /** The style the app remembers; app.html set it on the root before the first paint. */
  const pixel = storedStyle() === 'pixel'
  /** Whether the player shows the embedded place and span yet. */
  let ready = $state(false)
  /** Keep the latest historical credit through the live part of a mixed loop. */
  let history = $state.raw<View['credit']>(null)
  /** Whether to play when on screen: until the viewer pauses, unless they ask for less motion. */
  let resume = !still()
  let onScreen = false

  const span = $derived(view?.span)
  const narrow = $derived(innerWidth < NARROW)

  onMount(followBrowserLanguage)
  onMount(() => {
    systemDark = matchMedia('(prefers-color-scheme: dark)').matches
    start().catch((reason) => (error = startError(reason)))
    const observer = new IntersectionObserver(([entry]) => showing(entry.intersectionRatio >= ON_SCREEN), {
      threshold: [0, ON_SCREEN],
    })
    observer.observe(document.documentElement)
    return () => observer.disconnect()
  })

  async function start() {
    const [loaded, warm] = await Promise.all([loadPlayer(), warmUp()])
    warm.prime(loaded)
    // A span reaching back before the archive began plays the older history too.
    const { place } = link
    const span = embedSpan(link)
    const archives = showsHistory(span?.start, warm.start)
    loaded.setTheme(theme, 0)
    loaded.setBar(false)
    if (link.street !== false) basemap = createBasemap({ theme, greyscale: false })
    if (place) loaded.flyTo(place.lat, place.lng, place.zoom, false)
    // Without a span or a moment, the last day published, its pace set once the player knows it.
    loaded.loopSpan(span?.start, span?.end)
    const speed = span?.speed ?? link.speed
    if (speed !== undefined) loaded.setSpeed(speed)
    // The other layers start as the player's own do.
    if (link.flash && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      loaded.setLayers(undefined, 'week', 1, false, 1, true)
    }
    loaded.setArchives(archives)
    loaded.onView(onView)
    player = loaded
    await loaded.start(canvas, ...sources(archives), (message) => (error = message))
  }

  function onView(next: View) {
    basemap?.follow(next)
    view = next
    if (next.credit) history = next.credit
    // The first view already shows the embedded place and span.
    if (ready || !next.span || !player) return
    ready = true
    if (!embedSpan(link) && link.speed === undefined) {
      player.setSpeed(loopSpeed(next.span[1] - next.span[0], link.duration))
    }
    if (onScreen && resume) player.setPlaying(true)
  }

  /** Plays as the embed comes on screen, if it should, and pauses as it leaves. */
  function showing(now: boolean) {
    if (now === onScreen) return
    onScreen = now
    if (!player || !ready) return
    if (!now) resume = !!view?.playing
    if (!now || resume) player.setPlaying(now)
  }

  function toggle() {
    if (!view?.span) return
    resume = !view.playing
    player?.setPlaying(resume)
  }

  // Browsers also fire click after a mouse drag that ends on the map.
  let press: PointerEvent | undefined
  function tap(event: MouseEvent) {
    if (press && Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) < TAP_SLOP) toggle()
    press = undefined
  }

  /** Switches between day and night, remembered as the app remembers its theme. */
  function flipTheme() {
    choice = theme === 'night' ? 'day' : 'night'
    storeTheme(choice)
  }

  $effect(() => {
    if (player && basemap) player.setBasemap(basemap.element)
  })

  $effect(() => {
    const scheme = matchMedia('(prefers-color-scheme: dark)')
    const follow = (event: MediaQueryListEvent) => (systemDark = event.matches)
    scheme.addEventListener('change', follow)
    return () => scheme.removeEventListener('change', follow)
  })

  // The page's tokens follow `color-scheme`: both looks under Auto, one when picked.
  $effect(() => {
    const root = document.documentElement
    if (choice === 'auto') delete root.dataset.theme
    else root.dataset.theme = choice
  })

  $effect(() => {
    player?.setTheme(theme, 0)
    basemap?.setLook({ theme, greyscale: false }, 0)
  })

  function still(): boolean {
    return matchMedia('(prefers-reduced-motion: reduce)').matches
  }

  /** `t` as `2026-12-10 14:30 UTC`, or `12-10 14:30` where narrow. */
  function timeText(t: number, short: boolean): string {
    const iso = new Date(t).toISOString()
    return short ? `${iso.slice(5, 10)} ${iso.slice(11, 16)}` : `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`
  }

  /** Space plays or pauses, except on a control, which has its own use for it. */
  function onKeydown(event: KeyboardEvent) {
    if (event.key !== ' ' || document.activeElement?.closest('button, a, input')) return
    event.preventDefault()
    toggle()
  }
</script>

<svelte:window bind:innerWidth onkeydown={onKeydown} />

<!-- @caelestis/ui's pixel roles and slider, for the strip under the root's style. -->
<PixelStyles />
<SliderStyles />

<!-- A click on the map plays or pauses; the strip's Play and Space do so from the keyboard.
     The player and the elements eframe adds beside its canvas sit in the inert wrapper, so
     clicks land here. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="map" onpointerdown={(event) => (press = event.isPrimary ? event : undefined)} onclick={tap}>
  <div class="player" inert><canvas bind:this={canvas}></canvas></div>
</div>

<div class="starting"><Throbber active={!ready && !error} label={m.museum_loading_player()} scale={3} /></div>

{#if view && span && ready}
  <div class="loading"><Throbber active={view.loading} label={m.museum_loading_map()} chip /></div>
  <p class="credit corner"><MapCredits street={!!basemap} /></p>
  <div class="strip" class:historic={!!history}>
    <button class="play caelestis-bevel" aria-label={view.playing ? m.embed_pause() : m.embed_play()} title={view.playing ? m.embed_pause_title() : m.embed_play_title()} onclick={toggle}>
      <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
        {#if view.playing}
          <rect x="5.5" y="4.5" width="3" height="11" rx="1" fill="currentColor" />
          <rect x="11.5" y="4.5" width="3" height="11" rx="1" fill="currentColor" />
        {:else}
          <path d="M7 4.5v11l8.5-5.5z" fill="currentColor" />
        {/if}
      </svg>
    </button>
    <input
      class={{ 'caelestis-slider': pixel }}
      type="range"
      aria-label={m.embed_time()}
      aria-valuetext={timeText(view.t, false)}
      min={span[0]}
      max={span[1]}
      step="any"
      value={view.clock}
      style:--fill={`${((view.clock - span[0]) / (span[1] - span[0] || 1)) * 100}%`}
      oninput={(event) => player?.seek(Number(event.currentTarget.value))}
    />
    <span class="time">{timeText(view.t, narrow)}</span>
    {#if history}
      <p class="credit history">
        <a href={history.url} target="_blank" rel="noreferrer">{history.name}</a>
        by <a href={history.maintainerUrl} target="_blank" rel="noreferrer">{history.maintainer}</a>
      </p>
    {/if}
    <button class="theme caelestis-bevel" aria-label={m.embed_dark_theme()} aria-pressed={theme === 'night'} title={m.embed_dark_theme()} onclick={flipTheme}>
      <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
        {#if theme === 'night'}
          <!-- A crescent moon. -->
          <path d="M15.5 12.5A6 6 0 0 1 7.5 4.5a6 6 0 1 0 8 8z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" />
        {:else}
          <!-- A sun. -->
          <circle cx="10" cy="10" r="3.25" fill="none" stroke="currentColor" stroke-width="1.5" />
          <path
            d="M10 2.5v1.5M10 16v1.5M2.5 10H4M16 10h1.5M4.7 4.7l1.06 1.06M14.24 14.24l1.06 1.06M4.7 15.3l1.06-1.06M14.24 5.76l1.06-1.06"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
          />
        {/if}
      </svg>
    </button>
  </div>
{/if}

{#if error}
  <p class="error">{error}</p>
{/if}

<style>
  :global(:root) {
    /* The strip under the map, as STRIP in embed.ts. */
    --strip: 44px;
  }
  :global(html, body) {
    margin: 0;
    height: 100%;
    overflow: hidden;
    background: var(--background);
    font: var(--size) / 1.4 var(--font);
    color: var(--text);
  }
  .map {
    position: fixed;
    inset: 0 0 var(--strip);
    cursor: pointer;
    user-select: none;
    /* Swipes scroll the host page and pinches zoom it; a double tap doesn't wait to zoom. */
    touch-action: manipulation;
  }
  .player,
  canvas {
    display: block;
    width: 100%;
    height: 100%;
  }
  .starting {
    position: fixed;
    inset: 0 0 var(--strip);
    display: grid;
    place-items: center;
    pointer-events: none;
  }
  .loading {
    position: fixed;
    top: 8px;
    left: 8px;
  }
  .corner {
    position: fixed;
    right: 8px;
    bottom: calc(var(--strip) + 8px);
    box-sizing: border-box;
    max-width: calc(100vw - 16px);
    padding: 2px 6px;
    border-radius: min(4px, var(--radius));
    background: var(--surface-glass);
    text-align: right;
  }
  .credit {
    margin: 0;
    color: var(--muted);
    font: var(--size-tiny) / 1.2 var(--font);
  }
  .credit a {
    color: inherit;
    text-decoration: none;
  }
  .credit a:hover {
    color: var(--text);
  }
  .strip {
    position: fixed;
    inset: auto 0 0;
    height: var(--strip);
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 6px;
    border-top: 1px solid var(--border);
    background: var(--surface);
  }
  /* The caption fits under the scrubber and time within the same 44px strip.
     The map keeps its full height, including in an iframe sized by oEmbed. */
  .strip.historic {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto auto;
    grid-template-rows: 1fr auto;
    row-gap: 0;
  }
  .historic button {
    grid-row: 1 / -1;
  }
  .historic .theme {
    grid-column: 4;
  }
  .historic input {
    width: 100%;
    height: 100%;
    margin: 0;
  }
  .history {
    grid-area: 2 / 2 / 3 / 4;
    text-align: center;
    line-height: 1;
    padding-bottom: 3px;
  }
  @media (max-width: 280px) {
    .strip.historic {
      column-gap: 4px;
      padding: 0 4px;
    }
    .history {
      padding-bottom: 1px;
    }
  }
  /* Pixel edges the strip in ink, draws its buttons as Wplace's (caelestis-bevel), Play the
     blue one, and the scrubber as Wplace's slider (caelestis-slider). */
  :global([data-caelestis-style='pixel']) .strip {
    border-top: 2px solid var(--caelestis-pixel-ink);
  }
  .play,
  .theme {
    flex: none;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    padding: 0;
    cursor: pointer;
    --caelestis-bevel-size: 32px;
  }
  .play {
    --caelestis-pixel-button: var(--caelestis-primary);
    --caelestis-pixel-button-light: var(--caelestis-pixel-primary-light);
    --caelestis-pixel-button-shade: var(--caelestis-pixel-primary-shade);
    color: var(--caelestis-primary-content);
  }
  .theme {
    color: var(--text);
  }
  :global([data-caelestis-style='classic']) .play {
    border: 0;
    border-radius: 50%;
    background: var(--text);
    color: var(--surface);
  }
  :global([data-caelestis-style='classic']) .play:hover {
    background: color-mix(in srgb, var(--text) 80%, var(--muted));
  }
  :global([data-caelestis-style='classic']) .theme {
    border: 0;
    border-radius: 6px;
    background: none;
    color: var(--muted);
  }
  :global([data-caelestis-style='classic']) .theme:hover {
    background: var(--hover);
    color: var(--text);
  }
  input {
    flex: 1;
    min-width: 48px;
    height: 32px;
    margin: 0;
    background: none;
    cursor: pointer;
    appearance: none;
  }
  /* The track fills with `accent` up to the playhead, as the timeline's activity does. */
  :global([data-caelestis-style='classic']) input::-webkit-slider-runnable-track {
    height: 4px;
    border-radius: 2px;
    background: linear-gradient(to right, var(--accent) var(--fill), var(--raised) var(--fill));
  }
  :global([data-caelestis-style='classic']) input::-moz-range-track {
    height: 4px;
    border-radius: 2px;
    background: linear-gradient(to right, var(--accent) var(--fill), var(--raised) var(--fill));
  }
  :global([data-caelestis-style='classic']) input::-webkit-slider-thumb {
    width: 12px;
    height: 12px;
    margin-top: -4px;
    border: 0;
    border-radius: 50%;
    background: var(--text);
    appearance: none;
  }
  :global([data-caelestis-style='classic']) input::-moz-range-thumb {
    width: 12px;
    height: 12px;
    border: 0;
    border-radius: 50%;
    background: var(--text);
  }
  .time {
    flex: none;
    color: var(--muted);
    font: var(--size-small) / 1 var(--mono);
  }
  .play:focus-visible,
  .theme:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  :global([data-caelestis-style='classic']) :is(.theme, input):focus-visible {
    border-radius: 6px;
  }
  .error {
    position: fixed;
    inset: 0;
    display: grid;
    place-items: center;
    margin: 0;
    padding: 24px;
    background: var(--background);
    color: var(--text);
    text-align: center;
  }
</style>
