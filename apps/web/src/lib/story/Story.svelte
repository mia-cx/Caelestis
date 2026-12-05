<script lang="ts">
  import type { AppearanceEditorIntent, OverlayControlsIntent } from '@caelestis/ui/elements'
  import { flushSync, onMount, type Snippet, untrack } from 'svelte'
  import { OverlayAppearance } from '../demo/appearance.svelte.js'
  import type { Cell } from '../demo/artwork.js'
  import { loadElements } from '../demo/elements.js'
  import { closeSurface, openSurface } from '@caelestis/ui/motion'
  import { FADE_MS } from '@caelestis/shared'
  import { handleDemoShortcut } from '../demo/shortcuts.js'
  import {
    type CellLayer,
    type Context2D,
    colourShown,
    drawCellMarkers,
    drawCells,
    unpaintedShare,
  } from '../demo/render.js'
  import { Life } from './life.js'
  import { drawDraft, drawTag, drawViewport } from './presence.js'
  import {
    type Camera,
    cameraAt,
    FRIENDS,
    type Glide,
    glideDuration,
    glideEnd,
    HERO,
    MARKERS,
    MARKERS_CELL,
    type Stage,
    STUDIO,
    stop,
  } from './scene.js'
  import type { FarState, Region } from './sky.js'
  import { UNIVERSE } from './universe.js'
  import { WheelZoom } from './wheel.js'
  import { MOON_CENTRE, STUDIO_CENTRE } from './world.js'
  import { StudioScene } from '../studio/scene.svelte.js'
  import StudioPanel from '../studio/StudioPanel.svelte'

  /**
   * The homepage: one sticky map canvas behind a deck of full-screen slides. On the first, the
   * visitor paints the moon, drawn into a slot in the page layout, and styles the overlay from
   * the settings below it. On the second the camera zooms out over the sky, and the visitor pans,
   * zooms and paints the stars. Arriving at a slide glides the camera to its scene, and past the
   * first the settings fold into an Appearance button.
   */
  let {
    hero,
    chapters,
  }: { hero: Snippet; chapters: readonly { readonly id: string; readonly content: Snippet }[] } =
    $props()

  /** The sky's closest zoom, in CSS pixels per cell. */
  const SKY_MAX_CELL = 48
  /** From this many CSS pixels per cell, where a stamp shows its shape, stars draw cell by cell; below, from the sky's tile pyramid. */
  const NEAR_CELL = 4
  /** How much of the sky the hero text hides at most, and the CSS pixels over which that fades out. */
  const SCRIM = 0.7
  const SCRIM_FADE = 240
  /** How far down the header's own fade reaches, in CSS pixels. */
  const HEADER_SCRIM = 140
  /** How far a mouse moves before a press on the sky pans instead of painting. */
  const DRAG_THRESHOLD = 4
  /** From this width the text sits beside the art; below it, under. Tailwind's lg, as the layout's. */
  const WIDE = '(min-width: 64rem)'
  /**
   * From this many CSS pixels per cell, at rest, cells round to whole pixels so neighbours meet
   * without hairlines. Below it cells draw as plain squares batched into one path, which leaves no
   * seams at any size, so the zoom stays continuous there.
   */
  const WHOLE_FROM = 3
  /** How far an arrow key pans the sky, as a share of the screen, and how much a zoom key zooms. */
  const KEY_PAN = 0.125
  const KEY_ZOOM = 1.5
  /** Focused elements that use Space themselves. */
  const CONTROLS =
    'a[href], button, input, select, textarea, summary, [contenteditable], [role="button"], [role="switch"], [role="checkbox"], [role="slider"], [role="option"], [role="tab"]'
  /** Wheel events closer together than this belong to one gesture, trackpad momentum included. */
  const WHEEL_GESTURE_GAP_MS = 160

  const appearance = new OverlayAppearance()
  let panning = $state(false)
  let chapter = $state(HERO)
  let inStory = $state(true)
  let section = $state<HTMLElement>()
  let canvas = $state<HTMLCanvasElement>()
  let moonSlot = $state<HTMLElement>()
  let heroSlide = $state<HTMLElement>()
  let heroCopy = $state<HTMLElement>()
  /** Each chapter slide's body, its text and controls, measured for the room left above them. */
  const bodies: HTMLElement[] = []
  /** The studio's planet, for its panels; the canvas effect creates it. */
  let studioScene = $state.raw<StudioScene>()

  /** The extension's overlay menu and rail button, once their elements are defined. */
  let elementsReady = $state(false)
  /** The settings opened from the Appearance button past the hero. */
  let popover = $state(false)
  /** The hero shows just the pixel style presets; past it, the Appearance button holds them all. */
  const presetsShown = $derived(chapter === HERO)
  const popoverShown = $derived(chapter !== HERO && popover && inStory)
  const buttonShown = $derived(inStory && chapter !== HERO)
  /** The menu is laid out while it opens, stays open, or plays its close. */
  let menuLaidOut = $state(false)
  let menu = $state<HTMLElement>()
  const presets = $derived(appearance.menu.appearance.pixelPresets)

  const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

  /**
   * Morph the settings between their forms as one view transition: each hero preset shares a
   * `preset-n` name with a stand-in on the Appearance button, so leaving the hero gathers them
   * into it and coming back fans them out again.
   */
  function morph(update: () => void) {
    if (!document.startViewTransition || reducedMotion()) return update()
    document.startViewTransition(() => flushSync(update))
  }
  const toggleSettings = () => (popover = !popover)
  const closeSettings = () => (popover = false)

  // The menu opens and closes with the extension's own surface motion, as from its rail.
  $effect(() => {
    const element = menu
    if (!element) return
    if (popoverShown) {
      menuLaidOut = true
      openSurface(element)
    } else if (untrack(() => menuLaidOut)) {
      closeSurface(element, () => (menuLaidOut = false))
    }
  })

  /** Clicks on a rail control's host: the real button lives in its shadow root. */
  const pressed = (run: () => void) => (host: HTMLElement) => {
    host.addEventListener('click', run)
    return () => host.removeEventListener('click', run)
  }

  /**
   * In the studio the draft shows as it will paint: Full pixel at full opacity. On the way out the
   * visitor's own look comes back, with anything they changed meanwhile.
   */
  function studioLook(entering: boolean) {
    if (entering) appearance.showOver('full', { opacity: 1 })
    else appearance.restore()
  }

  function menuIntent(event: CustomEvent<OverlayControlsIntent>) {
    const intent = event.detail
    if (intent.type === 'close') closeSettings()
    else if (intent.type === 'appearance') appearance.handle(intent.intent)
  }

  onMount(() => {
    loadElements().then(() => (elementsReady = true))
  })

  $effect(() => {
    if (!section || !canvas || !moonSlot || !heroSlide || !heroCopy) return
    const root = section
    const target = canvas
    const slot = moonSlot
    const slide = heroSlide
    const heroText = heroCopy
    const ctx = target.getContext('2d')
    if (!ctx) return
    const life = new Life((version, level, x, y) => `/sky/${version}/${level}/${x}/${y}.png`)
    let stage: Stage = { width: 0, height: 0, wide: false }
    /** The visitor's view of the sky: the cell at the moon's place on screen, and the zoom. */
    let sky = { x: MOON_CENTRE.x, y: MOON_CENTRE.y, cellSize: MARKERS_CELL }
    const wheelZoom = new WheelZoom((cellSize) => {
      const { min, max } = skyZoom()
      return clamp(cellSize, min, max)
    })
    /** Where the last wheel event pointed, which an easing notch zooms around. */
    let wheelPoint = { x: 0, y: 0 }
    /**
     * The active chapter. Kept here, not in `chapter`, so reading it never makes this effect
     * depend on it; `chapter` mirrors it for the markup.
     */
    let active = HERO
    /** The studio's planet. Kept here too, so creating it never reruns this effect. */
    let studio: StudioScene | undefined
    const STUDIO_START = { x: STUDIO_CENTRE.x - 40, y: STUDIO_CENTRE.y - 38, w: 80, h: 75 }
    let glide: Glide | undefined
    let visible = false
    let frame = 0

    const measure = () => {
      const ratio = devicePixelRatio
      const width = target.clientWidth
      const height = target.clientHeight
      // The layout's breakpoint, not the canvas width, which a classic scrollbar narrows.
      stage = { width, height, wide: matchMedia(WIDE).matches }
      target.width = Math.round(width * ratio)
      target.height = Math.round(height * ratio)
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    }

    /**
     * Where the moon sits on screen. Side by side with the text, it is its slot's place with the
     * page at the top, so scrolling on into the sky only zooms out around it. Stacked over the
     * text on narrow screens, it follows its slot as the page scrolls.
     */
    const moonFocus = () => {
      const box = slot.getBoundingClientRect()
      const anchor = (stage.wide ? slide : target).getBoundingClientRect()
      return {
        fx: (box.left + box.width / 2 - anchor.left) / stage.width,
        fy: (box.top + box.height / 2 - anchor.top) / stage.height,
      }
    }

    /**
     * The container's right third, where the sky and friends slides keep their subject, with the
     * page at the top like the moon's slot.
     */
    const thirdsFocus = () => {
      const grid = heroText.parentElement
      if (!grid) return moonFocus()
      const box = grid.getBoundingClientRect()
      const style = getComputedStyle(grid)
      const left = box.left + Number.parseFloat(style.paddingLeft)
      const width = box.width - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight)
      return { fx: (left + (width * 2) / 3 - slide.getBoundingClientRect().left) / stage.width, fy: moonFocus().fy }
    }

    const heroCamera = (): Camera => {
      const box = slot.getBoundingClientRect()
      const fit = Math.max(4, Math.floor(Math.min(box.width / 13, box.height / 16)))
      return { ...MOON_CENTRE, cellSize: fit, ...moonFocus() }
    }

    /** The sky never zooms out past the universe filling the screen, so its edges never show. */
    const skyZoom = () => ({
      min: Math.max(stage.width / UNIVERSE.w, stage.height / UNIVERSE.h),
      max: SKY_MAX_CELL,
    })
    const clamp = (value: number, min: number, max: number) =>
      min > max ? (min + max) / 2 : Math.min(max, Math.max(min, value))

    /**
     * On narrow screens, the height free above a slide's text and controls, where its art sits.
     * Slides snap to the top of the screen, so it is how far below the slide's top they start.
     */
    const roomAbove = (chapter: number) => {
      const body = bodies[chapter - 1]
      if (stage.wide || !body) return stage.height
      const top = Math.min(...Array.from(body.children, (child) => child.getBoundingClientRect().top))
      return Math.min(stage.height, top - body.getBoundingClientRect().top)
    }

    const skyCamera = (chapter = active): Camera => {
      // The sky and friends slides keep their subject on the container's right third. The studio
      // centres its planet between the text and its windows. Narrow, each centres in the room
      // above its text.
      const room = roomAbove(chapter)
      const { fx, fy } =
        chapter === STUDIO || (chapter === FRIENDS && !stage.wide)
          ? stop(chapter, stage, studio?.bounds() ?? STUDIO_START, room)
          : stage.wide
            ? thirdsFocus()
            : { fx: 0.5, fy: room / 2 / stage.height }
      // The size it draws at, so bounds, drawing and the pointer all agree.
      const { min, max } = skyZoom()
      const zoom = clamp(sky.cellSize, min, max)
      const cellSize = zoom >= WHOLE_FROM && !wheelZoom.easing ? Math.round(zoom) : zoom
      const across = stage.width / cellSize
      const down = stage.height / cellSize
      return {
        x: clamp(sky.x, UNIVERSE.x + fx * across, UNIVERSE.x + UNIVERSE.w - (1 - fx) * across),
        y: clamp(sky.y, UNIVERSE.y + fy * down, UNIVERSE.y + UNIVERSE.h - (1 - fy) * down),
        cellSize,
        fx,
        fy,
      }
    }

    /**
     * Move the sky's view, kept inside the universe. The zoom stays as asked, unrounded, so small
     * steps add up.
     */
    const setSky = (next: typeof sky) => {
      const { min, max } = skyZoom()
      sky = { ...next, cellSize: clamp(next.cellSize, min, max) }
      const { x, y } = skyCamera()
      sky = { ...sky, x, y }
    }

    /**
     * Each slide's camera as it draws at rest, its cell size as `project` snaps it. Flights leave
     * from and land on exactly this, so nothing jumps as one starts or settles.
     */
    const resting = (index: number): Camera => (index === HERO ? heroCamera() : skyCamera(index))

    const gliding = (now: number) => glide !== undefined && now < glideEnd(glide)

    /** The planet fades in on the studio slide and out on leaving it. */
    let planetFade = { in: false, at: Number.NEGATIVE_INFINITY }
    const planetOpacity = (now: number) => {
      const done = reducedMotion() ? 1 : Math.min(1, (now - planetFade.at) / FADE_MS)
      return planetFade.in ? done : 1 - done
    }

    // A glide back to the hero aims at the live hero camera, since the slot moves as the page scrolls.
    const current = (now: number): Camera =>
      glide && gliding(now)
        ? cameraAt(active === HERO ? { ...glide, to: resting(HERO) } : glide, now)
        : resting(active)

    // The active chapter is the last one whose top has crossed the middle of the viewport.
    const scroll = () => {
      const middle = innerHeight / 2
      let next = HERO
      root.querySelectorAll<HTMLElement>('[data-chapter]').forEach((el, index) => {
        if (el.getBoundingClientRect().top <= middle) next = index
      })
      const now = performance.now()
      // The planet shows on the studio slide only, so it fades out on the way on to the slides
      // after the story too. A fade turning back midway starts from where it got to.
      const planetIn = next === STUDIO && root.getBoundingClientRect().bottom > middle
      if (planetIn !== planetFade.in) {
        const shown = planetOpacity(now)
        planetFade = { in: planetIn, at: now - (planetIn ? shown : 1 - shown) * FADE_MS }
      }
      if (next === active) return
      // The flight leaves from wherever the camera is now, before the next slide's view replaces it.
      const from = current(now)
      // Each visit to the sky starts from the same zoom-out.
      if (next === MARKERS) sky = { ...MOON_CENTRE, cellSize: MARKERS_CELL }
      // The studio loads Ditherette, so it waits until the visitor is a slide away.
      if (next >= FRIENDS && !studio) studioScene = studio = new StudioScene(STUDIO_CENTRE)
      // The friends slide frames the alliance, the studio its planet wherever it was left.
      if (next === FRIENDS || next === STUDIO) {
        const { x, y, cellSize } = stop(next, stage, studio?.bounds() ?? STUDIO_START, roomAbove(next))
        sky = { x, y, cellSize }
      }
      glide = {
        from,
        to: resting(next),
        start: now,
        duration: reducedMotion() ? 0 : glideDuration(next),
        width: stage.width,
      }
      // Leaving the hero folds its settings into the Appearance button; coming back unfolds them.
      const crossesHero = (next === HERO) !== (active === HERO)
      if ((next === STUDIO) !== (active === STUDIO)) untrack(() => studioLook(next === STUDIO))
      active = next
      const show = () => {
        chapter = next
        // The studio's panels take the popover's place.
        if (next === HERO || next === STUDIO) popover = false
      }
      if (crossesHero) morph(show)
      else show()
    }

    // At rest, cells from WHOLE_FROM up snap to whole CSS pixels so neighbours meet without
    // hairlines, and below it the origin snaps to whole device pixels, so a pan shifts the last
    // drawing rather than redrawing it. While the camera flies, fractional values keep it smooth.
    const project = (camera: Camera, snap: boolean) => {
      const whole = snap && camera.cellSize >= WHOLE_FROM
      const cs = whole ? Math.round(camera.cellSize) : camera.cellSize
      const ox = camera.fx * stage.width - camera.x * cs
      const oy = camera.fy * stage.height - camera.y * cs
      if (whole) return { cs, ox: Math.round(ox), oy: Math.round(oy) }
      const ratio = devicePixelRatio
      const device = (value: number) => Math.round(value * ratio) / ratio
      return snap ? { cs, ox: device(ox), oy: device(oy) } : { cs, ox, oy }
    }

    // ---- The visitor's canvas, like Wplace. On the moon they paint and erase; in the sky they
    // also pan and zoom, and paint the stars. ----
    /** Input reaches the canvas behind every story slide, once the camera rests. */
    const steering = (now: number) => active <= STUDIO && !gliding(now)
    /** Past the hero the map is the visitor's to look around, as on Wplace: pan, zoom and paint. */
    const exploring = () => active !== HERO
    /**
     * A press or a new wheel gesture mid-flight takes the camera where it is, on the slides the
     * visitor steers: the flight ends there and the sky's view takes over from the same place.
     */
    const takeOver = (now: number, point = { x: stage.width / 2, y: stage.height / 2 }) => {
      if (!glide || !gliding(now) || !exploring()) return
      const camera = current(now)
      glide = { ...glide, duration: now - glide.start }
      // The cell under the pointer stays put, though the view may settle to a whole cell size.
      const worldX = camera.x + (point.x - camera.fx * stage.width) / camera.cellSize
      const worldY = camera.y + (point.y - camera.fy * stage.height) / camera.cellSize
      sky = { ...sky, cellSize: camera.cellSize }
      const after = skyCamera()
      setSky({
        x: worldX - (point.x - after.fx * stage.width) / after.cellSize,
        y: worldY - (point.y - after.fy * stage.height) / after.cellSize,
        cellSize: camera.cellSize,
      })
    }
    const local = (event: { clientX: number; clientY: number }) => {
      const rect = target.getBoundingClientRect()
      return { x: event.clientX - rect.left, y: event.clientY - rect.top }
    }
    const paint = (point: { x: number; y: number }, erase: boolean) => {
      const { cs, ox, oy } = project(resting(active), true)
      const key = `${Math.floor((point.x - ox) / cs)},${Math.floor((point.y - oy) / cs)}`
      life.brush(key, erase, exploring())
    }
    /** Zoom the sky to `cellSize`, keeping the cell under `point` where it is. */
    const zoomAt = (cellSize: number, point: { x: number; y: number }) => {
      const { cs, ox, oy } = project(skyCamera(), true)
      const worldX = (point.x - ox) / cs
      const worldY = (point.y - oy) / cs
      const { min, max } = skyZoom()
      sky = { ...sky, cellSize: clamp(cellSize, min, max) }
      const after = skyCamera()
      setSky({
        ...sky,
        x: worldX - (point.x - after.fx * stage.width) / after.cellSize,
        y: worldY - (point.y - after.fy * stage.height) / after.cellSize,
      })
    }
    const centre = () => ({ x: stage.width / 2, y: stage.height / 2 })
    /** The sky from the keyboard, with the canvas focused: arrows pan, plus and minus zoom. */
    const keyPan: Record<string, readonly [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    }
    const canvasKey = (event: KeyboardEvent) => {
      if (!exploring() || event.altKey || event.ctrlKey || event.metaKey) return
      const pan = keyPan[event.key]
      const zoom = event.key === '+' || event.key === '=' ? KEY_ZOOM : event.key === '-' ? 1 / KEY_ZOOM : 0
      if (!pan && !zoom) return
      // Claimed even mid-flight, so the arrows never page away from the focused map.
      event.preventDefault()
      takeOver(performance.now())
      if (!steering(performance.now()) || editing) return
      wheelZoom.stop()
      if (zoom) return zoomAt(sky.cellSize * zoom, centre())
      if (!pan) return
      const cs = skyCamera().cellSize
      setSky({
        ...sky,
        x: sky.x + (pan[0] * stage.width * KEY_PAN) / cs,
        y: sky.y + (pan[1] * stage.height * KEY_PAN) / cs,
      })
    }

    let hover: { x: number; y: number } | undefined
    let spaceHeld = false
    let erasing = false
    /** A mouse button held on the moon paints every pixel it crosses. */
    let stroke = false
    let press: { x: number; y: number; panX: number; panY: number; moved: boolean } | undefined
    const touches = new Map<number, { x: number; y: number }>()
    let pinch: { distance: number; zoom: number } | undefined
    const spread = () => {
      const [a, b] = [...touches.values()]
      return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0
    }

    /**
     * Who the wheel gesture under way belongs to, decided by where it starts: the map, on the slides
     * the visitor steers, or the page, which pages through the slides. Its momentum keeps that
     * owner, so a swipe that paged here never turns into a zoom, and the other way round.
     */
    let wheelOwner: 'map' | 'page' = 'page'
    let lastWheel = 0
    // On the moon the wheel pages through the slides; on the map it zooms, as on Wplace. Heard on
    // the window before anything else, so a map gesture that drifts over the slide text or a menu
    // still zooms and never reaches the deck.
    const wheel = (event: WheelEvent) => {
      const now = performance.now()
      if (now - lastWheel >= WHEEL_GESTURE_GAP_MS) {
        wheelOwner = exploring() && event.composedPath().includes(target) ? 'map' : 'page'
        // A new gesture on the map takes a flight over where it is.
        if (wheelOwner === 'map') takeOver(now, local(event))
      }
      lastWheel = now
      if (wheelOwner !== 'map') return
      event.preventDefault()
      if (!steering(now) || editing) return
      wheelPoint = local(event)
      const cellSize = wheelZoom.wheel(event, sky.cellSize, now)
      if (cellSize) zoomAt(cellSize, wheelPoint)
    }
    /** The studio's planet took the press: its handles and body move and resize it. */
    let editing = false
    const studioReady = () => active === STUDIO && !gliding(performance.now()) && studio
    const down = (event: PointerEvent) => {
      const point = local(event)
      takeOver(performance.now(), point)
      const touch = event.pointerType === 'touch' && exploring()
      if (touch) touches.set(event.pointerId, point)
      if (touch && touches.size >= 2) {
        // Two fingers pinch the map, whichever of them is on the planet. One that was dragging the
        // planet puts it back where the drag found it.
        if (editing) studio?.cancel()
        editing = false
      } else if (studioReady() && studio?.down(point, event)) {
        editing = true
        target.setPointerCapture(event.pointerId)
        return
      }
      if (!steering(performance.now())) return
      if (touch && touches.size === 2) {
        press = undefined
        wheelZoom.stop()
        pinch = { distance: spread(), zoom: sky.cellSize }
        return
      }
      if (event.button === 2) {
        erasing = true
        paint(point, true)
      } else if (event.button === 0 && !exploring() && event.pointerType === 'mouse') {
        stroke = true
        paint(point, false)
      } else if (event.button === 0) {
        // In the sky a press pans unless it stays put. A touch on the moon waits for the tap,
        // so a swipe still pages.
        press = { ...point, panX: sky.x, panY: sky.y, moved: false }
      }
      target.setPointerCapture(event.pointerId)
    }
    const move = (event: PointerEvent) => {
      const point = local(event)
      hover = point
      // A mouse back over the map with no button held was released somewhere the canvas never
      // heard, so whatever it was dragging ends here.
      const dragging = editing || press !== undefined || stroke || erasing
      if (dragging && event.pointerType === 'mouse' && event.buttons === 0) release(event, false)
      if (touches.has(event.pointerId)) touches.set(event.pointerId, point)
      if (editing) studio?.move(point, event)
      target.style.cursor = (studioReady() && studio?.cursor(point)) || ''
      if (editing) return
      if (!steering(performance.now())) return
      if (pinch && pinch.distance > 0) {
        // A pinch zooms around the point between the fingers.
        const [a, b] = [...touches.values()]
        if (a && b) zoomAt((pinch.zoom * spread()) / pinch.distance, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
        return
      }
      if (erasing) paint(point, true)
      else if (stroke || spaceHeld) paint(point, false)
      if (!press) return
      const dx = point.x - press.x
      const dy = point.y - press.y
      if (!press.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
      press.moved = true
      if (!exploring()) return
      panning = true
      const cs = project(skyCamera(), true).cs
      setSky({ ...sky, x: press.panX - dx / cs, y: press.panY - dy / cs })
    }
    const release = (event: PointerEvent, tap: boolean) => {
      touches.delete(event.pointerId)
      if (touches.size < 2) pinch = undefined
      if (editing) {
        editing = false
        studio?.up()
        return
      }
      if (tap && press && !press.moved && event.button === 0) paint(local(event), false)
      press = undefined
      stroke = false
      erasing = false
      panning = false
    }
    const up = (event: PointerEvent) => release(event, true)
    const cancel = (event: PointerEvent) => release(event, false)
    const leave = () => (hover = undefined)
    const keydown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || !hover || !steering(performance.now())) return
      // A focused control keeps its Space, as a button or a switch presses with it.
      if (event.composedPath().some((node) => node instanceof Element && node.matches(CONTROLS))) return
      event.preventDefault()
      spaceHeld = true
      paint(hover, false)
    }
    /** Caelestis's own shortcuts: overlay keys everywhere, undo and redo in the studio. */
    const shortcut = (event: KeyboardEvent) => {
      const targets = { appearance, studio: active === STUDIO ? studio : undefined }
      if (handleDemoShortcut(event, targets)) event.preventDefault()
    }
    /** A peek ends when the window loses the key that held it, as in the extension. */
    const unpeek = () => {
      appearance.peeking = false
    }
    const keyup = (event: KeyboardEvent) => {
      if (event.code === 'Space') spaceHeld = false
    }
    const menu = (event: Event) => {
      if (steering(performance.now())) event.preventDefault()
    }

    // ---- Drawing ----
    /** The sky as last drawn: `look` is everything it depends on but where it sits, at `ox`, `oy`. */
    let skyCache: { look: string; ox: number; oy: number; image: OffscreenCanvas } | undefined
    /** The canvas the next drawing goes into, swapped with the last one's. */
    let spareSky: OffscreenCanvas | undefined

    /** How the sky draws now: far out from the tile pyramid, or close up, with its nebulae or not yet. */
    type SkyPlan = { readonly far: FarState } | { readonly nebulae: boolean }

    /** The sky: nebulae and stars cell by cell close up, from the sky's tile pyramid far out, markers on top. */
    const renderSky = (
      sky: Context2D,
      stars: Omit<CellLayer, 'cells'>,
      region: Region,
      plan: SkyPlan,
    ) => {
      const { cellSize: cs, originX: ox, originY: oy, appearance: look } = stars
      const view = { cs, ox, oy, width: stage.width, height: stage.height }
      if ('nebulae' in plan) {
        if (plan.nebulae) life.sky.drawNebulae(sky, view, region)
        // Cells just outside the region spill into it: stamps past their cell, and crosshairs.
        const spill = 3 + (look.markerSize / 2 + look.markerThickness) / cs
        const left = (region.x - ox) / cs - spill
        const top = (region.y - oy) / cs - spill
        const right = (region.x + region.width - ox) / cs + spill
        const bottom = (region.y + region.height - oy) / cs + spill
        drawCells(sky, { ...stars, cells: life.sky.within(left, top, right, bottom) })
        return
      }
      sky.globalAlpha = look.opacity
      life.sky.drawFar(sky, view, region, plan.far)
      sky.globalAlpha = 1
      drawCellMarkers(sky, { ...stars, cells: life.damagedStars() })
    }

    /**
     * The strips of the canvas a move by `dx`, `dy` uncovers: a full-height one at the side and,
     * beside it, one along the top or bottom, so a diagonal move draws the corner once.
     */
    const uncovered = (dx: number, dy: number): Region[] => {
      const { width, height } = stage
      const side = Math.abs(dx)
      const strips: Region[] = []
      if (dx > 0) strips.push({ x: 0, y: 0, width: dx, height })
      if (dx < 0) strips.push({ x: width + dx, y: 0, width: -dx, height })
      const x = dx > 0 ? dx : 0
      if (dy > 0) strips.push({ x, y: 0, width: width - side, height: dy })
      if (dy < 0) strips.push({ x, y: height + dy, width: width - side, height: -dy })
      return strips
    }

    /**
     * Draw the sky from its cache. Most frames change nothing in it, so they are one copy. A pan
     * only moves it, so the last drawing shifts by the move and only the strips it uncovers are
     * drawn, a few pixels a frame instead of the whole screen. Tiles still on their way draw as
     * stand-ins until a whole level is in, then the level swaps in at once, so it never fills in
     * tile by tile. Anything else redraws it whole.
     */
    const drawSky = (stars: Omit<CellLayer, 'cells'>) => {
      const ratio = ctx.getTransform().a
      const { cellSize: cs, originX: ox, originY: oy, appearance } = stars
      const view = { cs, ox, oy, width: stage.width, height: stage.height }
      const shown = colourShown(appearance)
      const filter = appearance.hiddenColours.join()
      const plan: SkyPlan =
        cs >= NEAR_CELL
          ? { nebulae: life.sky.settleNebulae(view, shown, filter) }
          : { far: life.sky.settleFar(view, ratio, shown, filter, hover) }
      const look = [
        stars.cellSize,
        target.width,
        target.height,
        stars.dark,
        life.version,
        JSON.stringify(stars.appearance),
        'nebulae' in plan ? plan.nebulae : plan.far.key,
      ].join('|')
      const last = skyCache
      const dx = last ? stars.originX - last.ox : 0
      const dy = last ? stars.originY - last.oy : 0
      const settled = last?.look === look
      if (!(settled && dx === 0 && dy === 0)) {
        // Shifting by a fraction of a device pixel would blur it, so that redraws whole.
        const shifts =
          settled &&
          Number.isInteger(dx * ratio) &&
          Number.isInteger(dy * ratio) &&
          Math.abs(dx) < stage.width &&
          Math.abs(dy) < stage.height
        const image =
          spareSky?.width === target.width && spareSky.height === target.height
            ? spareSky
            : new OffscreenCanvas(target.width, target.height)
        const sky = image.getContext('2d')
        if (!sky) return
        sky.resetTransform()
        sky.clearRect(0, 0, image.width, image.height)
        if (shifts && last) sky.drawImage(last.image, dx * ratio, dy * ratio)
        sky.setTransform(ctx.getTransform())
        const regions = shifts
          ? uncovered(dx, dy)
          : [{ x: 0, y: 0, width: stage.width, height: stage.height }]
        for (const region of regions) {
          sky.save()
          sky.beginPath()
          sky.rect(region.x, region.y, region.width, region.height)
          sky.clip()
          renderSky(sky, stars, region, plan)
          sky.restore()
        }
        spareSky = last?.image
        skyCache = { look, ox: stars.originX, oy: stars.originY, image }
      }
      if (skyCache) ctx.drawImage(skyCache.image, 0, 0, stage.width, stage.height)
    }

    /** How much of the hero is on screen: 1 at the top of the page, 0 a screen further down. */
    const heroScrim = () => Math.min(1, Math.max(0, 1 + slide.getBoundingClientRect().top / stage.height))

    const draw = (now: number) => {
      const reduced = reducedMotion()
      if (!steering(now) || editing) wheelZoom.stop()
      const notch = wheelZoom.frame(sky.cellSize, now)
      if (notch) zoomAt(notch, wheelPoint)
      const moving = gliding(now) || wheelZoom.easing
      const { cs, ox, oy } = project(current(now), !moving)
      const arrived = glide ? now - glideEnd(glide) : Number.POSITIVE_INFINITY

      ctx.fillStyle = getComputedStyle(target).color
      ctx.fillRect(0, 0, stage.width, stage.height)
      const layer = {
        cellSize: cs,
        originX: ox,
        originY: oy,
        appearance: appearance.shown,
        // The site is always dark, so the contrast outline is always white.
        dark: true,
      }
      // The sky sits behind everything, the hero included.
      drawSky({ ...layer, unpainted: life.starsUnpainted })
      // Behind the hero text the sky fades towards the page, so the copy reads; the moon stays bright.
      const scrim = heroScrim()
      if (scrim > 0) {
        const box = heroText.getBoundingClientRect()
        // The fade runs from the copy's far edge on for SCRIM_FADE, wherever the copy has scrolled.
        const start = stage.wide ? box.right : box.bottom
        const gradient = stage.wide
          ? ctx.createLinearGradient(start, 0, start + SCRIM_FADE, 0)
          : ctx.createLinearGradient(0, start, 0, start + SCRIM_FADE)
        const hide = `rgb(0 0 0 / ${SCRIM * scrim})`
        gradient.addColorStop(0, hide)
        gradient.addColorStop(1, 'rgb(0 0 0 / 0)')
        // The header's links lie over the sky too.
        const header = ctx.createLinearGradient(0, 0, 0, HEADER_SCRIM)
        header.addColorStop(0, hide)
        header.addColorStop(1, 'rgb(0 0 0 / 0)')
        // Erasing shows the page background behind the canvas, so this fades in either colour scheme.
        ctx.globalCompositeOperation = 'destination-out'
        for (const fade of [gradient, header]) {
          ctx.fillStyle = fade
          ctx.fillRect(0, 0, stage.width, stage.height)
        }
        ctx.globalCompositeOperation = 'source-over'
      }
      const moon = life.moonCells
      drawCells(ctx, { ...layer, cells: moon, unpainted: unpaintedShare(moon) })

      // The planet is the studio slide's draft, so it shows only there.
      studio?.draw(ctx, { cs, ox, oy }, layer.appearance, layer.dark, planetOpacity(now))

      if (active !== FRIENDS || arrived < 0) return
      const elapsed = reduced ? Number.POSITIVE_INFINITY : arrived
      if (!reduced) life.step(elapsed)
      const ratio = devicePixelRatio
      for (const viewport of life.viewports(elapsed)) {
        if (viewport.opacity <= 0) continue
        ctx.globalAlpha = viewport.opacity
        const rect = {
          x: Math.round(ox + viewport.x * cs),
          y: Math.round(oy + viewport.y * cs),
          w: Math.round(viewport.w * cs),
          h: Math.round(viewport.h * cs),
        }
        drawViewport(ctx, rect, viewport.colour, viewport.painting, ratio)
        // A name follows its screen to the canvas edge, but not once the screen is wholly past it.
        const onScreen =
          rect.x < stage.width && rect.y < stage.height && rect.x + rect.w > 0 && rect.y + rect.h > 0
        if (onScreen) drawTag(ctx, viewport.name, rect, viewport.colour, stage)
        ctx.globalAlpha = 1
      }
      for (const draft of life.drafts()) drawDraft(ctx, draft.cells, draft.colour, { cs, ox, oy }, ratio)
    }

    const loop = (now: number) => {
      frame = 0
      if (!visible) return
      draw(now)
      frame = requestAnimationFrame(loop)
    }

    const resize = new ResizeObserver(() => {
      measure()
      scroll()
    })
    resize.observe(target)
    const seen = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? false
      inStory = visible
      if (visible && frame === 0) frame = requestAnimationFrame(loop)
    })
    seen.observe(root)
    addEventListener('scroll', scroll, { passive: true })
    addEventListener('wheel', wheel, { capture: true, passive: false })
    target.addEventListener('keydown', canvasKey)
    target.addEventListener('pointerdown', down)
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', up)
    target.addEventListener('pointercancel', cancel)
    target.addEventListener('lostpointercapture', cancel)
    target.addEventListener('pointerleave', leave)
    target.addEventListener('contextmenu', menu)
    addEventListener('keydown', keydown)
    addEventListener('keyup', keyup)
    addEventListener('keydown', shortcut)
    addEventListener('keyup', shortcut)
    addEventListener('blur', unpeek)
    document.addEventListener('visibilitychange', unpeek)
    measure()
    scroll()

    return () => {
      studio?.destroy()
      resize.disconnect()
      seen.disconnect()
      removeEventListener('scroll', scroll)
      removeEventListener('wheel', wheel, { capture: true })
      target.removeEventListener('keydown', canvasKey)
      target.removeEventListener('pointerdown', down)
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', up)
      target.removeEventListener('pointercancel', cancel)
      target.removeEventListener('lostpointercapture', cancel)
      target.removeEventListener('pointerleave', leave)
      target.removeEventListener('contextmenu', menu)
      removeEventListener('keydown', keydown)
      removeEventListener('keyup', keyup)
      removeEventListener('keydown', shortcut)
      removeEventListener('keyup', shortcut)
      removeEventListener('blur', unpeek)
      document.removeEventListener('visibilitychange', unpeek)
      cancelAnimationFrame(frame)
    }
  })
