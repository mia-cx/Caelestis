import type { PresenceColour } from '@caelestis/shared'

/**
 * Friends drawn the way the userscript draws other painters (apps/userscript/src/gl/presence-layer.ts
 * and presence-labels.ts), in canvas 2D. Patterns are CSS-pixel sized, rendered at device
 * resolution and anchored to the screen, like the shader's.
 *
 * - Browsing viewport: dashed edge, 10% fill, a dotted grid.
 * - Painting viewport: solid edge, 20% fill, diagonal stripes.
 * - Drafted pixels: 70% fill with dark stripes, a line in the painter's colour inside a dark one.
 * - Name chip: the painter's colour, centred above what it names.
 */

type Rgb = PresenceColour['rgb']

export interface Rect {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

type Kind = 'browsing' | 'painting' | 'draft'

const BORDER_WIDTH = 1.5
const CONTRAST_WIDTH = 1
const DASH = 6
const STRIPE_PERIOD = 24
const STRIPE_WIDTH = 6
const DOT_PERIOD = 14
const DOT_SIZE = 4
const DRAFT_ALPHA = 0.7
const TAG_FONT = '600 11px ui-sans-serif, system-ui, sans-serif'
const TAG_HEIGHT = 17
const TAG_PADDING = 6
const TAG_RADIUS = 4
/** Space between a chip and what it names, and between a chip and the canvas edge. */
const TAG_GAP = 4

const css = ([r, g, b]: Rgb, alpha = 1) => `rgb(${r} ${g} ${b} / ${alpha})`
const striped = (x: number, y: number) => (x + y) % STRIPE_PERIOD < STRIPE_WIDTH

/** Colour and alpha of one CSS pixel of each kind's fill. */
const FILLS: Record<Kind, { size: number; at: (x: number, y: number) => [number, number] }> = {
  // [alpha, how far toward black]
  browsing: {
    size: DOT_PERIOD,
    at: (x, y) => [x < DOT_SIZE && y < DOT_SIZE ? 0.25 : 0.1, 0],
  },
  painting: { size: STRIPE_PERIOD, at: (x, y) => [striped(x, y) ? 0.35 : 0.2, 0] },
  draft: { size: STRIPE_PERIOD, at: (x, y) => [DRAFT_ALPHA, striped(x, y) ? 0.35 : 0] },
}

const patterns = new Map<string, CanvasPattern>()

function pattern(ctx: CanvasRenderingContext2D, kind: Kind, rgb: Rgb, ratio: number) {
  const key = `${kind} ${rgb} ${ratio}`
  const cached = patterns.get(key)
  if (cached) return cached
  const { size, at } = FILLS[kind]
  const side = Math.round(size * ratio)
  const tile = new OffscreenCanvas(side, side)
  const image = new ImageData(side, side)
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const [alpha, shade] = at(Math.floor(x / ratio), Math.floor(y / ratio))
      image.data.set(
        [...rgb.map((channel) => channel * (1 - shade)), alpha * 255],
        (y * side + x) * 4,
      )
    }
  }
  tile.getContext('2d')?.putImageData(image, 0, 0)
  const made = ctx.createPattern(tile, 'repeat')
  if (!made) throw new Error('Canvas pattern unavailable')
  // The context is scaled by the pixel ratio; undo it so the tile maps 1:1 to device pixels.
  made.setTransform(new DOMMatrix().scaleSelf(1 / ratio))
  patterns.set(key, made)
  return made
}

/** A painter's screen: dashed and dotted while they browse, solid and striped once they paint. */
export function drawViewport(
  ctx: CanvasRenderingContext2D,
  { x, y, w, h }: Rect,
  rgb: Rgb,
  painting: boolean,
  ratio: number,
) {
  ctx.fillStyle = pattern(ctx, painting ? 'painting' : 'browsing', rgb, ratio)
  ctx.fillRect(x, y, w, h)
  ctx.strokeStyle = css(rgb, 0.9)
  ctx.lineWidth = BORDER_WIDTH
  ctx.setLineDash(painting ? [] : [DASH, DASH])
  const inset = BORDER_WIDTH / 2
  ctx.strokeRect(x + inset, y + inset, w - BORDER_WIDTH, h - BORDER_WIDTH)
  ctx.setLineDash([])
}

/** Drafted pixels as one shape: striped fill, outlined on its boundary only. */
export function drawDraft(
  ctx: CanvasRenderingContext2D,
  cells: readonly { readonly x: number; readonly y: number }[],
  rgb: Rgb,
  { cs, ox, oy }: { cs: number; ox: number; oy: number },
  ratio: number,
) {
  const drafted = new Set(cells.map(({ x, y }) => `${x},${y}`))
  const open = (x: number, y: number) => !drafted.has(`${x},${y}`)
  ctx.fillStyle = pattern(ctx, 'draft', rgb, ratio)
  for (const { x, y } of cells) ctx.fillRect(ox + x * cs, oy + y * cs, cs, cs)
  // Strokes on the inside of each open side: the dark contrast line outermost, then the colour.
  const lines: [string, number, number][] = [
    ['rgb(0 0 0 / 0.7)', 0, CONTRAST_WIDTH],
    [css(rgb), CONTRAST_WIDTH, BORDER_WIDTH],
  ]
  for (const [colour, offset, width] of lines) {
    ctx.fillStyle = colour
    for (const { x, y } of cells) {
      const left = ox + x * cs
      const top = oy + y * cs
      if (open(x, y - 1)) ctx.fillRect(left, top + offset, cs, width)
      if (open(x, y + 1)) ctx.fillRect(left, top + cs - offset - width, cs, width)
      if (open(x - 1, y)) ctx.fillRect(left + offset, top, width, cs)
      if (open(x + 1, y)) ctx.fillRect(left + cs - offset - width, top, width, cs)
    }
  }
}

/** The painter's name in a chip of their colour, centred above `rect` and kept on the canvas. */
export function drawTag(
  ctx: CanvasRenderingContext2D,
  text: string,
  rect: Rect,
  rgb: Rgb,
  stage: { width: number; height: number },
) {
  ctx.font = TAG_FONT
  const w = Math.ceil(ctx.measureText(text).width) + TAG_PADDING * 2
  const x = Math.round(
    Math.min(Math.max(rect.x + rect.w / 2 - w / 2, TAG_GAP), stage.width - w - TAG_GAP),
  )
  let y = Math.round(rect.y - TAG_GAP - TAG_HEIGHT)
  if (y < TAG_GAP) y = Math.round(Math.min(rect.y + TAG_GAP, stage.height - TAG_HEIGHT - TAG_GAP))
  ctx.fillStyle = css(rgb)
  ctx.beginPath()
  ctx.roundRect(x, y, w, TAG_HEIGHT, TAG_RADIUS)
  ctx.fill()
  ctx.shadowColor = 'rgb(0 0 0 / 0.4)'
  ctx.shadowOffsetY = 1
  ctx.shadowBlur = 1
  ctx.fillStyle = '#ffffff'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, x + TAG_PADDING, y + TAG_HEIGHT / 2 + 0.5)
  ctx.shadowColor = 'transparent'
  ctx.textBaseline = 'alphabetic'
}
