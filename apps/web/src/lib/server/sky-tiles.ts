import { crc32, deflateSync } from 'node:zlib'
import { Sky, TILE_SIZE } from '../story/sky.js'
import { STAR_CELLS } from '../story/world.js'

/**
 * The sky's far tiles as PNG files, written when the site builds (`routes/sky`). The browser loads
 * them instead of box-filtering hundreds of thousands of cells itself.
 */

/** The same sky the homepage builds, so its version and tiles match. */
export const sky = new Sky(STAR_CELLS)

const SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)

const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  out.set(new TextEncoder().encode(type), 4)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}

/**
 * An 8-bit RGBA PNG of `rgba`, rows unfiltered: sparse star tiles deflate well as they are.
 * `effort` is the deflate level: the build spends 9 for small files, the dev server 1 for speed.
 */
export function encodeRgbaPng(
  width: number,
  height: number,
  rgba: Uint8ClampedArray,
  effort = 9,
): Uint8Array<ArrayBuffer> {
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  header.set([8, 6, 0, 0, 0], 8)
  const raw = new Uint8Array((width * 4 + 1) * height)
  for (let row = 0; row < height; row++) {
    raw.set(rgba.subarray(row * width * 4, (row + 1) * width * 4), row * (width * 4 + 1) + 1)
  }
  const parts = [
    SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: effort })),
    chunk('IEND', new Uint8Array()),
  ]
  const file = new Uint8Array(parts.reduce((size, part) => size + part.length, 0))
  let at = 0
  for (const part of parts) {
    file.set(part, at)
    at += part.length
  }
  return file
}

/** One prerendered tile as a PNG, deflated with `effort` (see {@link encodeRgbaPng}). */
export const tilePng = (
  level: number,
  x: number,
  y: number,
  effort?: number,
): Uint8Array<ArrayBuffer> => encodeRgbaPng(TILE_SIZE, TILE_SIZE, sky.pixels(level, x, y), effort)
