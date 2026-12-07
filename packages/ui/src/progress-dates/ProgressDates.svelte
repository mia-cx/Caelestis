<script lang="ts">
  import { type DateValue, parseDate, today } from '@internationalized/date'
  import { RangeCalendar } from 'bits-ui'
  import { untrack } from 'svelte'
  import Button from '../foundations/Button.svelte'
  import Icon from '../foundations/Icon.svelte'
  import Modal from '../foundations/Modal.svelte'
  import type { ProgressDatesIntent, ProgressDatesModel } from './model.js'

  let { model, onIntent }: { model: ProgressDatesModel; onIntent?: (intent: ProgressDatesIntent) => void } = $props()
  const emit = (intent: ProgressDatesIntent): void => onIntent?.(intent)
  const parse = (date: string): DateValue | undefined => (date === '' ? undefined : parseDate(date))
  // The dates start from the saved ones and then belong to the person editing them. Either end may
  // stay open: one click sets the start, a second sets the end.
  let start = $state(untrack(() => parse(model.dates.start)))
  let end = $state(untrack(() => parse(model.dates.end)))
  // The calendar keeps its own half-picked range, so clearing a date starts it afresh.
  let cleared = $state(0)
  const locale = typeof navigator === 'undefined' ? 'en' : navigator.language
  const format = (date: DateValue | undefined): string | null =>
    date === undefined ? null : date.toDate('UTC').toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  const save = (event: SubmitEvent): void => {
    event.preventDefault()
    emit({ type: 'save', dates: { start: start?.toString() ?? '', end: end?.toString() ?? '' } })
  }
</script>

