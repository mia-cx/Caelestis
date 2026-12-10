import { DAY_SECONDS, HOUR_SECONDS, type PainterHistoryResponse } from '@caelestis/shared'

export const PACE_WINDOWS = [
  { key: '30m', seconds: 1_800 },
  { key: '1h', seconds: HOUR_SECONDS },
  { key: '2h', seconds: 7_200 },
  { key: '3h', seconds: 10_800 },
  { key: '6h', seconds: 21_600 },
  { key: '12h', seconds: 43_200 },
  { key: '1d', seconds: DAY_SECONDS },
  { key: '3d', seconds: 3 * DAY_SECONDS },
  { key: '7d', seconds: 7 * DAY_SECONDS },
  { key: '30d', seconds: 30 * DAY_SECONDS },
] as const

export type PaceWindowKey = (typeof PACE_WINDOWS)[number]['key']

/** The window a progress graph paces over until someone picks another. */
export const DEFAULT_PACE_WINDOW: PaceWindowKey = '7d'

/** A span of chart time, in seconds. */
export interface TimeWindow {
  readonly from: number
  readonly to: number
}

/** Retained reported activity for one painter rolling window. */
export interface PainterHistorySource {
  readonly window: PaceWindowKey
  readonly history: PainterHistoryResponse
}

/** A bucket-start timestamp paired with cumulative placements through that bucket. */
export interface PacePoint {
  readonly t: number
  readonly cumPlaced: number
}

/** A trailing pixel rate stamped at the end of its complete window. */
export interface PaceRatePoint {
  readonly t: number
  readonly v: number
}

interface PaceInterval {
  readonly from: number
  readonly to: number
  readonly pixels: number
}

interface RunPoint {
  readonly t: number
  readonly total: number
}

/**
 * Cumulative pixels from the start of coverage, stepping at each interval's end: the observation
 * that saw its pixels. Nothing records when they landed between samples, and spreading them evenly
 * turned every burst into a ramp.
 */
const cumulativeRun = (intervals: readonly PaceInterval[]): RunPoint[] => {
  const run: RunPoint[] = []
  for (const { from, to, pixels } of intervals) {
    const last = run.at(-1) ?? { t: from, total: 0 }
    if (run.length === 0) run.push(last)
    if (to > last.t) run.push({ t: to, total: last.total + pixels })
  }
  return run
}

/** Cumulative pixels at `t`, or just before `t` when `before` is set, so a step reads either side. */
const cumulativeAt = (run: readonly RunPoint[], t: number, before: boolean): number => {
  let low = 0
  let high = run.length
  while (low < high) {
    const middle = (low + high) >> 1
    const at = run[middle]?.t ?? Infinity
    if (before ? at < t : at <= t) low = middle + 1
    else high = middle
  }
  return run[low - 1]?.total ?? 0
}

/**
 * Trailing px/h over complete windows, as one continuous line from the first full window to the
 * last observation. The rate steps only where either edge of the window crosses an observation,
 * so each step is drawn exactly by a point on either side of it.
 */
export const rollingIntervalPace = (
  intervals: readonly PaceInterval[],
  windowSeconds: number,
): PaceRatePoint[][] => {
  const run = cumulativeRun(intervals)
  const first = run[0]
  const last = run.at(-1)
  if (first === undefined || last === undefined) return []
  const times = [...new Set(run.flatMap(({ t }) => [t, t + windowSeconds]))]
    .filter((t) => t - windowSeconds >= first.t && t <= last.t)
    .sort((a, b) => a - b)
  const rate = (t: number, before: boolean): number =>
    ((cumulativeAt(run, t, before) - cumulativeAt(run, t - windowSeconds, before)) * HOUR_SECONDS) /
    windowSeconds
  const series = times.flatMap((t, index) => {
    const at = { t, v: rate(t, false) }
    const justBefore = rate(t, true)
    return index === 0 || justBefore === at.v ? [at] : [{ t, v: justBefore }, at]
  })
  return series.length === 0 ? [] : [series]
}

const paceIntervals = (points: readonly PacePoint[], resolution: number): PaceInterval[] =>
  points.map((point, index) => ({
    from: point.t,
    to: point.t + resolution,
    pixels: point.cumPlaced - (points[index - 1]?.cumPlaced ?? 0),
  }))

/** Calculate trailing px/h windows at the end of each complete source bucket. */
export const rollingPaceSeries = (
  source: readonly PacePoint[],
  bucketSeconds: number,
  windowSeconds: number,
): PaceRatePoint[] =>
  rollingIntervalPace(paceIntervals(source, bucketSeconds), windowSeconds).flat()

const TIME_TICK_STEPS = [
  HOUR_SECONDS,
  4 * HOUR_SECONDS,
  6 * HOUR_SECONDS,
  12 * HOUR_SECONDS,
  DAY_SECONDS,
  2 * DAY_SECONDS,
  7 * DAY_SECONDS,
  14 * DAY_SECONDS,
  30 * DAY_SECONDS,
  90 * DAY_SECONDS,
  180 * DAY_SECONDS,
  365 * DAY_SECONDS,
] as const

