<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { type ColourProgress as Colours, type Node, type Progress, resolveProgressWindows, type Template } from '@caelestis/shared'
  import { ProgressMeter } from '@caelestis/ui'
  import { type Snippet, untrack } from 'svelte'
  import ColourProgress from '#lib/components/ColourProgress.svelte'
  import { ProgressReads } from '#lib/components/stats/progress-reads.svelte.js'
  import StatsPanel from '#lib/components/stats/StatsPanel.svelte'
  import { StatsScope } from '#lib/components/stats/stats-scope.svelte.js'
  import TimelapsePanel from '#lib/components/TimelapsePanel.svelte'
  import { pageTitle } from '#lib/server-info.js'
  import { useApp } from '#lib/state/app.svelte.js'
  import { historyPeriod, museumRecords, timelapsePeriod } from '#lib/timelapse.js'
  import { resolve } from '$app/paths'
  import { TimelapsePlayer } from '#lib/timelapse-player.svelte.js'

  /** The page for one artwork or one folder: progress, timelapse, stats and colours of a scope. */
  let {
    scope,
    notFound,
    header,
    children,
  }: {
    /** Null while the scope is missing from the loaded tree. */
    scope: {
      readonly title: string
      /** Folders above the scope, root first. */
      readonly ancestors: readonly Node[]
      readonly templates: readonly Template[]
      readonly progress: Progress
      readonly colours: readonly Colours[] | undefined
      readonly griefWatch?: boolean
    } | null
    notFound: Snippet
    header: Snippet
    children?: Snippet
  } = $props()

  const app = useApp()
  const windows = $derived(app.manifest == null ? undefined : resolveProgressWindows(app.manifest))
  // Live statuses rebuild the scope's template list on every delta. The timelapse and the stats
  // get a new list, and read history again, only when a field they read can differ.
  const templatesKey = $derived(
    (scope?.templates ?? [])
      .map(
        (template) =>
          `${template.id}:${template.version}:${template.createdAt}:${template.finishedAt}:${template.finished}:${template.timelapseFrozen}:${template.timelapseFrozenAt}:${windows?.get(template.id)?.start}:${windows?.get(template.id)?.end}`,
      )
      .join(' '),
  )
  const templates = $derived.by(() => {
    void templatesKey
    return untrack(() =>
      (scope?.templates ?? []).map((template) => {
        const window = windows?.get(template.id)
        return window === undefined ? template : { ...template, progressWindow: window }
      }),
    )
  })
  const stats = new StatsScope(() => templates)
  const reads = new ProgressReads(stats)
  const period = $derived(
    reads.history === null || templates.length === 0
      ? undefined
      : historyPeriod(templates, reads.archiveSamples, stats.clock.now),
  )
  const recorded = $derived(museumRecords(app.manifest, app.server))
  const player = new TimelapsePlayer({
    templates: () => templates,
    period: () => period && timelapsePeriod(templates, period, stats.clock.now),
  })
  /** The graph moves the timelapse once there is one to move. */
  const linked = $derived(recorded && player.status === 'ready')
</script>

<svelte:head>
  <title>{pageTitle(app.server?.name, scope?.title)}</title>
</svelte:head>

{#if app.tree === null}
  <div class="flex flex-col gap-4">
    <div class="skeleton h-8 w-64"></div>
    <div class="skeleton h-80 w-full rounded-2xl"></div>
  </div>
{:else if scope === null}
  <div class="rounded-2xl border-[1.5px] border-dashed border-base-300 p-10 text-center text-base-content/60">
    {@render notFound()}
    <a href={resolve('/')} class="btn btn-sm mt-4">{m.scope_back()}</a>
  </div>
{:else}
  {@const { progress } = scope}
  <div class="flex flex-col gap-4">
    <nav class="flex flex-wrap gap-x-1 text-sm text-base-content/60" aria-label={m.scope_breadcrumb()}>
      <a href={resolve('/')} class="link link-hover">{m.scope_all_templates()}</a>
      {#each scope.ancestors as ancestor (ancestor.id)}
        <span aria-hidden="true">/</span>
        <a href={resolve('/folder/[id]', { id: ancestor.id })} class="link link-hover">{ancestor.name}</a>
      {/each}
      <span aria-hidden="true">/</span>
      <span>{scope.title}</span>
    </nav>

    {@render header()}

    {#if progress.total > 0}
      <ProgressMeter {progress} griefWatch={scope.griefWatch ?? false} />
      {#if progress.known < progress.total}
        <p class="-mt-2 text-xs text-base-content/50">
          {m.scope_scanned({ percent: Math.round((progress.known / progress.total) * 100) })}
        </p>
      {/if}
    {:else}
      <p class="text-sm text-base-content/50">{m.scope_no_templates()}</p>
    {/if}

    {#if templates.length > 0 && app.manifest !== null}
      {#if recorded}<TimelapsePanel {player} label={scope.title} />{/if}
      <StatsPanel
        scope={stats}
        {reads}
        {progress}
        {period}
        playhead={linked && period && player.playhead < period.to ? player.playhead : null}
        onSeek={linked ? player.seekTo : undefined}
        onScrub={linked ? player.scrub : undefined}
      />
    {/if}

    {#if scope.colours !== undefined}
      <section class="pixel-card bg-base-100 p-4">
        <h2 class="mb-3 font-semibold">{m.scope_progress_by_colour()}</h2>
        <ColourProgress colours={scope.colours} />
      </section>
    {/if}

    {@render children?.()}
  </div>
{/if}
