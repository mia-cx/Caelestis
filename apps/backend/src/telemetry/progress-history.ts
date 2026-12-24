import {
  type ProgressHistoryResponse,
  type ProgressSample,
  type Seconds,
  seconds,
  type TemplateProgressHistoryResponse,
  tileKey,
} from '@caelestis/shared'
import { Effect } from 'effect'
import { BlobStoreService, MuseumService, SqlStoreService } from '../runtime/backend-runtime.js'
import { BoundedCache, memoize } from '../runtime/bounded-cache.js'
import { NotFoundError, StorageError, storage } from '../runtime/errors.js'
import type { TemplateVersionRecord } from '../templates/store.js'
import { classifyTarget, loadDecodedCanvas } from './classification.js'
import { type MissingFrame, recountFromMuseum } from './museum-recount.js'
import { type HistoryRange, selectTileHistoryResolution } from './queries.js'
import { tileCaptureTime } from './tiles/ladder.js'
import type {
  MeasuredTileFrame,
  TemplateProgressFrames,
  TemplateProgressQuery,
  VersionTileMeasurement,
} from './tiles/store.js'

/** Unmeasured frames classified at once: each holds a decoded 1000×1000 canvas while it runs. */
const CLASSIFY_CONCURRENCY = 8

/** The one Wplace season the museum's archive covers. */
const MUSEUM_SEASON = 0

/** Matches the dashboard's 5-minute refresh cadence so repeated folder/template reads share one query. */
const PROGRESS_CACHE_TTL_MS = 5 * 60 * 1_000
const PROGRESS_CACHE_MAX_ENTRIES = 512
const PROGRESS_CACHE_MAX_BYTES = 16 * 1024 * 1024
const SAMPLE_ESTIMATED_BYTES = 96
const MIN_RESPONSE_BYTES = 128

/** What a progress read works from. */
export type ProgressServices = SqlStoreService | BlobStoreService | MuseumService

type ProgressHistoryResult = TemplateProgressHistoryResponse | ProgressHistoryResponse

/** Keyed by store instance so separate runtimes and tests never share cached history. */
const progressCaches = new WeakMap<object, BoundedCache<Promise<ProgressHistoryResult>>>()

const progressCacheFor = (sql: object): BoundedCache<Promise<ProgressHistoryResult>> => {
  let cache = progressCaches.get(sql)
  if (cache === undefined) {
    cache = new BoundedCache({
      maxEntries: PROGRESS_CACHE_MAX_ENTRIES,
      maxBytes: PROGRESS_CACHE_MAX_BYTES,
      ttlMs: PROGRESS_CACHE_TTL_MS,
    })
    progressCaches.set(sql, cache)
  }
  return cache
}

const progressResponseBytes = (response: ProgressHistoryResult): number =>
  Math.max(MIN_RESPONSE_BYTES, response.samples.length * SAMPLE_ESTIMATED_BYTES)

const cachedProgressHistory = <T extends ProgressHistoryResult>(
  key: string,
  load: () => Effect.Effect<T, StorageError, ProgressServices>,
): Effect.Effect<T, StorageError, ProgressServices> =>
  Effect.gen(function* () {
    const sql = yield* SqlStoreService
    const blobs = yield* BlobStoreService
    const museum = yield* MuseumService
    return (yield* Effect.tryPromise({
      try: () =>
        memoize(
          progressCacheFor(sql),
          key,
          () =>
            Effect.runPromise(
              load().pipe(
                Effect.provideService(SqlStoreService, sql),
                Effect.provideService(BlobStoreService, blobs),
                Effect.provideService(MuseumService, museum),
              ),
            ),
          progressResponseBytes,
        ),
      catch: (cause) =>
        cause instanceof StorageError
          ? cause
          : new StorageError({ operation: 'readProgressHistory', cause }),
    })) as T
  })

/** One world artwork version's saved frames to replay into progress samples. */
interface VersionReplay extends Omit<TemplateProgressQuery, 'versionId'> {
  readonly version: TemplateVersionRecord
}

type FrameKey = Pick<MeasuredTileFrame, 'tileX' | 'tileY' | 'hash'>

const measurementKey = (versionId: string, { tileX, tileY, hash }: FrameKey): string =>
  `${versionId}:${tileX}:${tileY}:${hash}`

