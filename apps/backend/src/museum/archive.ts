import {
  type ArchiveSnapshot,
  isRecord,
  isSafeInteger,
  type Seconds,
  type TileCoord,
} from '@caelestis/shared'
import { type ArchiveSource, UnreadableTileError } from '../backfill/port.js'
import { BoundedCache } from '../runtime/bounded-cache.js'
import { type ArchivePalette, archivePalette, TileSegment } from './segment.js'
import { inflateFrame } from './zstd.js'

/**
 * Reads single tiles from Wplace Museum's public archive of the Wplace canvas, as the museum's own
 * player does (tools/wplace-archive/docs/format-4.md): a manifest names an index for each block of
 * tiles, the index names each tile's segments, and all of them are byte ranges of large packs.
 */

export const MUSEUM_ARCHIVE_URL = 'https://cdn.wplace.museum'
/** Wplace Daily Archives are Hugi-R's snapshots, from before the museum's own recording. */
const TIMELAPSE_PATHS = { dailyArchives: '/eralyon', recording: '' } as const
type TimelapseName = keyof typeof TIMELAPSE_PATHS

const FORMAT = 4
/** Tiles along each side of one index. */
const INDEX_TILES = 64

const HOUR_MS = 3_600_000
const EPOCH_MS = Date.parse('2025-01-01T00:00:00Z')
const hourMs = (id: number): number => EPOCH_MS + id * HOUR_MS
const hourOf = (ms: number): number => Math.floor((ms - EPOCH_MS) / HOUR_MS)

/** One tile's reads share this, so a stalled archive can't outlast an import step's 30 seconds. */
const READ_TIMEOUT_MS = 20_000
/** Uploads land an hour apart, and the archive keeps the packs of the manifest before the last. */
const MANIFEST_TTL_MS = 10 * 60_000
/** One stalled manifest leaves time to read from the other, and isn't asked for on every read. */
const MANIFEST_TIMEOUT_MS = 8_000
const MANIFEST_RETRY_MS = 20_000

const MiB = 1024 * 1024
const MAX_MANIFEST_BYTES = 16 * MiB
const MAX_INDEX_BYTES = 4 * MiB
const MAX_INDEX_JSON_BYTES = 16 * MiB
/** A segment closes once its changes weigh as much as its keyframe; the largest are under 1 MiB. */
const MAX_SEGMENT_BYTES = 8 * MiB

/**
 * What stays in memory between reads. An import asks for one tile's snapshots in a row, so the
 * segment they share downloads and decodes once.
 */
const INDEX_CACHE_BYTES = 12 * MiB
const SEGMENT_CACHE_BYTES = 16 * MiB

/** `length` bytes from `offset` of pack `pack`. */
type Location = readonly [pack: number, offset: number, length: number]

interface Timelapse {
  readonly url: string
  readonly startMs: number
  readonly endMs: number
  /** Spans `[from, to)` nobody was recording in. */
  readonly unwatched: readonly (readonly [number, number])[]
  readonly palette: ArchivePalette
  /** Each tile index's location, by `<y>/<x>`. */
  readonly indexes: ReadonlyMap<string, Location>
  /** Each hour the canvas changed in, as a snapshot id. */
  readonly changedHours: ReadonlySet<number>
}

type Archive = Readonly<Record<TimelapseName, Timelapse>>

/** A tile's segment as an index lists it: first and last event time, then its parts in order. */
type SegmentEntry = readonly number[]
/**
 * Each tile's segments, oldest first, as JSON: an index of 4,096 tiles weighs seven times as much
 * parsed, and a read needs one tile of it.
 */
type TileIndex = ReadonlyMap<string, string>

/** The pack is gone: superseded by a newer manifest's, and deleted since. */
class MissingPackError extends UnreadableTileError {}

const unreadable = (what: string): UnreadableTileError =>
  new UnreadableTileError(`Wplace Museum's ${what} could not be read.`)

