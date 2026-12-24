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
    framingRect,
    fromUtcInput,
    type MapSize,
    type Rect,
    shownLevel,
    type Time,
    toUtcInput,
  } from './export.ts'
  import { dayBefore, EMBED_MAP, embedCode } from './embed.ts'
  import { createMp4, encodesMp4, type Mp4 } from './mp4.ts'
  import { displayedSecond, formatMoment, formatSpan, loopSpeed, type Span } from './permalink.ts'
  import { CARD_SIZE, warmPreview } from './preview.ts'
  import type { Player, View } from './player.ts'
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
    /** The theme a copied link's preview and a video's background are drawn in. */
    theme: Theme
    /** The selection, in canvas pixels, and where it lies on screen. */
    rect: Rect
    anchor: { left: number; top: number; width: number; height: number }
    size: MapSize
    onClose: () => void
  }

  let { player, view, look, street, theme, rect, anchor, size, onClose }: Props = $props()

  /** Share copies a link or an iframe of the selection; Download exports it as a file. */
  type Mode = 'share' | 'download'
  type Kind = 'still' | 'animation'

  /** Whether this browser can encode video at all, at a size any that can takes. */
  let video = $state(false)
  onMount(() => void encodesMp4(640, 360).then((can) => (video = can)))

  const FORMATS: Record<Kind, { value: Format; name: string }[]> = $derived({
    still: [
      { value: 'png', name: 'PNG' },
      { value: 'webp', name: 'WebP' },
    ],
    animation: [
      { value: 'apng', name: 'APNG' },
      { value: 'gif', name: 'GIF' },
      { value: 'awebp', name: 'WebP' },
      ...(video ? [{ value: 'mp4' as const, name: 'MP4' }] : []),
    ],
  })
  /** What a selection shows, named for sharing it or for the file it downloads as. */
  const KINDS: Record<Mode, { value: Kind; name: string }[]> = $derived({
    share: [
      { value: 'still', name: m.export_moment() },
      { value: 'animation', name: m.export_replay() },
    ],
    download: [
      { value: 'still', name: m.export_image() },
      { value: 'animation', name: m.archive_animation() },
    ],
  })
  const MODES: { value: Mode; name: string }[] = $derived([
    { value: 'share', name: m.export_share() },
    { value: 'download', name: m.archive_download() },
  ])
  const TIMINGS: { value: 'seconds' | 'speed'; name: string }[] = $derived([
    { value: 'seconds', name: m.archive_length() },
    { value: 'speed', name: m.export_speed() },
  ])
  /** The smallest length in seconds and speed in times real time an animation takes. */
  const MIN_AMOUNT = { seconds: 0.1, speed: 1 }
  const PANEL_WIDTH = 296
  const GAP = 12
  /** Below this map width the panel is a sheet along the bottom rather than beside the
   * selection. */
  const NARROW = 640
  /** The panel keeps clear of the search field above it. */
  const TOP_CLEAR = 64
  /** How long a copy button says it copied. */
  const COPIED_MS = 1500

  // Starts on Share, from what the player shows: its moment, the timeline's window, its level.
  // Both modes share the selection's time, so switching keeps it.
  const shown = untrack(() => view)
  let mode = $state<Mode>('share')
  let kind = $state<Kind>('still')
  let formats = $state({ still: 'png' as Format, animation: 'apng' as Format })
  let at = $state(displayedSecond(shown.t))
  let from = $state(displayedSecond(shown.window[0]))
  let to = $state(displayedSecond(shown.window[1]))
  let timing = $state<'seconds' | 'speed'>('seconds')
  let seconds = $state(10)
  let speed = $state(3600)
  let fps = $state(30)
  let level = $state(shownLevel(shown.zoom, devicePixelRatio))
  /** The upscale picked; until then, the format's own. */
  let scale = $state<number>()
  let timestamp = $state(false)
  let flash = $state(false)
  /** Shares and downloads both take it; a download draws it only where it can. */
  let streetMap = $state(untrack(() => street))
  let progress = $state<{ frame: number; of: number }>()
  let error = $state<string>()
  let cancelling = false
  let height = $state(0)

  const format = $derived(formats[kind])
  const time = $derived<Time>(
    kind === 'still'
      ? { at }
      : { from, to, fps, timing: timing === 'seconds' ? { seconds } : { speed } },
  )
  const base = $derived<ExportSettings>({ area: rect, format, level: 0, scale: 1, time, timestamp, flash })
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
  const banner = $derived((streetMap && streetCredit) || (kind === 'animation' ? planCredit(width, false) : undefined))
  const plan = $derived(player.exportPlan(settings, banner?.height))
  const formatName = $derived(FORMATS[kind].find((f) => f.value === format)?.name ?? '')

  const placement = $derived.by(() => {
    if (size.width < NARROW) return undefined
    const right = anchor.left + anchor.width + GAP
    const before = anchor.left - GAP - PANEL_WIDTH
    const last = size.width - PANEL_WIDTH - GAP
    const beside = right <= last || before < GAP ? right : before
    // The selection can be off the window, as the map moves under it; the panel stays.
    const left = Math.max(GAP, Math.min(beside, last))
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
    const drawn = { street: streetMap, theme }
    return span ? formatSpan(place, span, drawn) : formatMoment(place, 'at' in time ? time.at : time.from, drawn)
  })
  /** The embed of the selection: its span, or the day up to the image's moment. */
  const embedQuery = $derived(
    formatSpan(framingRect(rect, EMBED_MAP), span ?? dayBefore('at' in time ? time.at : time.from), {
      street: streetMap,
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

  async function run() {
    error = undefined
    cancelling = false
    progress = { frame: 0, of: plan.frames }
    // The export as asked for: the selection can still move while it gets ready.
    const { width, height, samples } = plan
    const asked = settings
    const name = fileName(rect, time, format)
    const streets = streetMap && streetCredit ? look : undefined
    const background = BACKGROUNDS[theme]
    let mp4: Mp4 | undefined
    try {
      const credit = banner?.draw()
      if (asked.format === 'mp4') {
        if (!(await encodesMp4(width, height))) throw new Error(m.export_video_too_large())
        mp4 = await createMp4(width, height, background, player.cancelExport)
      }
      const basemap = streets && (await renderStreetMap(samples, asked.level, streets))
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

<section
  class="panel caelestis-panel-surface"
  class:sheet={!placement}
  aria-label={m.archive_share_or_download()}
  bind:clientHeight={height}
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
      options={KINDS[mode]}
      value={kind}
      label={mode === 'share' ? m.export_what_to_share() : m.export_kind()}
      onChange={(picked) => (kind = picked)}
    />
    {#if mode === 'download'}
      <Segments options={FORMATS[kind]} value={format} label={m.export_format()} onChange={(picked) => (formats[kind] = picked)} />
    {/if}
  </fieldset>

  <fieldset class="group settings" disabled={!!progress}>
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
      {#if mode === 'download'}
        <label for="export-fps">{m.export_frame_rate()}</label>
        <select id="export-fps" class="caelestis-field" bind:value={fps}>
          {#each plan.fps as rate (rate)}<option value={rate}>{m.export_fps({ rate })}</option>{/each}
        </select>
      {/if}
    {/if}
  </fieldset>

  {#if mode === 'download'}
    <fieldset class="group settings" disabled={!!progress}>
      <label for="export-level">{m.export_resolution()}</label>
      <select id="export-level" class="caelestis-field" value={chosenLevel} onchange={(event) => (level = Number(event.currentTarget.value))}>
        {#each offered.levels as option (option.level)}
          <option value={option.level}>1:{2 ** option.level} · {number(option.width)} × {number(option.height)}</option>
        {/each}
      </select>
      <label for="export-scale">{m.export_scale()}</label>
      <select id="export-scale" class="caelestis-field" value={chosenScale} onchange={(event) => (scale = Number(event.currentTarget.value))}>
        {#each atLevel.scales as option (option)}<option value={option}>{option}×</option>{/each}
      </select>
    </fieldset>
  {/if}

  <fieldset class="group" disabled={!!progress}>
    {#if mode === 'download'}
      <label class="switch">
        <span>{m.export_timestamp()}</span>
        <Switch bind:checked={timestamp} />
      </label>
      {#if kind === 'animation'}
        <label class="switch">
          <span>{m.export_flash()}</span>
          <Switch bind:checked={flash} />
        </label>
      {/if}
    {/if}
    <!-- A link or iframe shows the street map wherever it opens; a download draws it only
         where this browser can. -->
    {#if mode === 'share' || look}
      {@const fits = mode === 'share' || !!streetCredit}
      <label
        class="switch"
        title={fits ? undefined : tooLarge ? m.export_street_too_large() : m.export_street_too_small()}
      >
        <span>{m.export_street_map()}</span>
        <Switch
          checked={fits && streetMap}
          disabled={!fits}
          onchange={(event) => (streetMap = event.currentTarget.checked)}
        />
      </label>
    {/if}
  </fieldset>

  {#if mode === 'share'}
    <footer class="group">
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
          {number(plan.width)} × {number(plan.height)} px
          {#if kind === 'animation'}· {m.export_frames({ count: number(plan.frames) })}{/if}
          · {formatBytes(plan.bytes)}
        </p>
        {#if error || plan.error}<p class="error" role="alert">{error ?? plan.error}</p>{/if}
        <button class="primary caelestis-bevel" disabled={!!plan.error} onclick={run}>{m.export_download({ format: formatName })}</button>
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
    overflow-y: auto;
    scrollbar-width: thin;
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