/**
 * Counts for the frames saved without counts for the version they replay against, as after an
 * artwork update. Each retained canvas image is classified against that version's chunk, and Wplace
 * Museum's archive answers for images the server doesn't have. The counts are kept for later reads.
 * One read finds every image and one write keeps every count.
 */
const measureFrames = (
  replays: readonly VersionReplay[],
  results: readonly TemplateProgressFrames[],
) =>
  Effect.gen(function* () {
    const pending = new Map<string, MissingFrame & { readonly season: number }>()
    for (const [index, { version }] of replays.entries()) {
      const chunks = new Map(
        version.chunks.map((chunk) => [tileKey({ x: chunk.tileX, y: chunk.tileY }), chunk]),
      )
      const { frames = [], initial = [] } = results[index] ?? {}
      for (const frame of [...initial, ...frames]) {
        const chunk = chunks.get(tileKey({ x: frame.tileX, y: frame.tileY }))
        if (chunk === undefined || (frame.correct !== null && frame.wrong !== null)) continue
        const key = measurementKey(version.versionId, frame)
        const seen = {
          from: frame.seenStart,
          by: tileCaptureTime(frame.seenStart, frame.seenResolution),
        }
        const held = pending.get(key)
        pending.set(key, {
          season: frame.season,
          seen: held === undefined ? [seen] : [...held.seen, seen],
          target: {
            ...chunk,
            templateId: version.templateId,
            versionId: version.versionId,
            bbox: version.bbox,
          },
          hash: frame.hash,
        })
      }
    }
    if (pending.size === 0) return new Map<string, VersionTileMeasurement>()
    const sql = yield* SqlStoreService
    const blobs = yield* BlobStoreService
    const objects = yield* storage('readTileBlobs', () =>
      sql.readTileBlobs([...new Set([...pending.values()].map(({ hash }) => hash))]),
    )
    const ports = {
      blobs,
      sql: { readTileBlob: async (hash: string) => objects.get(hash) ?? null },
    }
    const missing: MissingFrame[] = []
    const measured = yield* Effect.forEach(
      [...pending.values()],
      (frame) =>
        Effect.tryPromise({
          try: async (): Promise<VersionTileMeasurement | null> => {
            const { target, hash } = frame
            // Counts are kept for good, so an image that is there but can't be read now stays
            // unknown rather than giving way to the archive's.
            const canvas = await loadDecodedCanvas(ports, hash).catch((error: unknown) => {
              console.error(`stored canvas ${hash} is unreadable`, error)
              return undefined
            })
            if (canvas === undefined) return null
            if (canvas === null) {
              if (frame.season === MUSEUM_SEASON) missing.push(frame)
              return null
            }
            const classified = await classifyTarget(ports, target, canvas, hash)
            if (classified === null) return null
            const { correct, wrong, blank } = classified
            const { versionId, tileX, tileY } = target
            return { versionId, tileX, tileY, hash, correct, wrong, blank }
          },
          catch: (cause) => new StorageError({ operation: 'classifyProgressHistory', cause }),
        }),
      { concurrency: CLASSIFY_CONCURRENCY },
    )
    const museum = yield* MuseumService
    const recounted = yield* Effect.promise(() => recountFromMuseum(museum, blobs, missing))
    const rows = [
      ...measured.filter((row) => row !== null),
      ...[...recounted].map(([{ target, hash }, counts]): VersionTileMeasurement => {
        const { versionId, tileX, tileY } = target
        return { versionId, tileX, tileY, hash, ...counts }
      }),
    ]
    yield* storage('writeVersionTileMeasurements', () => sql.writeVersionTileMeasurements(rows))
    return new Map(rows.map((row) => [measurementKey(row.versionId, row), row]))
  })

