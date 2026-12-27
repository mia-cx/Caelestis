import type { MapSize } from './export.ts'
import { CANVAS_PIXELS, cssPerPixel, type Place, TILE_PIXELS, toCanvas } from './geo.ts'

const REGION = 4 * TILE_PIXELS
const SIDE = CANVAS_PIXELS / REGION
const NUMBERED_AT = 128
type Group = [name: string, colour: string, offsets: (number | null)[]]

/** A city's region numbers, counting from 1, each with the region's id. */
function* regionsOf([, , offsets]: Group): Generator<[number: number, id: number]> {
  let id = 0
  for (const [i, offset] of offsets.entries()) {
    if (offset === null) continue
    id += offset
    yield [i + 1, id]
  }
}

let directory: Promise<Group[]> | undefined
/** The directory of cities, fetched on first use, and again after a failure. */
function loadDirectory(): Promise<Group[]> {
  directory ??= fetch('/regions.json')
    .then((response) => {
      if (!response.ok) throw new Error(`Region directory returned HTTP ${response.status}`)
      return response.json()
    })
    .catch((error) => {
      directory = undefined
      throw error
    })
  return directory
}

let names: Map<number, string> | undefined
/** What Wplace calls each region: its city and number, like "Kyoto #3". */
export async function regionNames(): Promise<(region: number) => string> {
  const groups = await loadDirectory()
  names ??= new Map(
    groups.flatMap((group) =>
      [...regionsOf(group)].map(([number, id]): [number, string] => [id, `${group[0]} #${number}`]),
    ),
  )
  const found = names
  return (region) => found.get(region) ?? ''
}

/** Decode the directory once, on first use. Each city has one colour across all its
 * numbered regions. Only edges between different cities get a border. */
export async function loadRegions() {
  const groups = await loadDirectory()
  const image = document.createElement('canvas')
  image.width = image.height = SIDE
  const paint = image.getContext('2d')
  if (!paint) throw new Error('Cannot draw regions')
  const owner = new Uint16Array(SIDE * SIDE)
  const numbers = new Uint16Array(SIDE * SIDE)
  const labels = groups
    .map((group, city) => {
      const [name, colour] = group
      paint.fillStyle = colour
      const cells: number[] = []
      let x = 0
      let y = 0
      for (const [number, id] of regionsOf(group)) {
        cells.push(id)
        owner[id] = city
        numbers[id] = number
        paint.fillRect(id % SIDE, Math.floor(id / SIDE), 1, 1)
        x += id % SIDE
        y += Math.floor(id / SIDE)
      }
      // A city's centre can be in a neighbouring city. Anchor to its nearest member.
      const distance = (cell: number) =>
        ((cell % SIDE) - x / cells.length) ** 2 + (Math.floor(cell / SIDE) - y / cells.length) ** 2
      const anchor = cells.reduce((a, b) => (distance(a) <= distance(b) ? a : b))
      return { name, anchor, count: cells.length }
    })
    .sort((a, b) => b.count - a.count)
  const borders = new Path2D()
  for (const [id, city] of owner.entries()) {
    const x = id % SIDE
    const y = Math.floor(id / SIDE)
    if (owner[x ? id - 1 : id + SIDE - 1] !== city) {
      borders.moveTo(x, y)
      borders.lineTo(x, y + 1)
    }
    if (y && owner[id - SIDE] !== city) {
      borders.moveTo(x, y)
      borders.lineTo(x + 1, y)
    }
  }

  return (ctx: CanvasRenderingContext2D, place: Place, { width, height }: MapSize) => {
    const [cx, cy] = toCanvas(place.lat, place.lng)
    const cell = cssPerPixel(place.zoom) * REGION
    const world = cell * SIDE
    const left = width / 2 - (cx / REGION) * cell
    const top = height / 2 - (cy / REGION) * cell
    ctx.clearRect(0, 0, width, height)
    ctx.imageSmoothingEnabled = false
    ctx.font = 'bold 13px system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    ctx.fillStyle = '#fff'
    ctx.strokeStyle = '#101726'
    const placed: { x: number; y: number; half: number }[] = []
    // Draw every copy of the world touched by the viewport, including the date line.
    for (let start = left - Math.ceil(left / world) * world; start < width; start += world) {
      ctx.save()
      ctx.translate(start, top)
      ctx.scale(cell, cell)
      ctx.drawImage(image, 0, 0)
      ctx.lineWidth = Math.min(1.6, cell * 0.3) / cell
      ctx.stroke(borders)
      ctx.restore()
      ctx.lineWidth = 3
      const label = (name: string, x: number, y: number, room: number) => {
        if (x < 0 || y < 0 || x > width || y > height) return
        const half = ctx.measureText(name).width / 2 + 4
        if (half * 2 > room || x < half || x > width - half || y < 12 || y > height - 12) return
        if (placed.some((p) => Math.abs(y - p.y) < 20 && Math.abs(x - p.x) < half + p.half)) return
        placed.push({ x, y, half })
        ctx.strokeText(name, x, y)
        ctx.fillText(name, x, y)
      }
      if (cell >= NUMBERED_AT) {
        // A single region can fill the screen. Keep its label in the visible part.
        const last = Math.min(SIDE, Math.ceil((height - top) / cell))
        const end = Math.min(SIDE, Math.ceil((width - start) / cell))
        for (let row = Math.max(0, Math.floor(-top / cell)); row < last; row++) {
          const north = Math.max(0, top + row * cell)
          const south = Math.min(height, top + (row + 1) * cell)
          if (south - north < 32) continue
          const y = north + Math.min(80, (south - north) / 2)
          for (let col = Math.max(0, Math.floor(-start / cell)); col < end; col++) {
            const id = row * SIDE + col
            const west = Math.max(0, start + col * cell)
            const east = Math.min(width, start + (col + 1) * cell)
            label(`${groups[owner[id]][0]} #${numbers[id]}`, (west + east) / 2, y, east - west)
          }
        }
      } else {
        for (const { name, anchor, count } of labels) {
          const room = Math.sqrt(count) * cell
          if (room < 24) break
          label(
            name,
            start + ((anchor % SIDE) + 0.5) * cell,
            top + (Math.floor(anchor / SIDE) + 0.5) * cell,
            room,
          )
        }
      }
    }
  }
}
