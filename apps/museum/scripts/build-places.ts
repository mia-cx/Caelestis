/**
 * Builds the place index the timelapse searches, from GeoNames and QRank: see docs/places.md.
 *
 *   node scripts/build-places.ts --sources <dir> --out <dir>
 *
 * Reads each source from `--sources`, downloading what's missing. A source may also be there
 * uncompressed (`allCountries.txt`, `alternateNamesV2.txt`, `qrank.csv`), as the tests do.
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  createReadStream,
  createWriteStream,
  existsSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable } from 'node:stream'
import { finished, pipeline } from 'node:stream/promises'
import { parseArgs } from 'node:util'
import { createGunzip, deflateRawSync } from 'node:zlib'
import type {
  Bucket,
  Entry,
  Location,
  PlaceKind,
  RootIndex,
  SplitBlock,
} from '../src/lib/places/format.ts'
import { normalize } from '../src/lib/places/normalize.ts'

const GEONAMES = 'https://download.geonames.org/export/dump'
/** Each source: where it's published, and the file it is (or holds) uncompressed. */
const SOURCES = {
  places: { url: `${GEONAMES}/allCountries.zip`, file: 'allCountries.txt' },
  names: { url: `${GEONAMES}/alternateNamesV2.zip`, file: 'alternateNamesV2.txt' },
  regions: { url: `${GEONAMES}/admin1CodesASCII.txt`, file: 'admin1CodesASCII.txt' },
  qrank: { url: 'https://qrank.toolforge.org/download/qrank.csv.gz', file: 'qrank.csv' },
}
type Source = (typeof SOURCES)[keyof typeof SOURCES]

/**
 * A node with more entries than this is split into its children. At 600, a bucket is at most
 * about 20 KB; halving it halves that but doubles `index.json`, read once per visit.
 */
const BUCKET_ENTRIES = 600
/** Cloudflare caches files up to 512 MB, and a cold range read waits for the fill up to it. */
const PACK_BYTES = 32_000_000
/** How many places a split node's summary keeps: the most a search can ask for. */
const SUMMARY_PLACES = 20
/** Score taken off an entry matching another name of the place in a widely used language. */
const ALIAS_PENALTY = 4
/** Score taken off an entry matching from a later word on, "york" for "new york". */
const WORD_PENALTY = 6
/**
 * Score taken off an entry matching a name in any other language, or an abbreviation, so a
 * country's hundreds of names don't crowd out the cities a short query means.
 */
const RARE_ALIAS_PENALTY = 7
/**
 * Score taken off an alternate name for each word past its first, since long ones are mostly
 * official names ("Den Islamiske Republik Iran") that nobody types but crowd out short queries.
 */
const ALIAS_WORD_PENALTY = 1
/** Languages whose names take `ALIAS_PENALTY`: the most used on the web, and Europe's. */
const COMMON_LANGUAGES = new Set(
  (
    'en zh es ar pt id ms fr ja ru de ko tr it fa vi pl nl th uk hi bn ur sv no nb nn da fi ' +
    'cs sk hu ro bg el he hr sr sl et lv lt ca eu gl ga cy is mt sq mk be ka hy az kk uz ' +
    'tl sw af'
  ).split(' '),
)
const KEPT_DECIMALS = 4

const COUNTRY_CODES = new Set(['PCLI', 'PCLD', 'PCLF', 'PCLS', 'PCL', 'PCLIX', 'TERR'])
/** Historical, abandoned and destroyed populated places. */
const GONE_CODES = new Set(['PPLH', 'PPLQ', 'PPLW', 'PPLCH'])
/** Rank bonuses by feature code, from the research in docs/places.md. */
const BONUS: Record<string, number> = {
  PCLI: 3,
  PCLD: 2,
  PCLF: 2,
  PCLS: 2,
  PCL: 2,
  PPLC: 2,
  ADM1: 1.5,
  PPLA: 1,
  TERR: 1,
}
const CITY_POPULATION = 100_000
const TOWN_POPULATION = 5_000
/** Alternate names in a language (ISO 639, maybe with a region), or abbreviations ("NYC"). */
const NAME_LANGUAGE = /^(?:[a-z]{2,3}(?:-[a-z0-9]+)?|abbr)$/i

export const ATTRIBUTION =
  'Place names from GeoNames (https://www.geonames.org), CC BY 4.0 ' +
  '(https://creativecommons.org/licenses/by/4.0/), modified.'