/** One version's samples: running totals over the latest frame per tile, from its starting frames. */
const replaySamples = (
  { version, to, resolution, lifetime, initialAt }: VersionReplay,
  { frames, initial }: TemplateProgressFrames,
  measured: ReadonlyMap<string, VersionTileMeasurement>,
): ProgressSample[] => {
  const counted = (frame: MeasuredTileFrame): MeasuredTileFrame => {
    const measurement = measured.get(measurementKey(version.versionId, frame))
    return measurement === undefined
      ? frame
      : { ...frame, correct: measurement.correct, wrong: measurement.wrong }
  }
  const changes = new Map<number, Map<string, MeasuredTileFrame>>()
  for (const frame of frames) {
    // Stamp folded captures at the last second of their bucket, independent of the read cutoff.
    const at = Math.min(
      tileCaptureTime(frame.bucketStart, resolution),
      (lifetime?.toSeconds ?? Infinity) - 1,
    )
    if (at >= to) continue
    const entries = changes.get(at) ?? new Map<string, MeasuredTileFrame>()
    entries.set(tileKey({ x: frame.tileX, y: frame.tileY }), counted(frame))
    changes.set(at, entries)
  }
  // Running totals over the latest frame per tile, so each sample costs only its own changes.
  const held = new Map<string, MeasuredTileFrame>()
  let correct = 0
  let mismatched = 0
  let unmeasured = 0
  const hold = (key: string, frame: MeasuredTileFrame) => {
    const previous = held.get(key)
    if (previous !== undefined) {
      correct -= previous.correct ?? 0
      mismatched -= previous.wrong ?? 0
      if (previous.correct === null || previous.wrong === null) unmeasured--
    }
    held.set(key, frame)
    correct += frame.correct ?? 0
    mismatched += frame.wrong ?? 0
    if (frame.correct === null || frame.wrong === null) unmeasured++
  }
  for (const frame of initial) hold(tileKey({ x: frame.tileX, y: frame.tileY }), counted(frame))
  if (initialAt !== undefined && !changes.has(initialAt)) changes.set(initialAt, new Map())
  const samples: ProgressSample[] = []
  for (const [at, entries] of [...changes].sort(([a], [b]) => a - b)) {
    for (const [key, value] of entries) hold(key, value)
    const complete = held.size === version.chunks.length && unmeasured === 0
    samples.push({
      at: seconds(at),
      correct: complete ? correct : null,
      mismatched: complete ? mismatched : null,
      total: version.totalPixels,
      ...(at === initialAt ? { boundary: true as const } : {}),
    })
  }
  return samples
}

/**
 * Replay retained canvas images for many versions at once, caching missing classifications against
 * their historical artwork. The database work is one frame read, plus one blob read and one write
 * when frames lack counts, however many versions replay.
 */
const replayVersions = (
  replays: readonly VersionReplay[],
): Effect.Effect<ProgressSample[][], StorageError, ProgressServices> =>
  Effect.gen(function* () {
    if (replays.length === 0) return []
    const sql = yield* SqlStoreService
    const results = yield* storage('readTemplateProgress', () =>
      sql.readTemplateProgress(
        replays.map(({ version, ...query }) => ({ ...query, versionId: version.versionId })),
      ),
    )
    const measured = yield* measureFrames(replays, results)
    return replays.map((replay, index) =>
      replaySamples(replay, results[index] ?? { frames: [], initial: [] }, measured),
    )
  })

/** One version's progress over the range, measured against that version's artwork. */
export const readProgressHistory = (
  version: TemplateVersionRecord,
  range: HistoryRange,
  resolution = selectTileHistoryResolution(range),
): Effect.Effect<ProgressHistoryResponse, StorageError, ProgressServices> =>
  Effect.gen(function* () {
    if (version.surface.kind !== 'world')
      return { versionId: version.versionId, resolution, samples: [] }
    const [samples = []] = yield* replayVersions([
      { version, from: range.fromSeconds, to: range.toSeconds, resolution },
    ])
    return { versionId: version.versionId, resolution, samples }
  })

/** One template's progress across its versions over the range; none starts before `notBefore`. */
export interface TemplateProgressRead {
  readonly templateId: string
  readonly range: HistoryRange
  readonly notBefore?: Seconds | undefined
}

/**
 * Preserve measurements against the artwork that was active then, rather than today's pixels.
 * Every read shares its database work, so many templates cost no more round trips than one.
 */
