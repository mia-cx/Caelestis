import { type BoundingBox, type Template, WORLD_PIXELS } from '@caelestis/shared'
import {
  connectMuseumEmbed,
  MUSEUM_OVERLAY_LIMITS,
  type MuseumEmbed,
  type MuseumHostMessage,
  type MuseumOverlayImage,
  type MuseumState,
} from '@caelestis/shared/museum-embed'
import { untrack } from 'svelte'
import { getArchiveHistory, getChunk } from '#lib/api/client.js'
import type { PlayheadDrag } from '#lib/components/stats/ProgressPaceChart.svelte'
import { MUSEUM_URL, STORAGE_KEYS, THEMES } from '#lib/deployment.js'
import { Persisted } from '#lib/persisted.svelte.js'
import { type TimelapseLayout, timelapseLayout } from '#lib/render.js'
import {
  largestGroup,
  playbackSpeed,
  RECORDED_SECONDS_PER_SECOND,
  type TimelapsePeriod,
  transportScale,
} from '#lib/timelapse.js'

/** The museum the timelapse comes from. A development build can name one that runs locally. */
export const MUSEUM =
  (import.meta.env.VITE_CAELESTIS_MUSEUM as string | undefined)?.replace(/\/+$/, '') || MUSEUM_URL

/** How long the museum may take to answer while its frame is on screen. */
const CONNECT_MS = 20_000
/** Space around the artwork when fitted, as a share of its size. */
const FIT_MARGIN = 0.15

/** The museum's theme for the dashboard's: without a stored choice, both follow the system. */
const museumTheme = (): 'day' | 'night' | 'auto' => {
  const { theme } = document.documentElement.dataset
  if (theme === THEMES.light) return 'day'
  return theme === THEMES.dark ? 'night' : 'auto'
}

/** Whether this browser can draw the museum's map at all. */
const canDraw = (): boolean =>
  'gpu' in navigator || document.createElement('canvas').getContext('webgl2') !== null

const onScreen = (element: Element): boolean => {
  const { top, bottom } = element.getBoundingClientRect()
  return !document.hidden && bottom > 0 && top < window.innerHeight
}

/** The template images to lay over the map, as many as one overlay may hold. */
const loadOverlay = async (chunks: TimelapseLayout['chunks']): Promise<MuseumOverlayImage[]> => {
  const loaded = await Promise.all(
    chunks.slice(0, MUSEUM_OVERLAY_LIMITS.images).map(({ hash, x, y }) =>
      getChunk(hash).then(
        (png) => [{ x: x % WORLD_PIXELS, y, png }],
        // The other templates still show.
        () => [],
      ),
    ),
  )
  let bytes = 0
  return loaded.flat().filter(({ png }) => {
    if (bytes + png.size > MUSEUM_OVERLAY_LIMITS.bytes) return false
    bytes += png.size
    return true
  })
}

/** What a timelapse plays, read through getters so it follows the page's reactive state. */
export interface TimelapseSource {
  /** Every new list frames the map again, so pass a new one only when the scope changes. */
  readonly templates: () => readonly Template[]
  /** Undefined until it is known; nothing loads before then. */
  readonly period: () => TimelapsePeriod | undefined
}

/**
 * One timelapse over a set of templates, played by the Wplace Museum embed in an iframe. This holds
 * the playhead: the museum moves it while it plays, and the viewer moves it otherwise.
 *
 * The museum runs behind. From its newest moment on, the map stays on its newest picture while
 * the playhead runs on to the period's end.
 *
 * Construct it while a component initialises. `TimelapsePanel` draws it; a linked pace chart moves
 * it through `seekTo` and `scrub`.
 */
export class TimelapsePlayer {
  readonly #source: TimelapseSource

  /** `unsupported`: this browser can't draw the map, so trying again won't help. */
  status = $state<'loading' | 'ready' | 'unreachable' | 'unsupported'>('loading')
  playing = $state(false)
  /** Where the playhead is, in Unix seconds, or null at the period's end. */
  #at = $state<number | null>(null)
  /** The museum's newest moment, in Unix seconds. */
  #newest = $state(Infinity)
  /** Counts the embed's page loads; each one hears everything again. */
  #session = $state(0)

