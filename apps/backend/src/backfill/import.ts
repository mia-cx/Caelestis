import {
  ARCHIVE_HISTORY_SOURCE,
  type ArchiveHistory,
  type ArchiveProgressSample,
  type ArchiveSnapshot,
  type ArchiveTileFrame,
  type BackfillBasis,
  type BackfillJob,
  type BackfillProgress,
  type FolderBackfillJob,
  type TileCoord,
  templatesInFolderSubtree,
  tileKey,
  uuidV7,
} from '@caelestis/shared'
import type { ArchiveStatus } from '../archive/fence.js'
import type { NodeStore } from '../nodes/store.js'
import type { BlobStore } from '../ports/index.js'
import { classifyChunk, readTargetChunk } from '../telemetry/classification.js'
import type { TileStore } from '../telemetry/tiles/store.js'
import type { TemplateRecord, TemplateStore } from '../templates/store.js'
import {
  type ArchiveSource,
  archiveWeek,
  BackfillError,
  type BackfillImporter,
  type BackfillSink,
  type BackfillStatePage,
  type BackfillStorage,
  type BackfillSubject,
  type ImportJob,
  type ImportPreview,
  UnreadableTileError,
} from './port.js'

const NEXT_STEP_DELAY_MILLISECONDS = 100
/** Armed before each step's reads, so a transient failure cannot strand the job. */
const RETRY_STEP_DELAY_MILLISECONDS = 60_000
/** The pauses before each further try of a tile that couldn't be read; after the last it fails. */
const TILE_RETRY_DELAYS_MILLISECONDS = [30_000, 2 * 60_000, 10 * 60_000] as const
/** With this many tiles waiting the archive is down, so the import waits instead of moving on. */
const MAX_WAITING_TILES = 50

/** Reads one wakeup makes, all of one tile: a day of hourly snapshots, from one download. */
const MAX_READS_PER_STEP = 24
/**
 * The most tile readings one import may take, about 15 hours of work. The largest template allowed,
 * 400 tiles, fits with 12,500 snapshots.
 */
export const MAX_IMPORT_READS = 5_000_000

/** A week of hours or half a year of days. Counts wait in the job's state until a run's last tile. */
const RUN_SNAPSHOTS = 168

/** What a job imports, written once at start under `plan`. */
interface StoredPlan {
  readonly jobId: string
  readonly snapshots: readonly ArchiveSnapshot[]
  /**
   * Every tile any of the job's artwork lies on; each is read once per snapshot. Plans from when
   * imports kept the canvas around the artwork list those tiles too, and pass over them.
   */
  readonly tiles: readonly TileCoord[]
  /**
   * Steps walk this many snapshots tile by tile, so one download of a tile's history serves all of
   * them in a row. Older plans walk as their step counts were recorded: `weekly` ones an archive
   * week at a time, and those with neither snapshot by snapshot.
   */
  readonly runLength?: number
  readonly weekly?: true
  /** The templates the job scores. Absent on template plans from before folder imports. */
  readonly bases?: readonly BackfillBasis[]
}

/** One template's sums for a run of snapshots, by the snapshot's place in the run. */
interface Run {
  /** Index of the run's first snapshot in the plan, so sums never leak into the next run. */
  readonly first: number
  readonly correct: number[]
  readonly mismatched: number[]
  /** Snapshots with a tile that nobody recorded or that can't be read. */
  readonly incomplete: number[]
  /** A snapshot for each of its tiles that waits for another try. */
  readonly waiting: number[]
  /** Snapshots an earlier import counted in full: nothing to read. */
  readonly done: number[]
}

/** The sums of a snapshot the import has passed while some of its tiles still wait. */
interface Owed {
  readonly correct: number
  readonly mismatched: number
  readonly incomplete: boolean
  readonly waiting: number
}

/** A tile read to try again, while the import carries on with other tiles. */
interface WaitingTile {
  /** Which of the plan's steps it is. */
  readonly step: number
  readonly tries: number
  readonly due: number
}

/** Progress, rewritten every step. */
interface StoredJob extends Partial<Pick<StoredPlan, 'snapshots' | 'tiles'>> {
  readonly summary: ImportJob
  /**
   * How many of the plan's steps have had their first try. Ahead of `summary.completed` by the
   * tiles still waiting, and absent on jobs stored before tiles could wait.
   */
  readonly reachedStep?: number
  /** Absent until a tile first has to wait. */
  readonly waiting?: readonly WaitingTile[]
  /**
   * Sums by template version, for the templates the run hasn't finished. Absent on jobs from when
   * imports stored every tile's counts and image; `adopt` takes those over.
   */
  readonly sums?: Readonly<Record<string, Run>>
  /** By template version and snapshot id. */
  readonly owed?: Readonly<Record<string, Owed>>
  /** The latest snapshot any template was scored at, which a finished job reports as `to`. */
  readonly reached?: number | null
}

