import { readFileSync, statSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildPlaces } from '../../../scripts/build-places.ts'
import type { RootIndex } from './format.ts'
import { createPlaceSearch } from './search.ts'

const PARIS = 2988507
const PARIS_TEXAS = 4717560
const PARMA = 3171457
const COLOGNE = 2886242
const NEW_YORK = 5128581
const TOKYO = 1850147
const FRANCE = 3017382

/** An allCountries.txt row: the columns the builder reads, the rest empty. */
function place(
  id: number,
  name: string,
  [lat, lng]: [number, number],
  [featureClass, code]: [string, string],
  [country, admin1]: [string, string],
  population: number,
): string {
  const columns = Array<string | number>(19).fill('')
  columns.splice(0, 2, id, name)
  columns[2] = name.normalize('NFKD').replace(/\p{M}/gu, '')
  columns.splice(4, 7, lat, lng, featureClass, code, country, '', admin1)
  columns[14] = population
  return columns.join('\t')
}

/** An alternateNamesV2.txt row. */
function alias(
  id: number,
  language: string,
  name: string,
  flag?: 'preferred' | 'historic',
): string {
  const preferred = flag === 'preferred' ? 1 : ''
  return [0, id, language, name, preferred, '', '', flag === 'historic' ? 1 : ''].join('\t')
}

const FIXTURE = {
  'allCountries.txt': [
    place(PARIS, 'Paris', [48.85341, 2.3488], ['P', 'PPLC'], ['FR', '11'], 2138551),
    place(PARIS_TEXAS, 'Paris', [33.66094, -95.55551], ['P', 'PPLA2'], ['US', 'TX'], 24171),
    place(PARMA, 'Parma', [44.79935, 10.32618], ['P', 'PPLA2'], ['IT', '45'], 146299),
    place(COLOGNE, 'Cologne', [50.93333, 6.95], ['P', 'PPLA2'], ['DE', '07'], 963395),
    place(NEW_YORK, 'New York City', [40.71427, -74.00597], ['P', 'PPL'], ['US', 'NY'], 8804190),
    place(TOKYO, 'Tokyo', [35.6895, 139.69171], ['P', 'PPLC'], ['JP', '40'], 8336599),
    place(FRANCE, 'French Republic', [46, 2], ['A', 'PCLI'], ['FR', '00'], 66987244),
    place(1, 'Pariscum', [48, 2], ['P', 'PPLH'], ['FR', '11'], 1000),
    place(2, 'Paris Tower', [48, 2], ['S', 'TOWR'], ['FR', '11'], 0),
    place(3, 'Parville', [48, 2], ['P', 'PPL'], ['FR', '11'], 0),
  ],
  'alternateNamesV2.txt': [
    alias(PARIS, 'wkdt', 'Q90'),
    alias(PARIS_TEXAS, 'wkdt', 'Q830149'),
    alias(COLOGNE, 'de', 'Köln'),
    alias(COLOGNE, 'la', 'Colonia Agrippina', 'historic'),
    alias(TOKYO, 'ja', '東京'),
    alias(FRANCE, 'en', 'France', 'preferred'),
    alias(FRANCE, 'nl', 'Frankrijk'),
  ],
  'admin1CodesASCII.txt': [
    'FR.11\tÎle-de-France\tIle-de-France\t3012874',
    'US.TX\tTexas\tTexas\t4736286',
    'DE.07\tNorth Rhine-Westphalia\tNorth Rhine-Westphalia\t2861876',
    'US.NY\tNew York\tNew York\t5128638',
    'JP.40\tTokyo\tTokyo\t1850144',
  ],
  'qrank.csv': ['Entity,QRank', 'Q90,9000000', 'Q830149,50000'],
}
/** Small enough that the fixture splits into nodes and buckets, and its blocks into packs. */
const BUCKET_ENTRIES = 2
const PACK_BYTES = 600

let dir: string
let server: Server
let base: string
let requests = 0

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'places-'))
  for (const [file, rows] of Object.entries(FIXTURE)) {
    await writeFile(join(dir, file), `${rows.join('\n')}\n`)
  }
  await buildPlaces({
    sources: dir,
    out: join(dir, 'out'),
    bucketEntries: BUCKET_ENTRIES,
    packBytes: PACK_BYTES,
  })
  // Serves the index as the CDN does: whole files, or one byte range with a 206.
  const out = join(dir, 'out')
  server = createServer((request, response) => {
    requests++
    // Only files of the index: a path that climbs out of it gets a 404.
    const file = resolve(out, `.${request.url ?? ''}`)
    if (!file.startsWith(out + sep)) {
      response.writeHead(404)
      return response.end()
    }
    const bytes = readFileSync(file)
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '')
    if (!range) return response.end(bytes)
    const [start, end] = [Number(range[1]), Number(range[2])]
    response.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` })
    response.end(bytes.subarray(start, end + 1))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
})

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
  await rm(dir, { recursive: true })
})

describe('place search', () => {
  it.each([
    ['ranks a split node by population, QRank and capital', 'par', [PARIS, PARIS_TEXAS, PARMA]],
    ['ignores case and diacritics within a bucket', 'PARÍS', [PARIS, PARIS_TEXAS]],
    ['finds alternate names', 'koln', [COLOGNE]],
    ['finds names from a later word', 'york', [NEW_YORK]],
    ['finds names in other scripts', '東京', [TOKYO]],
    ['finds a country by its official name', 'french rep', [FRANCE]],
    ['drops historical places', 'pariscum', []],
    ['drops landmarks', 'paris tower', []],
    ['drops places with neither population nor QRank', 'parville', []],
    ['drops historic alternate names', 'colonia', []],
    ['finds nothing for a blank query', '  ', []],
  ])('%s', async (_, query, ids) => {
    const search = createPlaceSearch(base)
    expect((await search(query)).map((found) => found.id)).toEqual(ids)
  })

  it('describes each place by its English name and its context', async () => {
    const search = createPlaceSearch(base, { locale: 'en' })
    const [paris] = await search('paris')
    expect(paris).toEqual({
      id: PARIS,
      name: 'Paris',
      region: 'Île-de-France',
      country: 'France',
      kind: 'city',
      lat: 48.8534,
      lng: 2.3488,
    })
    expect(await search('frankr')).toEqual([
      { id: FRANCE, name: 'France', alias: 'Frankrijk', kind: 'country', lat: 46, lng: 2 },
    ])
  })

  it('fetches nothing more while typing on within a bucket', async () => {
    const search = createPlaceSearch(base)
    await search('pari')
    const before = requests
    expect((await search('paris')).map((found) => found.id)).toEqual([PARIS, PARIS_TEXAS])
    expect(requests).toBe(before)
  })

  it('rejects an aborted search and still answers the next', async () => {
    const search = createPlaceSearch(base)
    const controller = new AbortController()
    const aborted = search('tokyo', { signal: controller.signal })
    controller.abort()
    await expect(aborted).rejects.toThrow(/abort/i)
    expect((await search('tokyo')).map((found) => found.id)).toEqual([TOKYO])
  })

  it('keeps every pack within the size limit', () => {
    const index: RootIndex = JSON.parse(readFileSync(join(dir, 'out', 'index.json'), 'utf8'))
    expect(index.packs.length).toBeGreaterThan(1)
    for (const pack of index.packs) {
      expect(statSync(join(dir, 'out', pack)).size).toBeLessThanOrEqual(PACK_BYTES)
    }
  })
})
