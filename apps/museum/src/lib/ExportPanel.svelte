<script lang="ts" module>
  import { framingRect, type MapSize, type Rect } from './export.ts'
  import { type Place, spotAt } from './geo.ts'

  const PANEL_WIDTH = 296
  const GAP = 12
  /** Below this map width the panel is a sheet along the bottom rather than beside the
   * selection. */
  const NARROW = 640
  /** The panel keeps clear of the search field above it. */
  const TOP_CLEAR = 64
  /** The most of the window's height the sheet takes, as its CSS does. */
  const SHEET = 0.6
  /** Room for the selection's size above it. */
  const SIZE_LABEL = 24
  /** The width the tools' column takes at the right. */
  const TOOLS = 64
  /** The least height a selection is framed in, however little the sheet leaves. */
  const MIN_FRAMED = 48
  /** The zoom at which a canvas pixel is 20 CSS pixels: closer, a tiny selection shows nothing
   * of what is around it. */
  const MAX_ZOOM = 16.28

  /** The view that frames `rect` in the part of the map the open panel leaves free. */
  export function framingBeside(rect: Rect, size: MapSize): Place {
    const sheet = size.width < NARROW
    const [left, top] = [2 * GAP, TOP_CLEAR + SIZE_LABEL]
    const right = sheet ? TOOLS : PANEL_WIDTH + 2 * GAP
    const bottom = sheet ? Math.min(SHEET * innerHeight, size.height - 2 * GAP) + 2 * GAP : 2 * GAP
    const free = {
      width: size.width - left - right,
      height: Math.max(MIN_FRAMED, size.height - top - bottom),
    }
    const place = framingRect(rect, free)
    const zoom = Math.min(place.zoom, MAX_ZOOM)
    // From the middle of the free part to the middle of the map.
    const [dx, dy] = [(right - left) / 2, size.height / 2 - top - free.height / 2]
    return { ...spotAt({ ...place, zoom }, dx, dy), zoom }
  }
</script>

