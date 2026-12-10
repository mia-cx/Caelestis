<script lang="ts">
  import {
    DAY_SECONDS,
    formatCount,
    formatPixels,
    HOUR_SECONDS,
    historyKey,
    inProgressWindow,
    mergeObservedProgress,
    type Progress,
    progressHistoryCutoff,
    revisionKey,
    type ScopeHistory,
  } from '@caelestis/shared'
  import { untrack } from 'svelte'
  import MenuStyles from '../foundations/MenuStyles.svelte'
  import { selectFace } from '../foundations/select-face.js'
  import {
    axisScale,
    completionPace,
    type HistorySource,
    interpolateValue,
    PACE_WINDOWS,
    type PaceWindowKey,
    paceAt,
    paceLines,
    progressSegments,
    readHistorySources,
  } from './history/index.js'

  /**
   * A scope's progress over time beside its current counts: correct and mismatched pixels, one
   * rolling pace line, and when the scope finishes at that pace.
   */
  let { sources, progress, paceWindow, onPaceWindow }: {
    /** The templates the scope sums, all read from the one server that keeps their history. */
    sources: readonly HistorySource[]
    /** Current counts, added as the newest observation once every pixel is scanned. */
    progress: Progress
    /** The window the pace line and the estimate average over. */
    paceWindow: PaceWindowKey
    onPaceWindow: (window: PaceWindowKey) => void
  } = $props()

  const HEIGHT = 88
  const PAD = { top: 14, bottom: 14 }
  const REFRESH_MS = 5 * 60_000
  const PACE_HEADROOM = 1.5

  let history = $state<ScopeHistory | null>(null)
  /** Why the first read failed, shown on hover; a failed refresh keeps the line it has. */
  let failed = $state<string | null>(null)
  let loadedAt = $state(Math.floor(Date.now() / 1_000))
  let width = $state(0)
  let hoverT = $state<number | null>(null)

  // The tree passes a new `sources` array on every refresh, so reads follow its key, not its identity.
  const key = $derived(historyKey(sources.map(({ template }) => template)))

  // Saved history changes slowly, so it reloads when the scope changes and every few minutes. One
  // request reads the whole scope, up to the last step boundary so repeated reads share a cache.
  $effect(() => {
    void key
    const scope = untrack(() => sources)
    let stopped = false
    history = null
    failed = null
    const load = (): void => {
      const now = Math.floor(Date.now() / 1_000)
      readHistorySources(scope, { from: 0, to: progressHistoryCutoff(now) }).then(
        (read) => {
          if (stopped) return
          history = read
          loadedAt = now
          failed = null
        },
        (error: unknown) => {
          if (!stopped && history === null) failed = String(error)
        },
      )
    }
    load()
    const timer = setInterval(load, REFRESH_MS)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  })

  // Live counts join the line only when they are complete for the whole scope.
  const current = $derived.by(() => {
    const at = Math.max(loadedAt, Math.floor(Date.now() / 1_000))
    if (progress.known < progress.total) return undefined
    if (!sources.every(({ template }) => inProgressWindow(at, template.progressWindow))) return undefined
    return {
      at,
      correct: progress.completed,
      mismatched: progress.mismatched,
      total: progress.total,
      revision: revisionKey(sources.map(({ template }) => template.version)),
    }
  })
  const samples = $derived(history === null ? null : mergeObservedProgress(history.archive, history.observed, current))
  const to = $derived(current?.at ?? loadedAt)
  const segments = $derived(samples === null ? [] : progressSegments(samples))
  const from = $derived(segments[0]?.[0]?.t ?? to)
  const windowSeconds = $derived(PACE_WINDOWS.find((pace) => pace.key === paceWindow)?.seconds ?? 7 * DAY_SECONDS)
  const pace = $derived(samples === null ? undefined : paceLines(samples, to).find((line) => line.key === paceWindow))
  const paceSeries = $derived(pace?.segments.flat() ?? [])
  const remaining = $derived(progress.total - progress.completed)
  const rate = $derived(samples === null ? null : completionPace(samples, to, windowSeconds))
  const eta = $derived(rate === null || rate.correct <= 0 || remaining <= 0 ? null : (remaining / rate.correct) * HOUR_SECONDS)

  const leftMax = $derived(axisScale(Math.max(0, ...segments.flat().map((point) => point.v + point.mismatched)), 2).max)
  const paceValues = $derived(paceSeries.map((point) => point.v))
  const rightMin = $derived(Math.min(0, ...paceValues))
  // Both lines would otherwise peak at the top edge, where recent fast progress meets its pace.
  const rightMax = $derived(axisScale(Math.max(0, ...paceValues) * PACE_HEADROOM, 2).max)
  const plotHeight = HEIGHT - PAD.top - PAD.bottom
  const x = (t: number): number => (to === from ? width : ((t - from) / (to - from)) * width)
  const yLeft = (v: number): number => HEIGHT - PAD.bottom - (v / leftMax) * plotHeight
  const yRight = (v: number): number => HEIGHT - PAD.bottom - ((v - rightMin) / (rightMax - rightMin)) * plotHeight
  const path = <T extends { readonly t: number }>(points: readonly T[], y: (point: T) => number): string =>
    points.map((point, index) => `${index === 0 ? 'M' : 'L'}${x(point.t).toFixed(1)},${y(point).toFixed(1)}`).join('')
  const pacePaths = $derived(
    (pace?.segments ?? []).flatMap((segment) => {
      const imported = segment.filter((point) => point.t <= (pace?.importedUntil ?? -Infinity))
      const observed = segment.filter((point) => point.t >= (pace?.importedUntil ?? -Infinity))
      return [
        ...(imported.length > 1 ? [{ d: path(imported, (point) => yRight(point.v)), imported: true }] : []),
        ...(observed.length > 1 ? [{ d: path(observed, (point) => yRight(point.v)), imported: false }] : []),
      ]
    }),
  )
  // Short windows are magenta, long ones blue, as on the dashboard.
  const paceColour = $derived(
    `color-mix(in oklch shorter hue, oklch(62% 0.19 325) ${Math.round(100 - (pace?.rank ?? 0) * 100)}%, oklch(70% 0.14 265))`,
  )

  const formatEta = (seconds: number): string => {
    if (seconds < HOUR_SECONDS * 36) return `~${Math.max(1, Math.round(seconds / HOUR_SECONDS))} h`
    if (seconds >= DAY_SECONDS * 365) return `~${(seconds / (DAY_SECONDS * 365)).toLocaleString(undefined, { maximumFractionDigits: 1 })} y`
    return `~${Math.round(seconds / DAY_SECONDS)} d`
  }
  const formatDate = (t: number): string => new Date(t * 1_000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  const formatMoment = (t: number): string =>
    new Date(t * 1_000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

  const readout = $derived.by(() => {
    if (hoverT === null) return null
    const t = hoverT
    const correct = segments.map((segment) => interpolateValue(segment, t, (point) => point.v)).find((v) => v !== null) ?? null
    const rateAt = paceAt(paceSeries, t)
    return [
      formatMoment(t),
      correct === null ? 'not observed' : `${formatCount(Math.round(correct))} correct`,
      ...(rateAt === null ? [] : [`${formatCount(Math.round(rateAt))} px/h`]),
    ].join(' · ')
  })
  const summary = $derived(
    remaining <= 0 && progress.total > 0
      ? 'Complete'
      : eta === null
        ? 'Completion estimate unavailable'
        : `Estimated completion in ${formatEta(eta)}`,
  )
</script>

<MenuStyles />

<div class="history">
  <div class="heading">
    <span class="summary" aria-live="polite">{readout ?? summary}</span>
    <select class="caelestis-select" aria-label="Pace window" title="Average the pace and estimate over this window" value={paceWindow} onchange={(event) => { const chosen = PACE_WINDOWS.find((window) => window.key === event.currentTarget.value); if (chosen !== undefined) onPaceWindow(chosen.key) }} {@attach selectFace}>
      {#each PACE_WINDOWS as window (window.key)}<option value={window.key}>{window.key} pace</option>{/each}
    </select>
  </div>
  <div class="plot" bind:clientWidth={width} style:block-size={`${HEIGHT}px`}>
    {#if failed !== null}
      <p class="state" title={failed}>Progress history could not load.</p>
    {:else if samples === null}
      <div class="state loading" aria-label="Loading progress history"></div>
    {:else if segments.length === 0}
      <p class="state">No progress history yet.</p>
    {:else if width > 0}
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <svg
        {width}
        height={HEIGHT}
        role="img"
        aria-label={`Progress from ${formatDate(from)} to now, with the ${paceWindow} pace`}
        onpointermove={(event) => {
          const box = event.currentTarget.getBoundingClientRect()
          hoverT = from + ((event.clientX - box.left) / box.width) * (to - from)
        }}
        onpointerleave={() => { hoverT = null }}
      >
        <line class="grid" x1="0" x2={width} y1={yLeft(0)} y2={yLeft(0)} />
        {#each segments as segment (segment[0]?.t)}
          {@const archived = segment.some((point) => point.archive)}
          {#if segment.length > 1}
            {@const correct = path(segment, (point) => yLeft(point.v))}
            {@const mismatched = path(segment, (point) => yLeft(point.v + point.mismatched))}
            <path class="correct-area" d={`${correct}L${x(segment.at(-1)?.t ?? to).toFixed(1)},${yLeft(0)}L${x(segment[0]?.t ?? from).toFixed(1)},${yLeft(0)}Z`} />
            <path class="mismatched-area" d={`${mismatched}${[...segment].reverse().map((point) => `L${x(point.t).toFixed(1)},${yLeft(point.v).toFixed(1)}`).join('')}Z`} />
            {#if segment.some((point) => point.mismatched > 0)}<path class="mismatched" d={mismatched} stroke-dasharray={archived ? '3 3' : undefined} />{/if}
            <path class="correct" d={correct} stroke-dasharray={archived ? '3 3' : undefined} />
          {:else}
            {@const point = segment[0]}
            {#if point !== undefined}<path class="correct" d={`M${x(point.t) - 3},${yLeft(point.v)}h6`} />{/if}
          {/if}
        {/each}
        {#each pacePaths as stroke, index (index)}
          <path class="pace" d={stroke.d} stroke={paceColour} stroke-dasharray={stroke.imported ? '3 3' : undefined} />
        {/each}
        {#if hoverT !== null}<line class="cursor" x1={x(hoverT)} x2={x(hoverT)} y1={PAD.top} y2={yLeft(0)} />{/if}
        <text class="axis" x="0" y="9">{formatCount(leftMax)} px</text>
        {#if pacePaths.length > 0}<text class="axis" x={width} y="9" text-anchor="end" fill={paceColour}>{formatCount(rightMax)} px/h</text>{/if}
        <text class="axis" x="0" y={HEIGHT - 2}>{formatDate(from)}</text>
        <text class="axis" x={width} y={HEIGHT - 2} text-anchor="end">now</text>
        <title>{formatPixels(progress.completed)} correct of {formatPixels(progress.total)}</title>
      </svg>
    {/if}
  </div>
</div>

<style>
  .history { display: flex; min-inline-size: 0; flex-direction: column; gap: 0.35rem; }
  .heading { display: flex; min-inline-size: 0; align-items: center; justify-content: space-between; gap: 0.5rem; }
  .summary { overflow: hidden; min-inline-size: 0; color: var(--caelestis-text); font-variant-numeric: tabular-nums; text-overflow: ellipsis; white-space: nowrap; }
  select { flex: 0 0 auto; inline-size: 6.5rem; }
  .plot { position: relative; min-inline-size: 0; }
  svg { display: block; overflow: visible; cursor: crosshair; touch-action: pan-y; }
  .state { display: grid; block-size: 100%; margin: 0; place-items: center; border: 1px dashed var(--caelestis-border); border-radius: var(--caelestis-radius); }
  .loading { border-style: solid; background: color-mix(in oklch, var(--caelestis-text) 6%, transparent); animation: pulse 1.2s ease-in-out infinite alternate; }
  .grid { stroke: color-mix(in oklch, var(--caelestis-text) 20%, transparent); }
  .correct-area { fill: var(--caelestis-success); opacity: 0.3; }
  .mismatched-area { fill: var(--caelestis-danger); opacity: 0.25; }
  .correct, .mismatched, .pace { fill: none; stroke-width: 1.5; stroke-linejoin: round; }
  .correct { stroke: var(--caelestis-success); }
  .mismatched { stroke: var(--caelestis-danger); }
  .cursor { stroke: color-mix(in oklch, var(--caelestis-text) 45%, transparent); }
  .axis { fill: var(--caelestis-muted-text); font-size: 0.6rem; font-variant-numeric: tabular-nums; }
  @keyframes pulse { to { opacity: 0.5; } }
  @media (prefers-reduced-motion: reduce) { .loading { animation: none; } }
</style>
