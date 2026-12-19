<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { type DateValue, parseDate, today } from '@internationalized/date'
  import { type DateRange, RangeCalendar } from 'bits-ui'
  import { untrack } from 'svelte'
  import Button from '../foundations/Button.svelte'
  import CalendarStyles from '../foundations/CalendarStyles.svelte'
  import Icon from '../foundations/Icon.svelte'
  import Modal from '../foundations/Modal.svelte'
  import type { ProgressDatesIntent, ProgressDatesModel } from './model.js'

  let { model, onIntent }: { model: ProgressDatesModel; onIntent?: (intent: ProgressDatesIntent) => void } = $props()
  const emit = (intent: ProgressDatesIntent): void => onIntent?.(intent)
  const parse = (date: string): DateValue | undefined => (date === '' ? undefined : parseDate(date))
  // The dates start from the saved ones and then belong to the person editing them. The calendar
  // owns `range` and fills it once both ends are picked; one click sets only its start, which
  // `picking` notes so that a lone start saves with an open end. Nothing writes back into the
  // calendar while it updates, or the two would chase each other.
  let range = $state<DateRange>(untrack(() => ({ start: parse(model.dates.start), end: parse(model.dates.end) })))
  let picking = $state<DateValue | undefined>(undefined)
  const start = $derived(range.start ?? picking)
  const end = $derived(range.end)
  // A cleared date restarts the calendar from what remains.
  let cleared = $state(0)
  const clearStart = (): void => { range = { start: undefined, end: range.end }; picking = undefined; cleared++ }
  const clearEnd = (): void => { range = { start, end: undefined }; picking = undefined; cleared++ }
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
      <h2 id="progress-dates-title">{m.progress_dates_title()}</h2>
      <Button label={m.progress_dates_close()} kind="ghost" size="small" iconOnly onclick={() => emit({ type: 'close' })}><Icon name="close" /></Button>
    </header>
    <div class="body">
      <strong class="name">{model.name}</strong>
      <dl class="range">
        {#each [{ label: m.progress_dates_start(), clearLabel: m.progress_dates_clear_start(), date: start, clear: clearStart }, { label: m.progress_dates_end(), clearLabel: m.progress_dates_clear_end(), date: end, clear: clearEnd }] as bound (bound.label)}
          <div class="bound">
            <dt>{bound.label}</dt>
            <dd>
              <span class:open={bound.date === undefined}>{format(bound.date) ?? m.progress_dates_none()}</span>
              {#if bound.date !== undefined}<Button label={bound.clearLabel} kind="ghost" size="small" iconOnly disabled={model.busy} onclick={bound.clear}><Icon name="close" /></Button>{/if}
            </dd>
          </div>
        {/each}
      </dl>
      {#key cleared}
      <!-- Opens on the month of a date that is set; later picks keep the month in view. -->
      <RangeCalendar.Root class="caelestis-calendar" {locale} placeholder={untrack(() => start ?? end ?? today('UTC'))} weekdayFormat="short" fixedWeeks disabled={model.busy}
        bind:value={range} onStartValueChange={(date) => (picking = date)}>
        {#snippet children({ months, weekdays })}
          <RangeCalendar.Header class="calendar-header">
            <RangeCalendar.PrevButton class="calendar-nav" aria-label={m.calendar_previous_month()}><Icon name="chevronLeft" /></RangeCalendar.PrevButton>
            <RangeCalendar.Heading class="calendar-heading" />
            <RangeCalendar.NextButton class="calendar-nav" aria-label={m.calendar_next_month()}><Icon name="chevronRight" /></RangeCalendar.NextButton>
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
        {m.progress_dates_note()}
        {model.folder ? m.progress_dates_note_folder() : m.progress_dates_note_template()}
      </p>
      {#if model.error}<p class="error" role="alert">{model.error}</p>{/if}
    </div>
    <footer>
      <Button label={m.common_cancel()} disabled={model.busy} onclick={() => emit({ type: 'close' })} />
      <Button label={model.busy ? m.common_saving() : m.common_save()} kind="primary" type="submit" disabled={model.busy} />
    </footer>
  </form>
</Modal>
<CalendarStyles />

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
</style>
