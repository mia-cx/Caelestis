<script lang="ts">
  import type { Snippet } from 'svelte'
  import { cubicOut } from 'svelte/easing'
  import { Tween } from 'svelte/motion'
  import type { Cell } from '../demo/artwork.js'
  import { PRESETS, type PixelStyle, type SliderKey } from '../demo/appearance.js'
  import OverlayControls from '../demo/OverlayControls.svelte'
  import { drawCells } from '../demo/render.js'
  import { DITHER_HEIGHT, DITHER_ORIGIN, DITHER_WIDTH, picture } from './dither.js'
  import { Life } from './life.js'
  import {
    type Camera,
    cameraAt,
    ditherAt,
    FRIENDS,
    type Glide,
    glideDuration,
    glideEnd,
    HERO,
    heroFit,
    type Stage,
    STUDIO,
    stop,
  } from './scene.js'

  /**
   * The homepage: one sticky map canvas behind its chapters. In the hero the visitor paints the
   * moon and styles the overlay. Crossing into a later chapter glides the camera to its scene:
   * the zoomed-out sky, friends' viewports locking onto their claims, the studio's dither.
   */
  let { hero, chapters }: { hero: Snippet; chapters: readonly Snippet[] } = $props()

  const MIN_ZOOM = 2
  const MAX_ZOOM = 64
  /** How far a mouse moves before a press pans instead of painting. */
  const DRAG_THRESHOLD = 4
  /** How long a pixel style preset takes to morph into the next. */
  const STYLE_MS = 240
  /** From this width the text sits beside the art; below it, above. Tailwind's lg. */
  const WIDE = 1024
  /** The hero settings panel's width plus its gutter, on wide screens (22rem + 2rem). */
  const PANEL_PX = 384
  const LABEL_FONT = '18px FalseType, ui-rounded, sans-serif'
  /** The largest wheel delta one event may zoom by. */
  const WHEEL_CAP = 40

  let style = $state<PixelStyle>(PRESETS[0].style)
  const shown = new Tween<PixelStyle>(PRESETS[0].style, { duration: STYLE_MS, easing: cubicOut })
  let markMismatch = $state(true)
  let panning = $state(false)
  let section = $state<HTMLElement>()
  let canvas = $state<HTMLCanvasElement>()
  /** Set by the canvas effect: zoom the hero view around the canvas centre. */
  let zoomHero = $state<(factor: number) => void>(() => {})

  const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

  function choosePreset(next: PixelStyle) {
    style = next
    shown.set(next, { duration: reducedMotion() ? 0 : STYLE_MS })
  }

  function setSlider(key: SliderKey, value: number) {
    style = { ...style, [key]: value }
    shown.set(style, { duration: 0 })
  }

  $effect(() => {
    if (!section || !canvas) return
    const root = section
    const target = canvas
    const ctx = target.getContext('2d')
    if (!ctx) return
    const life = new Life()
    const art = picture()
    let stage: Stage = { width: 0, height: 0, wide: false, panel: 0 }
    let heroCamera: Camera | undefined
    let chapter = HERO
    let glide: Glide | undefined
    let visible = false
    let frame = 0

    const measure = () => {
      const ratio = devicePixelRatio
      const width = target.clientWidth
      const height = target.clientHeight
      const wide = width >= WIDE
      stage = { width, height, wide, panel: wide ? PANEL_PX : 0 }
      target.width = Math.round(width * ratio)
      target.height = Math.round(height * ratio)
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
      // Keep the visitor's pan and zoom across resizes; only the screen anchor follows the layout.
      const fit = heroFit(stage)
      heroCamera = heroCamera ? { ...heroCamera, fx: fit.fx, fy: fit.fy } : fit
    }

    const restingCamera = (index: number): Camera =>
      index === HERO && heroCamera ? heroCamera : stop(index, stage)

    const current = (now: number): Camera =>
      glide && now < glideEnd(glide) ? cameraAt(glide, now) : restingCamera(chapter)

    // The active chapter is the last one whose top has crossed the middle of the viewport.
    const scroll = () => {
      const middle = innerHeight / 2
      let next = HERO
      root.querySelectorAll<HTMLElement>('[data-chapter]').forEach((el, index) => {
        if (el.getBoundingClientRect().top <= middle) next = index
      })
      if (next === chapter) return
      const now = performance.now()
      glide = {
        from: current(now),
        to: restingCamera(next),
        start: now,
        duration: reducedMotion() ? 0 : glideDuration(next),
      }
      chapter = next
    }

    const project = (camera: Camera) => {
      const cs = Math.max(1, Math.round(camera.cellSize))
      return {
        cs,
        ox: Math.round(camera.fx * stage.width - camera.x * cs),
        oy: Math.round(camera.fy * stage.height - camera.y * cs),
      }
    }

    // ---- The hero is the visitor's canvas: paint, erase, pan and zoom, like Wplace. ----
    const steering = (now: number) => chapter === HERO && (!glide || now >= glideEnd(glide))
    const local = (event: { clientX: number; clientY: number }) => {
      const rect = target.getBoundingClientRect()
      return { x: event.clientX - rect.left, y: event.clientY - rect.top }
    }
    const cellKeyAt = (point: { x: number; y: number }) => {
      if (!heroCamera) return ''
      const { cs, ox, oy } = project(heroCamera)
      return `${Math.floor((point.x - ox) / cs)},${Math.floor((point.y - oy) / cs)}`
    }
    const zoomAt = (cellSize: number, point: { x: number; y: number }) => {
      if (!heroCamera) return
      const { cs, ox, oy } = project(heroCamera)
      const worldX = (point.x - ox) / cs
      const worldY = (point.y - oy) / cs
      const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, cellSize))
      const drawn = Math.max(1, Math.round(next))
      heroCamera = {
        ...heroCamera,
        cellSize: next,
        x: worldX - (point.x - heroCamera.fx * stage.width) / drawn,
        y: worldY - (point.y - heroCamera.fy * stage.height) / drawn,
      }
    }
    zoomHero = (factor: number) => {
      if (!heroCamera) return
      zoomAt(heroCamera.cellSize * factor, {
        x: heroCamera.fx * stage.width,
        y: heroCamera.fy * stage.height,
      })
    }

    let hover: { x: number; y: number } | undefined
    let spaceHeld = false
    let erasing = false
    let press: { x: number; y: number; camera: Camera; moved: boolean } | undefined
    const touches = new Map<number, { x: number; y: number }>()
    let pinch: { distance: number; cellSize: number } | undefined
    const spread = () => {
      const [a, b] = [...touches.values()]
      return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0
    }

    // A plain wheel scrolls the page past the hero; a pinch or Ctrl/⌘ + wheel zooms the map.
    const wheel = (event: WheelEvent) => {
      if (!steering(performance.now()) || !heroCamera) return
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      // Trackpad pinches send small deltas, mouse wheels large ones; cap a step at about 1.5×.
      const delta = Math.max(-WHEEL_CAP, Math.min(WHEEL_CAP, event.deltaY))
      zoomAt(heroCamera.cellSize * Math.exp(-delta * 0.01), local(event))
    }
    const down = (event: PointerEvent) => {
      if (!steering(performance.now()) || !heroCamera) return
      const point = local(event)
      if (event.pointerType === 'touch') {
        touches.set(event.pointerId, point)
        if (touches.size === 2) {
          press = undefined
          pinch = { distance: spread(), cellSize: heroCamera.cellSize }
          return
        }
      }
      if (event.button === 2) {
        erasing = true
        life.brush(cellKeyAt(point), true)
      } else if (event.button === 0) {
        press = { ...point, camera: heroCamera, moved: false }
      }
      target.setPointerCapture(event.pointerId)
    }
    const move = (event: PointerEvent) => {
      const point = local(event)
      hover = point
      if (!steering(performance.now()) || !heroCamera) return
      if (touches.has(event.pointerId)) touches.set(event.pointerId, point)
      if (pinch && pinch.distance > 0) {
        zoomAt((pinch.cellSize * spread()) / pinch.distance, point)
        return
      }
      if (erasing) life.brush(cellKeyAt(point), true)
      else if (spaceHeld) life.brush(cellKeyAt(point), false)
      if (!press) return
      const dx = point.x - press.x
      const dy = point.y - press.y
      if (!press.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
      press.moved = true
      panning = true
      const cs = Math.max(1, Math.round(press.camera.cellSize))
      heroCamera = { ...press.camera, x: press.camera.x - dx / cs, y: press.camera.y - dy / cs }
    }
    const release = (event: PointerEvent, paint: boolean) => {
      if (paint && press && !press.moved && event.button === 0) life.brush(cellKeyAt(local(event)), false)
      touches.delete(event.pointerId)
      if (touches.size < 2) pinch = undefined
      press = undefined
      erasing = false
      panning = false
    }
    const up = (event: PointerEvent) => release(event, true)
    const cancel = (event: PointerEvent) => release(event, false)
    const leave = () => (hover = undefined)
    const keydown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || !hover || !steering(performance.now())) return
      event.preventDefault()
      spaceHeld = true
      life.brush(cellKeyAt(hover), false)
    }
    const keyup = (event: KeyboardEvent) => {
      if (event.code === 'Space') spaceHeld = false
    }
    const menu = (event: Event) => {
      if (steering(performance.now())) event.preventDefault()
    }

    // ---- Drawing ----
    const visibleCells = (cells: readonly Cell[], cs: number, ox: number, oy: number) =>
      cells.filter((cell) => {
        const x = ox + cell.x * cs
        const y = oy + cell.y * cs
        return x > -cs && y > -cs && x < stage.width && y < stage.height
      })

    const tag = (text: string, x: number, y: number, colour: string) => {
      ctx.font = LABEL_FONT
      const w = Math.ceil(ctx.measureText(text).width) + 12
      ctx.fillStyle = colour
      ctx.fillRect(x, y - 24, w, 24)
      ctx.fillStyle = '#000000'
      ctx.fillText(text, x + 6, y - 6)
    }

    const draw = (now: number) => {
      const reduced = reducedMotion()
      const camera = current(now)
      const { cs, ox, oy } = project(camera)
      const arrived = glide ? now - glideEnd(glide) : Number.POSITIVE_INFINITY

      ctx.fillStyle = getComputedStyle(target).color
      ctx.fillRect(0, 0, stage.width, stage.height)
      const layer = { cellSize: cs, originX: ox, originY: oy, style: shown.current, markMismatch }
      // The hero is the visitor's moon alone; the sky appears as the camera leaves it.
      if (!steering(now)) drawCells(ctx, { ...layer, cells: visibleCells(life.starCells, cs, ox, oy) })
      drawCells(ctx, { ...layer, cells: life.moonCells })

      const wipe = (chapter === STUDIO ? (reduced ? 1 : ditherAt(arrived)) : 0) * DITHER_WIDTH
      for (let i = 0; i < art.smooth.length; i++) {
        const x = i % DITHER_WIDTH
        const y = Math.floor(i / DITHER_WIDTH)
        ctx.fillStyle = (x < wipe ? art.dithered[i] : art.smooth[i]) ?? '#000000'
        ctx.fillRect(ox + (DITHER_ORIGIN.x + x) * cs, oy + (DITHER_ORIGIN.y + y) * cs, cs, cs)
      }

      if (chapter !== FRIENDS || arrived < 0) return
      const elapsed = reduced ? Number.POSITIVE_INFINITY : arrived
      if (!reduced) life.step(elapsed, now)
      ctx.lineWidth = 2
      for (const draft of life.drafts(now)) {
        ctx.strokeStyle = draft.colour
        ctx.strokeRect(ox + draft.x * cs + 1, oy + draft.y * cs + 1, cs - 2, cs - 2)
      }
      for (const view of life.viewports(elapsed)) {
        if (view.opacity <= 0) continue
        ctx.globalAlpha = view.opacity
        ctx.strokeStyle = view.colour
        ctx.lineWidth = 2 + view.pulse * 4
        const x = Math.round(ox + view.x * cs)
        const y = Math.round(oy + view.y * cs)
        ctx.strokeRect(x, y, Math.round(view.w * cs), Math.round(view.h * cs))
        tag(view.name, x - 1, y, view.colour)
        ctx.globalAlpha = 1
      }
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
      if (visible && frame === 0) frame = requestAnimationFrame(loop)
    })
    seen.observe(root)
    addEventListener('scroll', scroll, { passive: true })
    target.addEventListener('wheel', wheel, { passive: false })
    target.addEventListener('pointerdown', down)
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', up)
    target.addEventListener('pointercancel', cancel)
    target.addEventListener('pointerleave', leave)
    target.addEventListener('contextmenu', menu)
    addEventListener('keydown', keydown)
    addEventListener('keyup', keyup)
    measure()
    scroll()

    return () => {
      resize.disconnect()
      seen.disconnect()
      removeEventListener('scroll', scroll)
      target.removeEventListener('wheel', wheel)
      target.removeEventListener('pointerdown', down)
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', up)
      target.removeEventListener('pointercancel', cancel)
      target.removeEventListener('pointerleave', leave)
      target.removeEventListener('contextmenu', menu)
      removeEventListener('keydown', keydown)
      removeEventListener('keyup', keyup)
      cancelAnimationFrame(frame)
    }
  })
