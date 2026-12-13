<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import { goto } from '$app/navigation'
  import { BASEMAP_CREDIT, type Basemap, createBasemap } from '../lib/basemap.ts'
  import { type Spot, spotAt, tileAt, TILE_PIXELS, wplaceLink } from '../lib/geo.ts'
  import LayersMenu from '../lib/LayersMenu.svelte'
  import Legend from '../lib/Legend.svelte'
  import MapMenu, { type MenuItem } from '../lib/MapMenu.svelte'
  import ModeSwitcher, { MODES } from '../lib/ModeSwitcher.svelte'
  import { formatPermalink, parsePermalink } from '../lib/permalink.ts'
  import PlaceSearch from '../lib/PlaceSearch.svelte'
  import type { Place, PlaceKind } from '../lib/places/search.ts'
  import { type Layers, loadPlayer, type Player, type View } from '../lib/player.ts'

  /** The R2 bucket the archive publishes to, behind Cloudflare's cache; in dev, the dev
   * server's proxy to it (vite.config.ts). */
  const CDN = import.meta.env.DEV ? '/cdn' : 'https://cdn.caelest.is'
  /**
   * The published timelapses, oldest first, played as one timeline: the canvas before the
   * archive started, built from Wplace Daily Archives by `wpa-backfill`, then the archive's
   * own. One that isn't published yet is left out.
   */
  const SOURCES = [`${CDN}/eralyon`, CDN]
  /** The player's control bar height in CSS pixels (`BAR_HEIGHT` in its app.rs): the map is
   * the canvas above it. */
  const BAR = 56

  /** The web-map zoom a search result opens at, by what kind of place it is. */
  const ZOOM: Record<PlaceKind, number> = {
    country: 5,
    region: 7,
    city: 11,
    town: 12,
    village: 13,
    neighbourhood: 14,
  }
  /** The zoom typed coordinates without one open at: a few screen pixels per Wplace pixel. */
  const SPOT_ZOOM = 15
  /** Wplace shows no tiles below about zoom 10.6, so links into it open at least this deep. */
  const WPLACE_MIN_ZOOM = 11
  /** How often the address bar follows the view. */
  const URL_MS = 250
  /** A touch held this long without moving opens the map menu. */
  const LONG_PRESS_MS = 550
  const LONG_PRESS_SLOP = 10

  let canvas: HTMLCanvasElement
  let player = $state<Player>()
  let basemap: Basemap | undefined
  let error = $state<string>()
  let view = $state.raw<View>()
  let ramp = $state<string[]>([])
  let basemapOn = $state(true)
  let menu = $state<{ x: number; y: number; spot: Spot }>()

  onMount(() => {
    if (!('gpu' in navigator)) {
      error = isSecureContext
        ? "This player needs WebGPU, which this browser doesn't offer."
        : 'This player needs WebGPU, which browsers only offer on https and localhost pages.'
      return
    }
    play().catch((reason) => (error = `The player couldn't start: ${reason}`))
  })

  async function play() {
    const loaded = await loadPlayer()
    ramp = loaded.ramp()
    basemap = createBasemap()
    // A link opens on its view and moment, paused, without a flight.
    const link = parsePermalink(new URLSearchParams(location.search))
    if (link.place) loaded.flyTo(link.place.lat, link.place.lng, link.place.zoom, false)
    if (link.t !== undefined) loaded.seek(link.t)
    if (link.speed !== undefined) loaded.setSpeed(link.speed)
    loaded.onView(onView)
    player = loaded
    await loaded.start(canvas, SOURCES, (message) => (error = message))
  }

  // The basemap is the page's: it hands the player the map's element while it shows. Only
  // turning it on or off re-runs this; handing it over again on every view change would hide
  // and re-show the map each frame. `onView` moves it.
  $effect(() => {
    if (!player || !basemap) return
    player.setBasemap(basemapOn ? basemap.element : undefined)
    const shown = untrack(() => view)
    if (basemapOn && shown) basemap.follow(shown)
  })

  let urlTimer: ReturnType<typeof setTimeout> | undefined

  function onView(next: View) {
    // In this frame, so the street map moves with the canvas.
    if (basemapOn) basemap?.follow(next)
    view = next
    // The address bar follows the view without adding history; copying it shares the view.
    urlTimer ??= setTimeout(() => {
      urlTimer = undefined
      if (view) goto(`?${formatPermalink(view)}`, { shallow: true, replace: true })
    }, URL_MS)
  }

  function setLayers(layers: Layers) {
    player?.setLayers(layers.heat ?? undefined, layers.window, layers.opacity, layers.grid)
  }

  function still(): boolean {
    return matchMedia('(prefers-reduced-motion: reduce)').matches
  }

  function flyToPlace(place: Place) {
    player?.flyTo(place.lat, place.lng, ZOOM[place.kind], !still())
  }

  function flyToSpot(spot: Spot) {
    player?.flyTo(spot.lat, spot.lng, spot.zoom ?? SPOT_ZOOM, !still())
  }

  /** Whether `target` is the map: the canvas, or eframe's element in front of it, which takes
   * the canvas's input while the basemap shows (the container right before the canvas). */
  function onMap(target: EventTarget | null, y: number): boolean {
    const node = target as Node | null
    const map = node === canvas || (canvas.previousElementSibling?.contains(node) ?? false)
    return map && y < innerHeight - BAR
  }

  function openMenu(x: number, y: number) {
    if (!view) return
    const spot = spotAt(view, x - innerWidth / 2, y - (innerHeight - BAR) / 2)
    menu = { x, y, spot }
  }

  function closeMenu() {
    menu = undefined
    canvas.focus()
  }

  // eframe stops the canvas's events from bubbling, so these listen as they capture.
  function onContextMenu(event: MouseEvent) {
    if (!onMap(event.target, event.clientY)) return
    event.preventDefault()
    openMenu(event.clientX, event.clientY)
  }

  let press: { x: number; y: number; timer: ReturnType<typeof setTimeout> } | undefined

  function onPointerDown(event: PointerEvent) {
    if (event.pointerType !== 'touch' || !onMap(event.target, event.clientY)) return
    const { clientX: x, clientY: y } = event
    press = { x, y, timer: setTimeout(() => openMenu(x, y), LONG_PRESS_MS) }
  }

  function onPointerMove(event: PointerEvent) {
    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > LONG_PRESS_SLOP) endPress()
  }

  function endPress() {
    clearTimeout(press?.timer)
    press = undefined
  }

  function onKeydown(event: KeyboardEvent) {
    if (document.activeElement !== canvas) return
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault()
      openMenu(innerWidth / 2, (innerHeight - BAR) / 2)
    } else if (event.key.toLowerCase() === 'b' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      basemapOn = !basemapOn
    }
  }

  function menuItems(spot: Spot, shown: View): MenuItem[] {
    const coordinates = `${spot.lat.toFixed(5)}, ${spot.lng.toFixed(5)}`
    const link = `${location.origin}${location.pathname}?${formatPermalink({ ...shown, lat: spot.lat, lng: spot.lng })}`
    return [
      { label: 'Open in Wplace', href: wplaceLink({ ...spot, zoom: Math.max(shown.zoom, WPLACE_MIN_ZOOM) }) },
      { label: 'Copy link to this place', run: () => navigator.clipboard.writeText(link), done: 'Link copied' },
      { label: 'Copy coordinates', run: () => navigator.clipboard.writeText(coordinates), done: 'Coordinates copied' },
      { label: 'Download this tile', run: () => downloadTile(spot, shown.t) },
    ]
  }

  /** Saves the Wplace tile under `spot` as it looks at `t`, as a 1000 × 1000 PNG. */
  async function downloadTile(spot: Spot, t: number) {
    if (!player) return
    const { x, y } = tileAt(spot.lat, spot.lng)
    const rgba = await player.tile(x, y)
    const image = document.createElement('canvas')
    image.width = image.height = TILE_PIXELS
    image.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(rgba), TILE_PIXELS), 0, 0)
    const blob = await new Promise<Blob | null>((resolve) => image.toBlob(resolve, 'image/png'))
    if (!blob) return
    const minute = new Date(t).toISOString().slice(0, 16).replace(':', '')
    const anchor = document.createElement('a')
    anchor.href = URL.createObjectURL(blob)
    anchor.download = `wplace-tile-${x}-${y}-${minute}Z.png`
    anchor.click()
    URL.revokeObjectURL(anchor.href)
  }

  const layers = $derived(view?.layers)
