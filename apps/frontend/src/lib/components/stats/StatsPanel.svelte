<script lang="ts">
  import { DAY_SECONDS, emptyProgress, type HistoryBucket, HOUR_SECONDS, type Progress, sumProgress, type Template } from '@caelestis/shared'
  import Select from '#lib/components/Select.svelte'
  import { STORAGE_KEYS } from '#lib/deployment.js'
  import { Persisted } from '#lib/persisted.svelte.js'
  import { inProgressWindow } from '#lib/progress-window.js'
  import { useApp } from '#lib/state/app.svelte.js'
  import { ActivityReads } from './activity-reads.svelte.js'
  import { archiveContributionDays } from './archive-history.js'
  import { Community } from './community.svelte.js'
  import { completionPace } from './completion-pace.js'
  import ContributionHeatmap from './ContributionHeatmap.svelte'
  import Leaderboard from './Leaderboard.svelte'
  import { PaceSelection } from './pace-selection.svelte.js'
  import PainterFilter from './PainterFilter.svelte'
  import { mergeObservedProgress } from './progress-history.js'
  import { ProgressReads } from './progress-reads.svelte.js'
  import ProgressPaceChart, { CHART_HEIGHT } from './ProgressPaceChart.svelte'
  import { StatsScope } from './stats-scope.svelte.js'
  import type { TimeWindow } from './time-window.svelte.js'

  let {
    templates,
    progress,
    captureRange,
    captureFailed = false,
    playhead = null,
    onSeek,
    onScrubStart,
  }: {
    /** Every new list reads history again, so pass a new one only when the scope changes. */
    templates: readonly Template[]
    /** The scope's current counts and the pixels still to paint. */
    progress: Progress
    /** The timelapse's first and last captures, or null if it has none. */
    captureRange: TimeWindow | null | undefined
    /** Some capture history failed to load, so a null range is unknown rather than empty. */
    captureFailed?: boolean
    /** The page's timelapse position, when it has one, for the chart to draw as a playhead. */
    playhead?: number | null
    /** Lets the chart seek that timelapse. Scopes without one leave it unset. */
    onSeek?: (t: number) => void
    /** Supplies cancellation rollback for the linked timelapse's playhead drag. */
    onScrubStart?: () => () => void
  } = $props()

  /** The grid an empty history's axis uses; it draws no buckets. */
  const EMPTY_HISTORY_RESOLUTION = 900

  const app = useApp()
  const scope = new StatsScope(() => templates)
  /** The capture range, or the progress range when the captures could not be read. */
  const chartRange = $derived(
    captureRange === null && captureFailed
      ? { from: scope.progressFrom, to: scope.progressTo }
      : captureRange,
  )
  const reads = new ProgressReads(scope)
  const selection = new PaceSelection(() => activity.painters)
  const activity = new ActivityReads(scope, selection, () => chartRange)
  const community = new Community(scope)
  const progressWindows = $derived(new Map(templates.map(({ id, progressWindow }) => [id, progressWindow])))
  const inBucketWindow = (bucket: HistoryBucket): boolean => {
    const window = progressWindows.get(bucket.templateId)
    return bucket.bucketStart >= (window?.start ?? -Infinity) &&
      bucket.bucketStart + bucket.resolution <= (window?.end ?? Infinity)
  }
  const progressBuckets = $derived(activity.buckets?.filter(inBucketWindow) ?? [])
  const painterHistories = $derived(activity.painterHistories.map(({ window, history }) => ({
    window,
    history: { ...history, buckets: history.buckets.filter(inBucketWindow) },
  })))

  const currentObservation = $derived.by(() => {
    const at = scope.to
    // Counts after the progress range ends belong to no plotted or paced time.
    if (at > scope.progressTo) return undefined
    const active =templates.filter((template) => inProgressWindow(at, template.progressWindow))
    if (active.length === 0) return undefined
    const counts = active.length === templates.length
      ? progress
      : sumProgress(active.map((template) =>
          app.tree?.templateById.get(template.id)?.progress ?? emptyProgress(template.totalPixels),
        ))
    return {
      at,
      correct: counts.completed,
      mismatched: counts.mismatched,
      total: counts.total,
      revision: JSON.stringify(templates.map((template) =>
        inProgressWindow(at, template.progressWindow) ? template.version : null,
      )),
    }
  })
  const remainingPixels = $derived(progress.total - progress.completed)
  const importedContributions = $derived(
    archiveContributionDays(
      reads.contributionArchiveSamples,
      Math.min(...(activity.buckets ?? []).map((bucket) => bucket.bucketStart)),
    ),
  )
  const recordedObservations = $derived(
    reads.samples === null
      ? null
      : mergeObservedProgress(reads.archiveSamples, reads.samples),
  )

  const estimatePeriods = [
    { key: '1d', seconds: DAY_SECONDS, label: 'last day' },
    { key: '3d', seconds: 3 * DAY_SECONDS, label: 'last 3 days' },
    { key: '7d', seconds: 7 * DAY_SECONDS, label: 'last 7 days' },
    { key: '30d', seconds: 30 * DAY_SECONDS, label: 'last 30 days' },
    { key: '1y', seconds: 365 * DAY_SECONDS, label: 'last year' },
    { key: 'all', seconds: null, label: 'all' },
  ] as const
  const storedEstimatePeriod = new Persisted<string>(STORAGE_KEYS.estimatePeriod, '7d')
  const estimatePeriod = $derived(
    estimatePeriods.find((period) => period.key === storedEstimatePeriod.value) ??
      estimatePeriods[2],
  )
  const pace = $derived(
    reads.archives === null || reads.samples === null
      ? null
      : completionPace(
          mergeObservedProgress(reads.archiveSamples, reads.samples, currentObservation),
          scope.progressTo,
          estimatePeriod.seconds,
        ),
  )
  const eta = $derived(
    pace === null || pace.correct <= 0 || remainingPixels <= 0
      ? null
      : (remainingPixels / pace.correct) * HOUR_SECONDS,
  )

  const formatEta = (seconds: number): string => {
    if (seconds < HOUR_SECONDS * 36) return `~${Math.max(1, Math.round(seconds / HOUR_SECONDS))} h`
    if (seconds >= DAY_SECONDS * 365) return `~${(seconds / (DAY_SECONDS * 365)).toLocaleString(undefined, { maximumFractionDigits: 1 })} y`
    return `~${Math.round(seconds / DAY_SECONDS)} d`
  }