<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { onDestroy, onMount, untrack } from 'svelte'
  import {
    BACKGROUNDS,
    type Look,
    MAX_STREET_MAP,
    planCredit,
    renderStreetMap,
  } from './basemap.ts'
  import {
    type ExportSettings,
    FILES,
    type Format,
    fileName,
    formatBytes,
    formatDuration,
    fromUtcInput,
    shownLevel,
    type Time,
    toUtcInput,
  } from './export.ts'
  import type { ExportPreset } from './export-link.ts'
  import { dayBefore, EMBED_MAP, embedCode } from './embed.ts'
  import { type Codec, createMp4, encodesMp4, type Mp4, videoCodecs, type VideoQuality } from './mp4.ts'
  import { measureFile } from './measure.ts'
  import { displayedSecond, formatMoment, formatSpan, loopSpeed, type Span } from './permalink.ts'
  import { CARD_SIZE, warmPreview } from './preview.ts'
  import type { Player, View } from './player.ts'
  import HintedLabel from './HintedLabel.svelte'
  import Section from './Section.svelte'
  import Segments from './Segments.svelte'
  import Switch from './Switch.svelte'
  import type { Theme } from './theme.ts'

  type Props = {
    player: Player
    view: View
    /** The street map under an export is drawn in this look's style; none where the street
     * map can't be drawn. */
    look: Look | undefined
    /** Whether the player shows the street map, where shares and downloads start. */
    street: boolean
    /** Whether links to what the player shows flash what changes, where these start. */
    flashes: boolean
    /** The theme a copied link's preview and a video's background are drawn in. */
    theme: Theme
    /** The selection, in canvas pixels, and where it lies on screen. */
    rect: Rect
    anchor: { left: number; top: number; width: number; height: number }
    size: MapSize
    /** What a link fills Download in with; read once, as the panel opens. */
    preset?: ExportPreset
    onClose: () => void
  }

  let { player, view, look, street, flashes, theme, rect, anchor, size, preset, onClose }: Props = $props()

  /** Share copies a link or an iframe of the selection; Download exports it as a file. */
  type Mode = 'share' | 'download'
  type Kind = 'still' | 'timelapse'

  /** The video codecs this browser encodes, once it has said. */
  let codecs = $state<Codec[]>()
  onMount(async () => {
    codecs = await videoCodecs()
    if (asked) showNotes()
  })

  const FORMATS: Record<Kind, { value: Format; name: string }[]> = $derived({
    still: [
      { value: 'png', name: 'PNG' },
      { value: 'webp', name: 'WebP' },
    ],
    timelapse: [
      { value: 'apng', name: 'APNG' },
      { value: 'gif', name: 'GIF' },
      { value: 'awebp', name: 'WebP' },
      ...(codecs?.length ? [{ value: 'mp4' as const, name: 'MP4' }] : []),
    ],
  })
  /** What a selection is shared or downloaded as: one moment, or a range of time. */
  const KINDS: { value: Kind; name: string }[] = $derived([
    { value: 'still', name: m.export_image() },
    { value: 'timelapse', name: m.archive_timelapse() },
  ])
  const MODES: { value: Mode; name: string }[] = $derived([
    { value: 'share', name: m.export_share() },
    { value: 'download', name: m.archive_download() },
  ])
  const TIMINGS: { value: 'seconds' | 'speed'; name: string }[] = $derived([
    { value: 'seconds', name: m.archive_length() },
    { value: 'speed', name: m.export_speed() },
  ])
  const CODECS: Record<Codec, string> = { avc: 'H.264', hevc: 'H.265', av1: 'AV1' }
  const QUALITIES: { value: VideoQuality; name: string }[] = $derived([
    { value: 'low', name: m.export_quality_low() },
    { value: 'medium', name: m.export_quality_medium() },
    { value: 'high', name: m.export_quality_high() },
    { value: 'very-high', name: m.export_quality_highest() },
  ])
  /** The smallest length in seconds and speed in times real time a timelapse takes. */
  const MIN_AMOUNT = { seconds: 0.1, speed: 1 }
  /** The height kept free under the panel's top, for it with a section or two open: opening one
   * then never moves its heading from under the pointer. */
  const PANEL_HEIGHT = 620
  /** How long a copy button says it copied. */
  const COPIED_MS = 1500
  /** How long the settings stay as they are before their file is measured. */
  const SETTLED_MS = 300

  // Starts on Share, from what the player shows: its moment, the timeline's window, its level;
  // or on Download, from what a link asks for. Both modes share the selection's time, so
  // switching keeps it.
  const shown = untrack(() => view)
  const asked = untrack(() => preset)
  let mode = $state<Mode>(asked ? 'download' : 'share')
  let kind = $state<Kind>(asked?.kind ?? 'still')
  let formats = $state<Record<Kind, Format>>({
    still: 'png',
    timelapse: 'apng',
    ...(asked && { [asked.kind]: asked.format }),
  })
  let at = $state(asked?.at ?? displayedSecond(shown.t))
  let from = $state(asked?.from ?? displayedSecond(shown.window[0]))
  let to = $state(asked?.to ?? displayedSecond(shown.window[1]))
  let timing = $state<'seconds' | 'speed'>(asked?.timing ?? 'seconds')
  let seconds = $state(asked?.seconds ?? 10)
  let speed = $state(asked?.speed ?? 3600)
  let fps = $state(asked?.fps ?? 30)
  let level = $state(asked?.level ?? shownLevel(shown.zoom, devicePixelRatio))
  /** The upscale picked; until then, the format's own. */
  let scale = $state(asked?.scale)
  let timestamp = $state(asked?.timestamp ?? false)
  /** Shares and downloads both take it, and start from what the player does. */
  let flash = $state(asked?.flash ?? untrack(() => flashes))
  let loops = $state(asked?.loops ?? true)
  let tight = $state(asked?.tight ?? false)
  let codecPicked = $state(asked?.codec)
  let quality = $state<VideoQuality>(asked?.quality ?? 'very-high')
  /** Shares and downloads both take it; a download draws it only where it can. */
  let streetMap = $state(asked?.street ?? untrack(() => street))
  /** The open sections; Share and Download keep the same ones open. */
  let opened = $state({ time: true, size: false, encoding: false, overlays: false })
  let progress = $state<{ frame: number; of: number }>()
  let error = $state<string>()
  let cancelling = false

  const format = $derived(formats[kind])
  const codec = $derived(codecPicked ?? codecs?.[0] ?? 'avc')
  const time = $derived<Time>(
    kind === 'still'
      ? { at }
      : { from, to, fps, timing: timing === 'seconds' ? { seconds } : { speed } },
  )
  /** The frame rates the format takes, and the one picked, or the next slower of them. */
  const rates = $derived(
    player.exportPlan({ area: rect, format, level: 0, scale: 1, time: { at: 0 }, timestamp, flash, loops, tight }).fps,
  )
  const chosenFps = $derived(rates.findLast((rate) => rate <= fps) ?? rates[0])
  const base = $derived<ExportSettings>({
    area: rect,
    format,
    level: 0,
    scale: 1,
    time: 'at' in time ? time : { ...time, fps: chosenFps },
    timestamp,
    flash,
    loops,
    tight,
  })
  // What's offered depends on the choices before it: the levels on the area and format, the
  // upscales on the level. A choice no longer offered falls back to the nearest that is.
  // Deriveds run when read, and only Download reads these, so Share never asks the wasm.
  const offered = $derived(player.exportPlan(base))
  const chosenLevel = $derived(
    Math.min(Math.max(level, offered.levels[0].level), offered.levels[offered.levels.length - 1].level),
  )
  const atLevel = $derived(player.exportPlan({ ...base, level: chosenLevel }))
  // A video keeps one colour per 2 × 2 pixels, so at 1× neighbouring pixels blend.
  const chosenScale = $derived(
    Math.min(scale ?? (format === 'mp4' ? 2 : 1), atLevel.scales[atLevel.scales.length - 1]),
  )
  const settings = $derived<ExportSettings>({ ...base, level: chosenLevel, scale: chosenScale })
  const sampleSize = $derived(offered.levels.find((l) => l.level === chosenLevel) ?? offered.levels[0])
  const tooLarge = $derived(Math.max(sampleSize.width, sampleSize.height) > MAX_STREET_MAP)
  const width = $derived(sampleSize.width * chosenScale)
  const streetCredit = $derived(look && !tooLarge ? planCredit(width, true) : undefined)
  const banner = $derived((streetMap && streetCredit) || (kind === 'timelapse' ? planCredit(width, false) : undefined))
  const plan = $derived(player.exportPlan(settings, banner?.height))
  /** MP4 isn't among the formats of a browser that can't make one, though a link can ask for it. */
  const formatName = $derived(FORMATS[kind].find((f) => f.value === format)?.name ?? 'MP4')
  const encodes = $derived(format !== 'mp4' || !!codecs?.includes(codec))
  /** The look of the street map in the file, if it has one. */
  const streets = $derived(streetMap && streetCredit ? look : undefined)
  /** All that decides the file Download makes, as one value to tell files apart by; none while
   * there is no file to make. */
  const file = $derived(
    mode === 'download' && !plan.error && encodes
      ? JSON.stringify([settings, streets, format === 'mp4' && [codec, quality, theme], view.sources])
      : undefined,
  )
  /** The size last measured, in bytes, and the file it is of. */
  let measured = $state.raw<{ file: string; bytes: number }>()
  const bytes = $derived(measured?.file === file ? measured?.bytes : undefined)
  const exporting = $derived(!!progress)
  $effect(() => {
    const measuring = file
    if (!measuring || exporting || bytes !== undefined) return
    const stop = new AbortController()
    const settled = setTimeout(async () => {
      try {
        measured = { file: measuring, bytes: await measure(stop.signal) }
      } catch (reason) {
        // The panel then shows no size. Download says why there is no file.
        if (!stop.signal.aborted) console.warn('The file couldn’t be measured.', reason)
      }
    }, SETTLED_MS)
    return () => {
      clearTimeout(settled)
      stop.abort()
    }
  })

  /** A UTC moment as the panel's summaries write it. */
  const readable = (t: number) => toUtcInput(displayedSecond(t)).replace('T', ' ')
  /** How much of the map's detail a level keeps, along each side. */
  const detailName = (level: number) => (level === 0 ? m.export_detail_full() : `1/${2 ** level}`)

  // What a link asked for that can't be had here, said at the setting itself until the viewer
  // picks something else. Each names the setting its line belongs to.
  const formatNote = $derived(format === 'mp4' && codecs?.length === 0 && m.export_no_mp4())
  const codecNote = $derived(!encodes && !!codecs?.length && m.export_no_codec({ codec: CODECS[codec] }))
  const levelNote = $derived(
    level === asked?.level && level !== chosenLevel && m.export_not_offered({ choice: detailName(level) }),
  )
  const scaleNote = $derived(
    !!scale && scale === asked?.scale && scale !== chosenScale && m.export_not_offered({ choice: `${scale}×` }),
  )
  const fpsNote = $derived(
    fps === asked?.fps && fps !== chosenFps && m.export_not_offered({ choice: m.export_fps({ rate: fps }) }),
  )
  const streetNote = $derived(asked?.street && streetMap && !streetCredit && noStreet())
  const ends = $derived(kind === 'still' ? [at, at] : [Math.min(from, to), Math.max(from, to)])
  const asks = (t: number) => t === asked?.at || t === asked?.from || t === asked?.to
  // A link to before the museum's own recording opens with the older snapshots in, so the
  // timeline then starts where the archive does.
  const earlyNote = $derived(
    asks(ends[0]) && ends[0] < shown.window[0] && m.export_archive_starts({ time: readable(shown.window[0]) }),
  )
  const lateNote = $derived(
    asks(ends[1]) && ends[1] > view.newest && m.export_archive_ends({ time: readable(view.newest) }),
  )
  /** Opens the sections with a line about the link's settings, in place of Time when it has none,
   * so why Download waits is in sight even in the sheet. */
  function showNotes() {
    const size = !!(levelNote || scaleNote)
    const encoding = !!(fpsNote || codecNote)
    const overlays = !!streetNote
    if (size || encoding || overlays) opened = { time: !!(earlyNote || lateNote), size, encoding, overlays }
  }

  /** Why a download can't draw the street map. */
  function noStreet() {
    if (!look) return m.export_no_street()
    return tooLarge ? m.export_street_too_large() : m.export_street_too_small()
  }

  const placement = $derived.by(() => {
    if (size.width < NARROW) return undefined
    const right = anchor.left + anchor.width + GAP
    const before = anchor.left - GAP - PANEL_WIDTH
    const last = size.width - PANEL_WIDTH - GAP
    const beside = right <= last || before < GAP ? right : before
    // The selection can be off the window, as the map moves under it; the panel stays.
    const left = Math.max(GAP, Math.min(beside, last))
    const top = Math.max(TOP_CLEAR, Math.min(anchor.top, size.height - PANEL_HEIGHT - GAP))
    // With more open, or on a short window, the settings scroll rather than run past the map.
    return { left, top, maxHeight: size.height - top - GAP }
  })


  /** What each closed section holds. Share shows only the first and last, and never plans a file. */
  const timeSummary = $derived.by(() => {
    if (kind === 'still') return readable(at)
    const year = new Date(from).getUTCFullYear() === new Date(to).getUTCFullYear() ? undefined : 'numeric'
    const day = (t: number) =>
      new Date(t).toLocaleDateString('en', { month: 'short', day: 'numeric', year, timeZone: 'UTC' })
    const days = day(from) === day(to) ? day(from) : `${day(from)} – ${day(to)}`
    return `${days} · ${timing === 'seconds' ? formatDuration(seconds) : `${number(speed)}×`}`
  })
  const sizeSummary = $derived(
    [detailName(chosenLevel), ...(chosenScale > 1 ? [`${chosenScale}×`] : [])].join(' · '),
  )
  /** The names of the options that are on. */
  const on = (options: [boolean, string][]) => options.filter(([shown]) => shown).map(([, name]) => name)
  const encodingSummary = $derived(
    [
      m.export_fps({ rate: chosenFps }),
      ...(format === 'mp4'
        ? [CODECS[codec], QUALITIES.find((q) => q.value === quality)?.name]
        : on([[loops, m.export_loop()], [format === 'awebp' && tight, m.export_tight()]])),
    ].join(' · '),
  )
  const overlaySummary = $derived(
    on([
      [mode === 'download' && timestamp, m.export_timestamp()],
      [kind === 'timelapse' && flash, m.export_flash()],
      [streetMap && (mode === 'share' || !!streetCredit), m.export_street_map()],
    ]).join(' · ') || m.export_no_overlays(),
  )

  /** Takes a length or speed typed in once it's a usable one; otherwise the field shows the
   * last usable one again, so a link or file never gets an empty or zero pace. */
  function commitAmount(input: HTMLInputElement) {
    const amount = input.valueAsNumber
    if (Number.isFinite(amount) && amount >= MIN_AMOUNT[timing]) {
      if (timing === 'seconds') seconds = amount
      else speed = amount
    } else {
      input.value = String(timing === 'seconds' ? seconds : speed)
    }
  }

  /** Play the selected seconds forward, even when the fields are reversed. */
  const span = $derived.by<Span | undefined>(() => {
    if ('at' in time || time.from === time.to) return undefined
    const [start, end] = [Math.min(time.from, time.to), Math.max(time.from, time.to)]
    const duration = 'seconds' in time.timing ? time.timing.seconds * 1000 : (end - start) / time.timing.speed
    return { start, end, speed: loopSpeed(end - start, duration) }
  })
  /** The link to the selection: its span, or the image's moment. */
  const linkQuery = $derived.by(() => {
    const place = framingRect(rect, CARD_SIZE)
    const drawn = { street: streetMap, theme, flash: !!span && flash }
    return span ? formatSpan(place, span, drawn) : formatMoment(place, 'at' in time ? time.at : time.from, drawn)
  })
  /** The embed of the selection: its span, or the day up to the image's moment. */
  const embedQuery = $derived(
    formatSpan(framingRect(rect, EMBED_MAP), span ?? dayBefore('at' in time ? time.at : time.from), {
      street: streetMap,
      flash: !!span && flash,
    }),
  )
  let copied = $state<'link' | 'iframe'>()
  let copiedTimer: ReturnType<typeof setTimeout> | undefined

  async function copy(what: 'link' | 'iframe') {
    error = undefined
    const text =
      what === 'link' ? `${location.origin}/?${linkQuery}` : embedCode(`${location.origin}/embed?${embedQuery}`)
    try {
      await navigator.clipboard.writeText(text)
    } catch (reason) {
      error = m.export_copy_failed({ what, reason: reason instanceof Error ? reason.message : String(reason) })
      return
    }
    if (what === 'link') warmPreview(linkQuery)
    copied = what
    clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => (copied = undefined), COPIED_MS)
  }

  /** The street map last drawn, which measuring and Download share. */
  let drawn: { of: string; map: ReturnType<typeof renderStreetMap> } | undefined
  function drawStreets(...asked: Parameters<typeof renderStreetMap>) {
    const of = JSON.stringify(asked)
    if (drawn?.of !== of) {
      const map = renderStreetMap(...asked)
      drawn = { of, map }
      // One that failed is drawn again the next time.
      map.catch(() => {
        if (drawn?.map === map) drawn = undefined
      })
    }
    return drawn.map
  }

  /** Resolves to about how many bytes Download's file takes. */
  async function measure(signal: AbortSignal): Promise<number> {
    const { width, height, samples } = plan
    // A worker takes no reactive state.
    const asked = $state.snapshot(settings)
    const credit = banner?.draw()
    // A worker has no page to resolve the timelapses' paths against.
    const sources = view.sources.map((source) => new URL(source, location.href).href)
    const video = asked.format === 'mp4' ? { width, height, background: BACKGROUNDS[theme], codec, quality, fps: chosenFps } : undefined
    const basemap = streets && (await drawStreets(samples, asked.level, streets))
    return measureFile({ settings: asked, sources, basemap, credit, video }, signal)
  }

  async function run() {
    error = undefined
    cancelling = false
    progress = { frame: 0, of: plan.frames }
    // The export as asked for: the selection can still move while it gets ready.
    const { width, height, samples } = plan
    const asked = settings
    const name = fileName(rect, time, format)
    const under = streets
    const background = BACKGROUNDS[theme]
    let mp4: Mp4 | undefined
    try {
      const credit = banner?.draw()
      if (asked.format === 'mp4') {
        if (!(await encodesMp4(codec, width, height))) throw new Error(m.export_video_too_large())
        mp4 = await createMp4(width, height, background, { codec, quality }, player.cancelExport)
      }
      const basemap = under && (await drawStreets(samples, asked.level, under))
      // Cancelled while getting ready, before the player had an export to stop.
      if (cancelling) return
      const exported = player.exportArea(
        asked,
        basemap,
        credit?.rgba,
        credit?.width ?? 0,
        (frame, of) => {
          progress = { frame, of }
        },
        mp4?.add,
        mp4?.ready,
      )
      // A frame that failed to encode cancels the export, so it knows better why.
      const written = await exported.catch((reason) => Promise.reject(mp4?.failure() ?? reason))
      const file = mp4 ? await mp4.finish() : written
      if (cancelling) return
      save(file, name, FILES[asked.format].type)
      mp4 = undefined
    } catch (reason) {
      if (!cancelling) error = reason instanceof Error ? reason.message : String(reason)
    } finally {
      void mp4?.cancel()
      progress = undefined
    }
  }

  function cancel() {
    cancelling = true
    player.cancelExport()
  }

  function save(file: Uint8Array, name: string, type: string) {
    const anchor = document.createElement('a')
    anchor.href = URL.createObjectURL(new Blob([file as Uint8Array<ArrayBuffer>], { type }))
    anchor.download = name
    anchor.click()
    URL.revokeObjectURL(anchor.href)
  }

  onDestroy(() => {
    if (progress) cancel()
    clearTimeout(copiedTimer)
  })

  const number = (n: number) => n.toLocaleString('en')

  const fields: Record<string, HTMLInputElement> = {}
  /** Sets a time field to the moment at the playhead. Writes the field as well: one cleared by
   * hand still holds its last time, which may be that same moment, so the state alone wouldn't
   * fill it again. */
  function setToPlayhead(id: string, set: (t: number) => void) {
    const t = displayedSecond(view.t)
    set(t)
    fields[id].value = toUtcInput(t)
  }
