<script lang="ts">
  import { onDestroy, untrack } from 'svelte'
  import {
    BASEMAP_CREDIT_TEXT,
    creditImage,
    type Look,
    MAX_STREET_MAP,
    renderStreetMap,
  } from './basemap.ts'
  import {
    type ExportSettings,
    type Format,
    fileName,
    formatBytes,
    framingRect,
    fromUtcInput,
    type MapSize,
    type Rect,
    shownLevel,
    type Time,
    toUtcInput,
  } from './export.ts'
  import { dayBefore, EMBED_MAP, embedCode } from './embed.ts'
  import { placeQuery } from './geo.ts'
  import { formatSpan, formatTime, loopSpeed, type Span } from './permalink.ts'
  import { CARD_SIZE, warmPreview } from './preview.ts'
  import type { Credit, Player, View } from './player.ts'

  type Props = {
    player: Player
    view: View
    /** The street map under an export is drawn in this look's style. */
    look: Look | undefined
    /** The archive someone else collected, and the span of the timeline it plays, while it's
     * shown: an export of any moment in that span credits it. */
    archived: { span: [number, number]; credit: Credit } | undefined
    /** The selection, in canvas pixels, and where it lies on screen. */
    rect: Rect
    anchor: { left: number; top: number; width: number; height: number }
    size: MapSize
    onClose: () => void
  }

  let { player, view, look, archived, rect, anchor, size, onClose }: Props = $props()

  /** Share copies a link or an iframe of the selection; Download exports it as a file. */
  type Mode = 'share' | 'download'
  type Kind = 'still' | 'animation'

  const FORMATS: Record<Kind, { value: Format; name: string }[]> = {
    still: [
      { value: 'png', name: 'PNG' },
      { value: 'webp', name: 'WebP' },
    ],
    animation: [
      { value: 'apng', name: 'APNG' },
      { value: 'gif', name: 'GIF' },
    ],
  }
  /** What a selection shows, named for sharing it or for the file it downloads as. */
  const KINDS: Record<Mode, { value: Kind; name: string }[]> = {
    share: [
      { value: 'still', name: 'Moment' },
      { value: 'animation', name: 'Replay' },
    ],
    download: [
      { value: 'still', name: 'Image' },
      { value: 'animation', name: 'Animation' },
    ],
  }
  /** The smallest length in seconds and speed in times real time an animation takes. */
  const MIN_AMOUNT = { seconds: 0.1, speed: 1 }
  const MIME: Record<Format, string> = { png: 'image/png', webp: 'image/webp', apng: 'image/apng', gif: 'image/gif' }
  const PANEL_WIDTH = 296
  const GAP = 12
  /** Below this map width the panel is a sheet along the bottom rather than beside the
   * selection. */
  const NARROW = 640
  /** The panel keeps clear of the search field above it. */
  const TOP_CLEAR = 64
  /** How long a copy button says it copied. */
  const COPIED_MS = 1500
  const MINUTE_MS = 60_000
  const HOUR_MS = 60 * MINUTE_MS

  // Starts on Share, from what the player shows: its moment, the timeline's window, its level.
  // Both modes share the selection's time, so switching keeps it.
  const shown = untrack(() => view)
  let mode = $state<Mode>('share')
  let kind = $state<Kind>('still')
  let formats = $state({ still: 'png' as Format, animation: 'apng' as Format })
  let at = $state(shown.t)
  let from = $state(shown.window[0])
  let to = $state(shown.window[1])
  let timing = $state<'seconds' | 'speed'>('seconds')
  let seconds = $state(10)
  let speed = $state(3600)
  let fps = $state(30)
  let level = $state(shownLevel(shown.zoom, devicePixelRatio))
  let scale = $state(1)
  let timestamp = $state(false)
  let streetMap = $state(false)
  let progress = $state<{ frame: number; of: number }>()
  let error = $state<string>()
  let cancelling = false
  let height = $state(0)

  const format = $derived(formats[kind])
  // The playhead stops between milliseconds after a scrub, and the player only plans whole ones.
  const time = $derived<Time>(
    kind === 'still'
      ? { at: Math.round(at) }
      : { from: Math.round(from), to: Math.round(to), fps, timing: timing === 'seconds' ? { seconds } : { speed } },
  )
  /** The archive this export shows moments of, to credit. */
  const archive = $derived.by(() => {
    if (!archived) return undefined
    const [first, last] = 'at' in time ? [time.at, time.at] : [Math.min(time.from, time.to), Math.max(time.from, time.to)]
    const [from, to] = archived.span
    return first < to && last >= from ? archived.credit : undefined
  })
  const base = $derived<ExportSettings>({ area: rect, format, level: 0, scale: 1, time, timestamp })
  // What's offered depends on the choices before it: the levels on the area and format, the
  // upscales on the level. A choice no longer offered falls back to the nearest that is.
  // Deriveds run when read, and only Download reads these, so Share never asks the wasm.
  const offered = $derived(player.exportPlan(base))
  const chosenLevel = $derived(
    Math.min(Math.max(level, offered.levels[0].level), offered.levels[offered.levels.length - 1].level),
  )
  const atLevel = $derived(player.exportPlan({ ...base, level: chosenLevel }))
  const chosenScale = $derived(Math.min(scale, atLevel.scales[atLevel.scales.length - 1]))
  const settings = $derived<ExportSettings>({ ...base, level: chosenLevel, scale: chosenScale })
  const plan = $derived(player.exportPlan(settings))
  const sampleSize = $derived(offered.levels.find((l) => l.level === chosenLevel) ?? offered.levels[0])
  const streetMapFits = $derived(Math.max(sampleSize.width, sampleSize.height) <= MAX_STREET_MAP)
  const formatName = $derived(FORMATS[kind].find((f) => f.value === format)?.name ?? '')

  const placement = $derived.by(() => {
    if (size.width < NARROW) return undefined
    const right = anchor.left + anchor.width + GAP
    const left =
      right + PANEL_WIDTH + GAP <= size.width
        ? right
        : anchor.left - GAP - PANEL_WIDTH >= GAP
          ? anchor.left - GAP - PANEL_WIDTH
          : size.width - PANEL_WIDTH - GAP
    const top = Math.max(TOP_CLEAR, Math.min(anchor.top, size.height - height - GAP))
    // On a short window the panel scrolls rather than running past the map.
    return { left, top, maxHeight: size.height - TOP_CLEAR - GAP }
  })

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

  /** The animation's range as a span to play, at its pace: forward, however it's set. A span of
   * an hour or more rounds its ends to the minute, so a range taken off the timeline links as
   * `span=5d`, not to the second; a shorter one keeps its seconds, which a minute would visibly
   * change. */
  const span = $derived.by<Span | undefined>(() => {
    if ('at' in time || time.from === time.to) return undefined
    const [from, to] = [Math.min(time.from, time.to), Math.max(time.from, time.to)]
    const minute = (ms: number) => Math.round(ms / MINUTE_MS) * MINUTE_MS
    const [start, end] = to - from >= HOUR_MS ? [minute(from), minute(to)] : [from, to]
    const duration = 'seconds' in time.timing ? time.timing.seconds * 1000 : (end - start) / time.timing.speed
    return { start, end, speed: loopSpeed(end - start, duration) }
  })
  /** The link to the selection: its span, or the image's moment. */
  const linkQuery = $derived.by(() => {
    const place = framingRect(rect, CARD_SIZE)
    return span ? formatSpan(place, span) : `${placeQuery(place)}&t=${formatTime('at' in time ? time.at : time.from)}`
  })
  /** The embed of the selection: its span, or the day up to the image's moment. */
  const embedQuery = $derived(
    formatSpan(framingRect(rect, EMBED_MAP), span ?? dayBefore('at' in time ? time.at : time.from)),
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
      error = `Couldn't copy the ${what}: ${reason instanceof Error ? reason.message : reason}`
      return
    }
    if (what === 'link') warmPreview(linkQuery)
    copied = what
    clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => (copied = undefined), COPIED_MS)
  }

  async function run() {
    error = undefined
    cancelling = false
    progress = { frame: 0, of: plan.frames }
    try {
      const credits = [
        ...(archive ? [`Snapshots: ${archive.name} by ${archive.maintainer}`] : []),
        ...(streetMap ? [BASEMAP_CREDIT_TEXT] : []),
      ]
      const credit = credits.length ? creditImage(credits, plan.width) : undefined
      const basemap = streetMap && look ? await renderStreetMap(plan.samples, chosenLevel, look) : undefined
      const file = await player.exportArea(settings, basemap, credit?.rgba, credit?.width ?? 0, (frame, of) => {
        progress = { frame, of }
      })
      save(file, fileName(rect, time, format), MIME[format])
    } catch (reason) {
      if (!cancelling) error = reason instanceof Error ? reason.message : String(reason)
    } finally {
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
    set(view.t)
    fields[id].value = toUtcInput(view.t)
  }
</script>

{#snippet timeField(id: string, label: string, value: number, set: (t: number) => void)}
  <label for={id}>{label}</label>
  <span class="when">
    <input
      {id}
      bind:this={fields[id]}
      type="datetime-local"
      value={toUtcInput(value)}
      onchange={(event) => {
        const t = fromUtcInput(event.currentTarget.value)
        if (Number.isFinite(t)) set(t)
      }}
    />
    <button
      class="secondary now"
      aria-label="Now for {label}"
      title="Set to the time at the playhead"
      onclick={() => setToPlayhead(id, set)}>Now</button
    >
  </span>
{/snippet}

<section
  class="panel"
  class:sheet={!placement}
  aria-label="Share or download"
  bind:clientHeight={height}
  style:left={placement && `${placement.left}px`}
  style:top={placement && `${placement.top}px`}
  style:max-height={placement && `${placement.maxHeight}px`}
>
  <header>
    <div class="segments mode" role="radiogroup" aria-label="Share or download">
      <label>
        <input type="radio" name="export-mode" bind:group={mode} value="share" disabled={!!progress} onchange={() => (error = undefined)} />Share
      </label>
      <label>
        <input type="radio" name="export-mode" bind:group={mode} value="download" disabled={!!progress} onchange={() => (error = undefined)} />Download
      </label>
    </div>
    <button class="close" aria-label="Close" title="Close (Esc)" onclick={onClose}>
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
      </svg>
    </button>
  </header>

  <fieldset class="group" disabled={!!progress}>
    <div class="segments" role="radiogroup" aria-label={mode === 'share' ? 'What to share' : 'Kind'}>
      {#each KINDS[mode] as option (option.value)}
        <label><input type="radio" name="export-kind" bind:group={kind} value={option.value} />{option.name}</label>
      {/each}
    </div>
    {#if mode === 'download'}
      <div class="segments" role="radiogroup" aria-label="Format">
        {#each FORMATS[kind] as option (option.value)}
          <label><input type="radio" name="export-format" bind:group={formats[kind]} value={option.value} />{option.name}</label>
        {/each}
      </div>
    {/if}
  </fieldset>

  <fieldset class="group settings" disabled={!!progress}>
    {#if kind === 'still'}
      {@render timeField('export-at', 'Time (UTC)', at, (t) => (at = t))}
    {:else}
      {@render timeField('export-from', 'From (UTC)', from, (t) => (from = t))}
      {@render timeField('export-to', 'To (UTC)', to, (t) => (to = t))}
      <span class="label" id="export-timing">Timing</span>
      <div class="segments" role="radiogroup" aria-labelledby="export-timing">
        <label><input type="radio" name="export-timing" bind:group={timing} value="seconds" />Length</label>
        <label><input type="radio" name="export-timing" bind:group={timing} value="speed" />Speed</label>
      </div>
      <label for="export-amount">{timing === 'seconds' ? 'Length' : 'Speed'}</label>
      <span class="amount">
        <input
          id="export-amount"
          type="number"
          min={MIN_AMOUNT[timing]}
          step="any"
          value={timing === 'seconds' ? seconds : speed}
          onchange={(event) => commitAmount(event.currentTarget)}
        />{timing === 'seconds' ? 'seconds' : '× real time'}
      </span>
      {#if mode === 'download'}
        <label for="export-fps">Frame rate</label>
        <select id="export-fps" bind:value={fps}>
          {#each plan.fps as rate (rate)}<option value={rate}>{rate} fps</option>{/each}
        </select>
      {/if}
    {/if}
  </fieldset>

  {#if mode === 'share'}
    <footer class="group">
      {#if error}<p class="error" role="alert">{error}</p>{/if}
      <div class="copies" aria-live="polite">
        <button class="primary" onclick={() => copy('link')}>{copied === 'link' ? 'Link copied' : 'Copy link'}</button>
        <button class="secondary" onclick={() => copy('iframe')}>
          {copied === 'iframe' ? 'Iframe copied' : 'Copy iframe'}
        </button>
      </div>
    </footer>
  {:else}
    <fieldset class="group settings" disabled={!!progress}>
      <label for="export-level">Resolution</label>
      <select id="export-level" value={chosenLevel} onchange={(event) => (level = Number(event.currentTarget.value))}>
        {#each offered.levels as option (option.level)}
          <option value={option.level}>1:{2 ** option.level} · {number(option.width)} × {number(option.height)}</option>
        {/each}
      </select>
      <label for="export-scale">Scale</label>
      <select id="export-scale" value={chosenScale} onchange={(event) => (scale = Number(event.currentTarget.value))}>
        {#each atLevel.scales as option (option)}<option value={option}>{option}×</option>{/each}
      </select>
    </fieldset>

    <fieldset class="group" disabled={!!progress}>
      <label class="switch">
        <span>Timestamp</span>
        <input type="checkbox" role="switch" bind:checked={timestamp} />
      </label>
      {#if look}
        <label class="switch" title={streetMapFits ? undefined : 'Too large to draw the street map under'}>
          <span>Street map</span>
          <input type="checkbox" role="switch" bind:checked={streetMap} disabled={!streetMapFits} />
        </label>
      {/if}
    </fieldset>

    <footer class="group">
      {#if progress}
        <progress value={progress.frame} max={progress.of}></progress>
        <div class="actions">
          <span class="label" aria-live="polite">
            {progress.frame === 0 ? 'Loading…' : `Frame ${number(progress.frame)} of ${number(progress.of)}`}
          </span>
          <button class="secondary" onclick={cancel}>Cancel</button>
        </div>
      {:else}
        <p class="label">
          {number(plan.width)} × {number(plan.height)} px
          {#if kind === 'animation'}· {number(plan.frames)} frames{/if}
          · {formatBytes(plan.bytes)}
        </p>
        {#if error || plan.error}<p class="error" role="alert">{error ?? plan.error}</p>{/if}
        <button class="primary" disabled={!!plan.error} onclick={run}>Download {formatName}</button>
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
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-glass);
    color: var(--text);
    font: 14px/1.4 system-ui, sans-serif;
    overflow-y: auto;
    scrollbar-width: thin;
  }
  /* On a phone: along the bottom, above the control bar. */
  .sheet {
    left: 12px;
    right: 12px;
    bottom: calc(var(--bar) + 12px);
    width: auto;
    max-height: 60vh;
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
  .segments.mode label {
    font-size: 14px;
    font-weight: 500;
  }
  .close {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: 0;
    border-radius: 6px;
    background: none;
    color: var(--muted);
    cursor: pointer;
  }
  .close:hover {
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
  .settings {
    display: grid;
    grid-template-columns: auto 1fr;
    align-items: center;
    gap: 8px 12px;
  }
  .settings > label,
  .label {
    color: var(--muted);
    font-size: 12px;
  }
  .label {
    margin: 0;
  }
  input[type='datetime-local'],
  input[type='number'],
  select {
    box-sizing: border-box;
    min-width: 0;
    height: 30px;
    padding: 0 8px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--raised);
    color: var(--text);
    font: 13px system-ui, sans-serif;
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
    font-size: 12px;
  }
  /* Segmented controls: native radios, styled as one track with the picked segment raised. */
  .segments {
    display: flex;
    padding: 2px;
    border-radius: 6px;
    background: var(--raised);
  }
  .segments label {
    position: relative;
    flex: 1;
    padding: 4px 8px;
    border-radius: 4px;
    color: var(--muted);
    font-size: 13px;
    text-align: center;
    cursor: pointer;
  }
  .segments label:hover {
    color: var(--text);
  }
  .segments label:has(:checked) {
    background: var(--selected);
    color: var(--text);
  }
  .segments input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }
  .segments label:has(:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .switch {
    display: flex;
    align-items: center;
    justify-content: space-between;
    cursor: pointer;
  }
  /* A switch, as in the Layers menu: a track with a knob that slides right when on. */
  input[role='switch'] {
    appearance: none;
    position: relative;
    width: 32px;
    height: 18px;
    margin: 0;
    border-radius: 9px;
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--border);
    cursor: pointer;
    transition: background 120ms ease-out;
  }
  input[role='switch']::before {
    content: '';
    position: absolute;
    top: 3px;
    left: 3px;
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: var(--muted);
    transition: transform 120ms ease-out;
  }
  input[role='switch']:checked {
    background: var(--accent);
    box-shadow: none;
  }
  input[role='switch']:checked::before {
    background: var(--background);
    transform: translateX(14px);
  }
  input[role='switch']:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
  .error {
    margin: 0;
    color: var(--text);
    font-size: 12px;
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
  button.primary,
  button.secondary {
    height: 32px;
    padding: 0 14px;
    border-radius: 6px;
    font: 500 14px system-ui, sans-serif;
    cursor: pointer;
  }
  button.primary {
    border: 0;
    background: var(--accent);
    color: var(--background);
  }
  button.primary:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
  button.secondary {
    border: 1px solid var(--border);
    background: var(--raised);
    color: var(--text);
  }
  button.secondary:hover {
    background: var(--hover);
  }
  /* As tall as the field beside it. */
  button.now {
    height: 30px;
    padding: 0 10px;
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
  @media (prefers-reduced-motion: reduce) {
    input[role='switch'],
    input[role='switch']::before {
      transition: none;
    }
  }
</style>
