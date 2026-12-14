/**
 * Writes `src/lib/server/countries.ts`: the area each country's map view opens on, from Natural
 * Earth's 1:50m countries.
 *
 *   node scripts/build-countries.ts
 *
 * A country's area is the bounding box of its main landmasses: its largest polygon, and each
 * other holding at least `MIN_SHARE` of its area, centred within `MAX_KM` of its label point.
 * That keeps Japan's islands and Northern Ireland, and leaves out Alaska, French Guiana and
 * Svalbard. A code Natural Earth gives several features, like Australia's outlying
 * territories, takes the largest.
 */
import { writeFileSync } from 'node:fs'

const SOURCE =
  'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_50m_admin_0_countries.geojson'
const OUT = new URL('../src/lib/server/countries.ts', import.meta.url)
const MIN_SHARE = 0.05
const MAX_KM = 1500
const EARTH_KM = 6371

type Point = [lng: number, lat: number]
type Ring = Point[]
type Feature = {
  properties: { ISO_A2_EH: string; LABEL_X: number; LABEL_Y: number }
  geometry:
    | { type: 'Polygon'; coordinates: Ring[] }
    | { type: 'MultiPolygon'; coordinates: Ring[][] }
}

const radians = (degrees: number) => (degrees * Math.PI) / 180

/** The ring's area, in square degrees of longitude scaled to the equator. */
function area(ring: Ring): number {
  let sum = 0
  for (let i = 0; i < ring.length - 1; i++) {
    const [x0, y0] = ring[i]
    const [x1, y1] = ring[i + 1]
    sum += (x1 - x0) * (y0 + y1) * Math.cos(radians((y0 + y1) / 2))
  }
  return Math.abs(sum / 2)
}

function km([lng0, lat0]: Point, [lng1, lat1]: Point): number {
  const a =
    Math.sin(radians(lat1 - lat0) / 2) ** 2 +
    Math.cos(radians(lat0)) * Math.cos(radians(lat1)) * Math.sin(radians(lng1 - lng0) / 2) ** 2
  return 2 * EARTH_KM * Math.asin(Math.sqrt(a))
}

/** West, south, east and north of `points`. */
function box(points: Point[]): number[] {
  const lngs = points.map(([lng]) => lng)
  const lats = points.map(([, lat]) => lat)
  return [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)]
}

const { features }: { features: Feature[] } = await (await fetch(SOURCE)).json()
const countries = new Map<string, { total: number; bounds: number[] }>()
for (const { properties, geometry } of features) {
  const code = properties.ISO_A2_EH
  if (!/^[A-Z]{2}$/.test(code)) continue
  const label: Point = [properties.LABEL_X, properties.LABEL_Y]
  // Longitudes are taken within 180° of the label point, so a box may run past the antimeridian.
  const unwrap = (lng: number) => lng + 360 * Math.round((label[0] - lng) / 360)
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates
  const outlines = polygons.map(([outline]) =>
    outline.map(([lng, lat]): Point => [unwrap(lng), lat]),
  )
  const total = outlines.reduce((sum, outline) => sum + area(outline), 0)
  if ((countries.get(code)?.total ?? 0) > total) continue
  const largest = Math.max(...outlines.map(area))
  const kept = outlines.filter((outline) => {
    const [west, south, east, north] = box(outline)
    const centre: Point = [(west + east) / 2, (south + north) / 2]
    const size = area(outline)
    return size === largest || (size >= MIN_SHARE * total && km(centre, label) <= MAX_KM)
  })
  const bounds = box(kept.flat()).map((degrees) => Math.round(degrees * 10) / 10)
  countries.set(code, { total, bounds })
}

const lines = [...countries]
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([code, { bounds }]) => `  ${code}: [${bounds.join(', ')}],`)
writeFileSync(
  OUT,
  `// Written by scripts/build-countries.ts from Natural Earth (public domain); don't edit.
import type { Bounds } from '../geo.ts'

/** The area each country's map view opens on, by ISO 3166-1 code. */
export const COUNTRIES: Partial<Record<string, Bounds>> = {
${lines.join('\n')}
}
`,
)
console.log(`${lines.length} countries`)