const NOTICE = `${ATTRIBUTION}

This index is derived from the GeoNames geographical database (allCountries, alternateNamesV2
and admin1CodesASCII), licensed under the Creative Commons Attribution 4.0 License. It was
changed: places were filtered, names normalised and places re-ranked.

Ranking uses QRank (https://qrank.toolforge.org), released under CC0 1.0.
`

type Place = {
  id: number
  name: string
  region: string
  country: string
  kind: PlaceKind
  lat: number
  lng: number
  score: number
  /** Each search key, with the penalty and the name it came from. */
  keys: Map<string, { penalty: number; name: string }>
}

/** One search key of one place, as the tree sorts it. */
type Item = { key: string; score: number; place: Place; name: string }

export type BuildOptions = {
  sources: string
  out: string
  bucketEntries?: number
  packBytes?: number
}

export type BuildStats = { places: number; entries: number; nodes: number; packs: number[] }

/** Builds the index from the sources into `out`, which must be empty or missing. */
export async function buildPlaces({
  sources,
  out,
  bucketEntries = BUCKET_ENTRIES,
  packBytes = PACK_BYTES,
}: BuildOptions): Promise<BuildStats> {
  if (existsSync(out) && readdirSync(out).length > 0) throw new Error(`${out} isn't empty`)
  const ranks = await readRanks(sources)
  const regions = await readRegions(sources)
  const places = await readPlaces(sources, ranks, regions)
  await readNames(sources, places)

  const items: Item[] = []
  for (const place of places.values()) {
    addWordKeys(place)
    for (const [key, { penalty, name }] of place.keys) {
      items.push({ key, score: place.score - penalty, place, name })
    }
  }

  await mkdir(join(out, 'packs'), { recursive: true })
  const packs = new Packs(out, packBytes)
  const nodes: Record<string, Location> = {}
  writeNode('', items, bucketEntries, packs, nodes)
  packs.flush()
  const index: RootIndex = { format: 1, attribution: ATTRIBUTION, packs: packs.names, nodes }
  await writeFile(join(out, 'index.json'), JSON.stringify(index))
  await writeFile(join(out, 'NOTICE.txt'), NOTICE)
  return {
    places: places.size,
    entries: items.length,
    nodes: Object.keys(nodes).length,
    packs: packs.sizes,
  }
}

/** Each GeoNames id's QRank, joined through the Wikidata ids in the alternate names. */
async function readRanks(sources: string): Promise<Map<number, number>> {
  const items = new Map<number, number>()
  for await (const line of lines(sources, SOURCES.names)) {
    if (!line.includes('\twkdt\t')) continue
    const [, id, , item] = line.split('\t')
    items.set(Number(id), Number(item.slice(1)))
  }
  const wanted = new Set(items.values())
  const rankOfItem = new Map<number, number>()
  for await (const line of lines(sources, SOURCES.qrank)) {
    const comma = line.indexOf(',')
    const item = Number(line.slice(1, comma))
    if (wanted.has(item)) rankOfItem.set(item, Number(line.slice(comma + 1)))
  }
  const ranks = new Map<number, number>()
  for (const [id, item] of items) {
    const rank = rankOfItem.get(item)
    if (rank !== undefined) ranks.set(id, rank)
  }
  return ranks
}

/** First-level division names, by `<country>.<admin1 code>`. */
async function readRegions(sources: string): Promise<Map<string, string>> {
  const regions = new Map<string, string>()
  for await (const line of lines(sources, SOURCES.regions)) {
    const [code, name] = line.split('\t')
    if (name) regions.set(code, name)
  }
  return regions
}

/** The places the index keeps: countries, first-level divisions, and populated places that have a population or a QRank. */
async function readPlaces(
  sources: string,
  ranks: Map<number, number>,
  regions: Map<string, string>,
): Promise<Map<number, Place>> {
  const places = new Map<number, Place>()
  for await (const line of lines(sources, SOURCES.places)) {
    const columns = line.split('\t')
    const [rawId, name, asciiName, , lat, lng, featureClass, code, country, , admin1] = columns
    const id = Number(rawId)
    const population = Number(columns[14]) || 0
    const rank = ranks.get(id)
    const kind = kindOf(featureClass, code, population)
    if (!kind) continue
    if (featureClass === 'P' && population === 0 && rank === undefined) continue
    const region =
      kind === 'country' || kind === 'region' ? '' : regions.get(`${country}.${admin1}`)
    const place: Place = {
      id,
      name,
      region: region === undefined || region === name ? '' : region,
      country,
      kind,
      lat: round(Number(lat)),
      lng: round(Number(lng)),
      score: Math.log10(population + 1) + Math.log10((rank ?? 0) + 1) + (BONUS[code] ?? 0),
      keys: new Map(),
    }
    addKey(place, name, 0)
    addKey(place, asciiName, 0)
    places.set(id, place)
  }
  return places
}

