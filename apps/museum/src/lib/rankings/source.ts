/**
 * Reads the rankings and alliances `wpa-rankings` publishes on the museum's CDN
 * (tools/wplace-archive/docs/rankings.md): a manifest, then gzipped JSON chunks by byte range.
 * A chunk holds a whole day of a board, or a month of alliances, so moving through time
 * mostly answers from what was read before.
 */

import { CDN } from '../startup.ts'
import type { Alliance, BoardKind, Headquarters, Period, Ranking, Rankings, Row } from './types.ts'

/** Consecutive chunks of a pack: chunk `n` is its bytes `at[n]` to `at[n + 1]`. */
type Part = { pack: string; at: number[] }
type Manifest = {
  /** The first moment of each with something to show; none before there is one. */
  start: { boards?: number; alliances?: number }
  /** The newest record's time. */
  end: number
  /** By UTC day. */
  days: Record<string, { world?: Part; regions?: Part }>
  /** By UTC month: the headquarters, then each bucket of alliances. */
  months: Record<string, Part>
}

type Player = [
  id: number,
  name: string,
  picture: string,
  seed: string,
  alliance: number,
  allianceName: string,
  country: number,
]
type Entrant =
  | Player
  | [id: number, name: string, picture: string, seed: string]
  | [country: number]
  | [region: number, name: string, country: number]
/** When each answer was, and its rows as pairs of an entrant and its pixels; 0 for the same rows
 * as the answer before. */
type Board = [at: number[], rows: (number[] | 0)[]]
type Boards = { entrants: Entrant[]; boards: Record<string, Board> }
/** Where in the pack each block of regions is. */
type Blocks = Record<string, [start: number, end: number]>
type Pin = [
  alliance: number,
  name: string,
  x: number,
  y: number,
  picture: string,
  seed: string,
  from: number,
  /** 0 while it stands. */
  to: number,
  /** What the alliance had painted, once a month or since `from`, if known. */
  pixels?: number,
  /** When that was recorded, if later than either. */
  known?: number,
]
type Pins = {
  /** When the headquarters were first recorded. */
  since: number
  headquarters: Pin[]
}
type Profile = [
  name: string,
  description: string,
  created: number,
  seed: string,
  picture: string,
  banner: string,
  headquarters: [x: number, y: number] | null,
  image: string,
]
/** An alliance's profiles, and its records; -1 for a profile once it ended. */
type History = [
  profiles: Profile[],
  records: [at: number, profile: number, pixels: number, members: number][],
]

const KINDS: BoardKind[] = ['player', 'alliance', 'country', 'region']
const PERIODS: Period[] = ['today', 'week', 'month', 'all-time']
const DAY = 86_400_000
/** Regions along each side of the canvas, and of a block, and pixels of a region. */
const REGIONS = 512
const BLOCK = 8
const REGION = 4000
/** The CDN keeps a manifest this long. */
const FRESH = 60_000
/** Chunks kept, the last used. */
const KEPT = 64

/** Where a local server answers with sample rankings; only `vite dev` reads it. */
const SAMPLE: string | undefined = import.meta.env.DEV
  ? import.meta.env.VITE_RANKINGS_SAMPLE
  : undefined

/** Before the first manifest is in, or while none is published: nothing recorded. */
const NOTHING: Manifest = { start: {}, end: Number.NEGATIVE_INFINITY, days: {}, months: {} }

/** The published rankings. The first question fetches their manifest, so a page can show its
 * controls before it knows what was recorded. */
export async function openRankings(): Promise<Rankings> {
  return SAMPLE ? (await import('./sample.ts')).openSample(SAMPLE) : published()
}

async function fetchManifest(init?: RequestInit): Promise<Manifest | undefined> {
  const response = await fetch(`${CDN}/rankings/manifest.json`, init)
  if (response.status === 404) return undefined
  if (!response.ok) throw new Error(`The rankings' manifest returned HTTP ${response.status}`)
  return response.json()
}

