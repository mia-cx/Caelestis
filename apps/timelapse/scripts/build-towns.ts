/**
 * Writes `src/lib/server/towns.ts`: the places a link preview names a view after, from Natural
 * Earth's 1:10m populated places (public domain), biggest first.
 *
 *   node scripts/build-towns.ts
 */
import { writeFileSync } from 'node:fs'

const SOURCE =
  'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_10m_populated_places_simple.geojson'
const OUT = new URL('../src/lib/server/towns.ts', import.meta.url)

type Feature = {
  properties: {
    name: string
    adm0name: string
    latitude: number
    longitude: number
    pop_max: number
  }
}

const { features }: { features: Feature[] } = await (await fetch(SOURCE)).json()
const places = features
  .map(({ properties: p }) => p)
  .filter((p) => p.pop_max > 0)
  // A few names carry an invisible left-to-right mark.
  .map((p) => ({ ...p, name: p.name.replaceAll('\u200e', '') }))
  .sort((a, b) => b.pop_max - a.pop_max)
const countries = [...new Set(places.map((p) => p.adm0name))].sort()
const round = (v: number) => Number(v.toFixed(3))
const rows = places.map(
  (p) =>
    `  [${JSON.stringify(p.name)}, ${countries.indexOf(p.adm0name)}, ${round(p.latitude)}, ${round(p.longitude)}],`,
)

writeFileSync(
  OUT,
  `// Written by scripts/build-towns.ts from Natural Earth (public domain); don't edit.
// biome-ignore-all lint/suspicious/noApproximativeNumericConstant: coordinates, not constants

/** Country names, which \`TOWNS\` index. */
export const COUNTRIES = ${JSON.stringify(countries)}

/** Populated places, the most populous first: name, country (into \`COUNTRIES\`), latitude
 * and longitude. */
export const TOWNS: [name: string, country: number, lat: number, lng: number][] = [
${rows.join('\n')}
]
`,
)
console.log(`${places.length} places in ${countries.length} countries`)
