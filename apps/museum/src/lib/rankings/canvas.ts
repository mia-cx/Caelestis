/** Finding what was painted on a headquarters' own canvas. */

/** The painted part of a headquarters' canvas; without `bitmap`, the room it took while the next
 * one loads. */
export type Painted = { width: number; height: number; bitmap?: ImageBitmap }

/** The smallest box around every painted pixel, or undefined when nothing was painted. `pixels`
 * are RGBA, row by row, a pixel a number. */
export function paintedArea(pixels: Uint32Array, width: number) {
  const height = pixels.length / width
  let [left, right, top, bottom] = [width, -1, -1, -1]
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      // An unpainted pixel is all zero.
      if (pixels[i] === 0) continue
      if (top < 0) top = y
      bottom = y
      if (x < left) left = x
      if (x > right) right = x
    }
  }
  return right < 0
    ? undefined
    : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
}

/** The painted part of the picture at `url`, or undefined when nothing was painted. */
export async function loadPainted(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error(`GET ${url}: ${response.status}`)
  const whole = await createImageBitmap(await response.blob())
  const canvas = document.createElement('canvas')
  canvas.width = whole.width
  canvas.height = whole.height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('Cannot read the headquarters')
  context.drawImage(whole, 0, 0)
  whole.close()
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
  const area = paintedArea(new Uint32Array(data.buffer), canvas.width)
  return area && createImageBitmap(canvas, area.x, area.y, area.width, area.height)
}

/** How large to show a picture in a box: whole times its size, at most `most`, so every pixel is
 * as large as the next; or as large as fits when it is larger than the box. */
export function fitted(
  picture: { width: number; height: number },
  box: { width: number; height: number },
  most: number,
): number {
  const scale = Math.min(box.width / picture.width, box.height / picture.height)
  return scale >= 1 ? Math.min(most, Math.floor(scale)) : scale
}
