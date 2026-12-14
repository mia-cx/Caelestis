import type { ArchiveProgressSample } from '../backfill.js'
import { inProgressWindow, type ProgressWindow } from '../manifest.js'
import type { ProgressSample } from '../telemetry.js'
import { DAY_SECONDS } from '../time.js'

/** Consecutive UTC capture dates count as daily observations despite hour-level drift. */
const isDailyArchiveInterval = (interval: {
  readonly from: number
  readonly to: number
}): boolean => Math.floor(interval.to / DAY_SECONDS) - Math.floor(interval.from / DAY_SECONDS) <= 1

/** Archive captures are daily, so only pace windows of a day or more may count their intervals. */
export const archiveCountsFor = (windowSeconds: number): boolean => windowSeconds >= DAY_SECONDS

/**
 * A scope's revision: which artwork version each of its templates counts, null where a template
 * is outside its window. Only equality matters, so the list is hashed to a short key rather than
 * sent whole with every sample of a large scope. Distinct lists collide with 53-bit odds; a
 * collision would only let one pace interval span an artwork replacement.
 */
export const revisionKey = (versions: readonly (string | null | undefined)[]): string => {
  const text = JSON.stringify(versions)
  // cyrb53: two 32-bit multiply-xor lanes, mixed and joined into 53 bits.
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

export interface ObservedProgressSample extends ProgressSample {
  readonly archive: boolean
}

/** Signed matching-pixel changes between known observations, never across explicit gaps. */
export const observedProgressIntervals = (samples: readonly ObservedProgressSample[]) =>
  samples.flatMap((sample, index) => {
    const before = samples[index - 1]
    if (
      before?.correct == null ||
      sample.correct === null ||
      sample.at <= before.at ||
      before.revision !== sample.revision
    )
      return []
    const interval = { from: before.at, to: sample.at }
    return [
      {
        ...interval,
        pixels: sample.correct - before.correct,
        archive: before.archive,
        dailyObservation: before.archive && isDailyArchiveInterval(interval),
      },
    ]
  })

/**
 * Combine scopes at fixed observation times and where a scope's window ends, so its count leaves
 * the sum on time and a span no window covers stays unknown. A scope without coverage stays
 * unknown.
 */
export const combineProgressSamples = (
  histories: readonly (readonly ProgressSample[])[],
  windows: readonly (ProgressWindow | undefined)[] = [],
): readonly ProgressSample[] => {
  const scopeCount = histories.length
  const changes = new Map<number, Map<number, ProgressSample>>()
  let first = Infinity
  for (const [scope, samples] of histories.entries()) {
    for (const sample of samples) {
      const entries = changes.get(sample.at) ?? new Map<number, ProgressSample>()
      entries.set(scope, sample)
      changes.set(sample.at, entries)
      first = Math.min(first, sample.at)
    }
  }
  for (const window of windows) {
    if (window?.end != null && window.end > first && !changes.has(window.end))
      changes.set(window.end, new Map())
  }
  // Running totals over the scopes whose window holds the current time; a scope enters or leaves
  // the sums only at its window's edges, so each step costs its own samples and edges.
  const edges = windows
    .flatMap((window, scope) =>
      [window?.start, window?.end].flatMap((at) => (at == null ? [] : [{ at, scope }])),
    )
    .sort((a, b) => a.at - b.at)
  let nextEdge = 0
  const active = histories.map((_, scope) => inProgressWindow(-Infinity, windows[scope]))
  const latest = new Array<ProgressSample | undefined>(scopeCount)
  const revisions = new Array<string | null>(scopeCount).fill(null)
  let activeCount = active.filter(Boolean).length
  let knownCount = 0
  let correctSum = 0
  let mismatchedSum = 0
  let totalSum = 0
  let revisionCount = 0
  let scopeRevision: string | null = null
  const count = (sample: ProgressSample | undefined, sign: 1 | -1) => {
    if (sample === undefined) return
    totalSum += sign * sample.total
    if (sample.correct !== null && sample.mismatched !== null) {
      knownCount += sign
      correctSum += sign * sample.correct
      mismatchedSum += sign * sample.mismatched
    }
    if (sample.revision !== undefined) revisionCount += sign
  }
  const setRevision = (scope: number, revision: string | null) => {
    if (revisions[scope] === revision) return
    revisions[scope] = revision
    scopeRevision = null
  }
  return [...changes]
    .sort(([a], [b]) => a - b)
    .map(([at, entries]) => {
      for (
        let edge = edges[nextEdge];
        edge !== undefined && edge.at <= at;
        edge = edges[++nextEdge]
      ) {
        const isActive = inProgressWindow(at, windows[edge.scope])
        if (active[edge.scope] === isActive) continue
        active[edge.scope] = isActive
        activeCount += isActive ? 1 : -1
        count(latest[edge.scope], isActive ? 1 : -1)
        setRevision(edge.scope, isActive ? (latest[edge.scope]?.revision ?? null) : null)
      }
      let allBoundary = true
      for (const [scope, sample] of entries) {
        if (!sample.boundary) allBoundary = false
        if (active[scope]) {
          count(latest[scope], -1)
          count(sample, 1)
          setRevision(scope, sample.revision ?? null)
        }
        latest[scope] = sample
      }
      const complete = activeCount > 0 && knownCount === activeCount
      if (revisionCount > 0 && scopeRevision === null) scopeRevision = revisionKey(revisions)
      return {
        at,
        correct: complete ? correctSum : null,
        mismatched: complete ? mismatchedSum : null,
        total: totalSum,
        ...(allBoundary ? { boundary: true as const } : {}),
        ...(revisionCount > 0 && scopeRevision !== null ? { revision: scopeRevision } : {}),
      }
    })
}

/** When native history begins: the first observation that is not an empty boundary. */
export const firstNativeAt = (observed: readonly ProgressSample[]): number =>
  Math.min(
    ...observed
      .filter(
        (sample) => !sample.boundary || (sample.correct !== null && sample.mismatched !== null),
      )
      .map((sample) => sample.at),
  )

/**
 * At the same timestamp, native observations and known retained states supersede archives.
 * Empty boundaries before native history begins do not.
 */
export const mergeObservedProgress = (
  archive: readonly ArchiveProgressSample[],
  observed: readonly ProgressSample[],
  current?: Omit<ProgressSample, 'total'> & Partial<Pick<ProgressSample, 'total'>>,
): readonly ObservedProgressSample[] => {
  const firstLive = Math.min(current?.at ?? Infinity, firstNativeAt(observed))
  const byTime = new Map<number, ObservedProgressSample>(
    archive.map((sample) => [sample.at, { ...sample, archive: true }]),
  )
  for (const sample of observed) {
    if (sample.boundary && sample.at < firstLive && archive.length > 0) continue
    byTime.set(sample.at, { ...sample, archive: false })
  }
  if (current !== undefined)
    byTime.set(current.at, {
      ...current,
      total: current.total ?? observed.at(-1)?.total ?? archive.at(-1)?.total ?? 0,
      archive: false,
    })
  return [...byTime.values()].sort((a, b) => a.at - b.at)
}
