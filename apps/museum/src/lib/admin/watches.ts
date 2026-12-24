/**
 * Areas the recorder is asked to watch or check, as the admin page (`/admin`), the store behind
 * it and the recorder (`tools/wplace-archive/bins/archived/src/museum.rs`) all describe them.
 *
 * The admin page is for Mia alone, so its words are here in English and not in the museum's
 * catalog: a message there would ship to every visitor and ask every translator for it.
 *
 * Times are Unix seconds and areas inclusive tile bounds.
 */

import type { Rect } from '../export.ts'
import { TILE_PIXELS } from '../geo.ts'

/** An area of whole tiles: columns `x[0]` to `x[1]` and rows `y[0]` to `y[1]`, both included. */
export type Tiles = { x: [number, number]; y: [number, number] }

/** What the admin page asks to be watched. */
export type WatchInput = Tiles & {
  name: string
  /** The longest a tile goes unchecked, in seconds. */
  every: number
  from: number
  until: number
}

/** Why the recorder won't follow an order. */
export type Refusal = 'too-large' | 'too-long' | 'invalid'

/** How one shard of the recorder follows a watch. */
export type WatchReport = {
  id: string
  /** The edit of the watch it follows. */
  revision: number
  /** The watch's tiles this shard records. */
  tiles: number
  /** The pace it holds them to, slower than asked where its limits say so. */
  every: number
  refused: Refusal | null
}

/** What one shard's check has found so far (`CheckReport` in museum.rs). */
export type CheckReport = {
  id: string
  tiles: number
  /** Tiles that answered the first look, and the second a minute later. */
  looked: [number, number]
  /** Tiles that had changed since they were last recorded. */
  before: number
  /** Tiles that changed between the looks, and how many pixels did. */
  changed: number
  pixels: number
  /** Changed tiles whose pixels weren't compared. */
  uncounted: number
  /** Tiles now checked at least every minute, every hour, and less often. */
  paces: [number, number, number]
  done: boolean
  refused: Refusal | null
}

/** The most the recorder follows: its fastest pace in seconds, the requests a second all
 * watches may add, the tiles in one area, and the seconds a watch may last. */
export type Limits = { every: number; rate: number; tiles: number; lasts: number }

/** What a shard of the recorder posts to `/recorder`. */
export type Report = {
  shard: number
  /** How many shards the recorder runs as, each reporting on every order. */
  shards: number
  limits: Limits
  watches: WatchReport[]
  checks: CheckReport[]
}

/** What `/recorder` answers with. */
export type Orders = {
  watches: (Omit<WatchInput, 'name'> & { id: string; revision: number })[]
  checks: (Tiles & { id: string })[]
}

/** The shards' reports, by shard. */
export type Reports<T> = Record<string, T>
/** `revision` counts edits, so a report on an earlier one isn't taken for the current one. */
export type Watch = WatchInput & { id: string; revision: number; reports: Reports<WatchReport> }
export type Check = Tiles & { id: string; asked: number; reports: Reports<CheckReport> }

/** Everything the admin page shows. */
export type Board = {
  watches: Watch[]
  checks: Check[]
  /** When the recorder last asked for orders, by its slowest shard, its limits, and how many
   * shards it runs as. */
  recorder: { seen: number; limits: Limits; shards: number } | null
}

/** Watches planned or running at once; the recorder reads no more (`MAX_WATCHES`). */
export const MAX_WATCHES = 32
/** Checks waiting for the recorder or under way at once. */
export const MAX_CHECKS = 20
/** The recorder asks every ten seconds: past a minute it isn't running or can't reach us. */
const SILENT_AFTER = 60

const MINUTE = 60
const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR
/** The paces on offer. */
export const PACES = [5, 10, 30, MINUTE, 2 * MINUTE, 5 * MINUTE, 10 * MINUTE, 30 * MINUTE, HOUR]

