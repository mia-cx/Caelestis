/**
 * Reads a Natural Earth GeoJSON file (public domain) from release v5.1.2, pinned to its commit,
 * and refuses it unless its SHA-256 is the one recorded here, before any script writes from it.
 */
import { createHash } from 'node:crypto'

/** The commit tagged v5.1.2 in nvkelso/natural-earth-vector. */
const RELEASE = 'f1890d9f152c896d250a77557a5751a93d494776'
/** Each file the scripts read, and its SHA-256. */
const FILES = {
  ne_10m_populated_places_simple:
    'fd3fa867a320cbd5c5b6bb5bc550afeec2939fb2cef688e508007282a55ac42f',
  ne_50m_admin_0_countries: '3e458fc036ad0a66411f2c1e6cac49c5d7bfb81cb1123bc513b22511a2b7fdeb',
}

/** `file`'s features, once its bytes match their recorded SHA-256. */
export async function naturalEarth<Feature>(file: keyof typeof FILES): Promise<Feature[]> {
  const url = `https://raw.githubusercontent.com/nvkelso/natural-earth-vector/${RELEASE}/geojson/${file}.geojson`
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  if (sha256 !== FILES[file]) {
    throw new Error(`${url} has SHA-256 ${sha256}, not the recorded ${FILES[file]}`)
  }
  return JSON.parse(new TextDecoder().decode(bytes)).features
}