function published(): Rankings {
  let manifest = NOTHING
  /** Whether the CDN has answered, if only that nothing is published. */
  let answered = false
  let checked = 0
  let checking: Promise<void> | undefined
  const chunks = cache()
  /** The last headquarters answered, given again while nothing about them changed. */
  let stood: Headquarters[] = []

  /** Fetches the manifest, once for everyone asking. */
  function refresh(init?: RequestInit): Promise<void> {
    checking ??= fetchManifest(init)
      .then((newer) => {
        manifest = newer ?? manifest
        answered = true
      })
      .finally(() => {
        checked = Date.now()
        checking = undefined
      })
    return checking
  }

  /** What `find` says of the manifest, brought up to date when `t` is past its end. A pack that
   * is gone was replaced, so `find` runs again on a new manifest. */
  async function ask<T>(
    t: number,
    signal: AbortSignal | undefined,
    find: () => Promise<T>,
  ): Promise<T> {
    signal?.throwIfAborted()
    if (!answered) await refresh()
    // What was published before is still right if this fails.
    else if (t > manifest.end && Date.now() - checked > FRESH) await refresh().catch(() => {})
    signal?.throwIfAborted()
    try {
      return await find()
    } catch (error) {
      if (!(error instanceof Gone)) throw error
      await refresh({ cache: 'reload' })
      signal?.throwIfAborted()
      return find()
    }
  }

  async function board(part: Part, from: number, to: number, name: string, signal?: AbortSignal) {
    const { entrants, boards } = await chunks<Boards>(part.pack, from, to, signal)
    return boards[name] && { board: boards[name], entrants }
  }

  return {
    get start() {
      const { boards = Infinity, alliances = Infinity } = manifest.start
      return { boards, alliances }
    },

    world: (kind, period, t, signal) =>
      ask(t, signal, async () => {
        const n = KINDS.indexOf(kind) * PERIODS.length + PERIODS.indexOf(period)
        // The day of `t`, or the last recorded before it while the period goes on.
        for (const day of upTo(manifest.days, dayOf(t))) {
          if (periodStart(period, Date.parse(day) + DAY - 1) !== periodStart(period, t)) return
          const part = manifest.days[day].world
          if (!part || part.at[n] === part.at[n + 1]) continue
          const name = kind === 'region' ? `region/${period}/0` : `${kind}/${period}`
          const found = await board(part, part.at[n], part.at[n + 1], name, signal)
          const ranking = found && rankingAt(kind, found.board, found.entrants, t)
          if (ranking) return ranking
        }
      }),

    region: (region, kind, t, signal) =>
      ask(t, signal, async () => {
        const part = manifest.days[dayOf(t)]?.regions
        if (!part) return
        const blocks = await chunks<Blocks>(part.pack, part.at[0], part.at[1], signal)
        const row = Math.floor(region / REGIONS / BLOCK)
        const block = blocks[row * (REGIONS / BLOCK) + Math.floor((region % REGIONS) / BLOCK)]
        if (!block) return
        const found = await board(part, ...block, `${kind}s/${region}`, signal)
        return found && rankingAt(kind, found.board, found.entrants, t)
      }),

    headquarters: (t, signal) =>
      ask(t, signal, async () => {
        const month = upTo(manifest.months, monthOf(t)).next().value
        if (!month) return
        const { pack, at } = manifest.months[month]
        if (at[0] === at[1]) return
        const { since, headquarters } = await chunks<Pins>(pack, at[0], at[1], signal)
        if (t < since) return
        const answer = headquarters
          .filter(([, , , , , , from, to]) => from <= t && (!to || t < to))
          .map((pin) => headquartersOf(pin, t))
        if (answer.length !== stood.length || !answer.every((hq, i) => same(hq, stood[i]))) {
          stood = answer
        }
        return stood
      }),

    alliance: (id, t, signal) =>
      ask(t, signal, async () => {
        const month = upTo(manifest.months, monthOf(t)).next().value
        if (!month) return
        const { pack, at } = manifest.months[month]
        const n = 1 + (id % (at.length - 2))
        if (at[n] === at[n + 1]) return
        const histories = await chunks<Record<string, History>>(pack, at[n], at[n + 1], signal)
        const [profiles, records] = histories[id] ?? [[], []]
        const record = records.findLast(([at]) => at <= t)
        return record && profiles[record[1]] && allianceOf(id, profiles[record[1]], record)
      }),
  }
}

/** A headquarters as it was known at `t`. */
function headquartersOf(
  [alliance, name, x, y, picture, seed, since, , pixels, known = 0]: Pin,
  t: number,
): Headquarters {
  return {
    alliance,
    name,
    at: [x, y],
    ...face(picture, seed),
    since,
    ...(pixels !== undefined && known <= t && { pixels }),
  }
}

const same = (a: Headquarters, b: Headquarters) =>
  a.alliance === b.alliance &&
  a.name === b.name &&
  a.at[0] === b.at[0] &&
  a.at[1] === b.at[1] &&
  a.picture === b.picture &&
  a.seed === b.seed &&
  a.since === b.since &&
  a.pixels === b.pixels

function allianceOf(
  id: number,
  [name, description, created, seed, picture, banner, at, image]: Profile,
  [recorded, , pixels, members]: History[1][number],
): Alliance {
  return {
    id,
    name,
    description,
    pixels,
    members,
    created,
    ...face(picture, seed),
    ...(banner && { banner: pictureUrl(banner) }),
    ...(at && { headquarters: { at, ...(image && { image: pictureUrl(image) }) } }),
    recorded,
  }
}

