import {
  type BoundingBox,
  boundsRect,
  type CanvasRect,
  DAY_SECONDS,
  HOUR_SECONDS,
  isEventServer,
  type Manifest,
  type ServerInfo,
  type Template,
  TILE_SIZE,
  WORLD_PIXELS,
} from '@caelestis/shared'
import type { TimeWindow } from '@caelestis/ui/progress-history'

/** The season of Wplace's main map, the only canvas Wplace Museum records. */
const MUSEUM_SEASON = 0

/** Whether the museum has a timelapse of this server's canvas: not an event's or another season's. */
export const museumRecords = (
  manifest: Pick<Manifest, 'season'> | null,
  server: ServerInfo | null,
): boolean => manifest?.season === MUSEUM_SEASON && !isEventServer(server)

type Dated = Pick<Template, 'createdAt' | 'finishedAt' | 'progressWindow' | 'timelapseFrozenAt'>

/** The last second a template's progress counts, or Infinity while it carries on. */
const countsUntil = ({ finishedAt, progressWindow }: Dated): number =>
  // A window's end is the first second it leaves out.
  Math.min(Math.floor((finishedAt ?? Infinity) / 1_000), (progressWindow?.end ?? Infinity) - 1)

/**
 * When a scope's history runs, in Unix seconds: from its first imported snapshot, or where its
 * earliest template was created or started counting, until its last template was finished or
 * stopped counting, or now.
 */
export const historyPeriod = (
  templates: readonly Dated[],
  imported: readonly { readonly at: number; readonly total: number }[],
  now: number,
): TimeWindow => {
  const to = Math.min(now, Math.max(...templates.map(countsUntil)))
  // A snapshot outside every template's dates sums no pixels.
  const firstImport = imported.find((sample) => sample.total > 0)?.at ?? Infinity
  const starts = templates.map(({ createdAt, progressWindow }) =>
    Math.max(progressWindow?.start ?? 0, Math.floor(createdAt / 1_000)),
  )
  return { from: Math.min(to, firstImport, ...starts), to }
}

/** When a timelapse plays, in Unix seconds. */
export interface TimelapsePeriod extends TimeWindow {
  /** It ends now, and so moves on with the clock. */
  readonly running: boolean
}

/** The part of a scope's `history` its timelapse plays: it ends once every template is frozen. */
export const timelapsePeriod = (
  templates: readonly Dated[],
  history: TimeWindow,
  now: number,
): TimelapsePeriod => {
  const end = Math.max(
    ...templates.map((template) =>
      Math.min(countsUntil(template), Math.floor((template.timelapseFrozenAt ?? Infinity) / 1_000)),
    ),
  )
  const to = Math.min(now, end)
  // Progress can be set to count from after the freeze.
  return { from: Math.min(history.from, to), to, running: end > now }
}

/**
 * Artwork further apart than this, in canvas pixels, is framed on its own. It is about 250 km in
 * Europe; a frame much wider shows a template a few hundred pixels across as a speck.
 */
const GROUP_GAP = 20 * TILE_SIZE

/** How far apart two rectangles lie along the axis they are furthest apart on. */
const gapBetween = (a: CanvasRect, b: CanvasRect): number => {
  // Longitude wraps, so the gap is the shorter way around.
  const ahead = (((b.x - a.x) % WORLD_PIXELS) + WORLD_PIXELS) % WORLD_PIXELS
  const across = Math.min(ahead - a.width, WORLD_PIXELS - ahead - b.width)
  const down = Math.max(b.y - a.y - a.height, a.y - b.y - b.height)
  return Math.max(0, across, down)
}

/**
 * The neighbouring templates with the most pixels between them, for the timelapse to open on: a
 * folder can hold artwork on several continents. `areas` holds where each template was when its
 * history was imported; a former place counts only if it is near the group.
 */
export const largestGroup = (
  templates: readonly Template[],
  areas: ReadonlyMap<string, readonly BoundingBox[]> = new Map(),
): {
  readonly templates: readonly Template[]
  readonly areas: ReadonlyMap<string, readonly BoundingBox[]>
} => {
  const places = [
    ...templates.map((template) => ({ template, bbox: template.bbox, current: true })),
    ...templates.flatMap((template) =>
      (areas.get(template.id) ?? []).map((bbox) => ({ template, bbox, current: false })),
    ),
  ].map((place) => ({ ...place, rect: boundsRect(place.bbox) }))
  const ungrouped = new Set(places)
  let largest: typeof places = []
  let most = 0
  for (const place of places) {
    if (!ungrouped.delete(place)) continue
    const group = [place]
    // The group grows while it is walked, so each newcomer brings in its own neighbours.
    for (const member of group) {
      for (const other of ungrouped) {
        if (gapBetween(member.rect, other.rect) > GROUP_GAP) continue
        ungrouped.delete(other)
        group.push(other)
      }
    }
    const pixels = group.reduce(
      (sum, { template, current }) => sum + (current ? template.totalPixels : 0),
      0,
    )
    if (pixels > most) [largest, most] = [group, pixels]
  }
  const grouped = largest.filter((place) => place.current).map((place) => place.template)
  return {
    templates: grouped,
    areas: new Map(
      grouped.map(({ id }) => [
        id,
        largest
          .filter((place) => !place.current && place.template.id === id)
          .map((place) => place.bbox),
      ]),
    ),
  }
}

/**
 * Slider positions across the recorded range. A pointer cannot place a thumb more precisely than
 * this, and an arrow key must move the playhead visibly, so the transport never steps through
 * recorded seconds directly.
 */
const TRANSPORT_STEPS = 1_000

export interface TransportScale {
  /** The slider maximum; positions run from 0 to this inclusive. */
  readonly steps: number
  toStep(time: number): number
  toTime(step: number): number
}

/** Map recorded time to a bounded slider domain whose endpoints land exactly on start and end. */
export const transportScale = (start: number, end: number): TransportScale => {
  const span = Math.max(0, end - start)
  const steps = Math.max(1, Math.min(TRANSPORT_STEPS, span))
  return {
    steps,
    toStep: (time) =>
      span === 0 ? 0 : Math.round(Math.min(1, Math.max(0, (time - start) / span)) * steps),
    toTime: (step) =>
      step >= steps ? end : step <= 0 ? start : start + Math.round((step / steps) * span),
  }
}

/** Recorded seconds that pass in a second of viewing at 1×: an hour every 350 ms. */
export const RECORDED_SECONDS_PER_SECOND = HOUR_SECONDS / 0.35

/** The slowest playback speed; anything slower holds one snapshot for minutes. */
export const MIN_SPEED = 0.05
/** The fastest the museum plays, a year a second, rounded down. */
export const MAX_SPEED = Math.floor((365 * DAY_SECONDS) / RECORDED_SECONDS_PER_SECOND)

/** A speed the player can keep: null for non-positive or non-finite input, otherwise within its limits. */
export const playbackSpeed = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.min(MAX_SPEED, Math.max(MIN_SPEED, value))
    : null

/**
 * The speed that plays `span` recorded seconds in about `ms`, rounded to two significant digits so
 * it reads as a preset. Null outside the speeds the player keeps, including for an empty span.
 */
export const speedToFit = (span: number, ms: number): number | null => {
  const speed = Number((span / ((ms / 1_000) * RECORDED_SECONDS_PER_SECOND)).toPrecision(2))
  return speed >= MIN_SPEED && speed <= MAX_SPEED ? speed : null
}