function kindOf(featureClass: string, code: string, population: number): PlaceKind | undefined {
  if (featureClass === 'A') {
    if (COUNTRY_CODES.has(code)) return 'country'
    return code === 'ADM1' ? 'region' : undefined
  }
  if (featureClass !== 'P' || GONE_CODES.has(code)) return undefined
  if (code === 'PPLX') return 'neighbourhood'
  if (code === 'PPLC' || population >= CITY_POPULATION) return 'city'
  return population >= TOWN_POPULATION ? 'town' : 'village'
}

/**
 * Adds the kept places' alternate names in every language, leaving out historic and colloquial
 * ones. A place's preferred English name becomes its name, since GeoNames names countries
 * officially ("Principality of Andorra"); the old name stays an alias.
 */
async function readNames(sources: string, places: Map<number, Place>): Promise<void> {
  const renamed = new Set<number>()
  for await (const line of lines(sources, SOURCES.names)) {
    const [, rawId, language, name, preferred, , colloquial, historic] = line.split('\t')
    if (colloquial === '1' || historic === '1' || !NAME_LANGUAGE.test(language)) continue
    const id = Number(rawId)
    const place = places.get(id)
    if (!place) continue
    if (language === 'en' && preferred === '1' && !renamed.has(id)) {
      renamed.add(id)
      // An English name that is only the name without diacritics ("Lodz") keeps the original.
      if (normalize(name) === normalize(place.name)) continue
      const official = place.name
      place.keys.delete(normalize(official))
      place.name = name
      place.keys.set(normalize(name), { penalty: 0, name })
      addAlias(place, official, ALIAS_PENALTY)
      continue
    }
    const common = COMMON_LANGUAGES.has(language.split('-')[0].toLowerCase())
    addAlias(place, name, common ? ALIAS_PENALTY : RARE_ALIAS_PENALTY)
  }
}

/** Adds an alternate name, demoted further for each word past the first. */
function addAlias(place: Place, name: string, penalty: number): void {
  const words = normalize(name).split(' ').length
  addKey(place, name, penalty + (words - 1) * ALIAS_WORD_PENALTY)
}

function addKey(place: Place, name: string, penalty: number): void {
  const key = normalize(name)
  const known = place.keys.get(key)
  if (key && (!known || penalty < known.penalty)) place.keys.set(key, { penalty, name })
}

/** Adds a key from each later word of each key, so "york" finds New York. */
function addWordKeys(place: Place): void {
  for (const [key, { name }] of [...place.keys]) {
    for (let space = key.indexOf(' '); space !== -1; space = key.indexOf(' ', space + 1)) {
      const word = key.slice(space + 1)
      const known = place.keys.get(word)
      if (!known || WORD_PENALTY < known.penalty) {
        place.keys.set(word, { penalty: WORD_PENALTY, name })
      }
    }
  }
}

/**
 * Writes the node for `prefix`, whose items all start with it, after its children, so every
 * prefix's blocks are one run of the packs. A node over `cap` items is split: its children
 * over `cap` become nodes in turn, and the rest are packed in order into buckets of at most
 * `cap` items.
 */
function writeNode(
  prefix: string,
  items: Item[],
  cap: number,
  packs: Packs,
  nodes: Record<string, Location>,
): void {
  const children = new Map<number, Item[]>()
  for (const item of items) {
    const next = item.key.codePointAt(prefix.length)
    if (next === undefined) continue
    const child = children.get(next)
    if (child) child.push(item)
    else children.set(next, [item])
  }

  const buckets: Bucket[] = []
  let run: [number, Item[]][] = []
  let runItems = 0
  const writeRun = () => {
    if (run.length === 0) return
    const entries = run.flatMap(([, child]) => child.sort(byScore).map(entryOf))
    const first = String.fromCodePoint(run[0][0])
    const last = String.fromCodePoint(run[run.length - 1][0])
    buckets.push([first, last, ...packs.write(entries)])
    run = []
    runItems = 0
  }
  for (const [next, child] of [...children].sort(([a], [b]) => a - b)) {
    if (child.length > cap) {
      writeNode(prefix + String.fromCodePoint(next), child, cap, packs, nodes)
      continue
    }
    if (runItems + child.length > cap) writeRun()
    run.push([next, child])
    runItems += child.length
  }
  writeRun()

  const block: SplitBlock = { top: prefix ? best(items) : [], buckets }
  nodes[prefix] = packs.write(block)
}

