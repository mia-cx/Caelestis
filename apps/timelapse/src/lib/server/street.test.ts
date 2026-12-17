import { afterEach, expect, it, vi } from 'vitest'
import { drawStreet } from './street.ts'

afterEach(() => vi.unstubAllGlobals())

it('wraps the street map at the date line and fetches each visible tile once', async () => {
  const tiles = ['https://tiles.openfreemap.org/planet/edition/{z}/{x}/{y}.pbf']
  const requests: string[] = []
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === 'https://tiles.openfreemap.org/planet') return Response.json({ tiles, maxzoom: 14 })
    requests.push(url)
    return new Response(new Uint8Array([Number(url.split('/').at(-2))]))
  })
  // At minimum zoom the entire world is 1080px across. Its left half repeats on the right.
  const row: number[][] = []
  await drawStreet(-420, 0, 1080, new AbortController().signal, (tile, x, y, side) => {
    if (y === 0) row.push([tile[0], x, side])
  })
  expect(row.sort((a, b) => a[1] - b[1])).toEqual([
    [1, -120, 540],
    [0, 420, 540],
    [1, 960, 540],
    [0, 1500, 540],
  ])
  expect(requests).toHaveLength(4)
  expect(new Set(requests).size).toBe(4)
})