/** A template object stores its job with the basis it imports; a folder object with its templates. */
const isTemplateJob = (summary: ImportJob): summary is BackfillJob => 'basis' in summary
const templateJob = (summary: ImportJob | null): BackfillJob | null =>
  summary !== null && isTemplateJob(summary) ? summary : null
const folderJob = (summary: ImportJob | null): FolderBackfillJob | null =>
  summary !== null && !isTemplateJob(summary) ? summary : null

/** Why a start refuses artwork that no longer matches what the form showed. */
const CHANGED_SINCE_PREVIEW = {
  template: 'Template artwork changed. Reopen the backfill form.',
  folder: 'Folder contents or artwork changed. Reopen the backfill form.',
} as const

/** Tile reads no template needs any more, passed over in one wakeup before it yields. */
const MAX_SKIPS_PER_STEP = 1_000

/** Let a server that shares this thread answer painters between two reads. */
const yieldToRequests = (): Promise<void> => new Promise((resolve) => setTimeout(resolve))

/** Where a step falls: snapshots step in runs, each run visiting every tile in turn. */
const position = (plan: StoredPlan, completed: number) => {
  const tiles = plan.tiles.length
  let first = 0
  /** The run's first step. */
  let start = 0
  while (first < plan.snapshots.length) {
    let length = Math.min(plan.runLength ?? 1, plan.snapshots.length - first)
    const week = archiveWeek(plan.snapshots[first]?.id ?? 0)
    while (
      plan.weekly === true &&
      first + length < plan.snapshots.length &&
      archiveWeek(plan.snapshots[first + length]?.id ?? 0) === week
    )
      length++
    const within = completed - start
    if (within < length * tiles)
      return {
        first,
        start,
        length,
        index: within % length,
        snapshot: plan.snapshots[first + (within % length)],
        tile: plan.tiles[Math.floor(within / length)],
      }
    start += length * tiles
    first += length
  }
  return null
}

/**
 * Take over a running job from before imports kept sums. It goes back to the start of its run, a
 * week at most, whose finished snapshots it then passes over.
 */
const adopt = (held: StoredJob, plan: StoredPlan): StoredJob => {
  if (held.sums !== undefined) return held
  const { summary } = held
  const reached = held.reachedStep ?? summary.completed
  const earliest = Math.min(reached, ...(held.waiting ?? []).map(({ step }) => step))
  const completed = position(plan, earliest)?.start ?? summary.completed
  // Whatever is redone leaves the results it was counted in.
  let redone = summary.completed - completed
  const without = (count: number): number => {
    const taken = Math.min(redone, count)
    redone -= taken
    return count - taken
  }
  const imported = without(summary.imported)
  const skipped = without(summary.skipped)
  const failed = without(summary.failed)
  return {
    summary: { ...summary, completed, imported, skipped, failed },
    reachedStep: completed,
    sums: {},
    reached: held.reached ?? null,
    ...(held.snapshots === undefined ? {} : { snapshots: held.snapshots }),
    ...(held.tiles === undefined ? {} : { tiles: held.tiles }),
  }
}

/** What an older import stored for one tile at one snapshot. */
interface Observation extends ArchiveTileFrame {
  readonly correct: number
  readonly mismatched: number
}

interface Counts {
  readonly correct: number
  readonly mismatched: number
}

/** One tile read for every template that needs it. */
interface TileRead {
  /** By template version; null where nobody recorded the tile. */
  readonly counts: ReadonlyMap<string, Counts | null>
  readonly outcome: 'imported' | 'skipped' | 'failed'
  /** Why it failed, and whether another try could go better. */
  readonly failure?: { readonly message: string; readonly mayPass: boolean }
}

/** The tiles some artwork lies on, template by template, so each finishes its runs early. */
const artworkTiles = (bases: readonly BackfillBasis[]): readonly TileCoord[] => [
  ...new Map(
    bases
      .flatMap((basis) => basis.chunks)
      .map(({ tileX: x, tileY: y }) => [tileKey({ x, y }), { x, y }] as const),
  ).values(),
]

/** A template's import basis and the last second its archive history may cover. */
interface Candidate {
  readonly basis: BackfillBasis
  readonly end: number
}

