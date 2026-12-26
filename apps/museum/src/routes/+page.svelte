<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { onMount, untrack } from 'svelte'
  import { Sentence, slot } from '@caelestis/ui/sentence'
  import { PixelStyles, pixelSwap, SliderStyles, swap } from '@caelestis/ui/styles'
  import { goto } from '$app/navigation'
  import {
    type Basemap,
    createBasemap,
    storedGreyscale,
    storeGreyscale,
  } from '../lib/basemap.ts'
  import Divider from '../lib/Divider.svelte'
  import EventLayer from '../lib/EventLayer.svelte'
  import { canvasAt, framingRect, type Rect, screenRect, spanning } from '../lib/export.ts'
  import { type ExportPreset, parseExportLink } from '../lib/export-link.ts'
  import ExportPanel, { framingBeside } from '../lib/ExportPanel.svelte'
  import MapCredits from '../lib/MapCredits.svelte'
  import {
    type Bounds,
    framing,
    type Place,
    type Spot,
    spotAt,
    tileAt,
    TILE_PIXELS,
    wplaceLink,
  } from '../lib/geo.ts'
  import LayersMenu from '../lib/LayersMenu.svelte'
  import Legend from '../lib/Legend.svelte'
  import MapMenu, { type MenuItem } from '../lib/MapMenu.svelte'
  import ModeSwitcher, { MODES } from '../lib/ModeSwitcher.svelte'
  import { formatComparison, formatPermalink, formatSpan, parsePermalink, type Span } from '../lib/permalink.ts'
  import PlaceSearch from '../lib/PlaceSearch.svelte'
  import type { PlaceKind } from '../lib/places/search.ts'
  import { enableBrowserShortcuts, type Layers, loadPlayer, type Player, startError, type View } from '../lib/player.ts'
  import type { Opened } from '../lib/rankings/RankingsPanel.svelte'
  import type { Headquarters, Rankings } from '../lib/rankings/types.ts'
  import RegionLayer from '../lib/RegionLayer.svelte'
  import Selection from '../lib/Selection.svelte'
  import { CDN, HISTORY_CREDIT, showsHistory, sources, warmUp } from '../lib/startup.ts'
  import '../lib/tokens.css'
  import { followBrowserLanguage } from '../lib/locale.svelte.ts'
  import {
    storedStyle,
    storedTheme,
    storeStyle,
    storeTheme,
    THEME_FADE_MS,
    type Theme,
    type ThemeChoice,
    type UiStyle,
  } from '../lib/theme.ts'
  import Throbber from '../lib/Throbber.svelte'

  /** Where the viewer's choice to show the older snapshots is remembered in this browser. */
  const ARCHIVES_STORE = 'timelapse-archives'
  /** Where the viewer's choice to mark event areas is remembered in this browser. */
  const EVENTS_STORE = 'timelapse-events'
  /** Where the viewer's choice to mark alliance headquarters is remembered in this browser. */
  const HEADQUARTERS_STORE = 'timelapse-headquarters'
  /** The room left around an event's area when the map flies to it, as a share of the area. */
  const EVENT_MARGIN = 0.15
  /** How far apart the older snapshots are. */
  const SNAPSHOT_MS = 86_400_000
  /** The player's control bar height in CSS pixels (`BAR_HEIGHT` in its app.rs): the map is
   * the canvas above it. Narrower than `STACKED_BELOW`, the bar stacks the time, the
   * timeline and its buttons and is `STACKED_BAR` tall (the same names in app.rs). */
  const BAR = 76
  const STACKED_BELOW = 600
  const STACKED_BAR = 140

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
  /** The context menu zooms to the clicked spot where Wplace shows tiles. The map switch keeps the current zoom. */
  const WPLACE_MIN_ZOOM = 11
  /** How often the address bar follows the view. */
  const URL_MS = 250
  /** A touch held this long without moving opens the map menu. */
  const LONG_PRESS_MS = 550
  const LONG_PRESS_SLOP = 10
  /** The key that hides the controls for a clean view of the map, and brings them back. */
  const CLEAN_KEY = 'u'
  /** Where the clean view is remembered, for this tab's session only. */
  const CLEAN_STORE = 'timelapse-clean'
  /** Where the art's opacity is remembered in this browser, as 0 to 1. */
  const ART_STORE = 'timelapse-art'

  let canvas: HTMLCanvasElement
  let cleanToggle = $state<HTMLButtonElement>()
  let player = $state<Player>()
  let basemap = $state.raw<Basemap>()
  let error = $state<string>()
  let view = $state.raw<View>()
  /** The viewer's street map choice, which links carry; it shows only where `basemap` could be made. */
  let basemapOn = $state(true)
  let greyscale = $state(false)
  let regions = $state(false)
  let regionOpacity = $state(0.55)
  /** Mark the areas of Wplace events while they ran, unless the viewer opts out. */
  let events = $state(true)
  /** The leaderboards and alliances, once the map is up, if any are published. */
  let rankings = $state.raw<Rankings>()
  /** Mark alliance headquarters, unless the viewer opts out. */
  let headquarters = $state(true)
  /** What the leaderboards' panel shows while it is open. */
  let ranked = $state.raw<Opened>()
  /** The area of the region picked or pointed at in the panel. */
  let rankedArea = $state.raw<Rect>()
  /** Show other archives before the museum's own recording unless the viewer opts out. */
  let archives = $state(true)
  let menu = $state<{ x: number; y: number; spot: Spot }>()
  let themeChoice = $state<ThemeChoice>('auto')
  let systemDark = $state(true)
  const theme: Theme = $derived(themeChoice === 'auto' ? (systemDark ? 'night' : 'day') : themeChoice)
  /** How the controls are drawn; app.html already set it on the root before the first paint. */
  let uiStyle = $state<UiStyle>(storedStyle())
  const ramp = $derived(player?.ramp(theme) ?? [])
  /** Only the clean view's toggle and the credits show; the map takes the whole window. */
  let clean = $state(false)
  /** The area selected for export, in canvas pixels, while selecting. */
  let selection = $state<Rect>()
  let split = $state(50)
  const comparison = $derived(view?.comparison)
  const left = $derived(comparison?.pinnedLeft ? comparison.at : view?.t)
  const right = $derived(comparison?.pinnedLeft ? view?.t : comparison?.at)
  let innerWidth = $state(0)
  const bar = $derived(clean ? 0 : innerWidth < STACKED_BELOW ? STACKED_BAR : BAR)
  let innerHeight = $state(0)
  const mapSize = $derived({ width: innerWidth, height: innerHeight - bar })
  /** The art's opacity remembered from an earlier visit, until the player takes it. */
  let storedArt: number | undefined
  /** What the link fills Download in with, until its selection ends. */
  let preset = $state.raw<ExportPreset>()
  /** Where the viewer searched for while the player was still loading. */
  let destination: Place | undefined
  /** When the museum's own recording starts, if its manifest loaded. */
  let liveStart: number | undefined

  onMount(followBrowserLanguage)
  onMount(() => {
    themeChoice = storedTheme()
    greyscale = storedGreyscale()
    try {
      archives = localStorage.getItem(ARCHIVES_STORE) !== 'off'
      events = localStorage.getItem(EVENTS_STORE) !== 'off'
      headquarters = localStorage.getItem(HEADQUARTERS_STORE) !== 'off'
    } catch {}
    try {
      clean = sessionStorage.getItem(CLEAN_STORE) === 'on'
      const art = localStorage.getItem(ART_STORE)
      if (art !== null && Number(art) >= 0 && Number(art) <= 1) storedArt = Number(art)
    } catch {}
    play().catch((reason) => (error = startError(reason)))
  })

  async function play() {
    const asked = new URLSearchParams(location.search)
    const link = parsePermalink(asked)
    preset = parseExportLink(asked)
    if (preset) {
      selection = preset.rect
      // The map shows what the file will, without changing what this browser remembers.
      themeChoice = preset.theme
      greyscale = preset.greyscale
      clean = false
    }
    const [loaded, home, warm] = await Promise.all([loadPlayer(), link.place ? null : homeArea(), warmUp()])
    warm.prime(loaded)
    // A link opens at `t`, which starts its span if it has one, at the span's speed.
    const { t } = link
    liveStart = warm.start
    const speed = link.span?.speed ?? link.speed
    // Wait for history only when the opening seek could otherwise land on the wrong date.
    // If the live manifest needs a retry, we don't know yet which recording covers a date.
    const needsHistory = warm.start === undefined
      ? archives && t !== undefined
      : showsHistory(t, warm.start) || showsHistory(link.compare, warm.start)
    if (needsHistory) archives = true
    // Set before it starts, so its first frame is already in the page's look.
    loaded.setTheme(theme, 0)
    loaded.setStyle(uiStyle)
    loaded.setBar(!clean)
    basemap = createBasemap({ theme, greyscale })
    basemapOn = link.street !== false
    // A link opens on its view and moment, paused, without a flight; otherwise the visitor's
    // country, or the whole map.
    opened = link.span && { span: link.span }
    const framed = preset && framingBeside(preset.rect, mapSize)
    const place = destination ?? framed ?? link.place ?? (home && framing(home, mapSize.width, mapSize.height))
    if (place) loaded.flyTo(place.lat, place.lng, place.zoom, false)
    const opening = preset?.at ?? preset?.from ?? t
    if (opening !== undefined) loaded.seek(opening)
    if (link.compare !== undefined && !preset) loaded.compare(link.compare, split / 100, true)
    if (speed !== undefined) loaded.setSpeed(speed)
    // The other layers start as the player's own do.
    if (link.flash && still()) flashesHeld = true
    else if (link.flash) loaded.setLayers(undefined, 'week', 1, false, 1, true)
    loaded.setArchives(archives)
    loaded.onView(onView)
    player = loaded
    await loaded.start(canvas, ...sources(needsHistory), (message) => (error = message))
    enableBrowserShortcuts(canvas)
  }

  /** The visitor's country from the Worker's `/start`, or null when it can't tell. */
  async function homeArea(): Promise<Bounds | null> {
    try {
      const response = await fetch('/start')
      return response.ok ? await response.json() : null
    } catch {
      return null
    }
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

  // Auto follows the system's light or dark setting as it changes.
  $effect(() => {
    const scheme = matchMedia('(prefers-color-scheme: dark)')
    systemDark = scheme.matches
    const follow = (event: MediaQueryListEvent) => (systemDark = event.matches)
    scheme.addEventListener('change', follow)
    return () => scheme.removeEventListener('change', follow)
  })

  // The page's tokens follow `color-scheme`: both looks under Auto, one when picked.
  $effect(() => {
    const root = document.documentElement
    if (themeChoice === 'auto') delete root.dataset.theme
    else root.dataset.theme = themeChoice
  })

  // A change of theme fades the page, the player and the street map together, unless the
  // viewer asks for less motion; the look the page opens in shows at once.
  let shownTheme: Theme | undefined
  let fadeTimer: ReturnType<typeof setTimeout> | undefined
  $effect(() => {
    const fade = shownTheme !== undefined && theme !== shownTheme && !still() ? THEME_FADE_MS : 0
    shownTheme = theme
    if (fade) fadePage(fade)
    player?.setTheme(theme, fade)
    basemap?.setLook({ theme, greyscale: untrack(() => greyscale) }, fade)
    followAddress()
  })

  // Greyscale on or off fades the street map as a new theme does.
  $effect(() => {
    const grey = greyscale
    basemap?.setLook({ theme: untrack(() => theme), greyscale: grey }, still() ? 0 : THEME_FADE_MS)
  })

  function pickArchives(shown: boolean) {
    archives = shown
    player?.setArchives(shown)
    try {
      localStorage.setItem(ARCHIVES_STORE, shown ? 'on' : 'off')
    } catch {}
  }

  function pickEvents(shown: boolean) {
    events = shown
    try {
      localStorage.setItem(EVENTS_STORE, shown ? 'on' : 'off')
    } catch {}
  }

  // Asked for once the map is up, so nothing a visitor waits for waits for these.
  const mapUp = $derived(!!view && !view.loading)
  let rankingsAsked = false
  $effect(() => {
    if (!mapUp || rankingsAsked) return
    rankingsAsked = true
    import('../lib/rankings/source.ts')
      .then(({ openRankings }) => openRankings())
      .then((opened) => (rankings = opened))
      .catch(console.error)
  })

  function pickHeadquarters(shown: boolean) {
    headquarters = shown
    try {
      localStorage.setItem(HEADQUARTERS_STORE, shown ? 'on' : 'off')
    } catch {}
  }

  /** Opens the leaderboards, or closes them; from an alliance opened on the map it goes to them. */
  function toggleRankings() {
    if (ranked?.board) return closeRankings()
    selection = undefined
    ranked = { board: true }
  }

  /** The moment an alliance's card shows: its own side's, when it was opened in a comparison. */
  const rankedT = $derived.by(() => {
    const side = ranked?.alliance?.side
    return side && (side === 'left' ? left : right)
  })

  /** Opens an alliance's card from its badge, which in a comparison is on one side. */
  function openAlliance({ alliance: id, name }: Headquarters, focus: boolean, side?: 'left' | 'right') {
    ranked = { board: !!ranked?.board, alliance: { id, name, focus, side } }
  }

  function closeRankings() {
    const { alliance } = ranked ?? {}
    ranked = undefined
    // The panel takes the focus with it, unless the map has it: back to the badge, or the map.
    if (document.activeElement === canvas) return
    const badge = alliance && document.querySelector<HTMLElement>(`[data-alliance="${alliance.id}"]`)
    ;(badge ?? canvas).focus()
  }

  /** Goes to where a recording starts. Daily snapshots play before the museum's own recording, and
   * a seek lands on the nearest: half a day on, that is the first one after `t`. */
  function seekFirst(t: number) {
    player?.seek(showsHistory(t, liveStart) ? t + SNAPSHOT_MS / 2 : t)
  }

  async function outlineRegion(region: number | undefined) {
    const { regionArea } = await import('../lib/rankings/room.ts')
    rankedArea = region === undefined ? undefined : regionArea(region)
  }

  /** Flies to an area picked in the panel, into the part of the map it leaves free. */
  async function visitBeside(area: Rect) {
    const { framingBeside } = await import('../lib/rankings/room.ts')
    flyTo(framingBeside(area, mapSize))
  }

  function visitEvent({ x, y }: Rect) {
    const margin = (x[1] - x[0]) * EVENT_MARGIN
    const around = { x: [x[0] - margin, x[1] + margin], y: [y[0] - margin, y[1] + margin] } satisfies Rect
    flyTo(framingRect(around, mapSize))
  }

  function pickGreyscale(grey: boolean) {
    greyscale = grey
    storeGreyscale(grey)
  }

  /** Lets the page's colour tokens transition for `ms`, and only then, so hovers and the
   * like stay instant. */
  function fadePage(ms: number) {
    const root = document.documentElement
    root.style.setProperty('--theme-fade', `${ms}ms`)
    root.classList.add('theme-fade')
    clearTimeout(fadeTimer)
    // The curve ends flat, so ending the transition on time leaves no visible step.
    fadeTimer = setTimeout(() => root.classList.remove('theme-fade'), ms)
  }

  $effect(() => {
    document.documentElement.classList.toggle('clean', clean)
    player?.setBar(!clean)
  })

  function pickTheme(choice: ThemeChoice) {
    themeChoice = choice
    storeTheme(choice)
  }

  // The page's controls follow the root's `data-caelestis-style`, the player's bar its own copy.
  $effect(() => {
    document.documentElement.dataset.caelestisStyle = uiStyle
    player?.setStyle(uiStyle)
  })

  function pickStyle(style: UiStyle) {
    uiStyle = style
    storeStyle(style)
  }

  function toggleClean() {
    clean = !clean
    try {
      sessionStorage.setItem(CLEAN_STORE, clean ? 'on' : 'off')
    } catch {}
  }

  // However its selection ends, a link that filled in Download is done: the look returns to the
  // viewer's own and the address follows the view again.
  $effect(() => {
    if (!preset || selection) return
    preset = undefined
    themeChoice = storedTheme()
    greyscale = storedGreyscale()
    followAddress()
  })

  let urlTimer: ReturnType<typeof setTimeout> | undefined
  /** The span the link opened with, and the view it opened on: the address keeps the span
   * until the viewer plays, seeks, changes the speed or moves the view. */
  let opened = $state.raw<{ span: Span; at?: View }>()
  /** The link asked for flashes that this viewer, who prefers reduced motion, isn't shown: what
   * they pass on still asks for them, until they choose otherwise. */
  let flashesHeld = $state(false)
  const flashing = $derived(!!view?.layers.flash || flashesHeld)
  /** Links carry the street map choice, the theme shown, for their previews, and the flashes. */
  const linkLook = $derived({ street: basemapOn, theme, flash: flashing })
  /** The link to what shows now, and to the same place on Wplace. */
  function currentQuery(): string {
    if (!view) return ''
    return opened ? formatSpan(view, opened.span, linkLook) : placeQuery(view)
  }
  /** The query as the address last took it. The Wplace link takes it afresh when reached for:
   * writing either every frame would restyle the page as often as playback draws. */
  let query = $state('')
  const refreshQuery = () => (query = currentQuery())

  /** The address and the context menu share the same dates, even at a different spot. */
  function placeQuery(shown: View) {
    return left !== undefined && right !== undefined
      ? formatComparison(shown, left, right, linkLook)
      : formatPermalink(shown, linkLook)
  }

  function onView(next: View) {
    // In this frame, so the street map moves with the canvas.
    if (basemapOn) basemap?.follow(next)
    view = next
    // Before any page has loaded, so the art never shows at the default first.
    if (storedArt !== undefined) {
      setLayers({ ...next.layers, art: storedArt })
      storedArt = undefined
    }
    if (opened) {
      opened.at ??= next
      const { lat, lng, zoom, t, speed } = opened.at
      const moved = next.lat !== lat || next.lng !== lng || next.zoom !== zoom
      if (next.playing || next.t !== t || next.speed !== speed || moved) {
        opened = undefined
      }
    }
    followAddress()
  }

  /** The address bar follows the view, the street map choice and the theme without adding history;
   * copying it shares them. A link that filled in Download stays while its selection does, so
   * reloading opens it again. */
  function followAddress() {
    urlTimer ??= setTimeout(() => {
      urlTimer = undefined
      refreshQuery()
      if (query && !preset) goto(`?${query}`, { shallow: true, replace: true })
    }, URL_MS)
  }

  /** Turns the street map on or off. That moves no view, so the address follows it here. */
  function toggleBasemap() {
    basemapOn = !basemapOn
    followAddress()
  }

  function setLayers(layers: Layers) {
    player?.setLayers(layers.heat ?? undefined, layers.window, layers.opacity, layers.grid, layers.art, layers.flash)
  }

  function pickArt(layers: Layers, art: number) {
    setLayers({ ...layers, art })
    try {
      localStorage.setItem(ART_STORE, String(art))
    } catch {}
  }

  function still(): boolean {
    return matchMedia('(prefers-reduced-motion: reduce)').matches
  }

  /** Takes the viewer to a place they searched for. Before the player is ready, the map opens
   * there instead. */
  function flyTo(to: Place) {
    // A click or tap on a result ends the search and leaves the focus nowhere, so the map
    // takes it; a pick from the keyboard leaves it in the field.
    if (document.activeElement === document.body) canvas.focus()
    if (player) player.flyTo(to.lat, to.lng, to.zoom, !still())
    else destination = to
  }

  /** Whether `target` is the map: the canvas, or eframe's element in front of it, which takes
   * the canvas's input while the basemap shows (the container right before the canvas). */
  function onMap(target: EventTarget | null, y: number): boolean {
    const node = target as Node | null
    const map = node === canvas || (canvas.previousElementSibling?.contains(node) ?? false)
    return map && y < innerHeight - bar
  }

  function openMenu(x: number, y: number) {
    if (!view) return
    const spot = spotAt(view, x - innerWidth / 2, y - (innerHeight - bar) / 2)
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
    // Touch opens the menu by its own long press, which a pinch or a two-finger drag never is.
    if (event instanceof PointerEvent && event.pointerType === 'touch') return
    openMenu(event.clientX, event.clientY)
  }

  /** The fingers on the screen, by pointer id. */
  const touches = new Set<number>()
  /** One finger held on the map, until it moves, lifts, or another joins it. */
  let press: { id: number; x: number; y: number; timer: ReturnType<typeof setTimeout> } | undefined

  function onPointerDown(event: PointerEvent) {
    if (event.pointerType !== 'touch') return
    // The first finger down has the screen to itself, whatever ids were missed lifting.
    if (event.isPrimary) touches.clear()
    touches.add(event.pointerId)
    endPress()
    if (touches.size > 1 || !onMap(event.target, event.clientY)) return
    const { pointerId: id, clientX: x, clientY: y } = event
    press = { id, x, y, timer: setTimeout(() => openMenu(x, y), LONG_PRESS_MS) }
  }

  function onPointerMove(event: PointerEvent) {
    if (event.pointerId !== press?.id) return
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > LONG_PRESS_SLOP) endPress()
  }

  function onPointerEnd(event: PointerEvent) {
    touches.delete(event.pointerId)
    endPress()
  }

  function endPress() {
    clearTimeout(press?.timer)
    press = undefined
  }

  function onKeydown(event: KeyboardEvent) {
    // Escape closes an open tooltip before what's around it.
    if (event.key === 'Escape' && document.querySelector('[role="tooltip"]:popover-open, dialog[open]')) return
    if (selection && !menu && event.key === 'Escape') {
      event.preventDefault()
      return stopSelecting()
    }
    const focused = document.activeElement
    // The panel before the comparison under it, whose moments its card may be showing.
    if (ranked && !view?.popup && !menu && event.key === 'Escape' && focused &&
      (focused === canvas || focused === document.body || focused.closest('.rankings, .rankings-toggle, .headquarters'))) {
      event.preventDefault()
      return closeRankings()
    }
    if (comparison && !view?.popup && !menu && event.key === 'Escape' && event.target instanceof Element &&
      (event.target === canvas || event.target.closest('.comparison, .compare-toggle'))) {
      event.preventDefault()
      toggleCompare()
      canvas.focus()
      return
    }
    const key = !event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase()
    // On the map, or on the toggle, the one control the clean view leaves.
    if (key === CLEAN_KEY && (focused === canvas || focused === cleanToggle)) {
      event.preventDefault()
      toggleClean()
    }
    if (focused !== canvas) return
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault()
      openMenu(innerWidth / 2, (innerHeight - bar) / 2)
    } else if (key === 'b' && basemap) {
      toggleBasemap()
    }
  }

  function menuItems(spot: Spot, shown: View): MenuItem[] {
    const coordinates = `${spot.lat.toFixed(5)}, ${spot.lng.toFixed(5)}`
    const link = `${location.origin}${location.pathname}?${placeQuery({ ...shown, lat: spot.lat, lng: spot.lng })}`
    return [
      { label: m.museum_open_in_wplace(), href: wplaceLink({ ...spot, zoom: Math.max(shown.zoom, WPLACE_MIN_ZOOM) }) },
      { label: m.museum_copy_place_link(), run: () => navigator.clipboard.writeText(link), done: m.export_link_copied() },
      { label: m.museum_copy_coordinates(), run: () => navigator.clipboard.writeText(coordinates), done: m.museum_coordinates_copied() },
      { label: m.museum_share_area(), run: () => selectTile(spot) },
      { label: m.archive_about_museum(), href: '/about' },
    ]
  }

  /** Selects the Wplace tile under `spot` for export. */
  function selectTile(spot: Spot) {
    ranked = undefined
    if (comparison) toggleCompare()
    const { x, y } = tileAt(spot.lat, spot.lng)
    selection = { x: [x * TILE_PIXELS, (x + 1) * TILE_PIXELS], y: [y * TILE_PIXELS, (y + 1) * TILE_PIXELS] }
  }

  /** Starts selecting with the middle of the view selected, or stops. */
  function toggleSelecting() {
    if (selection) return stopSelecting()
    if (!view) return
    ranked = undefined
    if (comparison) toggleCompare()
    const { width, height } = mapSize
    selection = spanning(canvasAt(view, width / 4, height / 4, mapSize), canvasAt(view, (3 * width) / 4, (3 * height) / 4, mapSize))
  }

  function stopSelecting() {
    selection = undefined
    canvas.focus()
  }

  function toggleCompare() {
    if (!view || !player) return
    if (comparison) return player.compare(undefined, 0, true)
    selection = undefined
    opened = undefined
    split = 50
    player.startComparison()
  }

  function moveDivider(value: number) {
    if (!comparison) return
    split = value
    player?.compare(comparison.at, value / 100, comparison.pinnedLeft)
  }

  /** Zooms the map at the pointer from a control lying over it. */
  function zoomThrough(event: WheelEvent & { currentTarget: HTMLElement }) {
    event.preventDefault()
    // eframe anchors wheel zoom at the last mousemove over the map. Let its
    // elementFromPoint check see the map while we supply that position.
    const control = event.currentTarget
    control.style.pointerEvents = 'none'
    canvas.dispatchEvent(new MouseEvent('mousemove', event))
    control.style.pointerEvents = ''
    canvas.dispatchEvent(new WheelEvent('wheel', event))
  }

  /** Hand the timeline to the other side without moving either picture. */
  function followSide(isLeft: boolean) {
    if (!comparison || !view || !player || isLeft !== comparison.pinnedLeft) return
    player.setPlaying(false)
    player.seek(comparison.at)
    player.compare(view.t, split / 100, !isLeft)
  }

  function stamp(t: number) {
    return new Date(t).toISOString().slice(0, 19).replace('T', ' ')
  }

  const layers = $derived(view?.layers)