/** Pick a readable fixed time step for the available horizontal space. */
export const timeTickStep = (span: number, plotWidth: number): number => {
  const targetTicks = Math.max(2, Math.floor(plotWidth / 72))
  const minimumStep = span / targetTicks
  const listed = TIME_TICK_STEPS.find((step) => step >= minimumStep)
  if (listed !== undefined) return listed
  const year = 365 * DAY_SECONDS
  return Math.ceil(minimumStep / year) * year
}

interface AxisScale {
  /** The top of the axis: the smallest tick multiple that contains every value. */
  readonly max: number
  /** Evenly spaced tick values from one step up to `max`. */
  readonly ticks: readonly number[]
}

/**
 * A value axis whose gridlines are 1, 2 or 5 times a power of ten, chosen so four to six of them
 * fit under the data. The top of the axis is the data plus a little headroom, not the next round
 * number: rounding 33k up to 40k left a fifth of the plot empty.
 */
export const axisScale = (maxValue: number, targetTicks = 4, minimumStep = 0): AxisScale => {
  if (!(maxValue > 0)) {
    const step = Math.max(1, minimumStep)
    return { max: step, ticks: [step] }
  }
  const rough = maxValue / targetTicks
  const magnitude = 10 ** Math.floor(Math.log10(rough))
  const candidates = [1, 2, 5, 10, 20, 50].map((factor) => factor * magnitude)
  let index = Math.max(
    0,
    candidates.findLastIndex((candidate) => candidate <= rough),
  )
  const count = (step: number): number => Math.floor(maxValue / step + 1e-9)
  while (
    count(Math.max(minimumStep, candidates[index] ?? rough)) > 6 &&
    index < candidates.length - 1
  ) {
    index++
  }
  const step = Math.max(minimumStep, candidates[index] ?? rough)
  const ticks: number[] = []
  for (let i = 1; i <= count(step); i++) ticks.push(Number((i * step).toPrecision(12)))
  if (ticks.length === 0) ticks.push(step)
  const max = Math.max(ticks[ticks.length - 1] ?? step, Number((maxValue * 1.04).toPrecision(12)))
  return { max, ticks }
}

/**
 * The points inside `[from, to]`, plus one interpolated point on each edge, so a windowed series
 * still touches both sides of the plot instead of starting at the first bucket inside the window.
 */
export const clipSeries = <T extends { readonly t: number }>(
  series: readonly T[],
  from: number,
  to: number,
  lerp: (a: T, b: T, fraction: number) => T,
): T[] => {
  const clipped: T[] = []
  for (let i = 0; i < series.length; i++) {
    const point = series[i]
    if (point === undefined) continue
    if (point.t < from) {
      const next = series[i + 1]
      if (next !== undefined && next.t > from) {
        clipped.push(lerp(point, next, (from - point.t) / (next.t - point.t)))
      }
      continue
    }
    if (point.t > to) {
      const previous = series[i - 1]
      if (previous !== undefined && previous.t < to) {
        clipped.push(lerp(previous, point, (to - previous.t) / (point.t - previous.t)))
      }
      break
    }
    clipped.push(point)
  }
  return clipped
}

/** The nearest entry of a sorted list, or null when the list is empty. */
export const nearestSorted = (sorted: readonly number[], target: number): number | null => {
  if (sorted.length === 0) return null
  let low = 0
  let high = sorted.length - 1
  while (low < high) {
    const middle = (low + high) >> 1
    if ((sorted[middle] ?? 0) < target) low = middle + 1
    else high = middle
  }
  const candidate = sorted[low] ?? 0
  const before = sorted[low - 1]
  return before !== undefined && target - before <= candidate - target ? before : candidate
}

/** Round a time to the nearest bucket boundary and keep it inside the fetched range. */
export const snapTime = (t: number, resolution: number, from: number, to: number): number =>
  Math.min(to, Math.max(from, Math.round(t / resolution) * resolution))

export const lerpRate = (a: PaceRatePoint, b: PaceRatePoint, fraction: number): PaceRatePoint => ({
  t: a.t + (b.t - a.t) * fraction,
  v: a.v + (b.v - a.v) * fraction,
})

/**
 * A series' value at `t`, interpolated between its neighbours; null outside the series. A step
 * draws two points at one time, and `t` reads the later one: the value from that moment on.
 */
export const interpolateValue = <T extends { readonly t: number }>(
  series: readonly T[],
  t: number,
  value: (point: T) => number,
): number | null => {
  let previous: T | undefined
  for (const point of series) {
    if (point.t > t) {
      if (previous === undefined) return null
      if (previous.t === t) return value(previous)
      const fraction = (t - previous.t) / (point.t - previous.t)
      return value(previous) + (value(point) - value(previous)) * fraction
    }
    previous = point
  }
  return previous?.t === t ? value(previous) : null
}

/** A rate series' value at `t`, or null outside it. */
export const paceAt = (series: readonly PaceRatePoint[], t: number): number | null =>
  interpolateValue(series, t, (point) => point.v)
