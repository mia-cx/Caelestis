import { zstdCompressSync } from 'node:zlib'
import { PALETTE_RGB, TILE_SIZE, type TileCoord, TRANSPARENT_INDEX } from '@caelestis/shared'
import sharp from 'sharp'

/** A made-up Wplace Museum archive, laid out as tools/wplace-archive/docs/format-4.md describes. */

const EPOCH_MS = Date.parse('2025-01-01T00:00:00Z')
const HOUR_MS = 3_600_000
/** Unix milliseconds of a snapshot id: hours since 2025. */
export const snapshotMs = (id: number): number => EPOCH_MS + id * HOUR_MS

/** A tile of one colour, with some pixels changed. */
export const tilePixels = (
  colour: number,
  changes: Readonly<Record<number, number>> = {},
): Uint8Array => {
  const pixels = new Uint8Array(TILE_SIZE * TILE_SIZE).fill(colour)
  for (const [at, changed] of Object.entries(changes)) pixels[Number(at)] = changed
  return pixels
}

type State = readonly [ms: number, pixels: Uint8Array]

export interface MuseumTimelapse {
  readonly startMs: number
  readonly endMs: number
  readonly unwatched?: readonly (readonly [number, number])[]
  readonly tiles: readonly {
    readonly tile: TileCoord
    /** Each segment's states, oldest first. */
    readonly segments: readonly (readonly [State, ...State[]])[]
  }[]
}

const compress = (bytes: Uint8Array): Uint8Array =>
  zstdCompressSync(bytes, { pledgedSrcSize: bytes.length })

const varint = (value: number): number[] => {
  const bytes: number[] = []
  for (; value >= 128; value = Math.floor(value / 128)) bytes.push((value % 128) + 128)
  return [...bytes, value]
}

/** The archive counts transparent as 0 and colours from 1. */
const archiveIndex = (index: number): number => (index === TRANSPARENT_INDEX ? 0 : index + 1)
const palette = [[0, 0, 0, 0], ...PALETTE_RGB.map((rgb) => [...rgb, 255])]

const keyframe = (pixels: Uint8Array): Promise<Uint8Array> => {
  const rgba = new Uint8Array(pixels.length * 4)
  for (const [at, index] of pixels.entries()) rgba.set(palette[archiveIndex(index)] ?? [], at * 4)
  return sharp(rgba, { raw: { width: TILE_SIZE, height: TILE_SIZE, channels: 4 } })
    .webp({ lossless: true, exact: true })
    .toBuffer()
}

/** One segment as its publisher sends it: the keyframe's part, then a part for each later change. */
const segmentParts = async ([first, ...changes]: readonly [State, ...State[]]) => {
  const [startMs, pixels] = first
  const image = await keyframe(pixels)
  const header = new Uint8Array(10)
  header.set(new TextEncoder().encode('WPTS'))
  header.set([3, 1], 4)
  new DataView(header.buffer).setUint32(6, image.length, true)
  const start = compress(new Uint8Array([...varint(startMs), ...varint(0)]))
  let lastMs = startMs
  let last = pixels
  const events = changes.map(([ms, next]) => {
    const runs: number[] = []
    let count = 0
    let end = 0
    for (const [at, index] of next.entries()) {
      if (index === last[at]) continue
      runs.push(...varint(at - end), ...varint(1), archiveIndex(index))
      count++
      end = at + 1
    }
    const event = [...varint(1), ...varint(ms - lastMs), ...varint(count), ...runs]
    lastMs = ms
    last = next
    return compress(new Uint8Array(event))
  })
  return { times: [startMs, lastMs], parts: [Buffer.concat([header, image, start]), ...events] }
}

/** One timelapse's objects by name, all its data in pack `pack`. */
const publish = async (timelapse: MuseumTimelapse, pack: number) => {
  const chunks: Uint8Array[] = []
  let size = 0
  const place = (bytes: Uint8Array): number[] => {
    chunks.push(bytes)
    size += bytes.length
    return [pack, size - bytes.length, bytes.length]
  }
  const indexes = new Map<string, unknown[]>()
  const activity = new Map<number, number>()
  for (const { tile, segments } of timelapse.tiles) {
    const entries: number[][] = []
    for (const segment of segments) {
      const { times, parts } = await segmentParts(segment)
      entries.push([...times, ...parts.flatMap(place)])
      for (const [ms] of segment) {
        const hour = Math.floor((ms - timelapse.startMs) / HOUR_MS)
        activity.set(hour, (activity.get(hour) ?? 0) + 1)
      }
    }
    const key = `0/${Math.floor(tile.y / 64)}/${Math.floor(tile.x / 64)}`
    indexes.set(key, [...(indexes.get(key) ?? []), { ...tile, segments: entries }])
  }
  const locations = [...indexes].map(([key, pages]) => [
    key,
    place(compress(new TextEncoder().encode(JSON.stringify({ pages })))),
  ])
  const hours = Math.floor((timelapse.endMs - timelapse.startMs) / HOUR_MS) + 1
  const manifest = {
    format: 4,
    palette,
    start_ms: timelapse.startMs,
    end_ms: timelapse.endMs,
    unwatched: timelapse.unwatched ?? [],
    activity: {
      bucket_ms: HOUR_MS,
      counts: Array.from({ length: hours }, (_, hour) => activity.get(hour) ?? 0),
    },
    chunks: Object.fromEntries(locations),
  }
  return new Map<string, Uint8Array>([
    ['manifest.json', new TextEncoder().encode(JSON.stringify(manifest))],
    [`packs/${pack}.pack`, Buffer.concat(chunks)],
  ])
}

/** An archive's files by path, as a bucket holds them. */
export const publishMuseum = async (
  { dailyArchives, recording }: Record<'dailyArchives' | 'recording', MuseumTimelapse>,
  pack = 1,
): Promise<Map<string, Uint8Array>> => {
  const older = await publish(dailyArchives, pack)
  return new Map([
    ...(await publish(recording, pack)),
    ...[...older].map(([path, bytes]) => [`eralyon/${path}`, bytes] as const),
  ])
}

/** Answer a request for one of `files`, honouring its byte range. */
export const serveMuseum = (files: ReadonlyMap<string, Uint8Array>, request: Request): Response => {
  const bytes = files.get(new URL(request.url).pathname.slice(1))
  if (bytes === undefined) return new Response(null, { status: 404 })
  const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get('range') ?? '')
  if (range === null) return new Response(bytes.slice())
  return new Response(bytes.slice(Number(range[1]), Number(range[2]) + 1), { status: 206 })
}

/** A `fetch` over `files` that records each path it is asked for. */
export const museumFetch = (files: () => ReadonlyMap<string, Uint8Array>) => {
  const requests: string[] = []
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init)
    requests.push(new URL(request.url).pathname)
    return serveMuseum(files(), request)
  }
  return { fetch, requests }
}