  #embed: MuseumEmbed | undefined
  /** The embed's last state. */
  #shown: MuseumState | undefined
  /** What the embed's states will say of playback once it has heard the last command. States sent
   * before then are out of date. */
  #expected: boolean | undefined
  #dragging = false
  /** Stops the playhead's run past the museum's newest moment, while there is one. */
  #stopTail: (() => void) | undefined

  /** The artwork bounds each template's imported history was scored against, by template ID. */
  #areas = $state.raw<ReadonlyMap<string, readonly BoundingBox[]>>(new Map())
  readonly #group = $derived(largestGroup(this.templates, this.#areas))
  readonly #framed = $derived(timelapseLayout(this.#group.templates, this.#group.areas))

  readonly #from = $derived(this.period?.from ?? 0)
  readonly #to = $derived(this.period?.to ?? 0)
  readonly #running = $derived(this.period?.running ?? false)
  readonly transport = $derived(transportScale(this.#from, this.#to))
  /** Recorded seconds that playback covers. */
  readonly span = $derived(this.#to - this.#from)
  readonly playhead = $derived(Math.min(this.#to, Math.max(this.#from, this.#at ?? this.#to)))
  /** The moment the map shows, which stays at the museum's newest while the playhead passes it. */
  readonly shownTime = $derived(Math.min(this.playhead, this.#newest))

  readonly #storedSpeed = new Persisted<number>(STORAGE_KEYS.timelapseSpeed, 1)
  /** 1× is one recorded hour per 350 ms. */
  readonly speed = $derived(playbackSpeed(this.#storedSpeed.value) ?? 1)

  // The canvas as it is comes first; the template art is opt-in.
  readonly #storedOverlay = new Persisted<number>(STORAGE_KEYS.overlayAlpha, 0)
  readonly overlayAlpha = $derived(Math.min(1, Math.max(0, this.#storedOverlay.value)))
  /** Set once the viewer first shows the overlay: its images load only then. */
  #overlayWanted = $state(false)

  constructor(source: TimelapseSource) {
    this.#source = source

    $effect(() => this.#readAreas(this.templates))

    // Each effect tells the embed one thing, when it changes and whenever the embed loads.
    $effect(() => {
      if (this.#session === 0) return
      const tell = () => this.#send({ type: 'theme', theme: museumTheme() })
      tell()
      const observer = new MutationObserver(tell)
      observer.observe(document.documentElement, { attributeFilter: ['data-theme'] })
      return () => observer.disconnect()
    })
    $effect(() => {
      if (this.#session === 0) return
      this.#send({ type: 'speed', speed: this.speed * RECORDED_SECONDS_PER_SECOND * 1_000 })
    })
    $effect(() => {
      if (this.#session === 0) return
      const start = this.#from * 1_000
      const end = this.#running ? undefined : this.#to * 1_000
      if (end === undefined) this.#send({ type: 'span', start })
      // One moment is no span; the embed's address already ends there.
      else if (start < end) this.#send({ type: 'span', start, end })
      // A new span starts at its beginning, so put the playhead and playback back.
      untrack(() => {
        this.#send({ type: 'seek', time: this.playhead * 1_000 })
        this.#command(this.playing && this.#stopTail === undefined)
      })
    })
    $effect(() => {
      if (this.#session === 0) return
      this.#frame(this.#framed.bounds)
    })
    $effect(() => {
      if (this.#session === 0) return
      this.#send({ type: 'overlay-opacity', opacity: this.overlayAlpha })
    })
    $effect(() => {
      if (this.overlayAlpha > 0) this.#overlayWanted = true
    })
    $effect(() => {
      if (this.#session === 0 || !this.#overlayWanted) return
      const group = new Set(this.#group.templates)
      // The templates in view first, in case there are more than an overlay holds.
      const { chunks } = this.#framed
      const others = timelapseLayout(this.templates.filter((template) => !group.has(template)))
      let cancelled = false
      this.#send({ type: 'overlay', images: [] })
      void loadOverlay([...chunks, ...others.chunks]).then((images) => {
        if (!cancelled) this.#send({ type: 'overlay', images })
      })
      return () => {
        cancelled = true
      }
    })
  }

  get templates(): readonly Template[] {
    return this.#source.templates()
  }

  /** Undefined until it is known when the timelapse plays, and so what to load. */
  get period(): TimelapsePeriod | undefined {
    return this.#source.period()
  }

  /** The embed's address. It names only the time: where private artwork lies stays in the browser. */
  get src(): string {
    const query = new URLSearchParams({
      interactive: 'true',
      controls: 'false',
      t: new Date(this.#from * 1_000).toISOString(),
      end: new Date(this.#to * 1_000).toISOString(),
    })
    return `${MUSEUM}/embed?${query}`
  }

  /** Plays in `iframe`, whose address is `src`, until the returned function is called. */
  connect = (iframe: HTMLIFrameElement): (() => void) => {
    this.status = 'loading'
    let timer: ReturnType<typeof setTimeout>
    const wait = () => {
      timer = setTimeout(() => {
        // Browsers hold a frame back while it is out of sight, so only time on screen counts.
        if (onScreen(iframe)) this.status = 'unreachable'
        else wait()
      }, CONNECT_MS)
    }
    wait()
    this.#embed = connectMuseumEmbed(iframe, {
      onReady: () => {
        clearTimeout(timer)
        this.#session += 1
      },
      onState: (state) => this.#follow(state),
      onError: ({ code }) => {
        if (code === 'player' || code === 'version')
          this.status = canDraw() ? 'unreachable' : 'unsupported'
      },
    })
    return () => {
      clearTimeout(timer)
      this.#embed?.disconnect()
      this.#embed = undefined
      this.#shown = undefined
      this.#expected = undefined
      this.#dragging = false
      this.#endTail()
      this.#session = 0
      this.#at = null
      this.playing = false
    }
  }

  /** Loads the museum's frame anew after it failed. */
  retry = (): void => {
    this.status = 'loading'
  }

  /** Keep a valid speed; invalid input leaves the current speed in place. */
  setSpeed(value: number): void {
    const speed = playbackSpeed(value)
    if (speed !== null) this.#storedSpeed.value = speed
  }

  setOverlayAlpha(value: number): void {
    this.#storedOverlay.value = value
  }

  /** Play from the start after the end; otherwise toggle playback in place. */
  toggle(): void {
    if (this.playing) {
      const inTail = this.#stopTail !== undefined
      this.#endTail()
      this.playing = false
      if (inTail) this.#stand()
      else this.#command(false)
      return
    }
    // Seeking lands on the nearest snapshot. From its last one, the museum would start over.
    // Until it has heard the last command, its state is of the time before.
    const pastNewest =
      this.#expected === undefined &&
      this.#shown !== undefined &&
      this.#shown.time >= this.#shown.span[1]
    if (this.#at === null) {
      this.#at = this.#from
      this.#send({ type: 'seek', time: this.#from * 1_000 })
      this.#play(this.#from >= Math.min(this.#newest, this.#to))
    } else this.#play(pastNewest || this.playhead >= this.#newest)
  }

  /**
   * Move the timelapse to a recorded time and pause. The transport and the pace chart both seek
   * through here: times outside the period clamp to its ends.
   */
  seekTo = (time: number): void => {
    this.#endTail()
    this.#place(time)
    this.playing = false
    this.#stand()
  }

  /** Drag the playhead: the map follows live, and stays paused where the drag ends. */
  scrub = (): PlayheadDrag => {
    const at = this.#at
    const playing = this.playing
    const inTail = this.#stopTail !== undefined
    this.#endTail()
    this.#dragging = true
    this.playing = false
    this.#send({ type: 'scrub', phase: 'start' })
    return {
      move: (time) => {
        this.#place(time)
        this.#send({ type: 'scrub', phase: 'move', time: this.playhead * 1_000 })
      },
      end: () => {
        this.#dragging = false
        // Paused first, or the embed would play on.
        this.#command(false)
        this.#send({ type: 'scrub', phase: 'end' })
      },
      cancel: () => {
        this.#dragging = false
        this.#at = at
        this.playing = playing
        this.#expected = playing && !inTail
        this.#send({ type: 'scrub', phase: 'cancel' })
        if (inTail) this.#runTail()
      },
    }
  }

  /** Zoom by web map levels, around the middle. */
  zoomBy(levels: number): void {
    if (this.#shown === undefined) return
    const { lat, lng, zoom } = this.#shown.view
    this.#send({ type: 'view', lat, lng, zoom: zoom + levels })
  }

  fit(): void {
    const { x, y, width, height } = this.#framed.art
    this.#frame({
      x: x - (width * FIT_MARGIN) / 2,
      y: y - (height * FIT_MARGIN) / 2,
      width: width * (1 + FIT_MARGIN),
      height: height * (1 + FIT_MARGIN),
    })
  }

  #send(message: MuseumHostMessage): void {
    this.#embed?.send(message)
  }

  /** Plays or pauses the embed, and ignores what it says until it has. */
  #command(playing: boolean): void {
    this.#expected = playing
    this.#send({ type: playing ? 'play' : 'pause' })
  }

  /** Holds the embed still on the picture nearest the playhead. */
  #stand(): void {
    this.#send({ type: 'seek', time: this.playhead * 1_000 })
    this.#command(false)
  }

  /** Puts the playhead on `time`, or at the end that moves on with the clock. */
  #place(time: number): void {
    this.#at = time >= this.#to ? null : Math.max(this.#from, Math.floor(time))
  }

  #frame({ x, y, width, height }: TimelapseLayout['bounds']): void {
    if (width <= 0 || height <= 0) return
    const left = Math.max(0, x)
    this.#send({
      type: 'fit',
      x: [left, Math.min(x + width, left + WORLD_PIXELS)],
      y: [Math.max(0, y), Math.min(WORLD_PIXELS, y + height)],
    })
  }

  #play(pastNewest: boolean): void {
    this.playing = true
    if (pastNewest) {
      this.#stand()
      this.#runTail()
    } else this.#command(true)
  }

  #follow(state: MuseumState): void {
    this.#shown = state
    this.#newest = state.range[1] / 1_000
    if (this.#dragging || state.scrubbing) return
    if (this.#expected !== undefined) {
      if (state.playing !== this.#expected) return
      this.#expected = undefined
    }
    this.status = 'ready'
    if (state.playing) {
      // The viewer pressed the map while the embed stood still. That does what the button does: from
      // its end the embed would only finish its pause there, and it has a span of its own for a
      // timelapse newer than its recording.
      if (!this.playing || this.#stopTail !== undefined) {
        this.toggle()
        return
      }
      this.#place(state.time / 1_000)
      if (state.time < state.span[1]) return
      // The embed would start over; the timelapse ends here instead.
      this.#stand()
      this.#runTail()
    } else if (this.playing && this.#stopTail === undefined) {
      this.playing = false
      this.#place(state.time / 1_000)
    }
  }

  /** Runs the playhead on to the period's end at the playback speed, then stops there. */
  #runTail(): void {
    let last = performance.now()
    let at = this.playhead
    let frame = 0
    const step = (now: number) => {
      at += (Math.max(0, now - last) / 1_000) * this.speed * RECORDED_SECONDS_PER_SECOND
      last = now
      this.#place(at)
      if (this.#at !== null) {
        frame = requestAnimationFrame(step)
        return
      }
      this.#stopTail = undefined
      this.playing = false
    }
    this.#stopTail = () => cancelAnimationFrame(frame)
    step(last)
  }

  #endTail(): void {
    this.#stopTail?.()
    this.#stopTail = undefined
  }

  /** Reads where each template was when its history was imported, so the opening view shows it. */
  #readAreas(templates: readonly Template[]): () => void {
    let cancelled = false
    this.#areas = new Map()
    void Promise.all(
      templates.map(({ id, version }) =>
        getArchiveHistory(id, version).then(
          ({ areas = [] }) => [id, areas] as const,
          // The view opens on where the template is now.
          () => [id, []] as const,
        ),
      ),
    ).then((entries) => {
      if (!cancelled && entries.some(([, areas]) => areas.length > 0))
        this.#areas = new Map(entries)
    })
    return () => {
      cancelled = true
    }
  }
}
