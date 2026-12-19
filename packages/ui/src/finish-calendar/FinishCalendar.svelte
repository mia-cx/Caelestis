<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { tick, untrack } from 'svelte'
  import Button from '../foundations/Button.svelte'
  import Icon from '../foundations/Icon.svelte'
  import MenuStyles from '../foundations/MenuStyles.svelte'
  import { anchorPopover } from '../foundations/popover.js'
  import type { FinishCalendarIntent, FinishCalendarModel, FinishEventModel } from './model.js'

  /**
   * A month of finish dates: each template sits on the day it finished or its pace reaches the
   * finish, and the chosen day lists them by time. Choosing one flies to it. It hangs from
   * whatever opened it and closes on a press outside it or Escape.
   */
  let { model, onIntent }: { model: FinishCalendarModel; onIntent: (intent: FinishCalendarIntent) => void } = $props()

  const WEEK = 7
  /** Six weeks hold every month, so the grid keeps one height from month to month. */
  const WEEKS = 6
  /** More events than this on one day show as this many dots; the list names them all. */
  const MAX_DOTS = 3

  const startOfDay = (ms: number): number => {
    const date = new Date(ms)
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  }
  const addDays = (ms: number, days: number): number => {
    const date = new Date(ms)
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime()
  }
  /** The same day of another month, or that month's last day when it is shorter. */
  const addMonths = (ms: number, months: number): number => {
    const date = new Date(ms)
    const last = new Date(date.getFullYear(), date.getMonth() + months + 1, 0).getDate()
    return new Date(date.getFullYear(), date.getMonth() + months, Math.min(date.getDate(), last)).getTime()
  }

  /** The weekday a week starts on in the painter's locale, as `Date#getDay` counts it. */
  const weekStart = ((): number => {
    const locale = new Intl.Locale(navigator.language) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number }
      weekInfo?: { firstDay: number }
    }
    // Intl counts Monday 1 to Sunday 7; Date counts Sunday 0.
    return (locale.getWeekInfo?.().firstDay ?? locale.weekInfo?.firstDay ?? 1) % WEEK
  })()
  const column = (ms: number): number => (new Date(ms).getDay() - weekStart + WEEK) % WEEK

  const monthName = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' })
  const dayName = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
  const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
  const weekdayShort = new Intl.DateTimeFormat(undefined, { weekday: 'narrow' })
  const weekdayLong = new Intl.DateTimeFormat(undefined, { weekday: 'long' })

  let menu: HTMLDivElement
  let grid: HTMLTableElement
  let today = $state(startOfDay(Date.now()))
  /** Local midnight of the chosen day; the grid shows its month. */
  let selected = $state(startOfDay(Date.now()))

  const byDay = $derived.by(() => {
    const days = new Map<number, FinishEventModel[]>()
    for (const event of [...model.events].sort((left, right) => left.at - right.at)) {
      const day = startOfDay(event.at)
      days.set(day, [...(days.get(day) ?? []), event])
    }
    return days
  })
  const firstOfMonth = $derived(new Date(new Date(selected).getFullYear(), new Date(selected).getMonth(), 1).getTime())
  const weeks = $derived.by(() => {
    const start = addDays(firstOfMonth, -column(firstOfMonth))
    const month = new Date(firstOfMonth).getMonth()
    return Array.from({ length: WEEKS }, (_, week) =>
      Array.from({ length: WEEK }, (_, day) => {
        const at = addDays(start, week * WEEK + day)
        return { at, inMonth: new Date(at).getMonth() === month }
      }),
    )
  })
  const weekdays = $derived(weeks[0]?.map(({ at }) => ({ short: weekdayShort.format(at), long: weekdayLong.format(at) })) ?? [])
  const chosen = $derived(byDay.get(selected) ?? [])

  const finishing = (count: number): string => m.finish_calendar_finishing({ count })

  const select = async (day: number, focus: boolean): Promise<void> => {
    selected = day
    if (!focus) return
    await tick()
    grid.querySelector<HTMLElement>(`[data-day="${day}"]`)?.focus()
  }

  const MOVES: Readonly<Record<string, (day: number, shift: boolean) => number>> = {
    ArrowLeft: (day) => addDays(day, -1),
    ArrowRight: (day) => addDays(day, 1),
    ArrowUp: (day) => addDays(day, -WEEK),
    ArrowDown: (day) => addDays(day, WEEK),
    Home: (day) => addDays(day, -column(day)),
    End: (day) => addDays(day, WEEK - 1 - column(day)),
    PageUp: (day, shift) => addMonths(day, shift ? -12 : -1),
    PageDown: (day, shift) => addMonths(day, shift ? 12 : 1),
  }

  const gridKeydown = (event: KeyboardEvent): void => {
    const move = MOVES[event.key]
    if (move === undefined) return
    event.preventDefault()
    void select(move(selected, event.shiftKey), true)
  }

  // Each redraw brings a new model; only opening or a new anchor resets the chosen day and focus.
  const open = $derived(model.open)
  const anchor = $derived(model.anchor)

  // Open on today, hanging from the anchor.
  $effect(() => {
    if (!open || anchor === null) {
      if (menu.matches(':popover-open')) menu.hidePopover()
      return
    }
    if (!menu.matches(':popover-open')) menu.showPopover()
    const placement = anchorPopover(menu, { anchor: () => anchor.getBoundingClientRect(), side: 'beside', gap: 8 })
    untrack(() => {
      today = startOfDay(Date.now())
      void select(today, true)
    })
    return placement.stop
  })

  // Close on a press outside the menu and what opened it.
  $effect(() => {
    if (!open) return
    const press = (event: PointerEvent): void => {
      const path = event.composedPath()
      if (path.includes(menu) || (anchor !== null && path.includes(anchor))) return
      onIntent({ type: 'close' })
    }
    window.addEventListener('pointerdown', press, true)
    return () => window.removeEventListener('pointerdown', press, true)
  })

  const keydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    onIntent({ type: 'close' })
  }