</script>

<div class="flex flex-col gap-4">
  <section class="pixel-card bg-base-100 p-4">
    <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h2 class="font-semibold">Progress &amp; pace</h2>
      <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs tabular-nums text-base-content/60">
        <span class="font-medium text-base-content">
          {#if remainingPixels <= 0 && progress.total > 0}
            Complete
          {:else if eta !== null}
            Estimated completion in {formatEta(eta)}
          {:else}
            Completion estimate unavailable
          {/if}
        </span>
        <span class="inline-flex items-center gap-2">
          <span id="estimate-period-label">based on</span>
          <Select
            value={estimatePeriod.key}
            options={estimatePeriods}
            onValueChange={(key) => { storedEstimatePeriod.value = key }}
            labelledby="estimate-period-label"
          />
        </span>
      </div>
    </div>
    {#if activity.failed}
      <div class="flex items-center justify-center text-sm text-base-content/50" style:height="{CHART_HEIGHT}px">
        Could not load pace history.
      </div>
    {:else if chartRange === undefined || activity.buckets === null || reads.archives === null || recordedObservations === null}
      <div class="skeleton w-full" style:height="{CHART_HEIGHT}px"></div>
    {:else if chartRange === null}
      <div class="flex items-center justify-center text-sm text-base-content/50" style:height="{CHART_HEIGHT}px">
        No tile snapshots yet.
      </div>
    {:else}
      <ProgressPaceChart
        samples={recordedObservations}
        buckets={progressBuckets}
        resolution={activity.buckets[0]?.resolution ?? EMPTY_HISTORY_RESOLUTION}
        from={chartRange.from}
        to={chartRange.to}
        paces={selection}
        painters={activity.painters}
        {painterHistories}
        {playhead}
        {onSeek}
        {onScrubStart}
      />
    {/if}
    {#if reads.archiveError}<p class="mt-2 text-sm text-error" role="alert">{reads.archiveError}</p>{/if}
    {#if reads.error}<p class="mt-2 text-sm text-error" role="alert">{reads.error}</p>{/if}
  </section>

  <section class="pixel-card bg-base-100 p-4">
    <h2 class="mb-3 font-semibold">Leaderboard</h2>
    {#if community.leaderboard === null}
      <div class="skeleton h-40 w-full"></div>
    {:else}
      <Leaderboard entries={community.leaderboard} />
    {/if}
  </section>

  <section class="pixel-card bg-base-100 p-4">
    <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h2 class="font-semibold">Contributions</h2>
      {#if community.painters.length > 0}
        <div class="flex items-center gap-2 text-xs" role="group" aria-label="whose contributions">
          <span class="text-base-content/65">who</span>
          <PainterFilter
            options={community.painters}
            selected={community.painter}
            onSelect={(wplaceUserId) => { community.painter = wplaceUserId }}
          />
        </div>
      {/if}
    </div>
    {#if community.shownContributions === null}
      <div class="skeleton h-28 w-full"></div>
    {:else}
      <ContributionHeatmap
        days={community.shownContributions}
        imported={community.painter === null ? importedContributions : new Map()}
      />
    {/if}
  </section>
</div>