/** A subject's candidates; a template is one, and a folder without any refuses earlier. */
type Candidates = readonly [Candidate, ...Candidate[]]

const suffix = (id: number): string => String(id).padStart(10, '0')
const tilePrefix = (version: string, tile: TileCoord): string => `tile:${version}:${tileKey(tile)}:`
/** Finished artwork counts up to its finish, even if its timelapse was frozen before. */
const cutoff = (template: TemplateRecord, now: number): number =>
  Math.floor(Math.min(now, template.finishedAt ?? template.timelapseFrozenAt ?? now) / 1_000)
const historyEnd = (template: TemplateRecord, firstLive: number | null, now: number): number =>
  Math.min(cutoff(template, now), firstLive === null ? Infinity : firstLive - 1)

const sampleKey = (version: string, snapshotId: number): string =>
  `sample:${version}:${suffix(snapshotId)}`

/** The stored sample of one template at one snapshot; null counts mark it unknown. */
const sampleEntry = (
  basis: BackfillBasis,
  { at, id }: ArchiveSnapshot,
  counts: Counts | null,
): BackfillStatePage[number] => [
  sampleKey(basis.versionId, id),
  {
    at,
    snapshotId: id,
    correct: counts?.correct ?? null,
    mismatched: counts?.mismatched ?? null,
    total: basis.total,
  } satisfies ArchiveProgressSample,
]

/** A new job's counters, with every tile of every chosen snapshot still ahead. */
const progress = (
  snapshots: readonly ArchiveSnapshot[],
  tiles: readonly TileCoord[],
): BackfillProgress => ({
  id: uuidV7(),
  from: snapshots[0]?.at ?? 0,
  to: snapshots.at(-1)?.at ?? 0,
  status: 'running',
  completed: 0,
  total: snapshots.length * tiles.length,
  imported: 0,
  skipped: 0,
  failed: 0,
  error: null,
})

/**
 * Resumable import that reads some of one archive tile's snapshots per alarm and scores them against
 * every template of the job with artwork on the tile. It keeps each template's counts and no image. A template object imports that template alone; a folder object
 * imports every template below the folder and writes each one's results to its own object.
 * Start, cancel and step must not interleave; `openBackfill` serializes them on every host.
 */
export class TemplateBackfill implements BackfillImporter {
  private plan: StoredPlan | null = null
  private layout: {
    readonly jobId: string
    readonly covers: ReadonlyMap<string, ReadonlySet<string>>
    readonly last: ReadonlyMap<string, string>
  } | null = null
  private readonly local: BackfillSink = {
    get: (key) => this.storage.get(key),
    put: (entries) => this.writeState(entries),
  }

  constructor(
    private readonly storage: BackfillStorage,
    private readonly sql: ArchiveStatus & NodeStore & TemplateStore & TileStore,
    private readonly blobs: BlobStore,
    private readonly archive: ArchiveSource,
    private readonly now: () => number = Date.now,
    /** Each template's own state, for folder imports. */
    private readonly templates?: (templateId: string) => BackfillSink,
  ) {}

  private async basis(templateId: string): Promise<Candidate> {
    const template = await this.sql.readTemplate(templateId)
    if (template === null) throw new BackfillError('Template no longer exists.', 404)
    if (template.surface.kind !== 'world' || template.season !== 0)
      throw new BackfillError('Backfill supports season 0 world templates only.')
    const version =
      template.currentVersionId === null
        ? null
        : await this.sql.readTemplateVersion(template.currentVersionId)
    if (version === null) throw new BackfillError('Template artwork is unavailable.', 409)
    const firstLive = await this.sql.readFirstTemplateObservation(version.versionId)
    return {
      basis: {
        templateId,
        versionId: version.versionId,
        name: template.name,
        season: template.season,
        bbox: version.bbox,
        total: version.totalPixels,
        chunks: version.chunks,
      },
      end: historyEnd(template, firstLive, this.now()),
    }
  }

  /** Every template below a folder that has artwork to compare against. */
  private async folder(nodeId: string): Promise<Candidates> {
    const node = await this.sql.readNode(nodeId)
    if (node === null) throw new BackfillError('Folder no longer exists.', 404)
    if (node.surface.kind !== 'world' || node.season !== 0)
      throw new BackfillError('Backfill supports season 0 world folders only.')
    const scope = { season: node.season, surface: node.surface }
    const [nodes, templates] = await Promise.all([
      this.sql.listNodes(scope.season, scope.surface),
      this.sql.listManifestTemplates(scope, true),
    ])
    const candidates = await Promise.all(
      templatesInFolderSubtree(nodes, templates, nodeId).map((template) =>
        this.basis(template.id).catch((error: unknown) => {
          // A template without artwork has nothing to compare; the rest still import.
          if (error instanceof BackfillError) return null
          throw error
        }),
      ),
    )
    const [first, ...rest] = candidates.filter((candidate) => candidate !== null)
    if (first === undefined)
      throw new BackfillError('This folder has no templates to backfill.', 409)
    return [first, ...rest]
  }

