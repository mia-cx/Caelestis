import {
  type ArchiveTileFrame,
  type BoundingBox,
  type CanvasTileSummary,
  inProgressWindow,
  type ProgressWindow,
  parseTileKey,
  type Seconds,
  type Template,
  type TileCoord,
  type TileHistoryResponse,
  type TileKey,
} from '@caelestis/shared'
import { mergeArchiveFrames, type PlaybackFrame } from '@caelestis/social'
import { untrack } from 'svelte'
import { getArchiveHistory, getTileHistory } from '#lib/api/client.js'
import { STORAGE_KEYS } from '#lib/deployment.js'
import { Persisted } from '#lib/persisted.svelte.js'
import { tileProgressWindow } from '#lib/progress-window.js'
import { type TimelapseLayout, timelapseLayout } from '#lib/render.js'
import { frameAt, playbackSpeed, TimelapseClock, transportScale } from '#lib/timelapse.js'

const IMPORT_FAILED = 'Imported timelapse history could not load.'

/** The longest delay `setTimeout` honours; a later boundary re-arms once this one fires. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1

/** Each tile key's current or archived owners; a tile drawn at both ends of the layout is one key. */
const ownersByKey = (
  layout: TimelapseLayout,
  owners: 'templates' | 'archived',
): Map<TileKey, Template[]> => {
  const byKey = new Map<TileKey, Set<Template>>()
  for (const tile of layout.tiles) {
    for (const template of tile[owners]) {
      byKey.set(tile.key, (byKey.get(tile.key) ?? new Set()).add(template))
    }
  }
  return new Map([...byKey].map(([key, set]) => [key, [...set]]))
}

const timelineOf = (map: ReadonlyMap<TileKey, readonly PlaybackFrame[]>): number[] => {
  const starts = new Set<number>()
  for (const tileFrames of map.values()) {
    for (const frame of tileFrames) starts.add(frame.bucketStart)
  }
  return [...starts].sort((a, b) => a - b)
}

/** What a timelapse plays, read through getters so it follows the page's reactive state. */
export interface TimelapseSource {
  /** Every new list loads the timelapse again, so pass a new one only when the scope changes. */
  readonly templates: () => readonly Template[]
  /** Undefined until the manifest is known; nothing loads before then. */
  readonly season: () => number | undefined
  /** The latest observed canvas, shown at the live end. */
  readonly canvas: () => ReadonlyMap<TileKey, CanvasTileSummary>
}

/**
 * One timelapse over a set of templates on a shared world canvas. Each tile loads the native history
 * of the templates that capture it now, between the earliest start and latest finish among them,
 * and the imported frames of every template whose current or imported capture area covers it.
 *
 * Construct it while a component initialises. `TimelapsePanel` draws it; a linked pace chart seeks
 * it through `seekTo` and `beginScrub`.
 */
export class TimelapsePlayer {
  readonly #source: TimelapseSource

  frames = $state<ReadonlyMap<TileKey, readonly PlaybackFrame[]> | null>(null)
  /**
   * Each tile's current progress window, and whether a template captures it now: only those show
   * live. Recorded playback stops at the window's end; an imported frame may predate its start.
   */
  #tiles = $state<ReadonlyMap<TileKey, { window: ProgressWindow; current: boolean }>>(new Map())
  #currentAt = $state(0)
  /** Counts window cutoffs passed while open; each one reloads the history. */
  #windowsClosed = $state(0)
  /** A viewer inspecting history when a window closes keeps their place across the reload. */
  #resume: { at: number; playing: boolean } | null = null
  archiveError = $state<string | null>(null)
  historyEnd = $state(0)
  /** The scrub position: 0..timeline.length, where the last stop is "live". */
  scrub = $state(0)
  playhead = $state(0)
  playing = $state(false)

  /** The artwork bounds each template's imported history was scored against, by template ID. */
  #imported = $state<ReadonlyMap<string, readonly BoundingBox[]>>(new Map())
  /** The templates `#imported` was read for; a closing window reloads without reading it again. */
  #importedFor: readonly Template[] | null = null