<Modal open={model.open} labelledby="progress-dates-title" describedby="progress-dates-note" onClose={() => emit({ type: 'close' })} onClosed={() => emit({ type: 'closed' })}>
  <form onsubmit={save}>
    <header>
      <h2 id="progress-dates-title">Progress dates</h2>
      <Button label="Close progress dates" kind="ghost" size="small" iconOnly onclick={() => emit({ type: 'close' })}><Icon name="close" /></Button>
    </header>
    <div class="body">
      <strong class="name">{model.name}</strong>
      <dl class="range">
        {#each [{ label: 'Start', date: start, clear: () => { start = undefined; cleared++ } }, { label: 'End', date: end, clear: () => { end = undefined; cleared++ } }] as bound (bound.label)}
          <div class="bound">
            <dt>{bound.label}</dt>
            <dd>
              <span class:open={bound.date === undefined}>{format(bound.date) ?? 'None'}</span>
              {#if bound.date !== undefined}<Button label="Clear {bound.label.toLowerCase()} date" kind="ghost" size="small" iconOnly disabled={model.busy} onclick={bound.clear}><Icon name="close" /></Button>{/if}
            </dd>
          </div>
        {/each}
      </dl>
      {#key cleared}
      <!-- Opens on the month of a date that is set; later picks keep the month in view. -->
      <RangeCalendar.Root class="calendar" {locale} placeholder={untrack(() => start ?? end ?? today('UTC'))} weekdayFormat="short" fixedWeeks disabled={model.busy}
        bind:value={() => ({ start, end }), (range) => { start = range.start; end = range.end }}
        onStartValueChange={(date) => { if (date !== undefined) { start = date; end = undefined } }}
        onEndValueChange={(date) => { if (date !== undefined) end = date }}>
        {#snippet children({ months, weekdays })}
          <RangeCalendar.Header class="calendar-header">
            <RangeCalendar.PrevButton class="calendar-nav" aria-label="Previous month"><Icon name="chevronLeft" /></RangeCalendar.PrevButton>
            <RangeCalendar.Heading class="calendar-heading" />
            <RangeCalendar.NextButton class="calendar-nav" aria-label="Next month"><Icon name="chevronRight" /></RangeCalendar.NextButton>
          </RangeCalendar.Header>
          {#each months as month (month.value.toString())}
            <RangeCalendar.Grid class="calendar-grid">
              <RangeCalendar.GridHead>
                <RangeCalendar.GridRow class="calendar-row">
                  {#each weekdays as day (day)}<RangeCalendar.HeadCell class="calendar-weekday">{day.slice(0, 2)}</RangeCalendar.HeadCell>{/each}
                </RangeCalendar.GridRow>
              </RangeCalendar.GridHead>
              <RangeCalendar.GridBody>
                {#each month.weeks as week, index (index)}
                  <RangeCalendar.GridRow class="calendar-row">
                    {#each week as date (date.toString())}
                      <RangeCalendar.Cell class="calendar-cell" {date} month={month.value}><RangeCalendar.Day class="calendar-day" /></RangeCalendar.Cell>
                    {/each}
                  </RangeCalendar.GridRow>
                {/each}
              </RangeCalendar.GridBody>
            </RangeCalendar.Grid>
          {/each}
        {/snippet}
      </RangeCalendar.Root>
      {/key}
      <p id="progress-dates-note" class="note">
        Progress counts only between these dates, in UTC, through the whole end date.
        {model.folder ? 'Templates in this folder use them unless they set their own.' : 'Leave a date empty to use the folder’s.'}
      </p>
      {#if model.error}<p class="error" role="alert">{model.error}</p>{/if}
    </div>
    <footer>
      <Button label="Cancel" disabled={model.busy} onclick={() => emit({ type: 'close' })} />
      <Button label={model.busy ? 'Saving…' : 'Save'} kind="primary" type="submit" disabled={model.busy} />
    </footer>
  </form>
</Modal>

<style>
  header, .body, footer { line-height: 1.45; }
  header, footer { display: flex; align-items: center; gap: 0.75rem; padding: 1rem; }
  header { align-items: start; border-block-end: 1px solid var(--caelestis-border); }
  h2 { margin: 0; flex: 1; font-size: 1.15rem; line-height: 1.3; }
  footer { justify-content: end; border-block-start: 1px solid var(--caelestis-border); }
  .body { display: grid; gap: 1rem; padding: 1rem; }
  .name { overflow-wrap: anywhere; }
  p { margin: 0; }
  .note { color: var(--caelestis-muted-text); }
  .error { color: var(--caelestis-danger); overflow-wrap: anywhere; }

  .range { display: grid; grid-template-columns: 1fr 1fr; gap: 0.75rem; margin: 0; }
  .bound { display: grid; gap: 0.25rem; }
  dt { font-weight: 600; }
  dd { display: flex; align-items: center; gap: 0.25rem; min-block-size: 2rem; margin: 0; font-variant-numeric: tabular-nums; }
  .open { color: var(--caelestis-muted-text); }

  .body :global(.calendar) { justify-self: center; inline-size: min(100%, 18rem); }
  .body :global(.calendar-header) { display: flex; align-items: center; justify-content: space-between; margin-block-end: 0.5rem; }
  .body :global(.calendar-heading) { font-weight: 600; }
  .body :global(.calendar-nav) { display: grid; place-items: center; inline-size: 2rem; block-size: 2rem; padding: 0; border: 1px solid var(--caelestis-border); border-radius: var(--caelestis-radius); background: var(--caelestis-raised-surface); color: inherit; cursor: pointer; }
  .body :global(.calendar-nav:disabled) { opacity: 0.5; cursor: not-allowed; }
  .body :global(.calendar-grid) { inline-size: 100%; border-collapse: collapse; table-layout: fixed; }
  .body :global(.calendar-weekday) { padding-block-end: 0.25rem; color: var(--caelestis-muted-text); font-size: 0.75rem; font-weight: normal; }
  .body :global(.calendar-cell) { padding: 1px 0; text-align: center; }
  .body :global(.calendar-day) { display: grid; place-items: center; inline-size: 100%; block-size: 2.25rem; border-radius: var(--caelestis-radius); color: inherit; font-variant-numeric: tabular-nums; cursor: pointer; user-select: none; }
  .body :global(.calendar-day:hover) { background: var(--caelestis-raised-surface); }
  .body :global(.calendar-day[data-outside-month]) { color: var(--caelestis-muted-text); opacity: 0.5; }
  .body :global(.calendar-day[data-today]) { box-shadow: inset 0 0 0 1px var(--caelestis-border); }
  .body :global(.calendar-day[data-range-middle]), .body :global(.calendar-day[data-highlighted]) { border-radius: 0; background: color-mix(in oklab, var(--caelestis-primary) 18%, transparent); }
  .body :global(.calendar-day:is([data-selection-start], [data-selection-end])) { background: var(--caelestis-primary); color: var(--caelestis-primary-content); }
  .body :global(.calendar-day:focus-visible) { outline: 2px solid var(--caelestis-focus); outline-offset: 1px; }
  .body :global(.calendar-day[data-disabled]) { opacity: 0.4; cursor: not-allowed; }
</style>