  private async candidates(subject: BackfillSubject): Promise<Candidates> {
    return subject.kind === 'template' ? [await this.basis(subject.id)] : this.folder(subject.id)
  }

  /** Snapshots run to the latest cutoff of any of the subject's templates. */
  private async coverage(candidates: Candidates) {
    const end = Math.max(...candidates.map((candidate) => candidate.end))
    const snapshots = (await this.archive.snapshots()).filter((snapshot) => snapshot.at <= end)
    return { snapshots, end }
  }

  /** The running job's plan, read once per job rather than rewritten with every step. */
  private async readPlan(held: StoredJob): Promise<StoredPlan | null> {
    const jobId = held.summary.id
    if (held.snapshots !== undefined && held.tiles !== undefined)
      return { jobId, snapshots: held.snapshots, tiles: held.tiles }
    if (this.plan?.jobId !== jobId) this.plan = (await this.storage.get<StoredPlan>('plan')) ?? null
    return this.plan?.jobId === jobId ? this.plan : null
  }

  /** Which plan tiles each template's artwork lies on, and the tile that completes its snapshot samples. */
  private layoutOf(plan: StoredPlan, bases: readonly BackfillBasis[]) {
    if (this.layout?.jobId === plan.jobId) return this.layout
    const covers = new Map(
      bases.map((basis) => [basis.versionId, new Set(artworkTiles([basis]).map(tileKey))]),
    )
    const last = new Map<string, string>()
    for (const tile of plan.tiles)
      for (const [version, tiles] of covers)
        if (tiles.has(tileKey(tile))) last.set(version, tileKey(tile))
    this.layout = { jobId: plan.jobId, covers, last }
    return this.layout
  }

  private sinkFor(summary: StoredJob['summary']): (templateId: string) => BackfillSink {
    if (isTemplateJob(summary)) return () => this.local
    if (this.templates === undefined) throw new Error('Folder backfill needs template state.')
    return this.templates
  }

  private async current(): Promise<StoredJob['summary'] | null> {
    return (await this.storage.get<StoredJob>('job'))?.summary ?? null
  }

  /** Compare one archived tile with the template's artwork on it, as live telemetry would. */
  private async score(basis: BackfillBasis, tile: TileCoord, pixels: Uint8Array) {
    const chunk = basis.chunks.find((entry) => entry.tileX === tile.x && entry.tileY === tile.y)
    if (chunk === undefined) return { correct: 0, mismatched: 0 }
    const target = await readTargetChunk(
      { blobs: this.blobs },
      {
        templateId: basis.templateId,
        versionId: basis.versionId,
        bbox: basis.bbox,
        ...chunk,
      },
    )
    if (target === null) throw new UnreadableTileError('Template chunk is unavailable or invalid.')
    const { correct, wrong } = classifyChunk(target.indices, pixels, target.rect)
    return { correct, mismatched: wrong }
  }

  async job(): Promise<ImportJob | null> {
    return this.current()
  }

  async preview(subject: BackfillSubject): Promise<ImportPreview> {
    const candidates = await this.candidates(subject)
    const coverage = await this.coverage(candidates)
    const bases = candidates.map((candidate) => candidate.basis)
    const tileCount = artworkTiles(bases).length
    const held = await this.current()
    return subject.kind === 'template'
      ? { basis: candidates[0].basis, ...coverage, tileCount, job: templateJob(held) }
      : { bases, ...coverage, tileCount, job: folderJob(held) }
  }

