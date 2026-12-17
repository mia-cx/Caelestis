import { CARD_SIZE } from '../preview.ts'

const PLANET = 'https://tiles.openfreemap.org/planet'
const TILE_SIZE = 512
// Leave time in Discord's ten-second fetch for the archive and WebP encoder.
const MAP_TIMEOUT_MS = 3000

/** Draw the OpenFreeMap tiles under the clamped card viewport, in screen pixels.
 * Repeated world copies share the same request. A failed tile invalidates the whole layer. */
export async function drawStreet(
  left: number,
  top: number,
  world: number,
  parent: AbortSignal,
  draw: (bytes: Uint8Array, x: number, y: number, side: number) => void,
): Promise<void> {
  const failed = new AbortController()
  const signal = AbortSignal.any([parent, failed.signal, AbortSignal.timeout(MAP_TIMEOUT_MS)])
  const source = await fetch(PLANET, { signal, redirect: 'manual' })
  if (!source.ok) throw new Error(`OpenFreeMap answered HTTP ${source.status}`)
  const { tiles, maxzoom }: { tiles?: string[]; maxzoom?: number } = await source.json()
  const template = tiles?.[0]
  if (
    !template?.startsWith(`${PLANET}/`) ||
    !template.endsWith('/{z}/{x}/{y}.pbf') ||
    maxzoom === undefined ||
    !Number.isInteger(maxzoom) ||
    maxzoom < 0
  )
    throw new Error('Invalid OpenFreeMap tile source')
  const z = Math.min(maxzoom, Math.floor(Math.log2(world / TILE_SIZE)))
  const count = 2 ** z
  const side = world / count
  const requests = new Map<string, [number, number][]>()
  for (
    let y = Math.max(0, Math.floor(top / side));
    y < Math.min(count, (top + CARD_SIZE.height) / side);
    y++
  ) {
    for (let x = Math.floor(left / side); x < (left + CARD_SIZE.width) / side; x++) {
      const wrapped = ((x % count) + count) % count
      const url = template
        .replace('{z}', String(z))
        .replace('{x}', String(wrapped))
        .replace('{y}', String(y))
      const positions = requests.get(url) ?? []
      positions.push([x * side - left, y * side - top])
      requests.set(url, positions)
    }
  }
  // Drain cancelled requests before the renderer can use or discard the layer.
  await Promise.allSettled(
    Array.from(requests, async ([url, positions]) => {
      try {
        const response = await fetch(url, { signal, redirect: 'manual' })
        if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`)
        const bytes = new Uint8Array(await response.arrayBuffer())
        signal.throwIfAborted()
        for (const [x, y] of positions) draw(bytes, x, y, side)
      } catch (error) {
        failed.abort(error)
      }
    }),
  )
  signal.throwIfAborted()
}
