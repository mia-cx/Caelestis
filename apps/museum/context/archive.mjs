/**
 * A tiny stand-in for the museum's CDN: one real Wplace tile from the codec's fixtures, painted in
 * steps over ten days, with an older archive before it and a place index of six places.
 *
 * Timelapses are format 3 directories (tools/wplace-archive/docs/format-3.md), which the player
 * reads over HTTP too. Only level 0 exists, so the art shows from about zoom 11 up.
 */
import { readFileSync } from 'node:fs'
import { deflateRawSync, zstdCompressSync } from 'node:zlib'

const fixture = (name) =>
  readFileSync(
    new URL(`../../../tools/wplace-archive/crates/codec/fixtures/${name}`, import.meta.url),
  )

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** Wplace tiles across the canvas, and pixels across a tile. */
const TILES = 2048
const TILE = 1000
/** Where the fixture tile sits on the canvas. */
const [X, Y] = [1814, 805]

/** When the museum's own recording starts and ends, and when the older archive starts. */
const LIVE_START = Date.UTC(2026, 11, 10)
const LIVE_END = LIVE_START + 10 * DAY
const HISTORY_START = Date.UTC(2025, 7, 10, 5)

/** The latitude and longitude of the fixture tile's pixel (`x`, `y`). */
const placeAt = (x, y) => {
  const [east, south] = [(X + x / TILE) / TILES, (Y + y / TILE) / TILES]
  return {
    lat: (Math.atan(Math.sinh(Math.PI * (1 - 2 * south))) * 180) / Math.PI,
    lng: east * 360 - 180,
  }
}
/** The middle of the art every surface shows. */
export const PLACE = placeAt(690, 450)

/** Drawings on the tile as `[x, y, width, height]`, in the order they get painted. */
const DRAWINGS = [
  [440, 435, 335, 60],
  [455, 280, 175, 50],
  [585, 495, 165, 115],
  [635, 245, 195, 105],
  [780, 320, 220, 160],
  [600, 355, 55, 80],
]

/** LEB128, for numbers past 32 bits too. */
const varint = (value) => {
  const bytes = []
  for (; value >= 128; value = Math.floor(value / 128)) bytes.push((value % 128) | 128)
  return [...bytes, value]
}

/** A level 0 segment from `start`: the tile with the drawings after the first `painted` erased. */
const segment = (start, painted) => {
  const erased = new Uint8Array(TILE * TILE)
  for (const [x, y, width, height] of DRAWINGS.slice(painted))
    for (let row = y; row < y + height; row++)
      erased.fill(1, row * TILE + x, row * TILE + x + width)
  const runs = []
  let end = 0
  for (let at = erased.indexOf(1); at !== -1; at = erased.indexOf(1, end)) {
    const stop = erased.indexOf(0, at)
    runs.push([...varint(at - end), ...varint(stop - at), ...new Uint8Array(stop - at)])
    end = stop
  }
  const events = runs.length > 0 ? [1, 0, ...varint(runs.length), ...runs.flat()] : [0]
  const keyframe = fixture('tokyo-1814-805.webp')
  const header = Buffer.from([...Buffer.from('WPTS'), 3, 1, 0, 0, 0, 0])
  header.writeUInt32LE(keyframe.length, 6)
  return Buffer.concat([
    header,
    keyframe,
    zstdCompressSync(Buffer.from([...varint(start), ...events])),
  ])
}

/** A timelapse's files under `base`: at each `[time, painted]` step, that many drawings show. */
const timelapse = (base, end, steps, source) => {
  const start = steps[0][0]
  const page = `${base}/pages/0/${Y}/${X}`
  const palette = fixture('palette.bin')
  const manifest = {
    format: 3,
    palette: Array.from({ length: palette.length / 4 }, (_, i) => [
      ...palette.subarray(i * 4, i * 4 + 4),
    ]),
    start_ms: start,
    end_ms: end,
    tiles: { x: [X, X], y: [Y, Y] },
    // Busier by day than by night, so the timeline has a shape.
    activity: {
      bucket_ms: HOUR,
      counts: Array.from({ length: Math.ceil((end - start) / HOUR) }, (_, hour) =>
        Math.round(600 + 300 * Math.sin(hour / 4) + 200 * Math.sin(hour / 17)),
      ),
    },
    unwatched: [],
    journal_offset: 0,
    source,
  }
  return {
    [`${base}/manifest.json`]: JSON.stringify(manifest),
    [`${page}/index.json`]: JSON.stringify({ segments: steps.map(([at]) => [at, at]) }),
    ...Object.fromEntries(
      steps.map(([at, painted], n) => [`${page}/${n}.seg`, segment(at, painted)]),
    ),
  }
}