  /**
   * Import the subject's templates from one snapshot on, or resume its running job rather than
   * replace it. A new job records its bases and plan before the running job that names them.
   */
  async start(
    subject: BackfillSubject,
    versionIds: readonly string[],
    fromSnapshot: number,
  ): Promise<ImportJob> {
    const held = await this.current()
    if (held?.status === 'running') {
      await this.storage.setAlarm(this.now() + NEXT_STEP_DELAY_MILLISECONDS)
      return held
    }
    const candidates = await this.candidates(subject)
    const shown = new Set(versionIds)
    if (
      shown.size !== candidates.length ||
      candidates.some((candidate) => !shown.has(candidate.basis.versionId))
    )
      throw new BackfillError(CHANGED_SINCE_PREVIEW[subject.kind], 409)
    const snapshots = (await this.coverage(candidates)).snapshots.filter(
      (snapshot) => snapshot.id >= fromSnapshot,
    )
    const from = snapshots[0]
    if (from?.id !== fromSnapshot) throw new BackfillError('Choose an available snapshot.')
    // A folder's templates whose native history already starts by then have nothing to import.
    const bases = candidates
      .filter((candidate) => candidate.end >= from.at)
      .map((candidate) => candidate.basis)
    const tiles = artworkTiles(bases)
    const started = progress(snapshots, tiles)
    if (started.total > MAX_IMPORT_READS)
      throw new BackfillError(
        `This would read ${started.total.toLocaleString('en')} tiles, more than the ${MAX_IMPORT_READS.toLocaleString('en')} one import may. Pick a later day${subject.kind === 'folder' ? ' or a smaller folder' : ''}.`,
      )
    const summary: ImportJob =
      subject.kind === 'template'
        ? { ...started, basis: candidates[0].basis }
        : { ...started, templateIds: bases.map((basis) => basis.templateId) }
    const sink = this.sinkFor(summary)
    for (const basis of bases)
      await sink(basis.templateId).put([[`basis:${basis.versionId}`, basis]])
    // A failed schedule must not leave the form observing an unstartable running job.
    await this.storage.setAlarm(this.now() + NEXT_STEP_DELAY_MILLISECONDS)
    // The plan lands first, so a stored running job always finds the plan it names.
    await this.storage.put<StoredPlan>('plan', {
      jobId: summary.id,
      snapshots,
      tiles,
      runLength: RUN_SNAPSHOTS,
      bases,
    })
    await this.storage.put<StoredJob>('job', { summary, sums: {}, reached: null })
    return summary
  }

  /** Keys sort the same way on every adapter, so `startAfter` resumes a page exactly. */
  async exportState(startAfter: string | null, limit: number): Promise<BackfillStatePage> {
    return [
      ...(await this.storage.list<unknown>({
        prefix: '',
        ...(startAfter === null ? {} : { startAfter }),
        limit,
      })),
    ]
  }

  /** One key of this object's state, for a folder import deciding whether a tile is done. */
  async readState<T>(key: string): Promise<T | undefined> {
    return this.storage.get<T>(key)
  }

  /** Write entries verbatim: a folder import's results for this template land here. */
  async writeState(page: BackfillStatePage): Promise<void> {
    for (const [key, value] of page) await this.storage.put(key, value)
  }

  /** Restore archived state verbatim and wake a running job, which waits out the restore. */
  async importState(page: BackfillStatePage): Promise<void> {
    await this.writeState(page)
    const job = page.find(([key]) => key === 'job')?.[1] as StoredJob | undefined
    if (job?.summary.status === 'running')
      await this.storage.setAlarm(this.now() + NEXT_STEP_DELAY_MILLISECONDS)
  }

  /** Remove up to `limit` keys of a discarded restore; true once the state and alarm are gone. */
  async discardState(limit: number): Promise<boolean> {
    const keys = [...(await this.storage.list({ prefix: '', limit })).keys()]
    if (keys.length > 0) await this.storage.delete(keys)
    if (keys.length === limit) return false
    await this.storage.deleteAlarm()
    return true
  }

  async cancel(): Promise<ImportJob | null> {
    const held = await this.storage.get<StoredJob>('job')
    if (held === undefined || held.summary.status !== 'running') return held?.summary ?? null
    const summary = { ...held.summary, status: 'cancelled' as const }
    await this.storage.put<StoredJob>('job', { ...held, summary })
    return summary
  }