</script>


<section bind:this={section} class="grid">
  <div class="sticky top-0 h-dvh [grid-area:1/1]">
    <canvas
      bind:this={canvas}
      class="block size-full text-[var(--paper)] {chapter === HERO ? 'touch-pan-y' : 'touch-none'} {panning
        ? 'cursor-grabbing'
        : chapter <= STUDIO
          ? 'cursor-crosshair'
          : ''}"
      tabindex={chapter === HERO ? -1 : 0}
      aria-label="The Caelestis moon as a template on the Wplace map, among stars. Magenta crosshairs mark pixels painted the wrong colour. Click or press Space to paint a pixel, right-click to erase. Among the stars, drag or use the arrow keys to pan, and scroll or press plus and minus to zoom."
    ></canvas>
  </div>

  <!--
    One slide per screen; the page snaps from slide to slide. Slides let pointer events through to
    the canvas except on their own text and controls. Positioned, so they paint above the canvas.
  -->
  <div class="pointer-events-none relative [grid-area:1/1]">
    <div id="moon" bind:this={heroSlide} data-slide data-chapter class="min-h-dvh">
      <div
        class="mx-auto grid min-h-dvh max-w-[90rem] items-center gap-6 px-4 pt-20 pb-6 sm:px-8 lg:grid-cols-[minmax(0,40rem)_minmax(0,1fr)] lg:gap-10 lg:gap-x-0 lg:py-0"
      >
        <div
          bind:this={heroCopy}
          class="pointer-events-auto flex max-w-[40rem] flex-col items-start gap-4 lg:gap-6"
        >
          {@render hero()}
        </div>
        <!--
          The moon, drawn on the canvas into this slot, sits centred between the copy's right edge
          and the container's, or above the copy on narrow screens. Its presets hang below it.
        -->
        <div class="relative max-lg:order-first">
          <div bind:this={moonSlot} class="mx-auto h-(--moon-size) w-full max-w-[26rem]"></div>
          <!-- The pixel style presets, the extension's own buttons, under the moon. -->
          <div
            class="mt-4 flex justify-center gap-3 lg:absolute lg:inset-x-0 lg:top-full lg:mt-10"
            role="group"
            aria-label="Pixel style"
          >
            {#if elementsReady}
              {#each presets as preset, index (preset.id)}
                <caelestis-pixel-preset
                  data-caelestis-style="pixel"
                  class="menu pointer-events-auto {presetsShown ? '' : 'invisible'}"
                  style:view-transition-name={presetsShown ? `preset-${index}` : 'none'}
                  model={preset}
                  oncaelestis-pixel-preset-intent={(event: CustomEvent<AppearanceEditorIntent>) =>
                    appearance.handle(event.detail)}
                ></caelestis-pixel-preset>
              {/each}
            {/if}
          </div>
        </div>
      </div>
    </div>
    {#each chapters as slide, index (slide.id)}
      <!--
        Narrow, the text sits at the bottom with the art in the room above it, which never shrinks
        below 40% of the screen: longer text makes the slide taller instead.
      -->
      <div id={slide.id} data-slide data-chapter class="min-h-dvh">
        <div
          bind:this={bodies[index]}
          class="mx-auto flex min-h-dvh max-w-[90rem] flex-col justify-end gap-3 px-4 pt-[40dvh] pb-4 sm:px-8 sm:pb-8 lg:flex-row lg:items-center lg:justify-start lg:gap-6 lg:py-0"
        >
          <div class="panel pointer-events-auto flex max-w-[30rem] flex-col items-start gap-3 p-4 sm:gap-4 sm:p-8">
            {@render slide.content()}
          </div>
          {#if index + 1 === STUDIO}
            <!-- The studio's own panels for the planet: beside it, or between it and the text. -->
            <StudioPanel scene={studioScene} class="pointer-events-auto max-lg:-order-1 lg:ml-auto" />
          {/if}
        </div>
      </div>
    {/each}
  </div>
</section>

<!--
  Past the hero, the settings fold into the extension's Appearance rail button. The button comes
  first, so Tab goes on from it into the open menu, which shows above it.
-->
{#if elementsReady}
  <div
    data-wheel-own
    class="pointer-events-none fixed right-4 bottom-4 z-10 flex flex-col-reverse items-end sm:right-8 sm:bottom-8"
  >
    <div class="relative">
      <caelestis-rail-control
        data-caelestis-style="pixel"
        class={buttonShown ? 'pointer-events-auto' : 'hidden'}
        model={{
          icon: 'tune',
          label: 'Appearance',
          expanded: popoverShown,
          controls: 'appearance-menu',
          popup: 'dialog',
        }}
        {@attach pressed(toggleSettings)}
      ></caelestis-rail-control>
      <!-- Where the hero's presets gather: one stand-in per preset, over the button. -->
      {#each presets as preset, index (preset.id)}
        <span
          aria-hidden="true"
          class="pointer-events-none absolute inset-0 {buttonShown ? '' : 'hidden'}"
          style:view-transition-name={buttonShown ? `preset-${index}` : 'none'}
        ></span>
      {/each}
    </div>
    <caelestis-overlay-controls
      data-caelestis-style="pixel"
      bind:this={menu}
      id="appearance-menu"
      class="menu menu-floating pointer-events-auto {menuLaidOut ? '' : 'hidden'}"
      model={appearance.menu}
      oncaelestis-overlay-controls-intent={menuIntent}
    ></caelestis-overlay-controls>
  </div>
{/if}
