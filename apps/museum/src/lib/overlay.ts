/**
 * The images a host page lays over the map (`@caelestis/shared/museum-embed`), drawn on a canvas
 * above the player's. Every screen pixel takes the image pixel under its centre, as the player's
 * own pixels do; zoomed out, images shrink along the player's pyramid grid.
 *
 * Only the camera moves them, so playback redraws nothing. The PNGs stay compressed: an image is
 * decoded when it comes into view, at the size it shows.
 */

import { pngSize } from '@caelestis/shared'
import { MUSEUM_OVERLAY_LIMITS, type MuseumOverlayImage } from '@caelestis/shared/museum-embed'
import { type MapSize, shownLevel } from './export.ts'
import { CANVAS_PIXELS, cssPerPixel, type Place, toCanvas } from './geo.ts'

/** The bytes that hold a PNG's size: its signature and first chunk. */
const PNG_HEAD = 33
/** The coarsest level images shrink to, 8 canvas pixels a sample: tiles' edges fall between its
 * samples, so images cut along them meet without a seam. The browser shrinks them further. */
const COARSEST = 3
/** Decoded pixels kept for images out of view, 4 bytes each. */
const SPARE_PIXELS = 16_000_000

/** An image decoded at a level, within a border a sample wide that repeats its edge. */
type Decoded = { canvas: HTMLCanvasElement; level: number; x: number; y: number }
type Placed = MuseumOverlayImage & {
  width: number
  height: number
  decoded?: Decoded
  broken?: boolean
}

export function createOverlay(canvas: HTMLCanvasElement, onError: (message: string) => void) {
  let images: Placed[] = []
  let camera: { place: Place; size: MapSize; dpr: number } | undefined
  let latest = 0
  let decoding = false

  /** Shows `next` once its headers are read; a list set since then wins. */
  async function set(next: MuseumOverlayImage[]) {
    const turn = ++latest
    let placed: Placed[]
    try {
      placed = await Promise.all(next.map(measure))
    } catch (error) {
      if (turn === latest) onError(error instanceof Error ? error.message : String(error))
      return
    }
    if (turn !== latest) return
    for (const image of images) drop(image)
    images = placed
    draw()
  }

  function follow({ lat, lng, zoom }: Place, size: MapSize) {
    const dpr = devicePixelRatio
    const same =
      camera?.place.lat === lat &&
      camera.place.lng === lng &&
      camera.place.zoom === zoom &&
      camera.size.width === size.width &&
      camera.size.height === size.height &&
      camera.dpr === dpr
    if (same) return
    camera = { place: { lat, lng, zoom }, size: { ...size }, dpr }
    draw()
  }

  function draw() {
    const context = canvas.getContext('2d')
    if (!context || !camera) return
    const { place, size, dpr } = camera
    const [width, height] = [Math.round(size.width * dpr), Math.round(size.height * dpr)]
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    } else context.clearRect(0, 0, width, height)
    if (!images.length) return

    const scale = cssPerPixel(place.zoom) * dpr
    const level = Math.min(COARSEST, shownLevel(place.zoom, dpr))
    const [cx, cy] = toCanvas(place.lat, place.lng)
    const [middleX, middleY] = [(size.width * dpr) / 2, (size.height * dpr) / 2]
    context.imageSmoothingEnabled = scale < 1
    context.imageSmoothingQuality = 'medium'
    const wanted: Placed[] = []
    const hidden: Placed[] = []
    for (const image of images) {
      const top = middleY + (image.y - cy) * scale
      const { decoded } = image
      let visible = false
      // Each copy of the world in view, from the west, as the map repeats east and west.
      const west = cx - middleX / scale
      const first = Math.floor((image.x + image.width - west) / CANVAS_PIXELS) * CANVAS_PIXELS
      for (let around = first; ; around -= CANVAS_PIXELS) {
        const left = middleX + (image.x - around - cx) * scale
        if (left >= width) break
        // Whole screen pixels whose centres the image covers, so neighbours meet without a seam.
        const from = [Math.max(0, Math.round(left)), Math.max(0, Math.round(top))]
        const to = [
          Math.min(width, Math.round(left + image.width * scale)),
          Math.min(height, Math.round(top + image.height * scale)),
        ]
        const [w, h] = [to[0] - from[0], to[1] - from[1]]
        if (w <= 0 || h <= 0) continue
        visible = true
        if (!decoded) break
        const sample = scale * 2 ** decoded.level
        const x = (from[0] - middleX) / sample + (cx + around) / 2 ** decoded.level - decoded.x
        const y = (from[1] - middleY) / sample + cy / 2 ** decoded.level - decoded.y
        // Far out, a screen pixel reaches past the image. Reading past it would fade the pixel.
        const [x0, y0] = [Math.max(0, x), Math.max(0, y)]
        const x1 = Math.min(decoded.canvas.width, x + w / sample)
        const y1 = Math.min(decoded.canvas.height, y + h / sample)
        context.drawImage(decoded.canvas, x0, y0, x1 - x0, y1 - y0, from[0], from[1], w, h)
      }
      if (!visible) hidden.push(image)
      else if (decoded?.level !== level && !image.broken) wanted.push(image)
    }
    spare(hidden)
    if (wanted.length) decode(wanted, level)
  }

  /** Decodes the images in view one at a time, then draws them. */
  async function decode([image]: Placed[], level: number) {
    if (decoding) return
    decoding = true
    const turn = latest
    try {
      const decoded = await decodeAt(image, level)
      if (turn === latest) {
        drop(image)
        image.decoded = decoded
      }
    } catch {
      image.broken = true
      if (turn === latest) onError(`The image at ${image.x}, ${image.y} can't be decoded.`)
    } finally {
      decoding = false
    }
    draw()
  }

  return {
    set,
    follow,
  }
}