/** The tiles under a selection of canvas pixels, ends excluded. */
export function tilesUnder({ x, y }: Rect): Tiles {
  const axis = ([start, end]: [number, number]): [number, number] => [
    Math.floor(start / TILE_PIXELS),
    Math.floor((end - 1) / TILE_PIXELS),
  ]
  return { x: axis(x), y: axis(y) }
}

/** The canvas pixels of `tiles`, ends excluded. */
export function pixelsOf({ x, y }: Tiles): Rect {
  const axis = ([first, last]: [number, number]): [number, number] => [
    first * TILE_PIXELS,
    (last + 1) * TILE_PIXELS,
  ]
  return { x: axis(x), y: axis(y) }
}

export function countTiles({ x, y }: Tiles): number {
  return (x[1] - x[0] + 1) * (y[1] - y[0] + 1)
}

const number = (n: number) => n.toLocaleString('en')
const tiles = (n: number) => (n === 1 ? '1 tile' : `${number(n)} tiles`)

/** `6 × 4 tiles`. */
export function sizeName(area: Tiles): string {
  return `${area.x[1] - area.x[0] + 1} × ${area.y[1] - area.y[0] + 1} tiles`
}

/** `30 s`, `2 min`, `1 h`: the largest unit it fills, rounded up. */
export function paceName(seconds: number): string {
  if (seconds < MINUTE) return `${seconds} s`
  if (seconds < HOUR) return `${Math.ceil(seconds / MINUTE)} min`
  return `${Math.ceil(seconds / HOUR)} h`
}

/** `Dec 27, 14:00`, in UTC. */
export function momentName(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString('en', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'UTC',
  })
}

/** The requests a second a watch adds at most, as if none of its tiles were checked now. One
 * shorter than its pace still checks each tile once. */
function rateOf(watch: WatchInput): number {
  return countTiles(watch) / Math.min(watch.every, watch.until - watch.from)
}

export function addedRate(watch: WatchInput): string {
  // Times still being chosen may have no length yet.
  const rate = watch.until > watch.from ? rateOf(watch) : countTiles(watch) / watch.every
  return rate < 0.1 ? 'under 0.1' : rate < 10 ? rate.toFixed(1) : number(Math.ceil(rate))
}

/** Why a watch can't be saved, or nothing when it can. */
export function problem(watch: WatchInput, now: number, limits?: Limits): string | undefined {
  if (!(watch.until > watch.from)) return 'Choose an end after the start.'
  if (watch.until <= now) return 'Choose an end in the future.'
  if (!limits) return undefined
  if (watch.until - watch.from > limits.lasts)
    return `Choose an end within ${Math.floor(limits.lasts / DAY)} days of the start.`
  return areaProblem(watch, limits) ?? rateProblem(watch, limits)
}

/** Why an area can't be watched or checked, or nothing when it can. */
export function areaProblem(area: Tiles, limits?: Limits): string | undefined {
  if (limits && countTiles(area) > limits.tiles)
    return `Choose a smaller area: ${tiles(limits.tiles)} at most.`
}

function rateProblem(watch: WatchInput, limits: Limits): string | undefined {
  if (rateOf(watch) <= limits.rate) return undefined
  const slower = watch.until - watch.from < watch.every ? 'a later end' : 'a slower pace'
  return `Choose a smaller area or ${slower}: ${number(limits.rate)} requests/s at most.`
}

export type Stage = 'running' | 'planned' | 'finished'

export function stageOf({ from, until }: WatchInput, now: number): Stage {
  if (until <= now) return 'finished'
  return from <= now ? 'running' : 'planned'
}

const REFUSED: Record<Refusal, string> = {
  'too-large': 'The recorder refused it: too many tiles.',
  'too-long': 'The recorder refused it: it lasts too long.',
  invalid: 'The recorder refused it.',
}

/** What the recorder says of areas it is set up not to record. */
const UNRECORDED = 'The recorder doesn’t record this area'