  /**
   * Imported history read through `versionId`, which may be newer than the artwork it scored.
   *
   * Every import scored against this version or an earlier one contributes, and at each snapshot
   * the newest import holding it wins. A new version so keeps the archive scored against the
   * artwork it replaced, as native history keeps its earlier counts, and an import that stopped
   * partway (just started, cancelled, or a first one between a tile's frame and its snapshot's
   * sample) only replaces the snapshots it reached. Each import drops what its own version's native
   * history covers. The basis is the newest import that contributed, or the newest at all, and the
   * areas are every import's artwork bounds, so a reader can ask for each tile any of them covers.
   * Version IDs are UUIDv7 and storage lists keys in byte order, so imports arrive oldest first.
   */
  async history(versionId: string, tile?: TileCoord): Promise<ArchiveHistory> {
    const through = `basis:${versionId}`
    const bases = [...(await this.storage.list<BackfillBasis>({ prefix: 'basis:' })).entries()]
      .filter(([key]) => key <= through)
      .map(([, basis]) => basis)
    let basis = bases.at(-1) ?? null
    const samples = new Map<number, ArchiveProgressSample>()
    const frames = new Map<number, ArchiveTileFrame>()
    for (const candidate of bases) {
      const firstLive = await this.sql.readFirstTemplateObservation(candidate.versionId)
      const beforeLive = (at: number) => firstLive === null || at < firstLive
      let contributed = false
      if (tile === undefined) {
        const prefix = `sample:${candidate.versionId}:`
        for (const sample of (await this.storage.list<ArchiveProgressSample>({ prefix })).values())
          if (beforeLive(sample.at)) {
            // Merged samples can span artwork versions, so each names the one it was scored against.
            samples.set(sample.snapshotId, { ...sample, revision: candidate.versionId })
            contributed = true
          }
      } else {
        const prefix = tilePrefix(candidate.versionId, tile)
        for (const { at, snapshotId, hash } of (
          await this.storage.list<Observation>({ prefix })
        ).values())
          if (beforeLive(at)) {
            frames.set(snapshotId, { at, snapshotId, hash })
            contributed = true
          }
      }
      if (contributed) basis = candidate
    }
    const bySnapshot = <Entry extends { readonly snapshotId: number }>(
      entries: Map<number, Entry>,
    ): Entry[] => [...entries.values()].sort((left, right) => left.snapshotId - right.snapshotId)
    return {
      source: ARCHIVE_HISTORY_SOURCE,
      basis,
      areas: bases.map(({ bbox }) => bbox),
      samples: bySnapshot(samples),
      frames: bySnapshot(frames),
    }
  }

  /** Read one archive tile and score it against each of `bases`, which keeps nothing of it. */
  private async readTile(
    snapshot: ArchiveSnapshot,
    tile: TileCoord,
    bases: readonly BackfillBasis[],
  ): Promise<TileRead> {
    try {
      const pixels = await this.archive.tile(snapshot.id, tile)
      const counts = await Promise.all(
        bases.map(
          async (basis) =>
            [
              basis.versionId,
              pixels === null ? null : await this.score(basis, tile, pixels),
            ] as const,
        ),
      )
      return { counts: new Map(counts), outcome: pixels === null ? 'skipped' : 'imported' }
    } catch (cause) {
      return {
        counts: new Map(),
        outcome: 'failed',
        failure: {
          message: cause instanceof Error ? cause.message : String(cause),
          mayPass: !(cause instanceof UnreadableTileError),
        },
      }
    }
  }

  /** Which of a run's snapshots a template already has complete samples of. */
  private async finished(
    basis: BackfillBasis,
    snapshots: readonly ArchiveSnapshot[],
    sink: BackfillSink,
  ): Promise<number[]> {
    const samples = await Promise.all(
      snapshots.map(({ id }) => sink.get<ArchiveProgressSample>(sampleKey(basis.versionId, id))),
    )
    return samples.flatMap((sample, index) => (sample?.correct == null ? [] : [index]))
  }

