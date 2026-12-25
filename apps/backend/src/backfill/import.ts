import {
  ARCHIVE_HISTORY_SOURCE,
  type ArchiveHistory,
  type ArchiveProgressSample,
  type ArchiveSnapshot,
  type ArchiveTileFrame,
  type BackfillBasis,
  type BackfillJob,
  type BackfillProgress,
  encodeIndexedPng,
  type FolderBackfillJob,
  planTimelapseTiles,
  sha256Hex,
  TILE_SIZE,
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

/** What a job imports, written once at start under `plan`. */
interface StoredPlan {
  readonly jobId: string
  readonly snapshots: readonly ArchiveSnapshot[]
  /** Every tile any of the job's templates covers; each is read once per snapshot. */
  readonly tiles: readonly TileCoord[]
  /**
   * Steps walk each archive week tile by tile, so one tile's decoded week serves all of its
   * snapshots in a row. Absent on plans moved out of older jobs, which keep stepping snapshot by
   * snapshot, as their step counts were recorded.
   */
  readonly weekly?: true
  /** The templates the job scores. Absent on template plans from before folder imports. */
  readonly bases?: readonly BackfillBasis[]
}

/** One template's counters for a run of snapshots, one entry per snapshot. */
interface Run {
  /** Index of the run's first snapshot in the plan, so counters never leak into the next run. */
  readonly first: number
  readonly correct: number[]
  readonly mismatched: number[]
  readonly incomplete: boolean[]
}

/** A tile read to try again, while the import carries on with other tiles. */
interface WaitingTile {
  /** Which of the plan's steps it is. */
  readonly step: number
  readonly tries: number
  readonly due: number
}

/** Progress, rewritten every step. */
interface StoredJob extends Partial<Omit<StoredPlan, 'jobId' | 'weekly' | 'bases'>> {
  readonly summary: ImportJob
  /**
   * How many of the plan's steps have had their first try. Ahead of `summary.completed` by the
   * tiles still waiting, and absent on jobs stored before tiles could wait.
   */
  readonly reachedStep?: number
  /** Absent until a tile first has to wait. */
  readonly waiting?: readonly WaitingTile[]
  /** Counters by template version. */
  readonly runs?: Readonly<Record<string, Run>>
  /** The latest snapshot any template was scored at, which a finished job reports as `to`. */
  readonly reached?: number | null
  /**
   * One template's counters, as jobs stored them before folder imports: one entry per snapshot of
   * the current run, or a single snapshot's before runs existed. They carry their plan inline too.
   */
  readonly correct?: number | readonly number[]
  readonly mismatched?: number | readonly number[]
  readonly incomplete?: boolean | readonly boolean[]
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

/** Where a step falls: snapshots step in runs, each run visiting every tile in turn. */
const position = (plan: StoredPlan, completed: number) => {
  const tiles = plan.tiles.length
  let first = 0
  let offset = 0
  while (first < plan.snapshots.length) {
    let length = 1
    const week = archiveWeek(plan.snapshots[first]?.id ?? 0)
    while (
      plan.weekly === true &&
      first + length < plan.snapshots.length &&
      archiveWeek(plan.snapshots[first + length]?.id ?? 0) === week
    )
      length++
    const within = completed - offset
    if (within < length * tiles)
      return {
        first,
        length,
        index: within % length,
        snapshot: plan.snapshots[first + (within % length)],
        tile: plan.tiles[Math.floor(within / length)],
        starts: within === 0,
      }
    offset += length * tiles
    first += length
  }
  return null
}

/** A run's counters as stored, or fresh ones. Jobs from before runs held one snapshot's plainly. */
const counters = <T>(held: T | readonly T[], length: number, empty: T): T[] => {
  const list: T[] = Array.isArray(held) ? [...held] : [held]
  return list.length === length ? list : Array.from({ length }, () => empty)
}

interface Observation extends ArchiveTileFrame {
  readonly correct: number
  readonly mismatched: number
}

/** One tile read for every template that still needs it. */
interface TileRead {
  /** By template version. A version whose tile could not be read has none. */
  readonly observations: ReadonlyMap<string, Observation | undefined>
  readonly outcome: 'imported' | 'skipped' | 'failed'
  /** Why it failed, and whether another try could go better. */
  readonly failure?: { readonly message: string; readonly mayPass: boolean }
}

const hasChunk = (basis: BackfillBasis, tile: TileCoord): boolean =>
  basis.chunks.some((entry) => entry.tileX === tile.x && entry.tileY === tile.y)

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

/** The stored sample of one template at one snapshot; null counts mark it unknown. */
const sampleEntry = (
  basis: BackfillBasis,
  { at, id }: ArchiveSnapshot,
  counts: { readonly correct: number; readonly mismatched: number } | null,
): BackfillStatePage[number] => [
  `sample:${basis.versionId}:${suffix(id)}`,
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
 * Resumable import with one archive tile read per alarm, scored against every template of the
 * job that covers the tile. A template object imports that template alone; a folder object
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

  /** Which plan tiles each template covers, and the tile that completes its snapshot samples. */
  private layoutOf(plan: StoredPlan, bases: readonly BackfillBasis[]) {
    if (this.layout?.jobId === plan.jobId) return this.layout
    const covers = new Map(
      bases.map((basis) => [
        basis.versionId,
        new Set(planTimelapseTiles([basis.bbox]).map(tileKey)),
      ]),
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
    const tileCount = planTimelapseTiles(bases.map((basis) => basis.bbox)).length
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
    const tiles = planTimelapseTiles(bases.map((basis) => basis.bbox))
    const started = progress(snapshots, tiles)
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
      weekly: true,
      bases,
    })
    await this.storage.put<StoredJob>('job', { summary, runs: {}, reached: null })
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

  /** Read one archive tile, unless every template has it already, and store what each scores. */
  private async readTile(
    snapshot: ArchiveSnapshot,
    tile: TileCoord,
    active: readonly BackfillBasis[],
    sink: (templateId: string) => BackfillSink,
  ): Promise<TileRead> {
    const key = (basis: BackfillBasis) =>
      `${tilePrefix(basis.versionId, tile)}${suffix(snapshot.id)}`
    const observations = new Map<string, Observation | undefined>()
    try {
      const stored = await Promise.all(
        active.map((basis) => sink(basis.templateId).get<Observation>(key(basis))),
      )
      for (const [i, basis] of active.entries()) observations.set(basis.versionId, stored[i])
      const missing = active.filter((basis) => observations.get(basis.versionId) === undefined)
      if (missing.length === 0) return { observations, outcome: 'skipped' }
      const pixels = await this.archive.tile(snapshot.id, tile)
      const scores = await Promise.all(
        missing.map((basis) =>
          pixels === null ? { correct: 0, mismatched: 0 } : this.score(basis, tile, pixels),
        ),
      )
      let hash: string | null = null
      if (pixels !== null) {
        const png = await encodeIndexedPng(TILE_SIZE, TILE_SIZE, pixels)
        hash = await sha256Hex(png)
        await this.blobs.put('archives', hash, png)
      }
      for (const [i, basis] of missing.entries()) {
        const observation = {
          at: snapshot.at,
          snapshotId: snapshot.id,
          hash,
          correct: scores[i]?.correct ?? 0,
          mismatched: scores[i]?.mismatched ?? 0,
        }
        await sink(basis.templateId).put([[key(basis), observation]])
        observations.set(basis.versionId, observation)
      }
      return { observations, outcome: hash === null ? 'skipped' : 'imported' }
    } catch (cause) {
      return {
        observations,
        outcome: 'failed',
        failure: {
          message: cause instanceof Error ? cause.message : String(cause),
          mayPass: !(cause instanceof UnreadableTileError),
        },
      }
    }
  }

  /** A snapshot's counts from its stored tiles, or null while any of the artwork's is unknown. */
  private async tally(
    basis: BackfillBasis,
    snapshot: ArchiveSnapshot,
    sink: BackfillSink,
  ): Promise<{ readonly correct: number; readonly mismatched: number } | null> {
    let correct = 0
    let mismatched = 0
    for (const { tileX: x, tileY: y } of basis.chunks) {
      const key = `${tilePrefix(basis.versionId, { x, y })}${suffix(snapshot.id)}`
      const observation = await sink.get<Observation>(key)
      if (observation === undefined || observation.hash === null) return null
      correct += observation.correct
      mismatched += observation.mismatched
    }
    return { correct, mismatched }
  }

  /**
   * Read one archive tile and score it against every template still importing there, passing
   * over reads no template needs. Observations persist before progress advances, making retried
   * alarm deliveries idempotent. A read that fails for a reason that may pass waits its turn while
   * the import carries on, and fails for good after its last try.
   */
  async step(): Promise<void> {
    const held = await this.storage.get<StoredJob>('job')
    if (held === undefined || held.summary.status !== 'running') return
    // Rearm before external storage reads too, so a transient D1 failure cannot strand the job.
    await this.storage.setAlarm(this.now() + RETRY_STEP_DELAY_MILLISECONDS)
    // An archive operation is exporting or restoring this state; resume once it ends. The read is
    // fresh because a cached "open" could let this step write after its state was archived.
    if (await this.sql.archiveOperationActive({ fresh: true })) return
    const plan = await this.readPlan(held)
    if (plan === null) return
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
    /** The templates on a tile and those still importing it; null once every template is gone. */
    const templatesOn = async (snapshot: ArchiveSnapshot, tile: TileCoord) => {
      const covering = bases.filter((basis) => covers.get(basis.versionId)?.has(tileKey(tile)))
      const coveringEnds = await Promise.all(covering.map(endOf))
      if (coveringEnds.includes(null)) {
        const all = await Promise.all(bases.map(endOf))
        if (all.every((end) => end === null)) return null
      }
      const active = covering.filter((_, i) => snapshot.at <= (coveringEnds[i] ?? -Infinity))
      return { covering, active }
    }

    let summary = held.summary
    let reached = held.reached ?? null
    let reachedStep = held.reachedStep ?? summary.completed
    let waiting = held.waiting
    const runs: Record<string, Run> = { ...held.runs }
    const settle = ({ outcome, failure }: Pick<TileRead, 'outcome' | 'failure'>): void => {
      summary = {
        ...summary,
        completed: summary.completed + 1,
        [outcome]: summary[outcome] + 1,
        error: failure?.message ?? summary.error,
      }
    }
    /** Settle a read, or have it wait for another try if that could go better. */
    const settleOrWait = (step: number, tries: number, read: TileRead): void => {
      const pause = TILE_RETRY_DELAYS_MILLISECONDS[tries - 1]
      if (read.failure?.mayPass !== true || pause === undefined) settle(read)
      else waiting = [...(waiting ?? []), { step, tries, due: this.now() + pause }]
    }
    const canAdvance = (): boolean =>
      reachedStep < summary.total && (waiting?.length ?? 0) < MAX_WAITING_TILES

    const firstStep = position(plan, reachedStep)
    const only = bases[0]
    // Counters stored before folder imports belong to the run in progress, if one is.
    if (held.runs === undefined && only !== undefined && firstStep !== null && !firstStep.starts)
      runs[only.versionId] = {
        first: firstStep.first,
        correct: counters(held.correct ?? 0, firstStep.length, 0),
        mismatched: counters(held.mismatched ?? 0, firstStep.length, 0),
        incomplete: counters(held.incomplete ?? false, firstStep.length, false),
      }

    const due = waiting?.find((entry) => entry.due <= this.now())
    if (due !== undefined) {
      const { snapshot, tile } = position(plan, due.step) ?? {}
      if (snapshot === undefined || tile === undefined) return
      const templates = await templatesOn(snapshot, tile)
      if (templates === null) {
        await this.cancel()
        return
      }
      const { active } = templates
      const read: TileRead =
        active.length === 0
          ? { observations: new Map(), outcome: 'skipped' }
          : await this.readTile(snapshot, tile, active, sink)
      waiting = waiting?.filter((entry) => entry !== due)
      settleOrWait(due.step, due.tries + 1, read)
      // The import may have passed this snapshot already, and stored its sample as unknown.
      for (const basis of active) {
        if (read.outcome === 'failed' || !hasChunk(basis, tile)) continue
        const counts = await this.tally(basis, snapshot, sink(basis.templateId))
        if (counts === null) continue
        await sink(basis.templateId).put([sampleEntry(basis, snapshot, counts)])
      }
    }

    for (let skips = 0; due === undefined && canAdvance() && skips < MAX_SKIPS_PER_STEP; skips++) {
      const step = position(plan, reachedStep)
      const snapshot = step?.snapshot
      const tile = step?.tile
      if (step === null || snapshot === undefined || tile === undefined) return
      const runOf = (basis: BackfillBasis): Run => {
        const run = runs[basis.versionId]
        const fresh = run === undefined || run.first !== step.first
        const next: Run = {
          first: step.first,
          correct: counters(fresh ? [] : run.correct, step.length, 0),
          mismatched: counters(fresh ? [] : run.mismatched, step.length, 0),
          incomplete: counters(fresh ? [] : run.incomplete, step.length, false),
        }
        runs[basis.versionId] = next
        return next
      }

      const templates = await templatesOn(snapshot, tile)
      if (templates === null) {
        await this.cancel()
        return
      }
      const { covering, active } = templates
      // A template that has stopped importing leaves this snapshot's sample unknown, should its
      // cutoff move later again before the snapshot's last tile.
      for (const basis of covering)
        if (!active.includes(basis)) runOf(basis).incomplete[step.index] = true

      if (active.length === 0) {
        // Every template here has native history or has stopped: nothing to read.
        settle({ outcome: 'skipped' })
        reachedStep++
        continue
      }

      const read = await this.readTile(snapshot, tile, active, sink)
      settleOrWait(reachedStep, 1, read)
      reachedStep++
      for (const basis of active) {
        const observation = read.observations.get(basis.versionId)
        const run = runOf(basis)
        run.correct[step.index] = (run.correct[step.index] ?? 0) + (observation?.correct ?? 0)
        run.mismatched[step.index] =
          (run.mismatched[step.index] ?? 0) + (observation?.mismatched ?? 0)
        run.incomplete[step.index] =
          run.incomplete[step.index] === true ||
          (hasChunk(basis, tile) && observation?.hash == null)
        // Every tile of this template has now seen the snapshot, so its sample is complete.
        if (last.get(basis.versionId) !== tileKey(tile)) continue
        const template = sink(basis.templateId)
        const counted = {
          correct: run.correct[step.index] ?? 0,
          mismatched: run.mismatched[step.index] ?? 0,
        }
        // A tile that had to wait may have been read since, which these counters can't know.
        const counts =
          run.incomplete[step.index] !== true
            ? counted
            : waiting === undefined
              ? null
              : await this.tally(basis, snapshot, template)
        await template.put([sampleEntry(basis, snapshot, counts)])
      }
      reached = Math.max(reached ?? snapshot.at, snapshot.at)
      break
    }

    if (summary.completed === summary.total)
      summary = {
        ...summary,
        status: summary.failed > 0 ? 'failed' : 'completed',
        // Snapshots past every template's native start were passed over, not imported.
        to: reached ?? summary.from,
      }
    if (held.snapshots !== undefined) await this.storage.put<StoredPlan>('plan', plan)
    await this.storage.put<StoredJob>('job', {
      summary,
      runs,
      reached,
      reachedStep,
      ...(waiting === undefined ? {} : { waiting }),
    })
    if (summary.status !== 'running') return
    const soon = this.now() + NEXT_STEP_DELAY_MILLISECONDS
    const nextDue = Math.min(...(waiting ?? []).map((entry) => entry.due))
    await this.storage.setAlarm(canAdvance() ? soon : Math.max(soon, nextDue))
  }
}
