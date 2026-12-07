import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { SKY_CACHE_DIR } from './sky-cache-dir.js'
import { sky, tilePng } from './sky-tiles.js'

/**
 * The dev server's sky tiles. It draws a tile the first time it is asked for, quickly deflated,
 * and keeps it on disk under the sky's version, so later requests and restarts read it back. The
 * first request also starts drawing every shipped tile in the background, a tile at a time, so
 * the page's own requests still come through while it works. Once a tile is on disk, the dev
 * server's `sky-tile-cache` plugin (vite.config.ts) serves it before the route is reached.
 */

/** The fastest deflate: these files never leave the machine. */
const DEV_EFFORT = 1
const root = join(process.cwd(), SKY_CACHE_DIR, sky.version)
const drawing = new Map<string, Promise<Uint8Array<ArrayBuffer>>>()

async function readOrDraw(level: number, x: number, y: number): Promise<Uint8Array<ArrayBuffer>> {
  const path = join(root, `${level}`, `${x}`, `${y}.png`)
  try {
    return await readFile(path)
  } catch {
    const png = tilePng(level, x, y, DEV_EFFORT)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, png)
    return png
  }
}

/** One shipped tile as a PNG, from the disk cache or drawn into it. */
export function devTile(level: number, x: number, y: number): Promise<Uint8Array<ArrayBuffer>> {
  const key = `${level}:${x}:${y}`
  const pending = drawing.get(key) ?? readOrDraw(level, x, y)
  drawing.set(key, pending)
  return pending
}

let warming = false

/** Start drawing every shipped tile into the cache, once per server. */
export function warmDevTiles(): void {
  if (warming) return
  warming = true
  void (async () => {
    for (const { level, x, y } of sky.prerendered()) {
      await devTile(level, x, y)
      // Let waiting requests through between tiles.
      await new Promise((resolve) => setImmediate(resolve))
    }
    drawing.clear()
  })()
}