  /**
   * Read one tile's next snapshots and score them against every template still importing there,
   * passing over reads no template needs. Samples persist before progress advances, making retried
   * alarm deliveries idempotent. A read that fails for a reason that may pass waits its turn while
   * the import carries on, and fails for good after its last try.
   */
  async step(): Promise<void> {
    const stored = await this.storage.get<StoredJob>('job')
    if (stored === undefined || stored.summary.status !== 'running') return
    // Rearm before external storage reads too, so a transient D1 failure cannot strand the job.
    await this.storage.setAlarm(this.now() + RETRY_STEP_DELAY_MILLISECONDS)
    // An archive operation is exporting or restoring this state; resume once it ends. The read is
    // fresh because a cached "open" could let this step write after its state was archived.
    if (await this.sql.archiveOperationActive({ fresh: true })) return
    const plan = await this.readPlan(stored)
    if (plan === null) return
    const held = adopt(stored, plan)
    const bases = plan.bases ?? (isTemplateJob(held.summary) ? [held.summary.basis] : [])
    const { covers, last } = this.layoutOf(plan, bases)
    const sink = this.sinkFor(held.summary)

    // Each template's history end, read once per wakeup; null once the template is deleted.
    const ends = new Map<string, Promise<number | null>>()
    const endOf = (basis: BackfillBasis): Promise<number | null> => {
      let end = ends.get(basis.versionId)
      if (end === undefined) {
        end = Promise.all([
          this.sql.readTemplate(basis.templateId),
          this.sql.readFirstTemplateObservation(basis.versionId),
        ]).then(([template, firstLive]) =>
          template === null ? null : historyEnd(template, firstLive, this.now()),
        )
        ends.set(basis.versionId, end)
      }
      return end
    }
    /** The templates still importing a tile at a snapshot; null once every template is gone. */
    const importing = async (
      snapshot: ArchiveSnapshot,
      tile: TileCoord,
    ): Promise<readonly BackfillBasis[] | null> => {
      const covering = bases.filter((basis) => covers.get(basis.versionId)?.has(tileKey(tile)))
      const coveringEnds = await Promise.all(covering.map(endOf))
      if (coveringEnds.includes(null)) {
        const all = await Promise.all(bases.map(endOf))
        if (all.every((end) => end === null)) return null
      }
      return covering.filter((_, i) => snapshot.at <= (coveringEnds[i] ?? -Infinity))
    }

    let summary = held.summary
    let reached = held.reached ?? null
    let reachedStep = held.reachedStep ?? summary.completed
    let waiting = held.waiting
    const sums: Record<string, Run> = structuredClone(held.sums ?? {})
    const owed: Record<string, Owed> = { ...held.owed }
    /** Each template's finished samples, written together before the job moves on. */
    const samples = new Map<string, (readonly [string, unknown])[]>()
    const finish = (basis: BackfillBasis, snapshot: ArchiveSnapshot, counts: Counts | null) => {
      const entries = samples.get(basis.templateId) ?? []
      entries.push(sampleEntry(basis, snapshot, counts))
      samples.set(basis.templateId, entries)
    }
    const settle = ({ outcome, failure }: Pick<TileRead, 'outcome' | 'failure'>): void => {
      summary = {
        ...summary,
        completed: summary.completed + 1,
        [outcome]: summary[outcome] + 1,
        error: failure?.message ?? summary.error,
      }
    }
    /** Settle a read, or have it wait for another try if that could go better. */
    const settleOrWait = (step: number, tries: number, read: TileRead): 'settled' | 'waits' => {
      const pause = TILE_RETRY_DELAYS_MILLISECONDS[tries - 1]
      if (read.failure?.mayPass !== true || pause === undefined) {
        settle(read)
        return 'settled'
      }
      waiting = [...(waiting ?? []), { step, tries, due: this.now() + pause }]
      return 'waits'
    }
    const canAdvance = (): boolean =>
      reachedStep < summary.total && (waiting?.length ?? 0) < MAX_WAITING_TILES

    const due = waiting?.find((entry) => entry.due <= this.now())
    if (due !== undefined) {
      const step = position(plan, due.step)
      const snapshot = step?.snapshot
      const tile = step?.tile
      if (step === null || snapshot === undefined || tile === undefined) return
      const active = await importing(snapshot, tile)
      if (active === null) {
        await this.cancel()
        return
      }
      const read: TileRead =
        active.length === 0
          ? { counts: new Map(), outcome: 'skipped' }
          : await this.readTile(snapshot, tile, active)
      waiting = waiting?.filter((entry) => entry !== due)
      if (settleOrWait(due.step, due.tries + 1, read) === 'settled')
        for (const basis of bases) {
          if (covers.get(basis.versionId)?.has(tileKey(tile)) !== true) continue
          const counts = read.counts.get(basis.versionId) ?? null
          const run = sums[basis.versionId]
          const at = run?.first === step.first ? run.waiting.indexOf(step.index) : -1
          if (run !== undefined && at !== -1) {
            run.waiting.splice(at, 1)
            if (counts === null) run.incomplete.push(step.index)
            else {
              run.correct[step.index] = (run.correct[step.index] ?? 0) + counts.correct
              run.mismatched[step.index] = (run.mismatched[step.index] ?? 0) + counts.mismatched
            }
            continue
          }
          // The import has passed this snapshot already, and stored its sample as unknown.
          const key = `${basis.versionId}:${snapshot.id}`
          const debt = owed[key]
          if (debt === undefined) continue
          const next: Owed = {
            correct: debt.correct + (counts?.correct ?? 0),
            mismatched: debt.mismatched + (counts?.mismatched ?? 0),
            incomplete: debt.incomplete || counts === null,
            waiting: debt.waiting - 1,
          }
          if (next.waiting > 0) owed[key] = next
          else {
            delete owed[key]
            if (!next.incomplete) finish(basis, snapshot, next)
          }
        }
    }

    /** The one tile this wakeup reads, whose downloaded history serves every read. */
    let reading: string | null = null
    let reads = 0
    for (
      let passed = 0;
      due === undefined &&
      canAdvance() &&
      passed < MAX_SKIPS_PER_STEP &&
      reads < MAX_READS_PER_STEP;
      passed++
    ) {
      const step = position(plan, reachedStep)
      const snapshot = step?.snapshot
      const tile = step?.tile
      if (step === null || snapshot === undefined || tile === undefined) return
      if (reading !== null && reading !== tileKey(tile)) break
      const active = await importing(snapshot, tile)
      if (active === null) {
        await this.cancel()
        return
      }
      const runs: { readonly basis: BackfillBasis; readonly run: Run }[] = []
      for (const basis of active) {
        let run = sums[basis.versionId]
        if (run === undefined || run.first !== step.first) {
          const snapshots = plan.snapshots.slice(step.first, step.first + step.length)
          run = {
            first: step.first,
            correct: snapshots.map(() => 0),
            mismatched: snapshots.map(() => 0),
            incomplete: [],
            waiting: [],
            done: await this.finished(basis, snapshots, sink(basis.templateId)),
          }
          sums[basis.versionId] = run
        }
        runs.push({ basis, run })
      }
      // A template that has stopped importing leaves this snapshot's sample unknown, should its
      // cutoff move later again before the snapshot's last tile.
      for (const [version, run] of Object.entries(sums))
        if (
          run.first === step.first &&
          covers.get(version)?.has(tileKey(tile)) &&
          !active.some((basis) => basis.versionId === version)
        )
          run.incomplete.push(step.index)

      const needed = runs.filter(({ run }) => !run.done.includes(step.index))
      let read: TileRead = { counts: new Map(), outcome: 'skipped' }
      if (needed.length > 0) {
        if (reads > 0) await yieldToRequests()
        read = await this.readTile(
          snapshot,
          tile,
          needed.map(({ basis }) => basis),
        )
        reads++
        reading = tileKey(tile)
        reached = Math.max(reached ?? snapshot.at, snapshot.at)
      }
      const waits = settleOrWait(reachedStep, 1, read) === 'waits'
      reachedStep++
      for (const { basis, run } of needed) {
        const counts = read.counts.get(basis.versionId) ?? null
        if (waits) run.waiting.push(step.index)
        else if (counts === null) run.incomplete.push(step.index)
        else {
          run.correct[step.index] = (run.correct[step.index] ?? 0) + counts.correct
          run.mismatched[step.index] = (run.mismatched[step.index] ?? 0) + counts.mismatched
        }
        // Every tile of this template has now seen the snapshot, so its sample is complete.
        if (last.get(basis.versionId) !== tileKey(tile)) continue
        const counted = {
          correct: run.correct[step.index] ?? 0,
          mismatched: run.mismatched[step.index] ?? 0,
        }
        const incomplete = run.incomplete.includes(step.index)
        const still = run.waiting.filter((index) => index === step.index).length
        if (still > 0)
          owed[`${basis.versionId}:${snapshot.id}`] = { ...counted, incomplete, waiting: still }
        finish(basis, snapshot, incomplete || still > 0 ? null : counted)
      }
      // The run is over for templates whose last tile this was.
      if (step.index === step.length - 1)
        for (const { basis } of runs)
          if (last.get(basis.versionId) === tileKey(tile)) delete sums[basis.versionId]
    }

    if (summary.completed === summary.total)
      summary = {
        ...summary,
        status: summary.failed > 0 ? 'failed' : 'completed',
        // Snapshots past every template's native start were passed over, not imported.
        to: reached ?? summary.from,
      }
    for (const [templateId, entries] of samples) await sink(templateId).put(entries)
    if (held.snapshots !== undefined) await this.storage.put<StoredPlan>('plan', plan)
    await this.storage.put<StoredJob>('job', {
      summary,
      sums,
      reached,
      reachedStep,
      ...(waiting === undefined ? {} : { waiting }),
      ...(Object.keys(owed).length === 0 ? {} : { owed }),
    })
    if (summary.status !== 'running') return
    const soon = this.now() + NEXT_STEP_DELAY_MILLISECONDS
    const nextDue = Math.min(...(waiting ?? []).map((entry) => entry.due))
    await this.storage.setAlarm(canAdvance() ? soon : Math.max(soon, nextDue))
  }
}