/** `image` with its size, from its header alone, so nothing larger is ever decoded. */
async function measure(image: MuseumOverlayImage): Promise<Placed> {
  const { x, y, png } = image
  const { width, height } = pngSize(new Uint8Array(await png.slice(0, PNG_HEAD).arrayBuffer()))
  const { side } = MUSEUM_OVERLAY_LIMITS
  if (!width || !height || width > side || height > side)
    throw new Error(`The image at ${x}, ${y} is ${width} × ${height} pixels; ${side} a side fit.`)
  if (x + width > CANVAS_PIXELS || y + height > CANVAS_PIXELS)
    throw new Error(`The image at ${x}, ${y} runs off the canvas.`)
  return { ...image, width, height }
}

/** `image` shrunk to `level`'s samples, on their grid, so they lie where the player's do. */
async function decodeAt(image: Placed, level: number): Promise<Decoded> {
  const bitmap = await createImageBitmap(image.png, { colorSpaceConversion: 'none' })
  try {
    if (bitmap.width !== image.width || bitmap.height !== image.height)
      throw new Error('The image is not the size its header says.')
    const step = 2 ** level
    const [x, y] = [Math.floor(image.x / step), Math.floor(image.y / step)]
    let width = (Math.ceil((image.x + image.width) / step) - x) * step
    let height = (Math.ceil((image.y + image.height) / step) - y) * step
    let shrunk = sheet(width, height, (context) =>
      context.drawImage(bitmap, image.x - x * step, image.y - y * step),
    )
    for (let i = 0; i < level; i++) {
      const larger = shrunk
      width /= 2
      height /= 2
      // Halving a grid of even size averages each four samples.
      shrunk = sheet(width, height, (context) => context.drawImage(larger, 0, 0, width, height))
      larger.width = 0
    }
    const canvas = sheet(width + 2, height + 2, (context) => {
      context.imageSmoothingEnabled = false
      context.drawImage(shrunk, 0, 0, width + 2, height + 2)
      context.clearRect(1, 1, width, height)
      context.drawImage(shrunk, 1, 1)
    })
    shrunk.width = 0
    return { canvas, level, x: x - 1, y: y - 1 }
  } finally {
    bitmap.close()
  }
}

function sheet(width: number, height: number, draw: (context: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('No canvas to draw on.')
  draw(context)
  return canvas
}

/** Frees `image`'s pixels now rather than when the browser collects them. */
function drop(image: Placed) {
  if (image.decoded) image.decoded.canvas.width = 0
  image.decoded = undefined
}

/** Keeps the decoded images out of view within `SPARE_PIXELS`. */
function spare(hidden: Placed[]) {
  let kept = 0
  for (const image of hidden) {
    if (!image.decoded) continue
    kept += image.decoded.canvas.width * image.decoded.canvas.height
    if (kept > SPARE_PIXELS) drop(image)
  }
}