/** The board's last answer at or before `t`. */
function rankingAt(
  kind: BoardKind,
  [at, rows]: Board,
  entrants: Entrant[],
  t: number,
): Ranking | undefined {
  const n = at.findLastIndex((at) => at <= t)
  if (n < 0) return
  const pairs = rows[rows.findLastIndex((rows, i) => i <= n && rows !== 0)] || []
  const ranked: Row[] = []
  for (let i = 0; i < pairs.length; i += 2) {
    ranked.push(rowOf(kind, entrants[pairs[i]], pairs[i + 1]))
  }
  return { at: at[n], rows: ranked }
}

function rowOf(kind: BoardKind, entrant: Entrant, pixels: number): Row {
  const id = entrant[0]
  if (kind === 'country') return { id, name: '', pixels, country: id }
  if (kind === 'region') {
    const [, name, country] = entrant as [number, string, number]
    const centre = (n: number) => (n + 0.5) * REGION
    return {
      id,
      name,
      pixels,
      country,
      at: [centre(id % REGIONS), centre(Math.floor(id / REGIONS))],
    }
  }
  const [, name, picture, seed, alliance, allianceName, country] = entrant as Player
  return {
    id,
    name,
    pixels,
    ...face(picture, seed),
    ...(alliance && { alliance: { id: alliance, name: allianceName } }),
    ...(country && { country }),
  }
}

function face(picture: string, seed: string): { picture?: string; seed?: string } {
  if (picture) return { picture: pictureUrl(picture) }
  return seed ? { seed } : {}
}

const pictureUrl = (hash: string) => `${CDN}/rankings/pictures/${hash}.png`

/** The keys of `parts` up to `last`, newest first. */
function* upTo(parts: Record<string, unknown>, last: string): Generator<string, undefined> {
  yield* Object.keys(parts)
    .filter((key) => key <= last)
    .sort()
    .reverse()
}

/** `2026-12-26`. */
const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10)
/** `2026-12`. */
const monthOf = (t: number) => new Date(t).toISOString().slice(0, 7)

/** When the period `t` falls in began. Wplace starts each at 00:00 UTC, and weeks on Monday. */
function periodStart(period: Period, t: number): number {
  const day = t - (t % DAY)
  if (period === 'today') return day
  // Day 0, January 1, 1970, was a Thursday.
  if (period === 'week') return day - ((day / DAY + 3) % 7) * DAY
  return period === 'month' ? Date.parse(`${monthOf(t)}-01`) : 0
}

/** A pack that is no longer there. */
class Gone extends Error {}

type Chunk = { value: Promise<unknown>; done: boolean; readers: number; abort: AbortController }

/** Reads chunks, keeping the last used. One being read is shared, and given up on once every
 * reader has. */
function cache() {
  const kept = new Map<string, Chunk>()

  function start(pack: string, from: number, to: number, key: string): Chunk {
    const abort = new AbortController()
    const value = fetchChunk(pack, from, to, abort.signal)
    const chunk: Chunk = { value, done: false, readers: 0, abort }
    value.then(
      () => {
        chunk.done = true
      },
      // The next reader tries again.
      () => {
        if (kept.get(key) === chunk) kept.delete(key)
      },
    )
    return chunk
  }

  return async function chunk<T>(
    pack: string,
    from: number,
    to: number,
    signal?: AbortSignal,
  ): Promise<T> {
    const key = `${pack} ${from}`
    const chunk = kept.get(key) ?? start(pack, from, to, key)
    kept.delete(key)
    kept.set(key, chunk)
    if (kept.size > KEPT) kept.delete(kept.keys().next().value ?? key)

    chunk.readers++
    try {
      return (await until(chunk.value, signal)) as T
    } finally {
      chunk.readers--
      if (!chunk.readers && !chunk.done) {
        chunk.abort.abort()
        if (kept.get(key) === chunk) kept.delete(key)
      }
    }
  }
}

/** `value`, or a rejection as soon as `signal` aborts. */
function until<T>(value: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return value
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) return abort()
    signal.addEventListener('abort', abort, { once: true })
    value.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

async function fetchChunk(pack: string, from: number, to: number, signal: AbortSignal) {
  const url = `${CDN}/rankings/packs/${pack}.pack`
  const response = await fetch(url, { headers: { Range: `bytes=${from}-${to - 1}` }, signal })
  if (response.status === 404) throw new Gone(`${url} is gone`)
  if (!response.ok || !response.body) throw new Error(`${url} returned HTTP ${response.status}`)
  let body: Blob = await response.blob()
  // A server that ignores Range sends the whole pack.
  if (response.status === 200) body = body.slice(from, to)
  return new Response(body.stream().pipeThrough(new DecompressionStream('gzip'))).json()
}