</script>

<svelte:head>
  {#each MODES as mode (mode.heat)}<link rel="preload" as="image" href={mode.images[theme]} />{/each}
</svelte:head>

<svelte:window
  bind:innerWidth
  bind:innerHeight
  oncontextmenucapture={onContextMenu}
  onpointerdowncapture={onPointerDown}
  onpointermovecapture={onPointerMove}
  onpointerupcapture={onPointerEnd}
  onpointercancelcapture={onPointerEnd}
  onkeydowncapture={onKeydown}
/>

<!-- @caelestis/ui's pixel roles and slider, for the controls under the root's style. -->
<PixelStyles />
<SliderStyles />

<canvas bind:this={canvas}></canvas>
{#if regions && view && regionOpacity > 0}
  <!-- The player draws the speed menu on the same canvas as the artwork. -->
  <RegionLayer lat={view.lat} lng={view.lng} zoom={view.zoom} size={mapSize} opacity={view.popup ? 0 : regionOpacity} />
{/if}
{#if events && view && !clean && !selection && !view.popup}
  {@const layer = { place: view, size: mapSize, onVisit: visitEvent, onwheel: zoomThrough }}
  {#if comparison && left !== undefined && right !== undefined}
    <EventLayer {...layer} t={left} to={split} />
    <EventLayer {...layer} t={right} from={split} />
  {:else}
    <EventLayer {...layer} t={view.t} />
  {/if}
{/if}
{#if rankedArea && view && !clean && !view.popup}
  {@const area = screenRect(view, rankedArea, mapSize)}
  <!-- Far out a region is a few pixels: its mark stays large enough to find. -->
  {@const side = Math.max(area.width, 14)}
  <div class="ranked-area" style:height={`${mapSize.height}px`}>
    <div
      style:left={`${area.left - (side - area.width) / 2}px`}
      style:top={`${area.top - (side - area.width) / 2}px`}
      style:width={`${side}px`}
      style:height={`${side}px`}
    ></div>
  </div>
{/if}
{#if rankings && headquarters && view && !clean && !selection && !view.popup}
  {@const { lat, lng, zoom } = view}
  {@const layer = { lat, lng, zoom, rankings, size: mapSize, open: ranked?.alliance?.id, isMap: onMap, onOpen: openAlliance }}
  {#await import('../lib/rankings/Headquarters.svelte') then { default: HeadquartersLayer }}
    {#if comparison && left !== undefined && right !== undefined}
      <HeadquartersLayer {...layer} t={left} to={split} onOpen={(hq, focus) => openAlliance(hq, focus, 'left')} />
      <HeadquartersLayer {...layer} t={right} from={split} onOpen={(hq, focus) => openAlliance(hq, focus, 'right')} />
    {:else}
      <HeadquartersLayer {...layer} t={view.t} />
    {/if}
  {/await}
{/if}
<!-- Hidden rather than removed in the clean view, so a search typed keeps its place. -->
<div class="hud" class:hidden={clean}>
  <PlaceSearch
    index={`${CDN}/places/`}
    onSelect={(place) => flyTo({ ...place, zoom: ZOOM[place.kind] })}
    onSpot={(spot) => flyTo({ ...spot, zoom: spot.zoom ?? SPOT_ZOOM })}
  />
</div>

{#if view && layers}
  {#if comparison && !view.popup && left !== undefined && right !== undefined}
    <div class="comparison">
      <Divider {split} label={m.museum_compare_moments()} onChange={moveDivider} onwheel={zoomThrough} />
      {#if !clean}
        <div class="moments" role="group" aria-label={m.museum_choose_side()}>
          {#each [left, right] as time, i}
            {@const side = i === 0 ? 'left' : 'right'}
            <button
              class="caelestis-bevel"
              aria-pressed={comparison.pinnedLeft === (i === 1)}
              title={m.museum_follow_side_title({ side })}
              onclick={() => followSide(i === 0)}
            >
              <span>{m.museum_side({ side })}</span>
              <time datetime={new Date(time).toISOString()}>{m.museum_utc({ time: stamp(time) })}</time>
            </button>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
  {#if selection && player}
    <Selection place={view} size={mapSize} rect={selection} onChange={(rect) => (selection = rect)} onwheel={zoomThrough} isMap={onMap} />
    <ExportPanel
      {player}
      {view}
      look={basemap && { theme, greyscale }}
      street={basemapOn}
      flashes={flashing}
      {theme}
      rect={selection}
      anchor={screenRect(view, selection, mapSize)}
      size={mapSize}
      {preset}
      onClose={stopSelecting}
    />
  {/if}
  <div class="hud" class:hidden={clean}>
    <div class="top-right" class:raised={!!ranked}>
      <LayersMenu
        {regions}
        onRegions={(shown) => (regions = shown)}
        {regionOpacity}
        onRegionOpacity={(opacity) => (regionOpacity = opacity)}
        {events}
        onEvents={pickEvents}
        flash={layers.flash}
        onFlash={(flash) => {
          flashesHeld = false
          setLayers({ ...layers, flash })
          followAddress()
        }}
        overlays={[
          ...(basemap
            ? [
                {
                  name: m.export_street_map(),
                  key: 'B',
                  on: basemapOn,
                  onToggle: toggleBasemap,
                  show: m.layers_show_street_map({ key: 'B' }),
                  hide: m.layers_hide_street_map({ key: 'B' }),
                },
              ]
            : []),
          {
            name: m.museum_tile_grid(),
            key: 'G',
            on: layers.grid,
            onToggle: () => setLayers({ ...layers, grid: !layers.grid }),
            show: m.layers_show_tile_grid({ key: 'G' }),
            hide: m.layers_hide_tile_grid({ key: 'G' }),
          },
        ]}
        {greyscale}
        onGreyscale={basemap && pickGreyscale}
        {archives}
        archive={HISTORY_CREDIT}
        onArchives={pickArchives}
        art={layers.art}
        onArt={(art) => pickArt(layers, art)}
        theme={themeChoice}
        onTheme={pickTheme}
        {uiStyle}
        onStyle={pickStyle}
      />
    </div>
    <!-- Third in the tools' column, beneath the clean view's toggle. -->
    <button
      class="export caelestis-bevel"
      aria-label={m.archive_share_or_download()}
      title={m.museum_share_title()}
      aria-pressed={!!selection}
      onclick={toggleSelecting}
    >
      <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
        <path d="M10 3v9m-3.5-3.5L10 12l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        <path d="M3.5 12.5v3a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>
    <button
      class="compare-toggle caelestis-bevel"
      aria-label={m.museum_compare_two()}
      title={m.museum_compare_two()}
      aria-pressed={!!comparison}
      onclick={toggleCompare}
    >
      <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
        <path d="M10 1v18M7 4H2v12h5m6-12h5v12h-5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" />
        <path fill="currentColor" d="M2 4h5v12H2z" />
      </svg>
    </button>
    {#if rankings}
      <button
        class="rankings-toggle caelestis-bevel"
        aria-label={m.rankings_leaderboards()}
        title={m.rankings_leaderboards()}
        aria-pressed={!!ranked?.board}
        onclick={toggleRankings}
      >
        <!-- A podium. -->
        <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
          <path d="M7.5 16.5v-13h5v13M7.5 9h-5v7.5h15V12h-5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>
      {#if ranked && player}
        {@const opened = ranked}
        <div class="rankings">
          {#await import('../lib/rankings/RankingsPanel.svelte') then { default: RankingsPanel }}
            <RankingsPanel
              {rankings}
              t={view.t}
              allianceT={rankedT ?? view.t}
              place={view}
              size={mapSize}
              {opened}
              onChange={(next) => (ranked = next)}
              onVisit={visitBeside}
              onSeek={seekFirst}
              onRegion={outlineRegion}
              onClose={closeRankings}
            />
          {/await}
        </div>
      {/if}
    {/if}
    <!-- Last in the tools' column, where it never meets the search field. -->
    <div class="loading" class:lower={!!rankings}><Throbber active={view.loading} label={m.museum_loading_map()} chip /></div>
    <a
      class="switch-map caelestis-bevel"
      href={`https://wplace.live/?${query}`}
      onpointerenter={refreshQuery}
      onpointerdown={refreshQuery}
      onfocus={refreshQuery}
      aria-label={m.museum_open_in_wplace()}
      title={m.museum_open_in_wplace()}
    >
      <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
        {@html (uiStyle === 'pixel' ? pixelSwap : swap).body}
      </svg>
    </a>
    <div hidden={view.popup}>
      <ModeSwitcher
        {layers}
        {theme}
        pixel={uiStyle === 'pixel'}
        onChange={setLayers}
        headquarters={rankings && headquarters}
        onHeadquarters={pickHeadquarters}
      />
    </div>
  </div>
  <button
    class="clean-toggle caelestis-bevel"
    bind:this={cleanToggle}
    aria-label={m.museum_hide_controls()}
    aria-pressed={clean}
    title={clean
      ? m.museum_show_controls_title({ key: CLEAN_KEY.toUpperCase() })
      : m.museum_hide_controls_title({ key: CLEAN_KEY.toUpperCase() })}
    onclick={toggleClean}
  >
    <!-- A viewfinder's corners: just the map. -->
    <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
      <path
        d="M3 7.5V3h4.5M12.5 3H17v4.5M17 12.5V17h-4.5M7.5 17H3v-4.5"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  </button>
  <div class="corner" class:popup={view.popup}>
    {#if view.legend && ramp.length && !clean}<Legend legend={view.legend} {ramp} />{/if}
    {#if view.credit}
      {@const credit = view.credit}
      {#snippet archive()}<a href={credit.url} target="_blank" rel="noreferrer">{credit.name}</a>{/snippet}
      {#snippet maintainer()}<a href={credit.maintainerUrl} target="_blank" rel="noreferrer">{credit.maintainer}</a>{/snippet}
      <p class="credit" title={credit.note}>
        <Sentence text={m.museum_credit({ archive: slot('archive'), maintainer: slot('maintainer') })} elements={{ archive, maintainer }} />
      </p>
    {/if}
    <p class="credit"><MapCredits street={!!basemap && basemapOn} /></p>
  </div>
{/if}

<!-- Until the player shows its first frame, in the middle of the map. -->
<div class="starting"><Throbber active={!view && !error} label={m.museum_loading_player()} scale={4} /></div>

{#if menu && view}
  <MapMenu x={menu.x} y={menu.y} items={menuItems(menu.spot, view)} onClose={closeMenu} />
{/if}

{#if error}
  <pre>{error}</pre>
{/if}

<style>
  :global(:root) {
    /* The player's control bar, as BAR; none in the clean view. */
    --bar: 76px;
  }
  /* Registered as colours, so they can transition: during a change of theme (`fadePage`), and
     only then, they ease to the new look as the street map's style does. */
  @property --background { syntax: '<color>'; inherits: true; initial-value: transparent; }
  @property --surface { syntax: '<color>'; inherits: true; initial-value: transparent; }
  @property --surface-glass { syntax: '<color>'; inherits: true; initial-value: transparent; }
  @property --raised { syntax: '<color>'; inherits: true; initial-value: transparent; }
  @property --hover { syntax: '<color>'; inherits: true; initial-value: transparent; }
  @property --selected { syntax: '<color>'; inherits: true; initial-value: transparent; }
  @property --border { syntax: '<color>'; inherits: true; initial-value: transparent; }
  @property --text { syntax: '<color>'; inherits: true; initial-value: transparent; }
  @property --muted { syntax: '<color>'; inherits: true; initial-value: transparent; }
  @property --accent { syntax: '<color>'; inherits: true; initial-value: transparent; }
  :global(:root.theme-fade) {
    transition-property: --background, --surface, --surface-glass, --raised, --hover, --selected, --border, --text,
      --muted, --accent;
    transition-duration: var(--theme-fade);
    /* MapLibre's easeCubicInOut. */
    transition-timing-function: cubic-bezier(0.65, 0, 0.35, 1);
  }
  /* The stacked bar, as STACKED_BELOW and STACKED_BAR. */
  @media (max-width: 599.98px) {
    :global(:root) {
      --bar: 140px;
    }
  }
  :global(:root.clean) {
    --bar: 0px;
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
  .hud {
    display: contents;
  }
  .hud.hidden {
    display: none;
  }
  .top-right {
    position: fixed;
    /* The Layers menu opens over the clean view's toggle beneath it. */
    z-index: 1;
    top: 12px;
    right: 12px;
    display: flex;
    align-items: flex-start;
    gap: 8px;
  }
  .top-right.raised {
    z-index: 3;
  }
  /* Beneath the Layers button, where it stays in the clean view, faded until wanted; Export
     beneath it. */
  .clean-toggle,
  .switch-map,
  .compare-toggle,
  .rankings-toggle,
  .export {
    position: fixed;
    box-sizing: border-box;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    padding: 0;
    color: var(--text);
    cursor: pointer;
    transition: opacity 120ms ease-out;
    --caelestis-bevel-size: 40px;
  }
  .switch-map {
    bottom: calc(var(--bar) + 12px);
    left: 12px;
  }
  .clean-toggle,
  .export {
    top: calc(12px + 40px + 8px);
    right: 12px;
  }
  .export {
    top: calc(12px + 2 * (40px + 8px));
  }
  .compare-toggle {
    top: 156px;
    right: 12px;
  }
  .rankings-toggle {
    top: calc(12px + 4 * (40px + 8px));
    right: 12px;
  }
  .rankings {
    display: contents;
  }
  /* Which region is picked or pointed at. The light line keeps it visible on any art. */
  .ranked-area {
    position: fixed;
    inset: 0 0 auto;
    overflow: hidden;
    pointer-events: none;
  }
  .ranked-area div {
    position: absolute;
    box-sizing: border-box;
    border: 4px solid var(--caelestis-primary);
    outline: 1px solid #fff;
  }
  .comparison {
    position: fixed;
    inset: 0 0 var(--bar);
    pointer-events: none;
  }
  .moments {
    position: absolute;
    top: 12px;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    gap: 6px;
    pointer-events: auto;
  }
  .moments button {
    --caelestis-bevel-size: 44px;
    display: grid;
    place-items: center;
    min-height: 44px;
    padding: 6px 12px;
    color: var(--text);
    font: var(--size-small) / 1.4 var(--font);
    cursor: pointer;
  }
  time { white-space: nowrap; font-family: var(--mono); }
  @media (max-width: 1260px) {
    .moments { top: 60px; left: 12px; transform: none; }
  }
  @media (max-width: 520px) {
    .moments { right: 60px; }
    .moments button { flex: 1; padding-inline: 5px; }
    time { white-space: normal; max-width: 13ch; }
  }
  /* Pixel draws them as Wplace's bevelled buttons (caelestis-bevel). */
  :global([data-caelestis-style='classic']) :is(.clean-toggle, .export, .switch-map, .compare-toggle, .rankings-toggle, .moments button) {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-glass);
  }
  :global([data-caelestis-style='classic']) :is(.clean-toggle, .export, .switch-map, .compare-toggle, .rankings-toggle, .moments button):hover {
    background: var(--hover);
  }
  :global([data-caelestis-style='classic']) :is(.export, .compare-toggle, .rankings-toggle, .moments button)[aria-pressed='true'] {
    background: var(--selected);
  }
  /* Faded, yet still findable over the busiest art. */
  .clean-toggle[aria-pressed='true']:not(:hover, :focus-visible) {
    opacity: 0.6;
  }
  .clean-toggle:focus-visible,
  .switch-map:focus-visible,
  .moments button:focus-visible,
  .compare-toggle:focus-visible,
  .rankings-toggle:focus-visible,
  .export:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  @media (prefers-reduced-motion: reduce) {
    .clean-toggle {
      transition: none;
    }
  }
  /* Beneath the last tool, centred in the 40 px column. */
  .loading {
    position: fixed;
    top: calc(12px + 4 * (40px + 8px));
    right: 12px;
    display: grid;
    place-items: center;
    width: 40px;
  }
  .loading.lower {
    top: calc(12px + 5 * (40px + 8px));
  }
  .starting {
    position: fixed;
    inset: 0 0 var(--bar);
    display: grid;
    place-items: center;
    pointer-events: none;
  }
  .corner {
    position: fixed;
    right: 12px;
    bottom: calc(var(--bar) + 12px);
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 4px;
    /* Leave room for the Wplace button and the map mode tile. */
    max-width: calc(100vw - 24px - 40px - 8px - 64px - 12px);
    font: var(--size-tiny) / 1.4 var(--font);
  }
  .corner :global(.legend) {
    max-width: calc(100% - 24px);
    margin-bottom: 4px;
  }
  /* The stacked speed menu opens into the credits on narrow screens. */
  @media (max-width: 800px) {
    .corner.popup {
      bottom: auto;
      top: 60px;
      right: 60px;
      max-width: calc(100vw - 72px);
    }
  }
  .credit {
    margin: 0;
    padding: 2px 6px;
    border-radius: min(4px, var(--radius));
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
    font: var(--size) / 1.5 var(--mono);
    white-space: pre-wrap;
  }
</style>