/** Damaged data reads the same way next time, so whatever decoding throws is final. */
const decode = <T>(read: () => T): T => {
  try {
    return read()
  } catch (cause) {
    if (cause instanceof UnreadableTileError) throw cause
    throw new UnreadableTileError(cause instanceof Error ? cause.message : String(cause), { cause })
  }
}

const isNumbers = (value: unknown): value is readonly number[] =>
  Array.isArray(value) && value.every((entry) => isSafeInteger(entry) && entry >= 0)

const isPair = (value: unknown): value is readonly [number, number] =>
  isNumbers(value) && value.length === 2

const isLocation = (value: unknown): value is Location => isNumbers(value) && value.length === 3

const isColour = (value: unknown): value is readonly [number, number, number, number] =>
  isNumbers(value) && value.length === 4

const parseManifest = (url: string, json: unknown): Timelapse => {
  if (
    !isRecord(json) ||
    json.format !== FORMAT ||
    !isSafeInteger(json.start_ms) ||
    !isSafeInteger(json.end_ms) ||
    !Array.isArray(json.unwatched) ||
    !json.unwatched.every(isPair) ||
    !Array.isArray(json.palette) ||
    !json.palette.every(isColour) ||
    !isRecord(json.chunks) ||
    !isRecord(json.activity) ||
    !isSafeInteger(json.activity.bucket_ms) ||
    !isNumbers(json.activity.counts)
  )
    throw unreadable('manifest')
  const { start_ms: startMs, activity } = json
  const bucketMs = json.activity.bucket_ms
  const indexes = new Map<string, Location>()
  for (const [key, location] of Object.entries(json.chunks)) {
    if (!key.startsWith('0/')) continue
    if (!isLocation(location)) throw unreadable('manifest')
    indexes.set(key.slice(2), location)
  }
  const changedHours = new Set<number>()
  for (const [bucket, count] of (activity.counts as readonly number[]).entries())
    if (count > 0) changedHours.add(hourOf(startMs + bucket * bucketMs))
  return {
    url,
    startMs,
    endMs: json.end_ms,
    unwatched: json.unwatched,
    palette: archivePalette(json.palette),
    indexes,
    changedHours,
  }
}

const parseIndex = (json: unknown): TileIndex => {
  if (!isRecord(json) || !Array.isArray(json.pages)) throw unreadable('index')
  return new Map(
    json.pages.map((page: unknown) => {
      if (!isRecord(page) || !Array.isArray(page.segments)) throw unreadable('index')
      return [`${page.x}/${page.y}`, JSON.stringify(page.segments)]
    }),
  )
}

/** The segment holding a tile at `ms`: the last to start by then. */
const segmentAt = (segments: string, ms: number): SegmentEntry | undefined => {
  const entries: unknown = JSON.parse(segments)
  if (!Array.isArray(entries) || !entries.every(isNumbers)) throw unreadable('index')
  return entries.findLast(([startMs = Infinity]) => startMs <= ms)
}

/** Where a segment's parts are, in order. */
const partsOf = (segment: SegmentEntry): readonly Location[] => {
  const numbers = segment.slice(2)
  if (numbers.length === 0 || numbers.length % 3 !== 0) throw unreadable('index')
  return Array.from(
    { length: numbers.length / 3 },
    (_, part) => numbers.slice(part * 3, part * 3 + 3) as unknown as Location,
  )
}

/** Whether the recording was running at `ms`, so what it holds is what the canvas showed. */
const watched = ({ startMs, endMs, unwatched }: Timelapse, ms: number): boolean =>
  ms >= startMs && ms <= endMs && !unwatched.some(([from, to]) => ms >= from && ms < to)

/** Imports take each hour the museum was recording. */
const IMPORT_HOURS = 1
/**
 * A time from before the recording is compared with the recording a day at a time, at the hour the
 * daily snapshots were taken: in its first hours the museum hadn't seen every tile yet.
 */
const COMPARISON_HOURS = 24
const COMPARISON_UTC_HOUR = 2

