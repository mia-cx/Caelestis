<script lang="ts">
  import type { ArchiveSnapshot } from '@caelestis/shared'
  import { type CalendarDate, parseDate } from '@internationalized/date'
  import { Calendar } from 'bits-ui'
  import { untrack } from 'svelte'
  import Button from '../foundations/Button.svelte'
  import CalendarStyles from '../foundations/CalendarStyles.svelte'
  import Icon from '../foundations/Icon.svelte'
  import Modal from '../foundations/Modal.svelte'
  import type { BackfillIntent, BackfillModel } from './model.js'

  let { model, onIntent }: { model: BackfillModel; onIntent?: (intent: BackfillIntent) => void } = $props()
  /** A wait between archive snapshots long enough to tell the admin about. */
  const ARCHIVE_GAP_SECONDS = 36 * 3_600
  const emit = (intent: BackfillIntent): void => onIntent?.(intent)
  const running = $derived(model.job?.status === 'running')
  const selected = $derived(model.preview?.snapshots.filter((snapshot) => model.selectedSnapshot !== null && snapshot.id >= model.selectedSnapshot) ?? [])
  const gaps = $derived(selected.filter((snapshot, index) => index > 0 && snapshot.at - (selected[index - 1]?.at ?? snapshot.at) > ARCHIVE_GAP_SECONDS).length)
  const date = (at: number): string => new Date(at * 1_000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
  const dayOf = (at: number): CalendarDate => parseDate(new Date(at * 1_000).toISOString().slice(0, 10))
  const locale = typeof navigator === 'undefined' ? 'en' : navigator.language
  /** Each UTC day with a snapshot, to the first snapshot that day: picking a day backfills from it. */
  const snapshotDays = $derived(
    (model.preview?.snapshots ?? []).reduce((days, snapshot) => {
      const day = dayOf(snapshot.at).toString()
      const first = days.get(day)
      if (first === undefined || snapshot.at < first.at) days.set(day, snapshot)
      return days
    }, new Map<string, ArchiveSnapshot>()),
  )
  /** The first and last days with a snapshot, or null when the archive has none. */
  const span = $derived.by(() => {
    const days = [...snapshotDays.keys()].sort()
    const [first] = days
    const last = days.at(-1)
    return first === undefined || last === undefined ? null : { first: parseDate(first), last: parseDate(last) }
  })
  const chosen = $derived(model.preview?.snapshots.find((snapshot) => snapshot.id === model.selectedSnapshot))
  const cancel = (): void => emit({ type: running ? 'cancel' : 'close' })
</script>

<Modal open={model.open} labelledby="backfill-title" width="32rem" lightDismiss={false} onClose={() => emit({ type: 'close' })} onClosed={() => emit({ type: 'closed' })}>
  <header>
    <h2 id="backfill-title">{model.templates === null ? 'Backfill template tiles and progress data' : 'Backfill folder tiles and progress data'}</h2>
    <Button label="Close backfill" kind="ghost" size="small" iconOnly onclick={() => emit({ type: 'close' })}><Icon name="close" /></Button>
  </header>
  <div class="body">
    <div class="template">
      {#if model.previewUrl}<img src={model.previewUrl} alt="Selected template artwork" />{/if}
      <strong>{model.name}</strong>
    </div>
    {#if model.loading}<p role="status">Loading available snapshots…</p>{/if}
    {#if model.preview}
      {#if span !== null}
      <p class="from"><strong>Backfill from</strong> {chosen === undefined ? 'Pick a day with a snapshot' : date(chosen.at)}</p>
      <Calendar.Root type="single" class="caelestis-calendar" {locale} weekdayFormat="short" fixedWeeks
        disabled={model.busy || running || model.loading}
        {...chosen === undefined ? {} : { value: dayOf(chosen.at) }} preventDeselect
        placeholder={untrack(() => (chosen === undefined ? span.last : dayOf(chosen.at)))}
        minValue={span.first} maxValue={span.last}
        isDateUnavailable={(day) => !snapshotDays.has(day.toString())}
        onValueChange={(day) => { const snapshot = day === undefined ? undefined : snapshotDays.get(day.toString()); if (snapshot !== undefined) emit({ type: 'select', snapshotId: snapshot.id }) }}>
        {#snippet children({ months, weekdays })}
          <Calendar.Header class="calendar-header">
            <Calendar.PrevButton class="calendar-nav" aria-label="Previous month"><Icon name="chevronLeft" /></Calendar.PrevButton>
            <Calendar.Heading class="calendar-heading" />
            <Calendar.NextButton class="calendar-nav" aria-label="Next month"><Icon name="chevronRight" /></Calendar.NextButton>
          </Calendar.Header>
          {#each months as month (month.value.toString())}
            <Calendar.Grid class="calendar-grid">
              <Calendar.GridHead>
                <Calendar.GridRow>{#each weekdays as day (day)}<Calendar.HeadCell class="calendar-weekday">{day.slice(0, 2)}</Calendar.HeadCell>{/each}</Calendar.GridRow>
              </Calendar.GridHead>
              <Calendar.GridBody>
                {#each month.weeks as week, index (index)}
                  <Calendar.GridRow>
                    {#each week as day (day.toString())}
                      <Calendar.Cell class="calendar-cell" date={day} month={month.value}>
                        <Calendar.Day class="calendar-day">
                          {#snippet children({ day: label })}{label}{#if snapshotDays.has(day.toString())}<span class="calendar-dot" aria-hidden="true"></span>{/if}{/snippet}
                        </Calendar.Day>
                      </Calendar.Cell>
                    {/each}
                  </Calendar.GridRow>
                {/each}
              </Calendar.GridBody>
            </Calendar.Grid>
          {/each}
        {/snippet}
      </Calendar.Root>
      <p class="legend"><span class="dot" aria-hidden="true"></span>Days with an Eralyon snapshot</p>
      {/if}
      <div class="coverage">
        {#if selected.length > 0}
          <p>{#if model.templates !== null}{model.templates.toLocaleString()} {model.templates === 1 ? 'template' : 'templates'} · {/if}{selected.length.toLocaleString()} available {selected.length === 1 ? 'snapshot' : 'snapshots'} · {model.preview.tileCount} {model.preview.tileCount === 1 ? 'tile' : 'tiles'} per snapshot</p>
          <p>Through {date(selected.at(-1)?.at ?? model.preview.end)}</p>
          {#if gaps > 0}<p>{gaps} {gaps === 1 ? 'gap longer' : 'gaps longer'} than 36 hours in the archive.</p>{/if}
          <p>Tile coverage is checked during import. Existing observations are preserved.</p>
        {:else}<p>No snapshots are available before {model.templates === null ? "this template's" : "these templates'"} history cutoff.</p>{/if}
      </div>
      <p class="note">Compares Eralyon snapshots with the current artwork and position. Pace shows net progress between snapshots, without painter data.</p>
    {/if}
    {#if model.job}
      <div class="job" role="status" aria-live="polite" aria-atomic="true">
        <p>{running ? 'Backfilling…' : model.job.status === 'cancelled' ? 'Backfill cancelled' : model.job.status === 'failed' ? 'Backfill finished with errors' : 'Backfill complete'}</p>
        <progress aria-label="Tiles processed" max={model.job.total} value={model.job.completed}></progress>
        <p>{model.job.completed.toLocaleString()} / {model.job.total.toLocaleString()} tile observations processed</p>
        <p>{model.job.imported.toLocaleString()} imported · {model.job.skipped.toLocaleString()} skipped · {model.job.failed.toLocaleString()} failed</p>
        {#if running}<p>Continues if you close this form. Cancel stops remaining work.</p>{:else if model.job.status === 'cancelled'}<p>Already imported observations are kept.</p>{/if}
        {#if model.job.error}<p class="error">{model.job.error}</p>{/if}
      </div>
    {/if}
    {#if model.error}<p class="error" role="alert">{model.error}</p>{/if}
  </div>
  <footer>
    {#if model.error}<Button label="Reload" kind="ghost" disabled={model.loading || model.busy} onclick={() => emit({ type: 'reload' })} />{/if}
    <Button label={model.job && !running ? 'Close' : 'Cancel'} disabled={model.busy} onclick={cancel} />
    {#if !running}<Button label={model.job?.status === 'failed' || model.job?.status === 'cancelled' ? 'Retry backfill' : 'Backfill'} kind="primary"
      disabled={model.busy || model.loading || selected.length === 0} onclick={() => emit({ type: 'start' })} />{/if}
  </footer>
</Modal>
<CalendarStyles />

<style>
  header, .body, footer { line-height: 1.45; }
  header, footer { display: flex; align-items: center; gap: 0.75rem; padding: 1rem; }
  header { align-items: start; border-block-end: 1px solid var(--caelestis-border); }
  h2 { margin: 0; flex: 1; font-size: 1.15rem; line-height: 1.3; }
  footer { flex-wrap: wrap; justify-content: end; border-block-start: 1px solid var(--caelestis-border); }
  .body { padding: 1rem; }
  .template { display: flex; align-items: center; gap: 1rem; margin-block-end: 1rem; }
  .template strong { overflow-wrap: anywhere; }
  img { inline-size: 4rem; block-size: 4rem; object-fit: contain; image-rendering: pixelated; background: var(--caelestis-raised-surface); border-radius: var(--caelestis-radius); }
  .from { margin-block-end: 0.75rem; }
  .body :global(.caelestis-calendar) { display: block; margin-inline: auto; }
  .legend { display: flex; align-items: center; gap: 0.5rem; color: var(--caelestis-muted-text); font-size: 0.8125rem; }
  .dot { inline-size: 0.25rem; block-size: 0.25rem; border-radius: 50%; background: var(--caelestis-primary); }
  :global(:host([data-caelestis-style='pixel'])) .dot { border-radius: 0; }
  p { margin: 0.5rem 0; }
  .coverage, .note { color: var(--caelestis-muted-text); }
  .note { margin-block-start: 1rem; }
  .job { margin-block-start: 1rem; padding-block-start: 0.5rem; border-block-start: 1px solid var(--caelestis-border); font-variant-numeric: tabular-nums; }
  progress { inline-size: 100%; accent-color: var(--caelestis-primary); }
  .error { color: var(--caelestis-danger); overflow-wrap: anywhere; }
</style>