export const readTemplatesProgressHistory = (
  reads: readonly TemplateProgressRead[],
): Effect.Effect<TemplateProgressHistoryResponse[], StorageError, ProgressServices> =>
  Effect.gen(function* () {
    const sql = yield* SqlStoreService
    const revisions = new Map<
      string,
      { readonly versionId: string; readonly createdAt: number }[]
    >()
    const listed = yield* storage('listTemplateVersions', () =>
      sql.listTemplateVersions(reads.map(({ templateId }) => templateId)),
    )
    for (const { templateId, ...revision } of listed) {
      const held = revisions.get(templateId)
      if (held === undefined) revisions.set(templateId, [revision])
      else held.push(revision)
    }
    // Each version's part of each read: its samples count over `[start, end)`.
    const spans = reads.map(({ templateId, range, notBefore }) => {
      const resolution = selectTileHistoryResolution(range)
      const versions = revisions.get(templateId) ?? []
      return versions.flatMap((revision, index) => {
        const created = Math.floor(revision.createdAt / 1_000)
        const next = versions[index + 1]
        const replaced = next === undefined ? undefined : Math.floor(next.createdAt / 1_000)
        const start = Math.max(range.fromSeconds, created)
        const end = Math.min(range.toSeconds, replaced ?? Infinity)
        if (start >= end) return []
        return [
          {
            versionId: revision.versionId,
            start,
            end,
            replay: {
              from: seconds(resolution === 0 ? start : Math.floor(start / resolution) * resolution),
              to: seconds(end),
              resolution,
              lifetime: {
                fromSeconds: seconds(Math.max(notBefore ?? 0, created)),
                toSeconds: seconds(replaced ?? Number.MAX_SAFE_INTEGER),
              },
              initialAt: seconds(start),
              notBefore,
            },
          },
        ]
      })
    })
    const versions = yield* storage('readTemplateVersions', () =>
      sql.readTemplateVersions(spans.flat().map(({ versionId }) => versionId)),
    )
    const replays: VersionReplay[] = []
    // Which read each replay belongs to, and the part of it the replay's version covers.
    const owners: { read: number; revision: string; start: number; end: number }[] = []
    for (const [read, readSpans] of spans.entries()) {
      for (const { versionId, start, end, replay } of readSpans) {
        const version = versions.get(versionId)
        if (version === undefined || version.surface.kind !== 'world') continue
        replays.push({ ...replay, version })
        owners.push({ read, revision: versionId, start, end })
      }
    }
    const replayed = yield* replayVersions(replays)
    const samples = reads.map((): ProgressSample[] => [])
    for (const [index, { read, revision, start, end }] of owners.entries()) {
      for (const sample of replayed[index] ?? []) {
        if (sample.at >= start && sample.at < end) samples[read]?.push({ ...sample, revision })
      }
    }
    return reads.map(({ templateId, range }, index) => ({
      templateId,
      resolution: selectTileHistoryResolution(range),
      samples: samples[index] ?? [],
    }))
  })

/**
 * One template's progress across its versions, or one version's when `versionId` is named. An
 * unpublished template answers as though it did not exist.
 */
export const readVisibleProgressHistory = (
  templateId: string,
  versionId: string | undefined,
  range: HistoryRange,
  includeUnpublished: boolean,
  notBefore?: Seconds,
): Effect.Effect<
  TemplateProgressHistoryResponse | ProgressHistoryResponse,
  StorageError | NotFoundError,
  ProgressServices
> =>
  Effect.gen(function* () {
    const sql = yield* SqlStoreService
    const template = yield* storage('readTemplate', () => sql.readTemplate(templateId))
    if (template === null || (!includeUnpublished && !template.published))
      return yield* Effect.fail(new NotFoundError({ message: 'Template not found.' }))
    const resolution = selectTileHistoryResolution(range)
    if (versionId === undefined) {
      const key = `t:${templateId}:${template.currentVersionId ?? ''}:${range.fromSeconds}:${range.toSeconds}:${resolution}:${notBefore ?? ''}`
      return yield* cachedProgressHistory(key, () =>
        readTemplatesProgressHistory([{ templateId, range, notBefore }]).pipe(
          Effect.map(([history]) => history ?? { templateId, resolution, samples: [] }),
        ),
      )
    }
    const version = yield* storage('readTemplateVersion', () => sql.readTemplateVersion(versionId))
    if (version?.templateId !== templateId)
      return yield* Effect.fail(new NotFoundError({ message: 'Template version not found.' }))
    const key = `v:${templateId}:${versionId}:${range.fromSeconds}:${range.toSeconds}:${resolution}`
    return yield* cachedProgressHistory(key, () => readProgressHistory(version, range, resolution))
  })