/** The heatmaps' index: the days recorded, and when counting overpaints began. */
const trends = {
  format: 1,
  counts_offset: 0,
  pixels_from_ms: LIVE_START,
  day: Array.from({ length: (LIVE_END - LIVE_START) / DAY }, (_, day) => ({
    key: new Date(LIVE_START + day * DAY).toISOString().slice(0, 10),
    start_ms: LIVE_START + day * DAY,
    end_ms: LIVE_START + (day + 1) * DAY,
    watched_secs: DAY / 1000,
    changes: 0,
  })),
  week: [],
  month: [],
  year: [],
}

/** One place of every kind, all found by "san" (apps/museum/docs/places.md). */
const PLACES = [
  ['San Marino', '', 'SM', 'country', 43.9424, 12.4578],
  ['San José', '', 'CR', 'region', 9.9281, -84.0907],
  ['San Francisco', 'California', 'US', 'city', 37.7749, -122.4194],
  ['San Gimignano', 'Tuscany', 'IT', 'town', 43.4677, 11.0433],
  ['San Fruttuoso', 'Liguria', 'IT', 'village', 44.3156, 9.1748],
  ['San Lorenzo', 'Lazio', 'IT', 'neighbourhood', 41.8977, 12.5163],
].map(([name, region, country, kind, lat, lng], id) => [
  name.toLowerCase(),
  id + 1,
  name,
  '',
  region,
  country,
  kind,
  lat,
  lng,
])

const places = () => {
  const bucket = deflateRawSync(JSON.stringify(PLACES))
  const root = deflateRawSync(
    JSON.stringify({ top: PLACES, buckets: [['s', 's', 0, 0, bucket.length]] }),
  )
  return {
    '/places/index.json': JSON.stringify({
      format: 1,
      attribution: 'GeoNames',
      packs: ['0.pack'],
      nodes: { '': [0, bucket.length, root.length] },
    }),
    '/places/0.pack': Buffer.concat([bucket, root]),
  }
}

/** Every file of the stand-in CDN, by path. */
const archiveFiles = () => ({
  ...timelapse('', LIVE_END, [
    [LIVE_START, 1],
    [LIVE_START + 3 * DAY, 3],
    [LIVE_START + 6 * DAY, 5],
    [LIVE_END - DAY / 2, DRAWINGS.length],
  ]),
  '/trends/index.json': JSON.stringify(trends),
  ...timelapse('/eralyon', LIVE_START - DAY, [[HISTORY_START, 0]], {
    name: 'Wplace Daily Archives',
    url: 'https://wplace.eralyon.net',
    maintainer: 'Hugi-R',
    maintainer_url: 'https://github.com/Hugi-R/wplace-daily-archives',
    note: '',
  }),
  ...places(),
})

/** A Vite plugin that answers the dev server's `/cdn` from the stand-in, never from production. */
export const archivePlugin = () => {
  const files = archiveFiles()
  let server
  return {
    name: 'context-museum-archive',
    enforce: 'pre',
    // The server reads the archive by its public address, for link previews.
    transform(code, id) {
      if (!id.endsWith('/src/lib/startup.ts')) return
      const archive = new URL('/cdn', server.resolvedUrls.local[0]).href
      const transformed = code.replace(
        /^export const ARCHIVE = .+$/m,
        `export const ARCHIVE = ${JSON.stringify(archive)}`,
      )
      if (transformed === code)
        throw new Error('Could not replace the ARCHIVE declaration in startup.ts')
      return transformed
    },
    configureServer(started) {
      server = started
      // Ahead of the dev server's own proxy to the CDN.
      server.middlewares.use('/cdn', ({ url, headers }, response) => {
        const file = files[url.split('?')[0]]
        if (file === undefined) return response.writeHead(404).end()
        const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(headers.range) ?? []
        if (from === undefined) return response.end(file)
        response.writeHead(206).end(Buffer.from(file).subarray(Number(from), Number(to) + 1))
      })
      // Copying a link warms its preview card, which needs its own Wasm build.
      server.middlewares.use('/card.webp', (_, response) => response.writeHead(204).end())
    },
  }
}
