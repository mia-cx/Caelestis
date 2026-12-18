/**
 * Rebuild the city layer with `node scripts/build-regions.ts` from apps/timelapse.
 * WplaceRanking's directory is MIT licensed (static/LICENSE-WplaceRanking.txt).
 * Each numbered region is one zoom 9 tile. A city can have disconnected parts.
 */
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'

const revision = '9f02683d13cc7ca80ea1c37395387854d93afe60'
const source = await fetch(
  `https://raw.githubusercontent.com/WhyNotShiny/WplaceRanking/${revision}/regions.json`,
)
if (!source.ok) throw new Error(`Region directory returned HTTP ${source.status}`)
type Region = { id: number; cityId: number; name: string; number: number }
const regions: Region[] = await source.json()
const side = 512
assert.equal(regions.length, side ** 2)
type City = { name: string; cells: number[]; neighbours: Set<number>; colour: number }
const cities: Record<number, City> = {}
for (const [i, { id, cityId, name, number }] of regions.entries()) {
  assert.equal(id, i)
  cities[cityId] ??= { name, cells: [], neighbours: new Set(), colour: -1 }
  const city = cities[cityId]
  assert.equal(city.name, name)
  assert.equal(city.cells[number - 1], undefined)
  city.cells[number - 1] = id
  for (const other of [i % side ? i - 1 : i + side - 1, i - side]) {
    if (other < 0 || cityId === regions[other].cityId) continue
    city.neighbours.add(regions[other].cityId)
  }
}
for (const [id, city] of Object.entries(cities)) {
  for (const neighbour of city.neighbours) cities[neighbour].neighbours.add(Number(id))
}

// Colour the busiest borders first. Share out the large polar and ocean areas.
const palette = [
  '#4bb7aa',
  '#eca873',
  '#ab95df',
  '#d4c660',
  '#70aad7',
  '#ec8195',
  '#9dca80',
  '#d58ec5',
  '#85cbcf',
]
const used = palette.map(() => 0)
const ordered = Object.values(cities).sort(
  (a, b) => b.neighbours.size - a.neighbours.size || b.cells.length - a.cells.length,
)
const groups = ordered.map((city) => {
  const taken = new Set([...city.neighbours].map((id) => cities[id].colour))
  const choices = used.map((_, i) => i).filter((i) => !taken.has(i))
  assert(choices.length)
  city.colour = choices.reduce((a, b) => (used[a] <= used[b] ? a : b))
  used[city.colour] += city.cells.length

  // Store row-major ID differences in region-number order. A hole (null in JSON)
  // preserves a missing number without shifting the rest of the city's labels.
  let previous = 0
  const offsets = city.cells.map((id) => {
    const delta = id - previous
    previous = id
    return delta
  })
  return [city.name, palette[city.colour], offsets]
})
await writeFile(
  'static/regions.json',
  `[\n${groups.map((group) => JSON.stringify(group)).join(',\n')}\n]\n`,
)