</script>

<MenuStyles />
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  bind:this={menu}
  class="calendar caelestis-menu caelestis-dropdown"
  popover="manual"
  role="dialog"
  aria-label={m.finish_calendar_label()}
  tabindex="-1"
  onkeydown={keydown}
>
  <header>
    <h2 id="finish-calendar-month" aria-live="polite">{monthName.format(firstOfMonth)}</h2>
    <Button label={m.calendar_today()} size="small" kind="ghost" disabled={selected === today} onclick={() => void select(today, true)} />
    <Button label={m.calendar_previous_month()} size="small" kind="ghost" iconOnly onclick={() => void select(addMonths(selected, -1), false)}><Icon name="chevronLeft" /></Button>
    <Button label={m.calendar_next_month()} size="small" kind="ghost" iconOnly onclick={() => void select(addMonths(selected, 1), false)}><Icon name="chevronRight" /></Button>
  </header>
  <table bind:this={grid} role="grid" aria-labelledby="finish-calendar-month">
    <thead>
      <tr>{#each weekdays as weekday (weekday.long)}<th scope="col" abbr={weekday.long}>{weekday.short}</th>{/each}</tr>
    </thead>
    <tbody>
      {#each weeks as week (week[0]?.at)}
        <tr>
          {#each week as day (day.at)}
            {#if day.inMonth}
              {@const events = byDay.get(day.at) ?? []}
              <td role="gridcell" aria-selected={day.at === selected}>
                <button
                  type="button"
                  class="day"
                  class:today={day.at === today}
                  data-day={day.at}
                  tabindex={day.at === selected ? 0 : -1}
                  aria-label={events.length === 0 ? dayName.format(day.at) : m.finish_calendar_day_label({ day: dayName.format(day.at), finishing: finishing(events.length) })}
                  aria-current={day.at === today ? 'date' : undefined}
                  onclick={() => void select(day.at, false)}
                  onkeydown={gridKeydown}
                >
                  <span class="number">{new Date(day.at).getDate()}</span>
                  <span class="dots" aria-hidden="true">{#each events.slice(0, MAX_DOTS) as event (event.key)}<span class="dot" class:finished={event.finished}></span>{/each}</span>
                </button>
              </td>
            {:else}
              <td role="gridcell" aria-hidden="true"></td>
            {/if}
          {/each}
        </tr>
      {/each}
    </tbody>
  </table>
  <section aria-labelledby="finish-calendar-day">
    <h3 id="finish-calendar-day">{dayName.format(selected)}</h3>
    {#if chosen.length > 0}
      <ul>
        {#each chosen as event (event.key)}
          <li>
            <button type="button" class="event" title={m.finish_calendar_go_to({ name: event.name })} onclick={() => onIntent({ type: 'go', key: event.key })}>
              <span class="name">{event.name}</span>
              <span class="when">{event.finished ? m.finish_calendar_finished_at({ time: time.format(event.at) }) : time.format(event.at)}</span>
            </button>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="empty">{model.loading ? m.finish_calendar_loading() : m.finish_calendar_empty()}</p>
    {/if}
  </section>
</div>

<style>
  .calendar { inline-size: min(22rem, calc(100vw - 1rem)); max-block-size: min(36rem, calc(100dvh - 1rem)); padding: 0.75rem; gap: 0.5rem; line-height: 1.4; }
  header { display: flex; align-items: center; gap: 0.25rem; }
  h2 { flex: 1; min-inline-size: 0; margin: 0; font-size: 1rem; font-weight: 600; }
  h3 { margin: 0; font-size: 0.875rem; font-weight: 600; }
  p { margin: 0; }
  table { inline-size: 100%; border-collapse: collapse; table-layout: fixed; flex: none; }
  th { padding-block: 0.25rem; color: var(--caelestis-muted-text); font-size: 0.75rem; font-weight: 500; text-align: center; }
  td { padding: 1px; }
  .day { display: grid; inline-size: 100%; block-size: 2.75rem; place-items: center; align-content: center; gap: 0.125rem; padding: 0; border: 0; border-radius: var(--caelestis-radius); background: none; color: inherit; font: inherit; font-variant-numeric: tabular-nums; cursor: pointer; touch-action: manipulation; }
  .day:hover { background: var(--menu-hover); }
  .day:focus-visible { outline: 2px solid var(--caelestis-focus); outline-offset: -2px; }
  .today .number { font-weight: 700; color: var(--caelestis-primary); }
  [aria-selected='true'] .day { background: var(--caelestis-primary); color: var(--caelestis-primary-content); }
  [aria-selected='true'] .today .number { color: inherit; }
  .dots { display: flex; block-size: 0.375rem; gap: 0.1875rem; }
  .dot { inline-size: 0.375rem; block-size: 0.375rem; border-radius: 50%; background: currentColor; }
  .dot.finished { background: none; box-shadow: inset 0 0 0 1.5px currentColor; }
  section { display: flex; min-block-size: 0; flex-direction: column; gap: 0.25rem; padding-block-start: 0.25rem; }
  ul { list-style: none; margin: 0 -0.5rem; padding: 0; overflow-y: auto; }
  .event { display: flex; box-sizing: border-box; inline-size: 100%; align-items: baseline; gap: 0.5rem; padding: 0.375rem 0.5rem; border: 0; border-radius: var(--caelestis-radius); background: none; color: inherit; font: inherit; text-align: start; cursor: pointer; }
  .event:hover { background: var(--menu-hover); }
  .event:focus-visible { outline: 2px solid var(--caelestis-focus); outline-offset: -2px; }
  .name { flex: 1; min-inline-size: 0; overflow-wrap: anywhere; font-weight: 600; }
  .when { flex: none; color: var(--caelestis-muted-text); font-variant-numeric: tabular-nums; }
  .empty { color: var(--caelestis-muted-text); padding-block: 0.375rem; }
</style>