</script>

<section bind:this={section} class="grid">
  <div class="sticky top-0 h-dvh [grid-area:1/1]">
    <canvas
      bind:this={canvas}
      class="block size-full touch-pan-y text-[var(--map)] {panning ? 'cursor-grabbing' : 'cursor-crosshair'}"
      aria-label="The Caelestis moon as a template on the Wplace map. Magenta crosshairs mark pixels painted the wrong colour. Click or press Space to paint a pixel, right-click to erase."
    ></canvas>
  </div>

  <!-- Chapters let pointer events through to the canvas except on their own text and controls. -->
  <div class="pointer-events-none relative [grid-area:1/1]">
    <div data-chapter class="relative flex min-h-dvh flex-col items-center px-4 pt-10 sm:px-8 lg:pt-16">
      <div class="pointer-events-auto flex max-w-[48rem] flex-col items-center gap-6 text-center">
        {@render hero()}
      </div>
      <aside
        class="panel pointer-events-auto absolute top-1/2 right-8 hidden w-[22rem] -translate-y-1/2 p-6 lg:block"
        aria-label="Overlay settings"
      >
        <OverlayControls {style} shown={shown.current} bind:markMismatch onPreset={choosePreset} onSlider={setSlider} onZoom={(factor) => zoomHero(factor)} />
      </aside>
      <details class="panel pointer-events-auto mt-auto mb-6 w-full max-w-[28rem] lg:hidden">
        <summary class="min-h-11 cursor-pointer p-4">Overlay settings</summary>
        <div class="px-4 pb-4">
          <OverlayControls {style} shown={shown.current} bind:markMismatch onPreset={choosePreset} onSlider={setSlider} onZoom={(factor) => zoomHero(factor)} />
        </div>
      </details>
    </div>
    {#each chapters as chapter, index (index)}
      <div data-chapter class="flex min-h-[110dvh] items-end px-4 pb-8 sm:px-8 lg:items-center lg:pb-0">
        <div class="panel pointer-events-auto flex max-w-[30rem] flex-col gap-4 p-6 sm:p-8">
          {@render chapter()}
        </div>
      </div>
    {/each}
    <!-- Runway: the last chapter's scene plays out before the canvas scrolls away. -->
    <div class="h-[60dvh]"></div>
  </div>
</section>
