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
    type Stage,
    STUDIO,
    stop,
  } from './scene.js'
  import { MOON_CENTRE } from './world.js'

  /**
   * The homepage: one sticky map canvas behind its chapters. In the hero the visitor paints the
   * moon, drawn into a slot in the page layout so it scrolls with the text, and styles the
   * overlay from the settings below it. Crossing into a later chapter glides the camera to its
   * scene, and the settings fold into an Appearance button.
   */
  let { hero, chapters }: { hero: Snippet; chapters: readonly Snippet[] } = $props()

  const MIN_ZOOM = 0.25
  const MAX_ZOOM = 4
  /** How far a mouse moves before a press pans instead of painting. */
  const DRAG_THRESHOLD = 4
  /** How long a pixel style preset takes to morph into the next. */
  const STYLE_MS = 240
  /** From this width the text sits beside the art; below it, above. Tailwind's lg. */
  const WIDE = 1024
  const LABEL_FONT = '18px FalseType, ui-rounded, sans-serif'
  /** The largest wheel delta one event may zoom by. */
  const WHEEL_CAP = 40

  let style = $state<PixelStyle>(PRESETS[0].style)
  const shown = new Tween<PixelStyle>(PRESETS[0].style, { duration: STYLE_MS, easing: cubicOut })
  let markMismatch = $state(true)
  let panning = $state(false)
  let chapter = $state(HERO)
  let inStory = $state(true)
  let appearanceOpen = $state(false)
  let section = $state<HTMLElement>()
  let canvas = $state<HTMLCanvasElement>()
  let moonSlot = $state<HTMLElement>()
  /** Set by the canvas effect: zoom the hero view around the moon's centre. */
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
    if (chapter === HERO) appearanceOpen = false
  })

  $effect(() => {
    if (!section || !canvas || !moonSlot) return
    const root = section
    const target = canvas
    const slot = moonSlot
    const ctx = target.getContext('2d')
    if (!ctx) return
    const life = new Life()
    const art = picture()
    let stage: Stage = { width: 0, height: 0, wide: false }
    /** The visitor's view of the moon: a pan from its centre in cells, and a zoom on the fit. */
    let view = { panX: 0, panY: 0, zoom: 1 }
    /**
     * The active chapter. Kept here, not in `chapter`, so reading it never makes this effect
     * depend on it; `chapter` mirrors it for the markup.
     */
    let active = HERO
    let glide: Glide | undefined
    let visible = false
    let frame = 0

    const measure = () => {
      const ratio = devicePixelRatio
      const width = target.clientWidth
      const height = target.clientHeight
      stage = { width, height, wide: width >= WIDE }
      target.width = Math.round(width * ratio)
      target.height = Math.round(height * ratio)
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    }

    /** The hero camera follows the moon's slot in the layout, live, so the moon scrolls with it. */
    const heroCamera = (): Camera => {
      const box = slot.getBoundingClientRect()
      const frameBox = target.getBoundingClientRect()
      const fit = Math.max(4, Math.floor(Math.min(box.width / 13, box.height / 16)))
      return {
        x: MOON_CENTRE.x + view.panX,
        y: MOON_CENTRE.y + view.panY,
        cellSize: fit * view.zoom,
        fx: (box.left + box.width / 2 - frameBox.left) / stage.width,
        fy: (box.top + box.height / 2 - frameBox.top) / stage.height,
      }
    }

    const resting = (index: number): Camera => (index === HERO ? heroCamera() : stop(index, stage))

    const gliding = (now: number) => glide !== undefined && now < glideEnd(glide)

    // A glide back to the hero aims at the live hero camera, since the slot moves as the page scrolls.
    const current = (now: number): Camera =>
      glide && gliding(now)
        ? cameraAt(active === HERO ? { ...glide, to: heroCamera() } : glide, now)
        : resting(active)

    // The active chapter is the last one whose top has crossed the middle of the viewport.
    const scroll = () => {
      const middle = innerHeight / 2
      let next = HERO
      root.querySelectorAll<HTMLElement>('[data-chapter]').forEach((el, index) => {
        if (el.getBoundingClientRect().top <= middle) next = index
      })
      if (next === active) return
      const now = performance.now()
      glide = {
        from: current(now),
        to: resting(next),
        start: now,
        duration: reducedMotion() ? 0 : glideDuration(next),
      }
      active = next
      chapter = next
    }

    // At rest, cells snap to whole CSS pixels so neighbours meet without hairlines. While the
    // camera moves, fractional sizes keep the zoom smooth instead of stepping.
    const project = (camera: Camera, snap: boolean) => {
      const cs = snap ? Math.max(1, Math.round(camera.cellSize)) : camera.cellSize
      const ox = camera.fx * stage.width - camera.x * cs
      const oy = camera.fy * stage.height - camera.y * cs
      return snap ? { cs, ox: Math.round(ox), oy: Math.round(oy) } : { cs, ox, oy }
    }

    // ---- The hero is the visitor's canvas: paint, erase, pan and zoom, like Wplace. ----
    const steering = (now: number) => active === HERO && !gliding(now)
    const local = (event: { clientX: number; clientY: number }) => {
      const rect = target.getBoundingClientRect()
      return { x: event.clientX - rect.left, y: event.clientY - rect.top }
    }
    const cellKeyAt = (point: { x: number; y: number }) => {
      const { cs, ox, oy } = project(heroCamera(), true)
      return `${Math.floor((point.x - ox) / cs)},${Math.floor((point.y - oy) / cs)}`
    }
    const zoomAt = (zoom: number, point: { x: number; y: number }) => {
      const before = heroCamera()
      const { cs, ox, oy } = project(before, true)
      const worldX = (point.x - ox) / cs
      const worldY = (point.y - oy) / cs
      view = { ...view, zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom)) }
      const after = heroCamera()
      const drawn = Math.max(1, Math.round(after.cellSize))
      view = {
        ...view,
        panX: worldX - (point.x - after.fx * stage.width) / drawn - MOON_CENTRE.x,
        panY: worldY - (point.y - after.fy * stage.height) / drawn - MOON_CENTRE.y,
      }
    }
    zoomHero = (factor: number) => {
      const camera = heroCamera()
      zoomAt(view.zoom * factor, { x: camera.fx * stage.width, y: camera.fy * stage.height })
    }

    let hover: { x: number; y: number } | undefined
    let spaceHeld = false
    let erasing = false
    let press: { x: number; y: number; panX: number; panY: number; moved: boolean } | undefined
    const touches = new Map<number, { x: number; y: number }>()
    let pinch: { distance: number; zoom: number } | undefined
    const spread = () => {
      const [a, b] = [...touches.values()]
      return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0
    }

    // A plain wheel scrolls the page past the hero; a pinch or Ctrl/⌘ + wheel zooms the map.
    const wheel = (event: WheelEvent) => {
      if (!steering(performance.now())) return
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      // Trackpad pinches send small deltas, mouse wheels large ones; cap a step at about 1.5×.
      const delta = Math.max(-WHEEL_CAP, Math.min(WHEEL_CAP, event.deltaY))
      zoomAt(view.zoom * Math.exp(-delta * 0.01), local(event))
    }
    const down = (event: PointerEvent) => {
      if (!steering(performance.now())) return
      const point = local(event)
      if (event.pointerType === 'touch') {
        touches.set(event.pointerId, point)
        if (touches.size === 2) {
          press = undefined
          pinch = { distance: spread(), zoom: view.zoom }
          return
        }
      }
      if (event.button === 2) {
        erasing = true
        life.brush(cellKeyAt(point), true)
      } else if (event.button === 0) {
        press = { ...point, panX: view.panX, panY: view.panY, moved: false }
      }
      target.setPointerCapture(event.pointerId)
    }
    const move = (event: PointerEvent) => {
      const point = local(event)
      hover = point
      if (!steering(performance.now())) return
      if (touches.has(event.pointerId)) touches.set(event.pointerId, point)
      if (pinch && pinch.distance > 0) {
        zoomAt((pinch.zoom * spread()) / pinch.distance, point)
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
      const cs = project(heroCamera(), true).cs
      view = { ...view, panX: press.panX - dx / cs, panY: press.panY - dy / cs }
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
      const moving = gliding(now)
      const { cs, ox, oy } = project(current(now), !moving)
      const arrived = glide ? now - glideEnd(glide) : Number.POSITIVE_INFINITY

      ctx.fillStyle = getComputedStyle(target).color
      ctx.fillRect(0, 0, stage.width, stage.height)
      const layer = { cellSize: cs, originX: ox, originY: oy, style: shown.current, markMismatch }
      // The hero is the visitor's moon alone; the sky appears as the camera leaves it.
      if (!steering(now)) drawCells(ctx, { ...layer, cells: visibleCells(life.starCells, cs, ox, oy) })
      drawCells(ctx, { ...layer, cells: life.moonCells })

      if (active === STUDIO || moving) {
        const wipe = (active === STUDIO ? (reduced ? 1 : ditherAt(arrived)) : 0) * DITHER_WIDTH
        for (let i = 0; i < art.smooth.length; i++) {
          const x = i % DITHER_WIDTH
          const y = Math.floor(i / DITHER_WIDTH)
          ctx.fillStyle = (x < wipe ? art.dithered[i] : art.smooth[i]) ?? '#000000'
          ctx.fillRect(ox + (DITHER_ORIGIN.x + x) * cs, oy + (DITHER_ORIGIN.y + y) * cs, cs, cs)
        }
      }

      if (active !== FRIENDS || arrived < 0) return
      const elapsed = reduced ? Number.POSITIVE_INFINITY : arrived
      if (!reduced) life.step(elapsed, now)
      ctx.lineWidth = 2
      for (const draft of life.drafts(now)) {
        ctx.strokeStyle = draft.colour
        ctx.strokeRect(ox + draft.x * cs + 1, oy + draft.y * cs + 1, cs - 2, cs - 2)
      }
      for (const viewport of life.viewports(elapsed)) {
        if (viewport.opacity <= 0) continue
        ctx.globalAlpha = viewport.opacity
        ctx.strokeStyle = viewport.colour
        ctx.lineWidth = 2 + viewport.pulse * 4
        const x = Math.round(ox + viewport.x * cs)
        const y = Math.round(oy + viewport.y * cs)
        ctx.strokeRect(x, y, Math.round(viewport.w * cs), Math.round(viewport.h * cs))
        tag(viewport.name, x - 1, y, viewport.colour)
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
      inStory = visible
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

{#snippet controls(idPrefix: string)}
  <OverlayControls
    {idPrefix}
    {style}
    shown={shown.current}
    bind:markMismatch
    onPreset={choosePreset}
    onSlider={setSlider}
    onZoom={(factor) => zoomHero(factor)}
  />
{/snippet}

<section bind:this={section} class="grid">
  <div class="sticky top-0 h-dvh [grid-area:1/1]">
    <canvas
      bind:this={canvas}
      class="block size-full touch-pan-y text-[var(--paper)] {panning ? 'cursor-grabbing' : 'cursor-crosshair'}"
      aria-label="The Caelestis moon as a template on the Wplace map. Magenta crosshairs mark pixels painted the wrong colour. Click or press Space to paint a pixel, right-click to erase."
    ></canvas>
  </div>

  <!--
    Chapters let pointer events through to the canvas except on their own text and controls.
    Positioned, so they paint above the sticky canvas.
  -->
  <div class="pointer-events-none relative [grid-area:1/1]">
    <div data-chapter class="min-h-dvh">
      <div
        class="mx-auto grid min-h-dvh max-w-[90rem] items-center gap-10 px-4 py-10 sm:px-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] lg:gap-16"
      >
        <div class="pointer-events-auto flex max-w-[40rem] flex-col items-start gap-6">
          {@render hero()}
        </div>
        <div class="flex flex-col gap-6">
          <!-- The moon is drawn on the canvas into this slot, so it scrolls with the page. -->
          <div bind:this={moonSlot} class="mx-auto h-[min(40dvh,32rem)] w-full max-w-[26rem]"></div>
          <div class="panel pointer-events-auto p-6" aria-label="Appearance" role="region">
            {@render controls('hero')}
          </div>
        </div>
      </div>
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

{#if chapter !== HERO && inStory}
  <div class="fixed right-4 bottom-4 z-10 flex flex-col items-end gap-3 sm:right-8 sm:bottom-8">
    {#if appearanceOpen}
      <div id="appearance-popover" class="panel w-[min(22rem,calc(100vw-2rem))] p-6" role="region" aria-label="Appearance">
        {@render controls('floating')}
      </div>
    {/if}
    <button
      type="button"
      class="pixel-button"
      aria-expanded={appearanceOpen}
      aria-controls="appearance-popover"
      onclick={() => (appearanceOpen = !appearanceOpen)}
    >
      Appearance
    </button>
  </div>
{/if}
