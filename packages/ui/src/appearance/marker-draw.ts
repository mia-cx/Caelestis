/**
 * A marker drawn with Canvas 2D: the editor's previews draw it in colour, and the map's renderer
 * rasterises its masks from the same calls, so both show one shape.
 *
 * Every function draws about the context's origin, which the caller puts on the pixel's centre, at
 * `px` output pixels per marker unit.
 */

import { traceMarker } from './marker-shape.js'
import type { SpriteImage } from './sprite.js'
import type { MarkerStyle } from './values.js'

// A host drawing markers outside the editor (`@caelestis/ui/marker-draw`) needs their images too.
export { onSpriteLoad, spriteImage } from './sprite.js'

export type MarkerContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

/** Turn the context about the pixel's centre, then move it along the turned axes by the offset. */
export const placeMarker = (ctx: MarkerContext, style: MarkerStyle, px: number): void => {
  ctx.rotate((style.rotation * Math.PI) / 180)
  ctx.translate(style.offsetX * px, style.offsetY * px)
}

/** A sprite's drawn width and height: its longest side at the marker's size. */
const spriteBox = (style: MarkerStyle, px: number, sprite: SpriteImage): [number, number] => {
  const longest = Math.max(sprite.width, sprite.height) || 1
  return [(style.size * px * sprite.width) / longest, (style.size * px * sprite.height) / longest]
}

/**
 * Draw `image` as the sprite at the origin. It scales without smoothing when drawn larger than it
 * is stored, so pixel art stays crisp, and with smoothing when drawn smaller.
 */
const drawSprite = (
  ctx: MarkerContext,
  style: MarkerStyle,
  px: number,
  sprite: SpriteImage,
  image: CanvasImageSource,
  dx = 0,
  dy = 0,
): void => {
  const [width, height] = spriteBox(style, px, sprite)
  ctx.imageSmoothingEnabled = width < sprite.width
  ctx.drawImage(image, dx - width / 2, dy - height / 2, width, height)
}

/**
 * The marker's fill at the origin, already placed: the shape filled with `paint`, or the sprite
 * drawn as it is stored (greyscale) unless `image` gives it tinted.
 */
export const fillMarker = (
  ctx: MarkerContext,
  style: MarkerStyle,
  px: number,
  sprite: SpriteImage | null,
  paint: string,
  image: CanvasImageSource | null = sprite,
): void => {
  if (style.shape === 'sprite') {
    if (sprite !== null && image !== null) drawSprite(ctx, style, px, sprite, image)
    return
  }
  ctx.beginPath()
  traceMarker(ctx, style, px)
  ctx.fillStyle = paint
  ctx.fill()
}

/** Directions a sprite's silhouette is pushed in to grow it, twice: at the full and half reach. */
const SPRITE_STEPS = 16

/**
 * The marker's silhouette grown by `grow` output pixels, in `paint`, at the origin, already placed:
 * what its contrast outline covers before the fill is taken out of it.
 */
export const outlineMarker = (
  ctx: MarkerContext,
  style: MarkerStyle,
  px: number,
  grow: number,
  sprite: SpriteImage | null,
  paint: string,
): void => {
  if (style.shape === 'sprite') {
    if (sprite === null) return
    const black = silhouette(sprite, paint)
    for (const reach of [grow, grow / 2]) {
      for (let step = 0; step < SPRITE_STEPS; step++) {
        const angle = (step / SPRITE_STEPS) * 2 * Math.PI
        drawSprite(ctx, style, px, sprite, black, Math.cos(angle) * reach, Math.sin(angle) * reach)
      }
    }
    return
  }
  ctx.beginPath()
  traceMarker(ctx, style, px)
  ctx.fillStyle = paint
  ctx.strokeStyle = paint
  ctx.lineJoin = 'round'
  ctx.lineWidth = grow * 2
  ctx.fill()
  if (grow > 0) ctx.stroke()
}

const silhouettes = new WeakMap<SpriteImage, Map<string, HTMLCanvasElement>>()

/** The sprite's shape in one colour, from its alpha. */
const silhouette = (sprite: SpriteImage, paint: string): HTMLCanvasElement => {
  const byPaint = silhouettes.get(sprite) ?? new Map<string, HTMLCanvasElement>()
  silhouettes.set(sprite, byPaint)
  const cached = byPaint.get(paint)
  if (cached !== undefined) return cached
  const out = document.createElement('canvas')
  out.width = sprite.width
  out.height = sprite.height
  const ctx = out.getContext('2d')
  if (ctx !== null) {
    ctx.fillStyle = paint
    ctx.fillRect(0, 0, out.width, out.height)
    ctx.globalCompositeOperation = 'destination-in'
    ctx.drawImage(sprite, 0, 0)
  }
  byPaint.set(paint, out)
  return out
}

const tints = new WeakMap<SpriteImage, Map<string, HTMLCanvasElement>>()

/**
 * The sprite tinted one colour in hard light: 50% grey becomes exactly the colour, darker greys
 * darken it and lighter greys lighten it. Keeps the sprite's alpha.
 */
export const tintedSprite = (sprite: SpriteImage, colour: string): HTMLCanvasElement => {
  const byColour = tints.get(sprite) ?? new Map<string, HTMLCanvasElement>()
  tints.set(sprite, byColour)
  const cached = byColour.get(colour)
  if (cached !== undefined) return cached
  const out = document.createElement('canvas')
  out.width = sprite.width
  out.height = sprite.height
  const ctx = out.getContext('2d')
  if (ctx !== null) {
    ctx.fillStyle = colour
    ctx.fillRect(0, 0, out.width, out.height)
    ctx.globalCompositeOperation = 'hard-light'
    ctx.drawImage(sprite, 0, 0)
    ctx.globalCompositeOperation = 'destination-in'
    ctx.drawImage(sprite, 0, 0)
  }
  byColour.set(colour, out)
  return out
}
