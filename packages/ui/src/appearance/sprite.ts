/**
 * Sprites: any PNG or SVG a painter chooses, kept greyscale and averaging 50% grey so a hard-light
 * tint turns it into the marker colour (docs/marker-styles.md, Sprites). Browser-only, except
 * `toMidGrey`.
 */

import { SPRITE_SIZE } from './values.js'

/** A drawable picture with known pixel dimensions. */
export type SpriteImage = CanvasImageSource & { readonly width: number; readonly height: number }

/**
 * Greyscale by luma, alpha kept, then bent so the opaque pixels average 50% grey: a gamma, found by
 * bisection, keeps black and white in place, and an even shift covers what a gamma cannot move,
 * such as an all-white image. Works in place on RGBA bytes.
 */
export const toMidGrey = (data: Uint8ClampedArray): void => {
  const count = data.length / 4
  const grey = new Float64Array(count)
  const weight = new Float64Array(count)
  let total = 0
  for (let i = 0; i < count; i++) {
    const at = i * 4
    weight[i] = (data[at + 3] as number) / 255
    total += weight[i] as number
    grey[i] =
      (0.2126 * (data[at] as number) +
        0.7152 * (data[at + 1] as number) +
        0.0722 * (data[at + 2] as number)) /
      255
  }
  if (total === 0) return
  const mean = (curve: (value: number) => number): number => {
    let sum = 0
    for (let i = 0; i < count; i++) sum += curve(grey[i] as number) * (weight[i] as number)
    return sum / total
  }
  // The average falls as the gamma grows; halve the range until it sits on 50%.
  let low = -6
  let high = 6
  for (let step = 0; step < 40; step++) {
    const mid = (low + high) / 2
    if (mean((value) => value ** (2 ** mid)) > 0.5) low = mid
    else high = mid
  }
  const gamma = 2 ** ((low + high) / 2)
  for (let i = 0; i < count; i++) grey[i] = (grey[i] as number) ** gamma
  const shift = 0.5 - mean((value) => value)
  for (let i = 0; i < count; i++) {
    const value = Math.round(Math.min(1, Math.max(0, (grey[i] as number) + shift)) * 255)
    data[i * 4] = value
    data[i * 4 + 1] = value
    data[i * 4 + 2] = value
  }
}

const canvas = (width: number, height: number): HTMLCanvasElement => {
  const made = document.createElement('canvas')
  made.width = width
  made.height = height
  return made
}

/** `source` drawn at `width` × `height`, greyed to average 50%. */
const processed = (source: CanvasImageSource, width: number, height: number): HTMLCanvasElement => {
  const out = canvas(width, height)
  const ctx = out.getContext('2d', { willReadFrequently: true })
  if (ctx === null) return out
  ctx.drawImage(source, 0, 0, width, height)
  const image = ctx.getImageData(0, 0, width, height)
  toMidGrey(image.data)
  ctx.putImageData(image, 0, 0)
  return out
}

/**
 * A chosen PNG or SVG as Caelestis stores it: a PNG data URL of the processed image. An SVG is drawn
 * at `SPRITE_SIZE` on its longest side; a PNG larger than that shrinks to it and a smaller one keeps
 * its pixels.
 */
export const spriteFromFile = async (file: Blob): Promise<string> => {
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const width = image.naturalWidth || SPRITE_SIZE
    const height = image.naturalHeight || SPRITE_SIZE
    const longest = Math.max(width, height)
    const scale =
      file.type === 'image/svg+xml' ? SPRITE_SIZE / longest : Math.min(1, SPRITE_SIZE / longest)
    return processed(
      image,
      Math.max(1, Math.round(width * scale)),
      Math.max(1, Math.round(height * scale)),
    ).toDataURL('image/png')
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** The built-in four-point sparkle every marker starts with, shaded so its greyscale has depth. */
let sparkle: HTMLCanvasElement | null = null
const SPARKLE_SIZE = 64

const sparkleSprite = (): HTMLCanvasElement => {
  if (sparkle !== null) return sparkle
  const source = canvas(SPARKLE_SIZE, SPARKLE_SIZE)
  const ctx = source.getContext('2d')
  if (ctx !== null) {
    ctx.scale(SPARKLE_SIZE / 16, SPARKLE_SIZE / 16)
    ctx.fillStyle = '#f6c945'
    ctx.fill(new Path2D('M8 0L10 6L16 8L10 10L8 16L6 10L0 8L6 6Z'))
    ctx.fillStyle = '#9a6b12'
    ctx.fill(new Path2D('M8 0L10 6L8 8ZM16 8L10 10L8 8ZM8 16L6 10L8 8ZM0 8L6 6L8 8Z'))
  }
  sparkle = processed(source, SPARKLE_SIZE, SPARKLE_SIZE)
  return sparkle
}

const decoded = new Map<string, HTMLImageElement | null>()
const listeners = new Set<() => void>()

/** Run `listener` whenever a stored sprite finishes decoding, so whatever drew without it redraws. */
export const onSpriteLoad = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * The image a style's `sprite` names, ready to draw: the sparkle for null, or the decoded data URL.
 * Null while a data URL is still decoding; `onSpriteLoad` says when it is ready.
 */
export const spriteImage = (sprite: string | null): SpriteImage | null => {
  if (sprite === null) return sparkleSprite()
  const known = decoded.get(sprite)
  if (known !== undefined) return known?.complete ? known : null
  const image = new Image()
  decoded.set(sprite, image)
  image.onload = () => {
    for (const listener of listeners) listener()
  }
  image.onerror = () => decoded.set(sprite, null)
  image.src = sprite
  return image.complete && image.naturalWidth > 0 ? image : null
}