/** `24 tiles`, or `12 of 24 tiles` of an area the recorder records only part of. */
const some = (n: number, all: number) => (n < all ? `${number(n)} of ${tiles(all)}` : tiles(all))

/** What the recorder, running as `shards`, does with a watch, in a sentence. */
export function watchStatus(watch: Watch, now: number, shards = 1): string {
  const stage = stageOf(watch, now)
  const reports = Object.values(watch.reports).filter(({ revision }) => revision === watch.revision)
  const refused = reports.find((report) => report.refused)?.refused
  if (refused) return REFUSED[refused]
  const taken = reports.reduce((sum, report) => sum + report.tiles, 0)
  const all = countTiles(watch)
  if (stage === 'finished') {
    return taken > 0
      ? `Checked ${tiles(taken)} every ${paceName(watch.every)}`
      : 'The recorder never picked it up'
  }
  // Each shard takes the tiles it records, so the watch is picked up once all shards have it.
  if (taken < all && reports.length < shards) {
    return taken === 0
      ? 'Waiting for the recorder'
      : `Waiting for the recorder: ${number(taken)} of ${tiles(all)}`
  }
  if (taken === 0) return UNRECORDED
  if (stage === 'planned')
    return `Ready to check ${some(taken, all)} every ${paceName(watch.every)}`
  const every = Math.max(...reports.filter((report) => report.tiles > 0).map(({ every }) => every))
  const slowed = every > watch.every ? ', the most the recorder allows' : ''
  return `Checking ${some(taken, all)} every ${paceName(every)}${slowed}`
}

/** Whether every one of the recorder's `shards` is done with a check. */
export function isChecked({ reports }: Check, shards: number): boolean {
  return Object.values(reports).filter(({ done }) => done).length >= shards
}

/** What a check has found, a line each. */
export function checkStatus(check: Check, shards = 1): string[] {
  const reports = Object.values(check.reports)
  const refused = reports.find((report) => report.refused)?.refused
  if (refused) return [REFUSED[refused]]
  const sum = (of: (report: CheckReport) => number) =>
    reports.reduce((total, report) => total + of(report), 0)
  const all = countTiles(check)
  const [first, second] = [sum(({ looked }) => looked[0]), sum(({ looked }) => looked[1])]
  if (!isChecked(check, shards)) {
    if (first === 0) return ['Waiting for the recorder']
    if (first < all) return [`Looking: ${number(first)} of ${tiles(all)}`]
    return [`Looking again after a minute: ${number(second)} of ${tiles(all)}`]
  }
  if (sum((report) => report.tiles) === 0) return [UNRECORDED]
  const [changed, pixels, uncounted] = [
    sum((report) => report.changed),
    sum((report) => report.pixels),
    sum((report) => report.uncounted),
  ]
  const had = sum(({ before }) => before)
  const paces = [
    ['every minute or faster', sum((report) => report.paces[0])],
    ['every hour or faster', sum((report) => report.paces[1])],
    ['less often', sum((report) => report.paces[2])],
  ] as const
  return [
    `Checked ${some(second, all)} twice, a minute apart`,
    `${had === 0 ? 'Nothing' : tiles(had)} had changed since the last visit`,
    changed === 0
      ? 'Nothing changed in that minute'
      : `${tiles(changed)} changed in that minute: ${uncounted ? 'at least ' : ''}${pixels === 1 ? '1 pixel' : `${number(pixels)} pixels`}`,
    `Now checking ${paces
      .filter(([, count]) => count > 0)
      .map(([pace, count]) => `${number(count)} ${pace}`)
      .join(', ')}`,
  ]
}

/** Whether the recorder has gone quiet, and since when. */
export function recorderStatus(recorder: Board['recorder'], now: number): string | undefined {
  if (!recorder) return 'The recorder hasn’t connected yet.'
  if (now - recorder.seen <= SILENT_AFTER) return undefined
  return `The recorder last connected ${momentName(recorder.seen)} UTC.`
}