/** One moment of the recording every `hours`: the first hour of each the museum was watching. */
const recordingSnapshots = (recording: Timelapse, hours: number): number[] => {
  const ids: number[] = []
  const offset = COMPARISON_UTC_HOUR % hours
  const first = Math.ceil((hourOf(recording.startMs - 1) + 1 - offset) / hours) * hours + offset
  for (let from = first; hourMs(from) <= recording.endMs; from += hours)
    for (let id = from; id < from + hours; id++)
      if (watched(recording, hourMs(id))) {
        ids.push(id)
        break
      }
  return ids
}

interface Moment {
  readonly timelapse: Timelapse
  readonly ms: number
}

/** Which known timelapse shows snapshot `id`, and the moment to read there. */
const locate = ({ dailyArchives, recording }: Partial<Archive>, id: number): Moment | null => {
  // A snapshot's changes fall anywhere in its hour, so read once the hour has passed.
  if (dailyArchives?.changedHours.has(id))
    return { timelapse: dailyArchives, ms: hourMs(id + 1) - 1 }
  return recording !== undefined && watched(recording, hourMs(id))
    ? { timelapse: recording, ms: hourMs(id) }
    : null
}

/** The segment of a tile's history that shows some moment. */
interface Sighting {
  readonly timelapse: Timelapse
  readonly entry: SegmentEntry
}

const segmentKey = ({ timelapse, entry }: Sighting): string => `${timelapse.url}:${entry.join()}`

/** Every snapshot of the known timelapses, oldest first, with the recording's every `hours`. */
const snapshotIds = (
  { dailyArchives, recording }: Partial<Archive>,
  hours: number,
): readonly number[] =>
  [
    ...new Set([
      ...(dailyArchives?.changedHours ?? []),
      ...(recording === undefined ? [] : recordingSnapshots(recording, hours)),
    ]),
  ].sort((a, b) => a - b)

/**
 * The moments that show what a tile looked like from `fromMs` through `byMs`: the last of them in
 * the recording, or before it the snapshots either side and any in between. None when nobody
 * recorded that time; null while the known timelapses can't tell.
 */
const momentsAround = (
  known: Partial<Archive>,
  fromMs: number,
  byMs: number,
): readonly Moment[] | null => {
  const { dailyArchives, recording } = known
  if (recording !== undefined && byMs >= recording.startMs)
    return watched(recording, byMs) ? [{ timelapse: recording, ms: byMs }] : []
  if (dailyArchives === undefined) return null
  const ids = snapshotIds(known, COMPARISON_HOURS)
  const before = ids.findLast((id) => hourMs(id + 1) <= fromMs)
  if (before === undefined) return []
  const after = ids.find((id) => hourMs(id) > byMs)
  // Every daily snapshot is older than the recording, so only a missing `after` needs that one.
  if (after === undefined) return recording === undefined ? null : []
  return ids
    .filter((id) => id >= before && id <= after)
    .map((id) => locate(known, id))
    .filter((moment) => moment !== null)
}

/** Read `length` bytes of a response after its first `skip`, without buffering the rest. */
const readBody = async (response: Response, skip: number, length: number): Promise<Uint8Array> => {
  const reader = response.body?.getReader()
  const bytes = new Uint8Array(length)
  let position = -skip
  while (reader !== undefined && position < length) {
    const { value, done } = await reader.read()
    if (done) break
    const part = value.subarray(Math.max(0, -position), Math.max(0, length - position))
    bytes.set(part, Math.max(0, position))
    position += value.length
  }
  await reader?.cancel()
  return bytes.subarray(0, Math.max(0, Math.min(position, length)))
}

/** What the canvas looked like at a given time, for a server that has no image of its own. */
export interface CanvasRecord {
  /**
   * A tile as it was at `by`. Before the museum's own recording there is about a snapshot a day, so
   * then it is the tile in every snapshot from the last before `from` to the first after `by`:
   * whatever they share held in between. Empty when nobody recorded the tile then, or it isn't
   * published yet.
   */
  around(
    from: Seconds,
    by: Seconds,
    tile: TileCoord,
    signal: AbortSignal,
  ): Promise<readonly Uint8Array[]>
}