</script>

<svelte:head>
  <title>Wplace timelapse</title>
  {#each MODES as mode (mode.name)}<link rel="preload" as="image" href={mode.image} />{/each}
</svelte:head>

<svelte:window
  oncontextmenucapture={onContextMenu}
  onpointerdowncapture={onPointerDown}
  onpointermovecapture={onPointerMove}
  onpointerupcapture={endPress}
  onpointercancelcapture={endPress}
  onkeydowncapture={onKeydown}
/>

<canvas bind:this={canvas}></canvas>
<PlaceSearch index={`${CDN}/places/`} onSelect={flyToPlace} onSpot={flyToSpot} />

{#if view && layers}
  <div class="top-right">
    {#if view.loading}<span class="loading">Loading…</span>{/if}
    <LayersMenu
      overlays={[
        { name: 'Street map', key: 'B', on: basemapOn, onToggle: () => (basemapOn = !basemapOn) },
        { name: 'Tile grid', key: 'G', on: layers.grid, onToggle: () => setLayers({ ...layers, grid: !layers.grid }) },
      ]}
    />
  </div>
  <ModeSwitcher {layers} onChange={setLayers} />
  <div class="corner">
    {#if view.legend && ramp.length}<Legend legend={view.legend} {ramp} />{/if}
    {#if view.credit}
      <p class="credit" title={view.credit.note}>
        Snapshots from <a href={view.credit.url} target="_blank" rel="noreferrer">{view.credit.name}</a>
        by <a href={view.credit.maintainerUrl} target="_blank" rel="noreferrer">{view.credit.maintainer}</a>
      </p>
    {/if}
    {#if basemapOn}
      <p class="credit">
        {#each BASEMAP_CREDIT as credit, i (credit.url)}
          {#if i > 0}{' '}{/if}<a href={credit.url} target="_blank" rel="noreferrer">{credit.name}</a>
        {/each}
      </p>
    {/if}
  </div>
{/if}

{#if menu && view}
  <MapMenu x={menu.x} y={menu.y} items={menuItems(menu.spot, view)} onClose={closeMenu} />
{/if}

{#if error}
  <pre>{error}</pre>
{/if}

<style>
  /* Colour roles (DESIGN.md); the player's control bar uses the same values. */
  :global(:root) {
    --background: #141518;
    --surface: #1b1c20;
    --surface-glass: #1b1c20f2;
    --raised: #24262b;
    --hover: #2a2c32;
    --selected: #3a3d46;
    --border: #2c2e34;
    --text: #e4e4e7;
    --muted: #8b8d94;
    --accent: #5fb3a8;
    --radius: 8px;
    /* The player's control bar, as BAR. */
    --bar: 56px;
    color-scheme: dark;
  }
  :global(html, body) {
    margin: 0;
    height: 100%;
    overflow: hidden;
    background: var(--background);
  }
  canvas {
    display: block;
    width: 100%;
    height: 100%;
    outline: none;
  }
  .top-right {
    position: fixed;
    top: 12px;
    right: 12px;
    display: flex;
    align-items: flex-start;
    gap: 8px;
  }
  .loading {
    margin-top: 10px;
    padding: 2px 8px;
    border-radius: 4px;
    background: var(--surface-glass);
    color: var(--muted);
    font: 12px/1.4 system-ui, sans-serif;
  }
  .corner {
    position: fixed;
    right: 12px;
    bottom: calc(var(--bar) + 12px);
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 4px;
    max-width: calc(100vw - 24px - 64px - 12px);
    font: 11px/1.4 system-ui, sans-serif;
  }
  .corner :global(.legend) {
    margin-bottom: 4px;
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
  pre {
    position: fixed;
    inset: 0;
    margin: 0;
    padding: 24px;
    background: var(--background);
    color: var(--text);
    font: 14px/1.5 ui-monospace, monospace;
    white-space: pre-wrap;
  }
</style>