/** The best entry of each of the best places. */
function best(items: Item[]): Entry[] {
  const top = new Map<number, Entry>()
  for (const item of [...items].sort(byScore)) {
    if (!top.has(item.place.id)) top.set(item.place.id, entryOf(item))
    if (top.size === SUMMARY_PLACES) break
  }
  return [...top.values()]
}

function byScore(a: Item, b: Item): number {
  return b.score - a.score || a.place.id - b.place.id || (a.key < b.key ? -1 : 1)
}

function entryOf({ key, place, name }: Item): Entry {
  const alias = normalize(name) === normalize(place.name) ? '' : name
  return [
    key,
    place.id,
    place.name,
    alias,
    place.region,
    place.country,
    place.kind,
    place.lat,
    place.lng,
  ]
}

function round(degrees: number): number {
  return Number(degrees.toFixed(KEPT_DECIMALS))
}

/** Packs of compressed blocks, each file at most `limit` bytes, named by its hash. */
class Packs {
  readonly names: string[] = []
  readonly sizes: number[] = []
  private blocks: Buffer[] = []
  private size = 0
  private readonly out: string
  private readonly limit: number

  constructor(out: string, limit: number) {
    this.out = out
    this.limit = limit
  }

  /** Compresses `value`'s JSON into the current pack and returns where it is. */
  write(value: SplitBlock | Entry[]): Location {
    const block = deflateRawSync(JSON.stringify(value), { level: 9 })
    if (block.length > this.limit) throw new Error(`A ${block.length}-byte block won't fit a pack`)
    if (this.size + block.length > this.limit) this.flush()
    const location: Location = [this.names.length, this.size, block.length]
    this.blocks.push(block)
    this.size += block.length
    return location
  }

  flush(): void {
    if (this.size === 0) return
    const pack = Buffer.concat(this.blocks)
    const name = `packs/${createHash('sha256').update(pack).digest('hex').slice(0, 16)}.pack`
    writeFileSync(join(this.out, name), pack)
    this.names.push(name)
    this.sizes.push(pack.length)
    this.blocks = []
    this.size = 0
  }
}

/** The source's lines, from its uncompressed file, else its download, fetched if missing. */
async function* lines(sources: string, source: Source): AsyncGenerator<string> {
  const { input, done } = await open(sources, source)
  yield* createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY })
  await done
}

async function open(
  sources: string,
  { url, file }: Source,
): Promise<{ input: Readable; done: Promise<unknown> }> {
  const plain = join(sources, file)
  const download = join(sources, url.slice(url.lastIndexOf('/') + 1))
  if (!existsSync(plain) && !existsSync(download)) await fetchTo(url, download)
  if (existsSync(plain)) return read(createReadStream(plain))
  if (download.endsWith('.gz')) return read(createReadStream(download).pipe(createGunzip()))
  const unzip = spawn('unzip', ['-p', download, file], { stdio: ['ignore', 'pipe', 'inherit'] })
  return { input: unzip.stdout, done: exited(unzip) }
}

function read(input: Readable) {
  return { input, done: finished(input) }
}

function exited(child: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) =>
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`unzip exited ${code}`)),
    ),
  )
}

async function fetchTo(url: string, path: string): Promise<void> {
  console.log(`Downloading ${url}`)
  const response = await fetch(url)
  if (!response.ok || !response.body) throw new Error(`${url} answered HTTP ${response.status}`)
  await pipeline(response.body, createWriteStream(`${path}.part`))
  await rename(`${path}.part`, path)
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { sources: { type: 'string' }, out: { type: 'string' } },
  })
  if (!values.sources || !values.out) {
    console.error('Usage: node scripts/build-places.ts --sources <dir> --out <dir>')
    process.exit(2)
  }
  await mkdir(values.sources, { recursive: true })
  const stats = await buildPlaces({ sources: values.sources, out: values.out })
  console.log(JSON.stringify(stats))
}