/** For a host without the archive: every moment is unknown. */
export const noCanvasRecord: CanvasRecord = { around: async () => [] }

/** A timelapse's manifest as last fetched, why fetching it again failed, and when to try next. */
interface HeldManifest {
  readonly timelapse?: Timelapse | undefined
  readonly failure?: Error
  readonly until: number
}

/** A client for one server. It shares no pending work between callers, only what they finished. */
export class MuseumArchive implements ArchiveSource, CanvasRecord {
  /** By the timelapse's URL. */
  private readonly held = new Map<string, HeldManifest>()
  private readonly indexes = new BoundedCache<TileIndex>({ maxBytes: INDEX_CACHE_BYTES })
  private readonly segments = new BoundedCache<TileSegment>({ maxBytes: SEGMENT_CACHE_BYTES })

  constructor(
    private readonly url: string = MUSEUM_ARCHIVE_URL,
    private readonly fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {}

  /**
   * Needs both timelapses as they are now: a list without one, or from an old copy, would look as
   * if the days it lacks had no snapshots.
   */
  async snapshots(): Promise<readonly ArchiveSnapshot[]> {
    const signal = AbortSignal.timeout(READ_TIMEOUT_MS)
    const current = async (name: TimelapseName): Promise<Timelapse> => {
      const { timelapse, failure } = await this.manifest(name, signal)
      if (failure !== undefined || timelapse === undefined) throw failure
      return timelapse
    }
    const [dailyArchives, recording] = await Promise.all([
      current('dailyArchives'),
      current('recording'),
    ])
    return snapshotIds({ dailyArchives, recording }, IMPORT_HOURS).map((id) => ({
      id,
      at: hourMs(id) / 1_000,
    }))
  }

  async tile(snapshotId: number, tile: TileCoord): Promise<Uint8Array | null> {
    const signal = AbortSignal.timeout(READ_TIMEOUT_MS)
    return this.retryMissingPack(async () => {
      const found = await this.find(['dailyArchives', 'recording'], signal, (known) =>
        locate(known, snapshotId),
      )
      return found === null ? null : this.tileAt(found, tile, signal)
    })
  }

  async around(
    from: Seconds,
    by: Seconds,
    tile: TileCoord,
    signal: AbortSignal,
  ): Promise<readonly Uint8Array[]> {
    return this.retryMissingPack(async () => {
      // Recent times need only the recording, so it goes first.
      const moments = await this.find(['recording', 'dailyArchives'], signal, (known) =>
        momentsAround(known, from * 1_000, by * 1_000 + 999),
      )
      const views: Uint8Array[] = []
      for (const moment of moments ?? []) {
        const pixels = await this.tileAt(moment, tile, signal)
        if (pixels === null) return []
        views.push(pixels)
      }
      return views
    })
  }

  /** A read that misses a pack drops the manifest naming it, so a second one starts afresh. */
  private async retryMissingPack<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read()
    } catch (error) {
      if (!(error instanceof MissingPackError)) throw error
      return read()
    }
  }

  /** When the museum's own recording starts and how far it reaches, in Unix milliseconds. */
  async recorded(): Promise<{ readonly from: number; readonly until: number }> {
    const { startMs, endMs } = await this.known('recording', AbortSignal.timeout(READ_TIMEOUT_MS))
    return { from: startMs, until: endMs }
  }

  /**
   * A tile as it was last seen by `ms`, whichever timelapse saw it, or null when neither had by
   * then. Unlike `tile`, moments nobody recorded show what came before them, as playback does.
   */
  async lastSeen(tile: TileCoord, ms: number): Promise<Uint8Array | null> {
    const signal = AbortSignal.timeout(READ_TIMEOUT_MS)
    return this.retryMissingPack(async () => {
      const seen = await this.sighting(tile, ms, signal)
      return seen === null ? null : this.pixels(seen, ms, signal)
    })
  }

  /** How many requests `lastSeen` makes for a tile at all of `times` together, once indexes are held. */
  async requests(tile: TileCoord, times: readonly number[]): Promise<number> {
    const signal = AbortSignal.timeout(READ_TIMEOUT_MS)
    return this.retryMissingPack(async () => {
      const parts = new Map<string, number>()
      for (const ms of times) {
        const seen = await this.sighting(tile, ms, signal)
        if (seen !== null) parts.set(segmentKey(seen), partsOf(seen.entry).length)
      }
      return [...parts.values()].reduce((sum, count) => sum + count, 0)
    })
  }

  /** The segment that shows a tile as it was last seen by `ms`. */
  private async sighting(
    tile: TileCoord,
    ms: number,
    signal: AbortSignal,
  ): Promise<Sighting | null> {
    for (const name of ['recording', 'dailyArchives'] as const) {
      const timelapse = await this.known(name, signal)
      const seen =
        ms < timelapse.startMs ? null : await this.segmentOf({ timelapse, ms }, tile, signal)
      if (seen !== null) return seen
    }
    return null
  }

  /** One timelapse as last fetched. What a held copy names never changes, so an old one will do. */
  private async known(name: TimelapseName, signal: AbortSignal): Promise<Timelapse> {
    const { timelapse, failure } = await this.manifest(name, signal)
    if (timelapse === undefined) throw failure
    return timelapse
  }

  /**
   * Ask the timelapses in turn, adding each to those known, until they answer. One that couldn't be
   * fetched matters only when none has an answer: then nobody knows, which isn't null.
   */
  private async find<T>(
    order: readonly TimelapseName[],
    signal: AbortSignal,
    answer: (known: Partial<Archive>) => T | null,
  ): Promise<T | null> {
    let known: Partial<Archive> = {}
    const failures: Error[] = []
    for (const name of order) {
      const { timelapse, failure } = await this.manifest(name, signal)
      if (failure !== undefined) failures.push(failure)
      if (timelapse === undefined) continue
      known = { ...known, [name]: timelapse }
      const found = answer(known)
      if (found !== null) return found
    }
    // A failure that may pass could still bring the answer, whatever is wrong with the other.
    const failure = failures.find((error) => !(error instanceof UnreadableTileError)) ?? failures[0]
    if (failure !== undefined) throw failure
    return null
  }

  private async tileAt(
    moment: Moment,
    tile: TileCoord,
    signal: AbortSignal,
  ): Promise<Uint8Array | null> {
    const seen = await this.segmentOf(moment, tile, signal)
    return seen === null ? null : this.pixels(seen, moment.ms, signal)
  }

  /** Null before a tile's first segment: nobody had seen it yet, which isn't the same as blank. */
  private async segmentOf(
    { timelapse, ms }: Moment,
    tile: TileCoord,
    signal: AbortSignal,
  ): Promise<Sighting | null> {
    const index = await this.index(timelapse, tile, signal)
    const segments = index?.get(`${tile.x}/${tile.y}`)
    const entry = segments === undefined ? undefined : segmentAt(segments, ms)
    return entry === undefined ? null : { timelapse, entry }
  }

  private async pixels(seen: Sighting, ms: number, signal: AbortSignal): Promise<Uint8Array> {
    const key = segmentKey(seen)
    const segment =
      this.segments.get(key) ?? (await this.segment(seen.timelapse, seen.entry, signal))
    this.segments.set(key, segment, segment.bytes)
    try {
      // A copy, so moving the segment to the next snapshot can't change pixels a caller holds.
      return decode(() => segment.at(ms).slice())
    } catch (error) {
      this.segments.delete(key)
      throw error
    }
  }

  /**
   * One timelapse's manifest, refreshed on its own once it is old. When that fails, the copy held
   * still reads: what it names never changes, and a pack deleted since drops it.
   */
  private async manifest(name: TimelapseName, signal: AbortSignal): Promise<HeldManifest> {
    const url = this.url + TIMELAPSE_PATHS[name]
    const held = this.held.get(url)
    if (held !== undefined && held.until > Date.now()) return held
    const fetched = await this.fetchTimelapse(
      url,
      AbortSignal.any([signal, AbortSignal.timeout(MANIFEST_TIMEOUT_MS)]),
    ).then(
      (timelapse): HeldManifest => ({ timelapse, until: Date.now() + MANIFEST_TTL_MS }),
      (failure: Error): HeldManifest => ({
        timelapse: held?.timelapse,
        failure,
        until: Date.now() + MANIFEST_RETRY_MS,
      }),
    )
    this.held.set(url, fetched)
    return fetched
  }

  private async fetchTimelapse(url: string, signal: AbortSignal): Promise<Timelapse> {
    const response = await this.request(`${url}/manifest.json`, {}, signal)
    if (!response.ok) throw unreadable('manifest')
    const bytes = await this.body(response, 0, MAX_MANIFEST_BYTES + 1)
    if (bytes.length > MAX_MANIFEST_BYTES) throw unreadable('manifest')
    return decode(() => parseManifest(url, JSON.parse(new TextDecoder().decode(bytes))))
  }

  /** The index covering `tile`, or null when nothing near it has any history. */
  private async index(
    timelapse: Timelapse,
    tile: TileCoord,
    signal: AbortSignal,
  ): Promise<TileIndex | null> {
    const location = timelapse.indexes.get(
      `${Math.floor(tile.y / INDEX_TILES)}/${Math.floor(tile.x / INDEX_TILES)}`,
    )
    if (location === undefined) return null
    if (location[2] > MAX_INDEX_BYTES) throw unreadable('index')
    const key = `${timelapse.url}:${location.join()}`
    const held = this.indexes.get(key)
    if (held !== undefined) return held
    const bytes = await this.range(timelapse.url, location, signal)
    return decode(() => {
      const { content } = inflateFrame(bytes, 0, MAX_INDEX_JSON_BYTES)
      const index = parseIndex(JSON.parse(new TextDecoder().decode(content)))
      this.indexes.set(key, index, content.length)
      return index
    })
  }

  private async segment(
    timelapse: Timelapse,
    entry: SegmentEntry,
    signal: AbortSignal,
  ): Promise<TileSegment> {
    const locations = partsOf(entry)
    const size = locations.reduce((sum, [, , length]) => sum + length, 0)
    if (size > MAX_SEGMENT_BYTES) throw unreadable('tile history')
    const parts = await Promise.all(
      locations.map((location) => this.range(timelapse.url, location, signal)),
    )
    const file = new Uint8Array(size)
    let offset = 0
    for (const part of parts) {
      file.set(part, offset)
      offset += part.length
    }
    return decode(() => new TileSegment(file, timelapse.palette))
  }

  private async range(
    url: string,
    [pack, offset, length]: Location,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    const response = await this.request(
      `${url}/packs/${pack}.pack`,
      { headers: { range: `bytes=${offset}-${offset + length - 1}` } },
      signal,
    )
    if (response.status === 404) {
      this.held.delete(url)
      throw new MissingPackError('Wplace Museum no longer has this tile.')
    }
    if (!response.ok) throw unreadable('archive')
    // A server that ignores Range sends the pack from its start.
    const bytes = await this.body(response, response.status === 206 ? 0 : offset, length)
    if (bytes.length !== length) throw new Error('Wplace Museum sent an incomplete response.')
    return bytes
  }

  /** Throws a plain error, which the caller may try again, for anything that may pass. */
  private async request(url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
    const response = await this.fetchImpl(url, { ...init, signal }).catch((cause: unknown) => {
      throw new Error('Wplace Museum could not be reached.', { cause })
    })
    if (response.status === 429 || response.status >= 500) {
      await response.body?.cancel()
      throw new Error(`Wplace Museum returned HTTP ${response.status}.`)
    }
    return response
  }

  private body(response: Response, skip: number, length: number): Promise<Uint8Array> {
    return readBody(response, skip, length).catch((cause: unknown) => {
      throw new Error('Wplace Museum could not be reached.', { cause })
    })
  }
}
