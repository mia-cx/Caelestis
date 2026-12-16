<!--
  The timelapse for an iframe on another site: one view looping one span of time
  (src/lib/embed.ts), with a slim strip beneath it to play, pause and scrub, and a link into
  the full app. It plays while at least a quarter of it is on screen, unless the viewer
  paused it or asks for less motion.
-->
<script lang="ts">
  import { onMount } from 'svelte'
  import { BASEMAP_CREDIT, type Basemap, createBasemap } from '../../lib/basemap.ts'
  import { cssPerPixel, type Place, toCanvas } from '../../lib/geo.ts'
  import { embedSpan } from '../../lib/embed.ts'
  import { formatPermalink, loopSpeed, parsePermalink } from '../../lib/permalink.ts'
  import { enableMapTabbing, loadPlayer, type Player, startError, type View } from '../../lib/player.ts'
  import { showsHistory, sources, warmUp } from '../../lib/startup.ts'
  import { storedTheme, type Theme } from '../../lib/theme.ts'
  import Throbber from '../../lib/Throbber.svelte'
  import '../../lib/tokens.css'

  /** The share of the embed on screen from which it plays. */
  const ON_SCREEN = 0.25
  /** Narrower than this, the time drops its year and zone, and the link its words. */
  const NARROW = 440
  /** A press on the map that moves less than this many CSS pixels, and lifts within
   * `TAP_MS`, plays or pauses; anything more pans. */
  const TAP_SLOP = 6
  const TAP_MS = 400
  /** The view counts as moved from the embedded one past this many CSS pixels or zoom levels. */
  const MOVED_PX = 4
  const MOVED_ZOOM = 0.05

  const link = parsePermalink(new URLSearchParams(location.search))

  let canvas: HTMLCanvasElement
  let player = $state<Player>()
  let basemap = $state.raw<Basemap>()
  let view = $state.raw<View>()
  let error = $state<string>()
  let systemDark = $state(true)
  let innerWidth = $state(0)
  const choice = storedTheme()
  const theme: Theme = $derived(choice === 'auto' ? (systemDark ? 'night' : 'day') : choice)
  /** The view the embed opened on, which Reset view returns to. */
  let home = $state.raw<Place>()
  /** Whether to play when on screen: until the viewer pauses, unless they ask for less motion. */
  let resume = !still()
  let onScreen = false

  const span = $derived(view?.span)
  const moved = $derived(!!view && !!home && apart(view, home))
  const narrow = $derived(innerWidth < NARROW)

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
    basemap = createBasemap({ theme, greyscale: false })
    if (place) loaded.flyTo(place.lat, place.lng, place.zoom, false)
    // Without a span or a moment, the last day published, its pace set once the player knows it.
    loaded.loopSpan(span?.start, span?.end)
    const speed = span?.speed ?? link.speed
    if (speed !== undefined) loaded.setSpeed(speed)
    loaded.setArchives(archives)
    loaded.onView(onView)
    player = loaded
    await loaded.start(canvas, ...sources(archives), (message) => (error = message))
    enableMapTabbing(canvas)
  }

  function onView(next: View) {
    basemap?.follow(next)
    view = next
    // The first view already shows the embedded place and span.
    if (home || !next.span || !player) return
    home = { lat: next.lat, lng: next.lng, zoom: next.zoom }
    if (!embedSpan(link) && link.speed === undefined) {
      player.setSpeed(loopSpeed(next.span[1] - next.span[0], link.duration))
    }
    if (onScreen && resume) player.setPlaying(true)
  }

  /** Plays as the embed comes on screen, if it should, and pauses as it leaves. */
  function showing(now: boolean) {
    if (now === onScreen) return
    onScreen = now
    if (!player || !home) return
    if (!now) resume = !!view?.playing
    if (!now || resume) player.setPlaying(now)
  }

  function toggle() {
    if (!view?.span) return
    resume = !view.playing
    player?.setPlaying(resume)
  }

  function resetView() {
    if (home) player?.flyTo(home.lat, home.lng, home.zoom, !still())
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

  $effect(() => {
    player?.setTheme(theme, 0)
    basemap?.setLook({ theme, greyscale: false }, 0)
  })

  function still(): boolean {
    return matchMedia('(prefers-reduced-motion: reduce)').matches
  }

  /** Whether `a` and `b` show visibly different views. */
  function apart(a: Place, b: Place): boolean {
    const [ax, ay] = toCanvas(a.lat, a.lng)
    const [bx, by] = toCanvas(b.lat, b.lng)
    const px = Math.hypot(ax - bx, ay - by) * cssPerPixel(a.zoom)
    return px > MOVED_PX || Math.abs(a.zoom - b.zoom) > MOVED_ZOOM
  }

  /** `t` as `2026-12-10 14:30 UTC`, or `12-10 14:30` where narrow. */
  function timeText(t: number, short: boolean): string {
    const iso = new Date(t).toISOString()
    return short ? `${iso.slice(5, 10)} ${iso.slice(11, 16)}` : `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`
  }

  // eframe stops the canvas's events from bubbling, so a tap is told apart from a drag as
  // they capture.
  let press: { id: number; x: number; y: number; at: number } | undefined

  function onPointerDown(event: PointerEvent) {
    const map = event.target === canvas || !!canvas.previousElementSibling?.contains(event.target as Node)
    press = map && event.isPrimary ? { id: event.pointerId, x: event.clientX, y: event.clientY, at: event.timeStamp } : undefined
  }

  function onPointerUp(event: PointerEvent) {
    if (event.pointerId !== press?.id) return
    const still = Math.hypot(event.clientX - press.x, event.clientY - press.y) < TAP_SLOP
    if (still && event.timeStamp - press.at < TAP_MS) toggle()
    press = undefined
  }

  /** Space on the map is the player's own; elsewhere but a control, it plays or pauses. */
  function onKeydown(event: KeyboardEvent) {
    const focused = document.activeElement
    if (event.key !== ' ' || focused === canvas || focused?.closest('button, a, input')) return
    event.preventDefault()
    toggle()
  }
</script>

<svelte:window
  bind:innerWidth
  onpointerdowncapture={onPointerDown}
  onpointerupcapture={onPointerUp}
  onpointercancelcapture={() => (press = undefined)}
  onkeydown={onKeydown}
/>

<canvas bind:this={canvas}></canvas>

<div class="starting"><Throbber active={!home && !error} label="Loading the player" scale={3} /></div>

{#if view && span && home}
  <div class="loading"><Throbber active={view.loading} label="Loading the map" chip /></div>
  {#if moved}
    <button class="reset" aria-label="Reset view" title="Reset view" onclick={resetView}>
      <!-- A crosshair: back to the spot. -->
      <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
        <circle cx="10" cy="10" r="5" fill="none" stroke="currentColor" stroke-width="1.5" />
        <path d="M10 2v4M10 14v4M2 10h4M14 10h4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
      </svg>
    </button>
  {/if}
  <div class="corner">
    {#if view.credit}
      <p class="credit" title={view.credit.note}>
        Snapshots from <a href={view.credit.url} target="_blank" rel="noreferrer">{view.credit.name}</a>
        by <a href={view.credit.maintainerUrl} target="_blank" rel="noreferrer">{view.credit.maintainer}</a>
      </p>
    {/if}
    {#if basemap}
      <p class="credit">
        {#each BASEMAP_CREDIT as credit, i (credit.url)}
          {#if i > 0}{' '}{/if}<a href={credit.url} target="_blank" rel="noreferrer">{credit.name}</a>
        {/each}
      </p>
    {/if}
  </div>
  <div class="strip">
    <button class="play" aria-label={view.playing ? 'Pause' : 'Play'} title={`${view.playing ? 'Pause' : 'Play'} (Space)`} onclick={toggle}>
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
      type="range"
      aria-label="Time"
      aria-valuetext={timeText(view.t, false)}
      min={span[0]}
      max={span[1]}
      step="any"
      value={view.clock}
      style:--played={`${((view.clock - span[0]) / (span[1] - span[0] || 1)) * 100}%`}
      oninput={(event) => player?.seek(Number(event.currentTarget.value))}
    />
    <span class="time">{timeText(view.t, narrow)}</span>
    <a class="open" href={`${location.origin}/?${formatPermalink(view)}`} target="_blank" rel="noopener" title="Open in the archive">
      <span class:hidden={narrow}>Open in the archive</span>
      <!-- An arrow out of a box: it opens in a new tab. -->
      <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
        <path
          d="M11 4h5v5M16 4l-7 7M14 12v3a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h3"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </a>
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
    font: 14px/1.4 system-ui, sans-serif;
    color: var(--text);
  }
  canvas {
    display: block;
    width: 100%;
    height: calc(100% - var(--strip));
    outline: none;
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
  .reset {
    position: fixed;
    top: 8px;
    right: 8px;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-glass);
    color: var(--text);
    cursor: pointer;
  }
  .reset:hover {
    background: var(--hover);
  }
  .corner {
    position: fixed;
    right: 8px;
    bottom: calc(var(--strip) + 8px);
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 4px;
    max-width: calc(100vw - 16px);
    font: 11px/1.4 system-ui, sans-serif;
  }
  .credit {
    margin: 0;
    padding: 2px 6px;
    border-radius: 4px;
    background: var(--surface-glass);
    color: var(--muted);
    text-align: right;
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
    padding: 0 10px 0 6px;
    border-top: 1px solid var(--border);
    background: var(--surface);
  }
  .play {
    flex: none;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: var(--text);
    color: var(--surface);
    cursor: pointer;
  }
  .play:hover {
    background: color-mix(in srgb, var(--text) 80%, var(--muted));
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
  input::-webkit-slider-runnable-track {
    height: 4px;
    border-radius: 2px;
    background: linear-gradient(to right, var(--accent) var(--played), var(--raised) var(--played));
  }
  input::-moz-range-track {
    height: 4px;
    border-radius: 2px;
    background: linear-gradient(to right, var(--accent) var(--played), var(--raised) var(--played));
  }
  input::-webkit-slider-thumb {
    width: 12px;
    height: 12px;
    margin-top: -4px;
    border: 0;
    border-radius: 50%;
    background: var(--text);
    appearance: none;
  }
  input::-moz-range-thumb {
    width: 12px;
    height: 12px;
    border: 0;
    border-radius: 50%;
    background: var(--text);
  }
  .time {
    flex: none;
    color: var(--muted);
    font: 12px/1 ui-monospace, monospace;
  }
  .open {
    flex: none;
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--text);
    font-size: 13px;
    text-decoration: none;
  }
  .open:hover span {
    text-decoration: underline;
  }
  .hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .play:focus-visible,
  .reset:focus-visible,
  .open:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: 6px;
  }
  .play:focus-visible {
    border-radius: 50%;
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
