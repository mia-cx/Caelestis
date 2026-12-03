<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { Cell } from '../demo/artwork.js'
  import { drawCells } from '../demo/render.js'
  import { DITHER_HEIGHT, DITHER_ORIGIN, DITHER_WIDTH, picture } from './dither.js'
  import { Life } from './life.js'
  import { cameraAt, ditherAt, settled, styleAt } from './scene.js'
  import { PAINTERS, SKY } from './world.js'

  /**
   * The homepage's scroll story: one sticky canvas behind five chapters. Scrolling moves the
   * camera and morphs the overlay; time keeps the painters working. The canvas is decoration;
   * each chapter's text carries the content.
   */
  let { hero, chapters }: { hero: Snippet; chapters: readonly Snippet[] } = $props()

  /** Cursors and name tags only read when a cell is at least this many CSS pixels. */
  const CURSOR_MIN_CELL = 5
  const LABEL_FONT = '18px FalseType, ui-rounded, sans-serif'
  /** The pixel arrow, one character per 2 CSS pixels: o outline, f fill. */
  const ARROW = ['o', 'oo', 'ofo', 'offo', 'offfo', 'offffo', 'offooo', 'oo.of', 'o..oo']
  const ARROW_PX = 2
  /** From this width the text panels sit left of the art; below it, under it. Tailwind's lg. */
  const WIDE = 1024

  let section = $state<HTMLElement>()
  let canvas = $state<HTMLCanvasElement>()

  $effect(() => {
    if (!section || !canvas) return
    const root = section
    const target = canvas
    const ctx = target.getContext('2d')
    if (!ctx) return
    const life = new Life()
    const art = picture()
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    let width = 0
    let height = 0
    let progress = 0
    let visible = false
    let frame = 0
    let dirty = true

    const measure = () => {
      const ratio = devicePixelRatio
      width = target.clientWidth
      height = target.clientHeight
      target.width = Math.round(width * ratio)
      target.height = Math.round(height * ratio)
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
      dirty = true
    }

    // Progress is the chapter crossing the middle of the viewport plus how far through it is.
    const scroll = () => {
      const middle = innerHeight / 2
      const chapterEls = root.querySelectorAll<HTMLElement>('[data-chapter]')
      let next = 0
      chapterEls.forEach((el, index) => {
        const rect = el.getBoundingClientRect()
        if (rect.top > middle) return
        next = index + Math.min(1, (middle - rect.top) / rect.height)
      })
      progress = next
      dirty = true
    }

    const visibleCells = (cells: readonly Cell[], cs: number, ox: number, oy: number) =>
      cells.filter((cell) => {
        const x = ox + cell.x * cs
        const y = oy + cell.y * cs
        return x > -cs && y > -cs && x < width && y < height
      })

    const drawArrow = (x: number, y: number, colour: string) => {
      ARROW.forEach((row, rowIndex) => {
        ;[...row].forEach((key, column) => {
          if (key === '.') return
          ctx.fillStyle = key === 'o' ? '#000000' : colour
          ctx.fillRect(x + column * ARROW_PX, y + rowIndex * ARROW_PX, ARROW_PX, ARROW_PX)
        })
      })
    }

    const tag = (text: string, x: number, y: number, colour: string) => {
      ctx.font = LABEL_FONT
      const w = Math.ceil(ctx.measureText(text).width) + 12
      ctx.fillStyle = colour
      ctx.fillRect(x, y, w, 24)
      ctx.fillStyle = '#000000'
      ctx.fillText(text, x + 6, y + 18)
    }

    const draw = (now: number) => {
      const reduced = motion.matches
      const p = reduced ? settled(progress) : progress
      if (!reduced) life.step(now)
      // The art sits in the space the text panels leave: right of them on wide screens, above
      // them on narrow ones.
      const wide = width >= WIDE
      const focus = wide ? { x: width * 0.68, y: height / 2 } : { x: width / 2, y: height * 0.25 }
      const camera = cameraAt(p, wide ? width * 0.6 : width * 0.8, wide ? height : height * 0.4)
      const cs = Math.max(1, Math.round(camera.cellSize))
      const ox = Math.round(focus.x - camera.x * cs)
      const oy = Math.round(focus.y - camera.y * cs)
      const style = styleAt(p)

      ctx.fillStyle = SKY
      ctx.fillRect(0, 0, width, height)
      const layer = { cellSize: cs, originX: ox, originY: oy, style, markMismatch: true }
      drawCells(ctx, { ...layer, cells: visibleCells(life.starCells, cs, ox, oy) })
      drawCells(ctx, { ...layer, cells: life.moonCells })

      const wipe = ditherAt(p) * DITHER_WIDTH
      for (let i = 0; i < art.smooth.length; i++) {
        const x = i % DITHER_WIDTH
        const y = Math.floor(i / DITHER_WIDTH)
        ctx.fillStyle = (x < wipe ? art.dithered[i] : art.smooth[i]) ?? SKY
        ctx.fillRect(ox + (DITHER_ORIGIN.x + x) * cs, oy + (DITHER_ORIGIN.y + y) * cs, cs, cs)
      }
      if (wipe > 0 && wipe < DITHER_WIDTH) {
        ctx.fillStyle = '#FFFFFF'
        ctx.fillRect(ox + (DITHER_ORIGIN.x + wipe) * cs - 1, oy + DITHER_ORIGIN.y * cs, 2, DITHER_HEIGHT * cs)
      }

      if (cs < CURSOR_MIN_CELL) return
      ctx.lineWidth = 2
      for (const painter of PAINTERS) {
        const { x, y, w, h } = painter.claim
        ctx.strokeStyle = painter.colour
        ctx.setLineDash([cs, cs])
        ctx.strokeRect(ox + x * cs + 1, oy + y * cs + 1, w * cs - 2, h * cs - 2)
      }
      ctx.setLineDash([])
      for (const draft of life.drafts(reduced ? Number.POSITIVE_INFINITY : now)) {
        ctx.strokeStyle = draft.colour
        ctx.strokeRect(ox + draft.x * cs + 1, oy + draft.y * cs + 1, cs - 2, cs - 2)
      }
      for (const cursor of life.cursors) {
        const x = Math.round(ox + cursor.x * cs)
        const y = Math.round(oy + cursor.y * cs)
        if (x < -40 || y < -40 || x > width || y > height) continue
        drawArrow(x, y, cursor.colour)
        tag(cursor.name, x + 16, y + 16, cursor.colour)
      }
    }

    const loop = (now: number) => {
      frame = 0
      if (!visible) return
      if (!motion.matches || dirty) draw(now)
      dirty = false
      frame = requestAnimationFrame(loop)
    }

    const resize = new ResizeObserver(measure)
    resize.observe(target)
    const seen = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? false
      if (visible && frame === 0) frame = requestAnimationFrame(loop)
    })
    seen.observe(root)
    addEventListener('scroll', scroll, { passive: true })
    addEventListener('resize', scroll)
    measure()
    scroll()
    // Name tags draw in FalseType, which may still be loading.
    document.fonts.ready.then(() => (dirty = true))

    return () => {
      resize.disconnect()
      seen.disconnect()
      removeEventListener('scroll', scroll)
      removeEventListener('resize', scroll)
      cancelAnimationFrame(frame)
    }
  })
</script>

<section bind:this={section} class="grid">
  <div class="sticky top-0 h-dvh [grid-area:1/1]" aria-hidden="true">
    <canvas bind:this={canvas} class="block size-full"></canvas>
  </div>
  <div class="[grid-area:1/1]">
    <div data-chapter class="flex min-h-dvh items-end px-4 pb-8 sm:px-8 lg:items-center lg:pb-0">
      <div class="panel flex max-w-[40rem] flex-col gap-6 p-6 sm:p-8">
        {@render hero()}
      </div>
    </div>
    {#each chapters as chapter, index (index)}
      <div data-chapter class="flex min-h-[110dvh] items-end px-4 pb-8 sm:px-8 lg:items-center lg:pb-0">
        <div class="panel flex max-w-[30rem] flex-col gap-4 p-6 sm:p-8">
          {@render chapter()}
        </div>
      </div>
    {/each}
    <!-- Runway: the last chapter finishes its scene before the canvas scrolls away. -->
    <div class="h-[60dvh]"></div>
  </div>
</section>