</script>

{#snippet note(text: string | false | undefined)}
  {#if text}<p class="error" role="alert">{text}</p>{/if}
{/snippet}

{#snippet timeField(id: string, label: string, value: number, set: (t: number) => void)}
  <label for={id}>{label}</label>
  <span class="when">
    <input
      {id}
      bind:this={fields[id]}
      class="caelestis-field"
      type="datetime-local"
      step="1"
      value={toUtcInput(value)}
      onchange={(event) => {
        const t = fromUtcInput(event.currentTarget.value)
        if (Number.isFinite(t)) set(t)
      }}
    />
    <button
      class="secondary now caelestis-bevel"
      aria-label={m.export_now_for({ label })}
      title={m.export_now_title()}
      onclick={() => setToPlayhead(id, set)}>{m.export_now()}</button
    >
  </span>
{/snippet}

{#snippet timeSettings()}
  <fieldset class="settings" disabled={!!progress}>
    {#if kind === 'still'}
      {@render timeField('export-at', m.export_time_utc(), at, (t) => (at = t))}
    {:else}
      {@render timeField('export-from', m.export_from_utc(), from, (t) => (from = t))}
      {@render timeField('export-to', m.export_to_utc(), to, (t) => (to = t))}
      <span class="label" id="export-timing">{m.export_timing()}</span>
      <Segments options={TIMINGS} value={timing} labelledby="export-timing" onChange={(picked) => (timing = picked)} />
      <label for="export-amount">{timing === 'seconds' ? m.archive_length() : m.export_speed()}</label>
      <span class="amount">
        <input
          id="export-amount"
          class="caelestis-field"
          type="number"
          min={MIN_AMOUNT[timing]}
          step="any"
          value={timing === 'seconds' ? seconds : speed}
          onchange={(event) => commitAmount(event.currentTarget)}
        />{timing === 'seconds' ? m.export_seconds() : m.export_real_time()}
      </span>
    {/if}
    {@render note(earlyNote)}
    {@render note(lateNote)}
  </fieldset>
{/snippet}

<!-- A link or iframe shows the street map wherever it opens; a download draws it only where this
     browser can. -->
{#snippet streetSwitch()}
  {#if mode === 'share' || look || streetNote}
    {@const fits = mode === 'share' || !!streetCredit}
    <label
      class="switch"
      title={fits ? undefined : noStreet()}
    >
      <span>{m.export_street_map()}</span>
      <Switch
        checked={fits && streetMap}
        disabled={!fits}
        onchange={(event) => (streetMap = event.currentTarget.checked)}
      />
    </label>
    {@render note(!fits && streetNote)}
  {/if}
{/snippet}

<section
  class="panel caelestis-panel-surface"
  class:sheet={!placement}
  aria-label={m.archive_share_or_download()}
  style:left={placement && `${placement.left}px`}
  style:top={placement && `${placement.top}px`}
  style:max-height={placement && `${placement.maxHeight}px`}
>
  <header>
    <div class="mode">
      <Segments
        options={MODES}
        value={mode}
        label={m.archive_share_or_download()}
        disabled={!!progress}
        onChange={(picked) => {
          mode = picked
          error = undefined
        }}
      />
    </div>
    <button class="close caelestis-bevel" aria-label={m.common_close()} title={m.export_close_title()} onclick={onClose}>
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
      </svg>
    </button>
  </header>

  <fieldset class="group" disabled={!!progress}>
    <Segments
      options={KINDS}
      value={kind}
      label={m.export_kind()}
      onChange={(picked) => (kind = picked)}
    />
    {#if mode === 'download'}
      <Segments options={FORMATS[kind]} value={format} label={m.export_format()} onChange={(picked) => (formats[kind] = picked)} />
      {@render note(formatNote)}
    {/if}
  </fieldset>

  <div class="scroll">
    <Section title={m.export_time()} summary={timeSummary} bind:open={opened.time}>
      <div class="body">{@render timeSettings()}</div>
    </Section>
    {#if mode === 'download'}
      <Section title={m.export_size()} summary={sizeSummary} bind:open={opened.size}>
        <fieldset class="body settings" disabled={!!progress}>
          <HintedLabel
            for="export-level"
            label={m.export_detail()}
            hint={chosenLevel === 0
              ? m.export_detail_full_hint()
              : m.export_detail_hint({ side: number(2 ** chosenLevel) })}
          />
          <select id="export-level" aria-describedby="export-level-hint" class="caelestis-field" value={chosenLevel} onchange={(event) => (level = Number(event.currentTarget.value))}>
            {#each offered.levels as option (option.level)}
              <option value={option.level}>{detailName(option.level)} · {number(option.width)} × {number(option.height)}</option>
            {/each}
          </select>
          {@render note(levelNote)}
          <HintedLabel for="export-scale" label={m.export_enlarge()} hint={m.export_enlarge_hint()} />
          <select id="export-scale" aria-describedby="export-scale-hint" class="caelestis-field" value={chosenScale} onchange={(event) => (scale = Number(event.currentTarget.value))}>
            {#each atLevel.scales as option (option)}
              <option value={option}>
                {option === 1 ? m.export_enlarge_none() : `${option}×`} · {number(sampleSize.width * option)} × {number(sampleSize.height * option)}
              </option>
            {/each}
          </select>
          {@render note(scaleNote)}
        </fieldset>
      </Section>
      {#if kind === 'timelapse'}
        <Section title={m.export_encoding()} summary={encodingSummary} bind:open={opened.encoding}>
          <fieldset class="body" disabled={!!progress}>
            <div class="settings">
              <label for="export-fps">{m.export_frame_rate()}</label>
              <select id="export-fps" class="caelestis-field" value={chosenFps} onchange={(event) => (fps = Number(event.currentTarget.value))}>
                {#each rates as rate (rate)}<option value={rate}>{m.export_fps({ rate })}</option>{/each}
              </select>
              {@render note(fpsNote)}
              {#if format === 'mp4'}
                {#if codecs && (codecs.length > 1 || codecNote)}
                  <span class="label" id="export-codec">{m.export_codec()}</span>
                  <Segments
                    options={codecs.map((value) => ({ value, name: CODECS[value] }))}
                    value={codec}
                    labelledby="export-codec"
                    onChange={(picked) => (codecPicked = picked)}
                  />
                  {@render note(codecNote)}
                {/if}
                <label for="export-quality">{m.export_quality()}</label>
                <select id="export-quality" class="caelestis-field" bind:value={quality}>
                  {#each QUALITIES as option (option.value)}<option value={option.value}>{option.name}</option>{/each}
                </select>
              {/if}
            </div>
            {#if format !== 'mp4'}
              <label class="switch">
                <span>{m.export_loop()}</span>
                <Switch bind:checked={loops} />
              </label>
            {/if}
            {#if format === 'awebp'}
              <label class="switch">
                <span>{m.export_tight()}</span>
                <Switch bind:checked={tight} />
              </label>
            {/if}
          </fieldset>
        </Section>
      {/if}
    {/if}
    <Section title={m.export_overlays()} summary={overlaySummary} bind:open={opened.overlays}>
      <fieldset class="body" disabled={!!progress}>
        {#if mode === 'download'}
          <label class="switch">
            <span>{m.export_timestamp()}</span>
            <Switch bind:checked={timestamp} />
          </label>
        {/if}
        {#if kind === 'timelapse'}
          <label class="switch">
            <span>{m.export_flash()}</span>
            <Switch bind:checked={flash} />
          </label>
        {/if}
        {@render streetSwitch()}
      </fieldset>
    </Section>
  </div>

  {#if mode === 'share'}
    <footer class="group">
      {#if span}
        <p class="label">{m.export_plays_for({ duration: formatDuration((span.end - span.start) / span.speed) })}</p>
      {/if}
      {#if error}<p class="error" role="alert">{error}</p>{/if}
      <div class="copies" aria-live="polite">
        <button class="primary caelestis-bevel" onclick={() => copy('link')}>
          {copied === 'link' ? m.export_link_copied() : m.export_copy_link()}
        </button>
        <button class="secondary caelestis-bevel" onclick={() => copy('iframe')}>
          {copied === 'iframe' ? m.export_iframe_copied() : m.export_copy_iframe()}
        </button>
      </div>
    </footer>
  {:else}
    <footer class="group">
      {#if progress}
        <progress value={progress.frame} max={progress.of}></progress>
        <div class="actions">
          <span class="label" aria-live="polite">
            {progress.frame === 0
              ? m.common_loading()
              : m.export_frame_of({ frame: number(progress.frame), of: number(progress.of) })}
          </span>
          <button class="secondary caelestis-bevel" onclick={cancel}>{m.common_cancel()}</button>
        </div>
      {:else}
        <p class="label">
          {#if kind === 'timelapse'}
            {m.export_plays({ duration: formatDuration(plan.seconds) })} · {m.export_frames({ count: number(plan.frames) })}<br />
          {/if}
          {number(plan.width)} × {number(plan.height)} px{#if bytes !== undefined}&nbsp;· {formatBytes(bytes)}{/if}
        </p>
        {#if error || plan.error}<p class="error" role="alert">{error ?? plan.error}</p>{/if}
        <button class="primary caelestis-bevel" disabled={!!plan.error || !encodes} onclick={run}>{m.export_download({ format: formatName })}</button>
      {/if}
    </footer>
  {/if}
</section>

<style>
  .panel {
    position: fixed;
    z-index: 2;
    box-sizing: border-box;
    width: 296px;
    color: var(--text);
    font: var(--size) / 1.4 var(--font);
    display: flex;
    flex-direction: column;
  }
  .panel > * {
    flex: none;
  }
  /* The settings scroll between the panel's choices and its result, so what a setting changes,
     and Download, stay in sight. */
  .scroll {
    flex: 0 1 auto;
    min-height: 0;
    overflow-y: auto;
    scrollbar-width: thin;
  }
  /* Too short to pin them, as on a phone held sideways: the whole panel scrolls. */
  @media (max-height: 640px) {
    .panel {
      display: block;
      overflow-y: auto;
      scrollbar-width: thin;
    }
    .scroll {
      overflow: visible;
    }
  }
  /* Pixel draws the panel as Wplace's (caelestis-panel-surface), its fields and buttons as
     Wplace's (caelestis-field, caelestis-bevel); classic keeps its own chrome here. */
  :global([data-caelestis-style='classic']) .panel {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-glass);
  }
  /* On a phone: along the bottom, above the control bar. */
  .sheet {
    left: 12px;
    right: 12px;
    bottom: calc(var(--bar) + 12px);
    width: auto;
    max-height: min(60vh, calc(100vh - var(--bar) - 24px));
  }
  header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 12px 8px 12px 12px;
  }
  /* Share or Download heads the panel, so it reads at the panel's size. */
  .mode {
    flex: 1;
  }
  .mode :global(button) {
    font-size: var(--size);
    font-weight: 500;
  }
  .close {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    padding: 0;
    color: var(--text);
    cursor: pointer;
    --caelestis-bevel-size: 28px;
  }
  :global([data-caelestis-style='classic']) .close {
    border: 0;
    border-radius: 6px;
    background: none;
    color: var(--muted);
  }
  :global([data-caelestis-style='classic']) .close:hover {
    background: var(--hover);
    color: var(--text);
  }
  /* Groups divide with a rule, not boxes: the panel is the one surface. */
  .group {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 0;
    padding: 12px;
    border: 0;
    border-top: 1px solid var(--border);
    min-width: 0;
  }
  fieldset {
    margin: 0;
    padding: 0;
    border: 0;
    min-width: 0;
  }
  /* A section's settings, under its heading. */
  .body {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 4px 12px 12px;
  }
  .settings {
    display: grid;
    grid-template-columns: auto 1fr;
    align-items: center;
    gap: 8px 12px;
  }
  .settings > label,
  .label {
    color: var(--muted);
    font-size: var(--size-small);
  }
  .label {
    margin: 0;
  }
  .caelestis-field {
    box-sizing: border-box;
    min-width: 0;
    height: 30px;
    padding: 0 8px;
    color: var(--text);
    font: var(--size) var(--font);
  }
  :global([data-caelestis-style='classic']) .caelestis-field {
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--raised);
    font: 13px var(--font);
  }
  input[type='number'] {
    width: 72px;
  }
  /* A time field takes the panel's width under its label, so its whole date and time shows
   * beside its Now button. */
  .settings > label:has(+ .when),
  .when {
    grid-column: 1 / -1;
  }
  /* Nearer its own field than the one above. */
  .settings > label:has(+ .when) {
    margin-bottom: -4px;
  }
  .when {
    display: flex;
    gap: 6px;
  }
  .when input {
    flex: 1;
  }
  .amount {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--muted);
    font-size: var(--size-small);
  }
  .switch {
    display: flex;
    align-items: center;
    justify-content: space-between;
    cursor: pointer;
  }
  .error {
    margin: 0;
    color: var(--text);
    font-size: var(--size-small);
  }
  /* Two equal halves, so neither shifts as its label changes. */
  .copies {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  /* A setting's line spans its label and field. */
  .settings > .error {
    grid-column: 1 / -1;
  }
  progress {
    width: 100%;
    height: 4px;
    appearance: none;
    border: 0;
    border-radius: 2px;
    background: var(--raised);
  }
  progress::-webkit-progress-bar {
    border-radius: 2px;
    background: var(--raised);
  }
  progress::-webkit-progress-value {
    border-radius: 2px;
    background: var(--accent);
  }
  progress::-moz-progress-bar {
    border-radius: 2px;
    background: var(--accent);
  }
  /* Wplace's progress: an ink-framed well filling in blue (--accent in pixel). */
  :global([data-caelestis-style='pixel']) progress {
    box-sizing: border-box;
    height: 10px;
    border: 2px solid var(--caelestis-pixel-ink);
    border-radius: 0;
    background: var(--caelestis-pixel-well-shade);
  }
  :global([data-caelestis-style='pixel']) progress::-webkit-progress-bar {
    border-radius: 0;
    background: var(--caelestis-pixel-well-shade);
  }
  :global([data-caelestis-style='pixel']) progress::-webkit-progress-value {
    border-radius: 0;
  }
  :global([data-caelestis-style='pixel']) progress::-moz-progress-bar {
    border-radius: 0;
  }
  button.primary,
  button.secondary {
    height: 32px;
    padding: 0 14px;
    color: var(--text);
    font: 500 var(--size) var(--font);
    cursor: pointer;
    --caelestis-bevel-size: 32px;
  }
  /* Pixel's primary button is Wplace's blue one. */
  button.primary {
    --caelestis-pixel-button: var(--caelestis-primary);
    --caelestis-pixel-button-light: var(--caelestis-pixel-primary-light);
    --caelestis-pixel-button-shade: var(--caelestis-pixel-primary-shade);
    color: var(--caelestis-primary-content);
  }
  :global([data-caelestis-style='classic']) :is(button.primary, button.secondary) {
    border-radius: 6px;
  }
  :global([data-caelestis-style='classic']) button.primary {
    border: 0;
    background: var(--accent);
    color: var(--background);
  }
  :global([data-caelestis-style='classic']) button.primary:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
  :global([data-caelestis-style='classic']) button.secondary {
    border: 1px solid var(--border);
    background: var(--raised);
  }
  :global([data-caelestis-style='classic']) button.secondary:hover {
    background: var(--hover);
  }
  /* As tall as the field beside it. */
  button.now {
    height: 30px;
    padding: 0 10px;
    font-size: var(--size-small);
    --caelestis-bevel-size: 30px;
  }
  :global([data-caelestis-style='classic']) button.now {
    font-size: 13px;
  }
  button:focus-visible,
  input:focus-visible,
  select:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  fieldset:disabled {
    opacity: 0.6;
  }
</style>