  readonly layout: TimelapseLayout = $derived(timelapseLayout(this.templates, this.#imported))

  readonly timeline = $derived(this.frames === null ? [] : timelineOf(this.frames))
  readonly captureRange = $derived.by(() => {
    if (this.frames === null) return undefined
    let from = Infinity
    let to = -Infinity
    for (const frames of this.frames.values()) {
      for (const frame of frames) {
        if (frame.missing) continue
        from = Math.min(from, frame.bucketStart)
        to = Math.max(to, frame.bucketStart)
      }
    }
    return from <= to ? { from, to } : null
  })
  readonly #playback = $derived(new TimelapseClock(this.timeline, this.historyEnd))
  readonly transport = $derived(
    transportScale(this.timeline[0] ?? this.historyEnd, this.historyEnd),
  )
  readonly live = $derived(this.scrub >= this.timeline.length)
  readonly showsCurrent = $derived(
    this.live &&
      this.templates.some((template) => inProgressWindow(this.#currentAt, template.progressWindow)),
  )
  readonly scrubTime = $derived(
    this.live ? (this.showsCurrent ? null : this.historyEnd) : this.timeline[this.scrub],
  )

  /**
   * Each tile shows its live state or its newest snapshot at the scrub time. Missing snapshots keep
   * the tile's last known state.
   */
  readonly hashFor = $derived.by(() => {
    const map = this.frames
    const t = this.scrubTime
    const canvas = this.#source.canvas()
    const tiles = this.#tiles
    if (t == null || map === null) {
      const now = this.#currentAt
      const showsCurrent = this.showsCurrent
      return (key: TileKey) => {
        const tile = tiles.get(key)
        return showsCurrent && tile?.current === true && inProgressWindow(now, tile.window)
          ? canvas.get(key)?.hash
          : undefined
      }
    }
    // Every frame was read within its own window, so a recorded tile only stops at its window's end.
    return (key: TileKey): string | undefined => {
      if (t >= (tiles.get(key)?.window.end ?? Infinity)) return undefined
      const tileFrames = map.get(key)
      if (tileFrames === undefined) return undefined
      let hash: string | undefined
      for (const frame of tileFrames) {
        if (frame.bucketStart > t) break
        if (!frame.missing) hash = frame.hash
      }
      return hash
    }
  })

  /** Playback rate: 1× is one recorded hour per 350 ms, independent of snapshot density. */
  readonly #storedSpeed = new Persisted<number>(STORAGE_KEYS.timelapseSpeed, 1)
  readonly speed = $derived(playbackSpeed(this.#storedSpeed.value) ?? 1)
  /** Recorded seconds that playback covers, from the first snapshot to the live end. */
  readonly span = $derived(this.historyEnd - (this.timeline[0] ?? this.historyEnd))

  constructor(source: TimelapseSource) {
    this.#source = source

    $effect(() => {
      const templates = this.templates
      const season = this.#source.season()
      this.#windowsClosed
      if (season === undefined) return
      return untrack(() => this.#load(templates, season))
    })

    // The live end shows the canvas only inside a window, so the clock moves at each boundary.
    // A closing window also reloads the history, so playback ends on the captures up to its cutoff.
    $effect(() => {
      const now = this.#currentAt
      const windows = this.templates.flatMap(({ progressWindow }) => progressWindow ?? [])
      const next = Math.min(
        ...windows
          .flatMap(({ start, end }) => [start, end])
          .filter((at): at is Seconds => at != null && at > now),
      )
      if (next === Infinity) return
      const closes = windows.some(({ end }) => end === next)
      const timer = setTimeout(
        () => {
          if (closes) {
            this.#resume = this.live ? null : { at: this.playhead, playing: this.playing }
            this.#windowsClosed += 1
          } else this.#currentAt = Math.floor(Date.now() / 1_000)
        },
        Math.min((next - now) * 1_000, MAX_TIMEOUT_MS),
      )
      return () => clearTimeout(timer)
    })

    $effect(() => {
      if (!this.playing) return
      const clock = this.#playback
      const end = this.timeline.length
      clock.play(this.speed, (index, time) => {
        this.scrub = index
        this.playhead = Math.floor(time)
        if (index >= end) this.playing = false
      })
      return () => clock.pause()
    })
  }

  get templates(): readonly Template[] {
    return this.#source.templates()
  }

  /** Keep a valid speed; invalid input leaves the current speed in place. */
  setSpeed(value: number): void {
    const speed = playbackSpeed(value)
    if (speed !== null) this.#storedSpeed.value = speed
  }

  /** Play from the start after the live stop; otherwise toggle playback in place. */
  toggle(): void {
    if (!this.playing && this.live) {
      this.scrub = 0
      this.playhead = this.timeline[0] ?? this.historyEnd
      this.#playback.seek(this.playhead)
    }
    this.playing = !this.playing
  }

  /**
   * Move the timelapse to a recorded time and pause. The transport and the pace chart both seek
   * through here: times outside the retained history clamp to its ends, and the end stays live.
   */
  seekTo = (time: number): void => {
    const value = Math.floor(
      Math.min(this.historyEnd, Math.max(this.timeline[0] ?? this.historyEnd, time)),
    )
    this.playhead = value
    this.scrub = value >= this.historyEnd ? this.timeline.length : frameAt(this.timeline, value)
    this.#playback.seek(value)
    this.playing = false
  }

  /** A browser-canceled scrub restores both the position and whether playback was running. */
  beginScrub = (): (() => void) => {
    const position = this.playhead
    const wasPlaying = this.playing
    return () => {
      this.seekTo(position)
      this.playing = wasPlaying
    }
  }

  /**
   * Read each template's imported capture areas once per template list, so the layout asks for
   * every tile its imported history covers. A failed read leaves that template's areas out.
   */
  async #readImported(scope: readonly Template[], generation: { cancelled: boolean }) {
    if (this.#importedFor === scope) return
    let complete = true
    const entries = await Promise.all(
      scope.map((template) =>
        getArchiveHistory(template.id, template.version).then(
          ({ areas = [] }) => [template.id, areas] as const,
          () => {
            complete = false
            return [template.id, []] as const
          },
        ),
      ),
    )
    if (generation.cancelled) return
    this.#imported = new Map(entries)
    this.#importedFor = complete ? scope : null
    if (!complete) this.archiveError = IMPORT_FAILED
  }

  #load(scope: readonly Template[], season: number): () => void {
    const generation = { cancelled: false }
    const resume = this.#resume
    this.#resume = null
    const now = Date.now()
    this.#currentAt = Math.floor(now / 1_000)
    const naturalEndOf = (template: Template): number =>
      Math.floor((template.finishedAt ?? now) / 1_000)
    const endOf = (template: Template): number =>
      Math.min(naturalEndOf(template), (template.progressWindow?.end ?? Infinity) - 1)
    const fail = (message: string): void => {
      if (!generation.cancelled) this.archiveError = message
    }
    this.historyEnd = Math.max(0, ...scope.map(endOf))
    this.frames = null
    this.archiveError = null
    this.playing = false
    /** The progress window and exclusive end that a tile's owners give its history. */
    const spanOf = (owners: readonly Template[]) => ({
      window: tileProgressWindow(owners),
      to: Math.max(...owners.map(endOf)) + 1,
    })
    type Span = ReturnType<typeof spanOf>
    /** Keeps the template's archived frames on a tile that fall inside every given span. */
    const readArchive = (template: Template, tile: TileCoord, ...spans: Span[]) =>
      getArchiveHistory(template.id, template.version, tile).then(
        (archive) =>
          archive.frames.filter(
            (frame) =>
              frame.at <= naturalEndOf(template) &&
              spans.every(({ window, to }) => frame.at < to && inProgressWindow(frame.at, window)),
          ),
        (): ArchiveTileFrame[] => {
          fail(IMPORT_FAILED)
          return []
        },
      )
    const readNative = async (
      tile: TileCoord,
      owners: readonly Template[],
      { window, to }: Span,
    ): Promise<TileHistoryResponse> => {
      const from = Math.max(
        window.start ?? 0,
        Math.min(...owners.map((template) => Math.floor(template.createdAt / 1_000))),
      )
      if (from >= to) return { frames: [] }
      const response = await getTileHistory(tile.x, tile.y, season, from, to).catch(() => {
        fail('Some timelapse history could not load.')
        return { frames: [] }
      })
      return {
        ...response,
        frames: response.frames.filter(
          (frame) => frame.bucketStart < to && inProgressWindow(frame.bucketStart, window),
        ),
      }
    }

    // Native history, the tile's window, and the live canvas follow only the templates that capture
    // a tile now, so those reads start at once. A template's imported capture areas add only its
    // archived frames, within its own window and, on a captured tile, before its owners' end.
    const reads = new Map<
      TileKey,
      {
        owners: readonly Template[]
        span: Span
        native: Promise<TileHistoryResponse>
        archives: Promise<readonly ArchiveTileFrame[]>[]
      }
    >()
    const publishTiles = () => {
      this.#tiles = new Map(
        [...reads].map(([key, { owners, span }]) => [
          key,
          { window: span.window, current: owners.length > 0 },
        ]),
      )
    }
    for (const [key, owners] of ownersByKey(timelapseLayout(scope), 'templates')) {
      const tile = parseTileKey(key)
      if (tile === null) continue
      const span = spanOf(owners)
      reads.set(key, {
        owners,
        span,
        native: readNative(tile, owners, span),
        archives: owners.map((template) => readArchive(template, tile, span)),
      })
    }
    publishTiles()
    const readFrames = async () => {
      await this.#readImported(scope, generation)
      if (generation.cancelled) return []
      for (const [key, archived] of ownersByKey(this.layout, 'archived')) {
        const tile = parseTileKey(key)
        if (tile === null) continue
        const read = reads.get(key)
        if (read === undefined) {
          const span = spanOf(archived)
          reads.set(key, {
            owners: [],
            span,
            native: Promise.resolve({ frames: [] }),
            archives: archived.map((template) => readArchive(template, tile, span)),
          })
          continue
        }
        // The current owners cap only the end: an import may predate their start.
        const end: Span = { window: { ...read.span.window, start: null }, to: read.span.to }
        // A seam tile drawn at both ends can be archived at one and captured at the other.
        for (const template of archived) {
          if (!read.owners.includes(template))
            read.archives.push(readArchive(template, tile, spanOf([template]), end))
        }
      }
      publishTiles()
      return Promise.all(
        [...reads].map(
          async ([key, { native, archives }]) =>
            [key, mergeArchiveFrames(await native, (await Promise.all(archives)).flat())] as const,
        ),
      )
    }
    void readFrames().then((entries) => {
      if (generation.cancelled) return
      this.frames = new Map(entries)
      if (resume !== null) {
        this.seekTo(resume.at)
        this.playing = resume.playing
        return
      }
      this.scrub = this.timeline.length
      this.playhead = this.historyEnd
    })
    return () => {
      generation.cancelled = true
    }
  }
}
